//! Upstream API bridge: strict per-source base URL whitelist, path validation,
//! bounded downloads, TLS verification, SQLite-backed cache, and concurrency
//! limits (OpenF1: >=500ms spacing and <=30/min, waiting rather than failing
//! for a normal small batch so parallel resource loads all succeed).

pub mod native {
    use serde::{Deserialize, Serialize};
    use serde_json::value::RawValue;

    #[derive(Debug, Clone, Serialize, Deserialize)]
    pub struct ApiReply {
        pub payload: Box<RawValue>,
        pub source: String,
        #[serde(rename = "fetchedAt")]
        pub fetched_at: String,
        pub stale: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub failure: Option<super::ApiFailure>,
    }

    impl ApiReply {
        pub fn parse_payload(&self) -> Option<serde_json::Value> {
            serde_json::from_str(self.payload.get()).ok()
        }
    }

    #[derive(Debug, Serialize)]
    pub struct SecretStatus {
        pub pitch: bool,
        pub kino: bool,
        #[serde(rename = "kinoClient")]
        pub kino_client: bool,
    }

    #[derive(Debug, Serialize)]
    pub struct OkReply {
        pub ok: bool,
    }

    pub use crate::bridge::fetch_with_cache_opts;
}

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::{Mutex as AsyncMutex, Semaphore, SemaphorePermit};
use tokio::time::{sleep, timeout_at, Instant};

use crate::cache::{iso_utc_ms, now_ms, Cache};
use crate::secrets::{self, SecretName};

/// Shared application state. Uses the Tauri-managed async runtime; no nested
/// Tokio runtime is created or stored here.
pub struct AppStateInner {
    pub client: reqwest::Client,
    pub cache: Cache,
    pub concurrency: Concurrency,
}

pub struct AppState {
    pub inner: Arc<AppStateInner>,
}

const MAX_RESPONSE_BYTES: usize = 12 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Minimum cached age before a manual `force` refresh bypasses the TTL cache.
const FORCE_MIN_AGE_MS: i64 = 5_000;

/// OpenF1 free tier: max 3 requests/second and 30 requests/minute.
const OPENF1_MIN_INTERVAL: Duration = Duration::from_millis(500);
const OPENF1_PER_MINUTE: usize = 30;
const OPENF1_MAX_WAIT: Duration = Duration::from_secs(90);

#[derive(Debug, Clone, thiserror::Error)]
pub enum BridgeError {
    #[error("Неизвестный источник данных.")]
    UnknownSource,
    #[error("Недопустимый путь запроса.")]
    InvalidPath,
    #[error("Ключ PitchAPI не настроен. Добавьте ключ в настройках.")]
    MissingKey,
    #[error("Сохранённый ключ PitchAPI не удалось прочитать или расшифровать. Введите ключ заново в настройках под текущей учётной записью Windows.")]
    KeyUnreadable,
    #[error("Провайдер отклонил доступ. Проверьте ключ или сессию.")]
    Unauthorized,
    #[error("Запрошенные данные не найдены у провайдера.")]
    NotFound,
    #[error("Провайдер ограничил запросы. Попробуйте позже.")]
    RateLimited,
    #[error("Провайдер не ответил вовремя.")]
    Timeout,
    #[error("Ответ провайдера слишком большой.")]
    TooLarge,
    #[error("Провайдер вернул не-JSON ответ.")]
    BadPayload,
    #[error("Данные провайдера временно недоступны.")]
    Upstream,
    #[error("Некорректная конфигурация.")]
    Config,
}

impl BridgeError {
    pub fn user_message(&self) -> String {
        self.to_string()
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ApiFailure {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}
impl BridgeError {
    pub fn failure(&self) -> ApiFailure {
        let code = match self {
            Self::UnknownSource => "UnknownSource",
            Self::InvalidPath => "InvalidPath",
            Self::MissingKey => "MissingKey",
            Self::KeyUnreadable => "KeyUnreadable",
            Self::Unauthorized => "Unauthorized",
            Self::NotFound => "NotFound",
            Self::RateLimited => "RateLimited",
            Self::Timeout => "Timeout",
            Self::TooLarge => "TooLarge",
            Self::BadPayload => "BadPayload",
            Self::Upstream => "Upstream",
            Self::Config => "Config",
        };
        ApiFailure {
            code: code.into(),
            message: self.user_message(),
            retryable: matches!(self, Self::Timeout | Self::RateLimited | Self::Upstream),
        }
    }
}

fn base_for(source: &str) -> Option<&'static str> {
    match source {
        "pitch" => Some("https://api.pitchapi.dev/v1/"),
        "sportscore" => Some("https://sportscore.com/api/widget/"),
        "livescore" => Some("https://prod-public-api.livescore.com/v1/api/app/"),
        "espn" => Some("https://site.api.espn.com/apis/site/v2/sports/soccer/"),
        "jolpica" => Some("https://api.jolpi.ca/ergast/f1/"),
        "openf1" => Some("https://api.openf1.org/v1/"),
        _ => None,
    }
}

/// Reject %2e/%2f/%5c/%25 encoded traversal on the lowecased path portion,
/// examined BEFORE the query string so real query values such as
/// `season=2026%2F2027` remain valid.
fn has_encoded_traversal(path: &str) -> bool {
    let cut = path.find('?').unwrap_or(path.len());
    let lowered = path[..cut].to_ascii_lowercase();
    lowered.contains("%2e")
        || lowered.contains("%2f")
        || lowered.contains("%5c")
        || lowered.contains("%25")
}

/// Validates a RELATIVE path: no scheme, no leading slash, no traversal, no
/// backslashes, no control/whitespace characters.
fn valid_relative_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 2048 {
        return false;
    }
    if path.starts_with('/') || path.starts_with('\\') {
        return false;
    }
    if path.contains("..") || path.contains('\\') || path.contains("//") {
        return false;
    }
    if has_encoded_traversal(path) {
        return false;
    }
    if let Some(colon) = path.find(':') {
        let before = &path[..colon];
        if !before.contains('/') {
            return false;
        }
    }
    path.chars().all(|c| !c.is_control() && !c.is_whitespace())
}

fn valid_compact_date(value: &str) -> bool {
    value.len() == 8
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && chrono::NaiveDate::parse_from_str(value, "%Y%m%d").is_ok()
}

fn valid_livescore_offset(value: &str) -> bool {
    if value.is_empty() || value.starts_with('+') {
        return false;
    }
    let digits = value.strip_prefix('-').unwrap_or(value);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return false;
    }
    value
        .parse::<i32>()
        .is_ok_and(|offset| (-12..=14).contains(&offset))
}

fn valid_livescore_event_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 24 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn valid_livescore_slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// LiveScore's public app API is consumed only through its date/live lists,
/// league/cup stage standings, and numeric soccer match-detail endpoints
/// (scoreboard, incidents, statistics, lineups).
fn valid_livescore_path(path: &str) -> bool {
    if let Some(rest) = path.strip_suffix("?MD=1") {
        let parts: Vec<&str> = rest.split('/').collect();
        return match parts.as_slice() {
            ["date", "soccer", date, offset] => {
                valid_compact_date(date) && valid_livescore_offset(offset)
            }
            ["live", "soccer", offset] => valid_livescore_offset(offset),
            ["stage", "soccer", country, stage, "0"] => {
                valid_livescore_slug(country) && valid_livescore_slug(stage)
            }
            _ => false,
        };
    }
    if path.contains('?') {
        return false;
    }
    let parts: Vec<&str> = path.split('/').collect();
    match parts.as_slice() {
        ["scoreboard" | "incidents" | "statistics" | "lineups", "soccer", eid] => {
            valid_livescore_event_id(eid)
        }
        _ => false,
    }
}

fn source_path_allowed(source: &str, path: &str) -> bool {
    if !valid_relative_path(path) {
        return false;
    }
    if source == "livescore" {
        return valid_livescore_path(path);
    }
    true
}

fn build_url(source: &str, path: &str) -> Result<url::Url, BridgeError> {
    let base = base_for(source).ok_or(BridgeError::UnknownSource)?;
    if !source_path_allowed(source, path) {
        return Err(BridgeError::InvalidPath);
    }
    let base_url = url::Url::parse(base).map_err(|_| BridgeError::Config)?;
    let joined = base_url.join(path).map_err(|_| BridgeError::InvalidPath)?;
    // Defense in depth: final URL must stay under the source prefix.
    if joined.origin() != base_url.origin() {
        return Err(BridgeError::InvalidPath);
    }
    if !joined.path().starts_with(base_url.path()) {
        return Err(BridgeError::InvalidPath);
    }
    Ok(joined)
}

/// Rate readiness is awaited without holding the shared network semaphore.
/// A grant is committed only after preflight and acquisition, immediately before
/// the request attempt. Waiting/cancellation/semaphore errors spend no budget.
pub struct Concurrency {
    openf1: AsyncMutex<OpenF1Budget>,
    sem: Semaphore,
    inflight: AtomicU32,
    waiting_openf1: AtomicU32,
    flights: Arc<FlightRegistry>,
}
struct OpenF1Budget {
    timestamps: Vec<Instant>,
    last: Option<Instant>,
}
impl OpenF1Budget {
    fn wait_at(&mut self, now: Instant) -> Duration {
        self.timestamps
            .retain(|t| now.saturating_duration_since(*t) < Duration::from_secs(60));
        let spacing = self
            .last
            .map(|last| (last + OPENF1_MIN_INTERVAL).saturating_duration_since(now))
            .unwrap_or_default();
        let minute = if self.timestamps.len() >= OPENF1_PER_MINUTE {
            (self.timestamps[0] + Duration::from_secs(60)).saturating_duration_since(now)
        } else {
            Duration::ZERO
        };
        spacing.max(minute)
    }
}
struct CounterGuard<'a>(&'a AtomicU32);
impl<'a> CounterGuard<'a> {
    fn new(counter: &'a AtomicU32) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self(counter)
    }
}
impl Drop for CounterGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}
pub struct RequestPermit<'a> {
    _semaphore: SemaphorePermit<'a>,
    _active: CounterGuard<'a>,
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcurrencySnapshot {
    pub inflight: u32,
    pub openf1_waiting: u32,
    pub openf1_recent: usize,
    pub openf1_next_ms: u64,
}
impl Concurrency {
    pub fn new() -> Self {
        Self {
            openf1: AsyncMutex::new(OpenF1Budget {
                timestamps: Vec::new(),
                last: None,
            }),
            sem: Semaphore::new(4),
            inflight: AtomicU32::new(0),
            waiting_openf1: AtomicU32::new(0),
            flights: Arc::new(FlightRegistry::default()),
        }
    }
    async fn wait_openf1(&self, deadline: Instant) -> Result<(), BridgeError> {
        loop {
            if Instant::now() > deadline {
                return Err(BridgeError::RateLimited);
            }
            let wait = self.openf1.lock().await.wait_at(Instant::now());
            if wait.is_zero() {
                return Ok(());
            }
            if Instant::now() + wait > deadline {
                return Err(BridgeError::RateLimited);
            }
            sleep(wait.max(Duration::from_millis(1))).await;
        }
    }
    pub async fn acquire_request(&self, source: &str) -> Result<RequestPermit<'_>, BridgeError> {
        let deadline = Instant::now() + OPENF1_MAX_WAIT;
        let _waiting = (source == "openf1").then(|| CounterGuard::new(&self.waiting_openf1));
        loop {
            if source == "openf1" {
                self.wait_openf1(deadline).await?;
            }
            let semaphore = if source == "openf1" {
                timeout_at(deadline, self.sem.acquire())
                    .await
                    .map_err(|_| BridgeError::RateLimited)?
                    .map_err(|_| BridgeError::Upstream)?
            } else {
                self.sem
                    .acquire()
                    .await
                    .map_err(|_| BridgeError::Upstream)?
            };
            if source == "openf1" {
                let mut budget = self.openf1.lock().await;
                let now = Instant::now();
                if now > deadline {
                    return Err(BridgeError::RateLimited);
                }
                if !budget.wait_at(now).is_zero() {
                    drop(budget);
                    drop(semaphore);
                    continue;
                }
                budget.timestamps.push(now);
                budget.last = Some(now);
            }
            return Ok(RequestPermit {
                _semaphore: semaphore,
                _active: CounterGuard::new(&self.inflight),
            });
        }
    }
    pub fn inflight(&self) -> u32 {
        self.inflight.load(Ordering::Relaxed)
    }
    pub async fn snapshot(&self) -> ConcurrencySnapshot {
        let mut budget = self.openf1.lock().await;
        let wait = budget.wait_at(Instant::now());
        ConcurrencySnapshot {
            inflight: self.inflight(),
            openf1_waiting: self.waiting_openf1.load(Ordering::Relaxed),
            openf1_recent: budget.timestamps.len(),
            openf1_next_ms: wait.as_millis() as u64,
        }
    }
}

fn pitch_date_ttl(path: &str, payload: &Value, now: i64) -> i64 {
    let day = path
        .strip_prefix("date/")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    let Ok(date) = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d") else {
        return 60_000;
    };
    let Some(today) = chrono::DateTime::from_timestamp_millis(now).map(|d| d.date_naive()) else {
        return 60_000;
    };
    if date == today {
        return 60_000;
    }
    let Some(fixtures) = payload
        .get("data")
        .unwrap_or(payload)
        .get("matches")
        .and_then(Value::as_array)
    else {
        return 60_000;
    };
    let statuses: Vec<_> = fixtures
        .iter()
        .map(|m| crate::sports::status(&[m.get("status").and_then(Value::as_str).unwrap_or("")]))
        .collect();
    if statuses.contains(&"live") {
        return 60_000;
    }
    if date > today {
        return 15 * 60_000;
    }
    // Delayed or unclassified games remain fresh after midnight.
    if statuses
        .iter()
        .all(|s| ["finished", "cancelled", "postponed"].contains(s))
    {
        10 * 60_000
    } else {
        60_000
    }
}

fn livescore_stage_has_live(payload: &Value) -> bool {
    let Some(stages) = payload.get("Stages").and_then(Value::as_array) else {
        return false;
    };
    stages.iter().any(|stage| {
        stage
            .get("LeagueTable")
            .and_then(|table| table.get("L"))
            .and_then(Value::as_array)
            .is_some_and(|lists| {
                lists.iter().any(|entry| {
                    entry
                        .get("Tables")
                        .and_then(Value::as_array)
                        .is_some_and(|tables| {
                            tables.iter().any(|table| {
                                table
                                    .get("team")
                                    .and_then(Value::as_array)
                                    .is_some_and(|teams| {
                                        teams.iter().any(|team| {
                                            matches!(
                                                team.get("Ipr"),
                                                Some(Value::Number(n)) if n.as_i64() == Some(1)
                                            ) || matches!(team.get("Ipr"), Some(Value::Bool(true)))
                                        })
                                    })
                            })
                        })
                })
            })
    })
}

pub(crate) fn ttl_ms(source: &str, path: &str, payload: &Value) -> i64 {
    if source == "livescore" {
        if path.starts_with("stage/") {
            return if livescore_stage_has_live(payload) {
                25_000
            } else {
                2 * 60 * 1000
            };
        }
        return if path.starts_with("live/")
            || path.starts_with("scoreboard/")
            || path.starts_with("incidents/")
            || path.starts_with("statistics/")
        {
            15_000
        } else if path.starts_with("lineups/") {
            60_000
        } else {
            10 * 60_000
        };
    }
    if source == "pitch" && path.starts_with("date/") {
        return pitch_date_ttl(path, payload, now_ms());
    }
    let p = path.to_ascii_lowercase();
    if source == "openf1" {
        return 24 * 60 * 60 * 1000;
    }
    // Jolpica ещё не опубликовала итоги этапа: пустой ответ быстро устаревает,
    // иначе экраны F1 и наблюдатель финиша ждали бы 15 минут.
    if source == "jolpica"
        && payload
            .pointer("/MRData/RaceTable/Races")
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty)
    {
        return 2 * 60 * 1000;
    }
    if source == "sportscore"
        && (p.contains("standing") || p.contains("premier-league") || p.contains("spanish-la-liga"))
    {
        return 2 * 60 * 1000;
    }
    if p.contains("standing") {
        return 15 * 60 * 1000;
    }
    if source == "espn" && p.contains("/summary") {
        return 15 * 1000;
    }
    if source == "espn" && (p.contains("scoreboard") || p.contains("matches")) {
        return 20 * 1000;
    }
    if source == "sportscore" && p.contains("match") {
        return 60 * 1000;
    }
    if let Some(state) = payload
        .get("data")
        .unwrap_or(payload)
        .get("status")
        .and_then(|v| v.as_str())
    {
        if crate::sports::status(&[state]) == "live" {
            return 60 * 1000;
        }
    }
    if source == "pitch" && p.starts_with("matches/") {
        let is_subresource = [
            "/players",
            "/stats",
            "/lineups",
            "/events",
            "/shots",
            "/momentum",
        ]
        .iter()
        .any(|part| p.contains(part));
        let is_finished = payload
            .get("data")
            .unwrap_or(payload)
            .get("status")
            .and_then(|v| v.as_str())
            .is_some_and(|state| crate::sports::status(&[state]) == "finished");
        if is_subresource || !is_finished {
            return 60 * 1000;
        }
    }
    if p.contains("matches")
        || p.contains("results")
        || p.contains("schedule")
        || p.contains("calendar")
        || p.contains("qualifying")
    {
        return 15 * 60 * 1000;
    }
    5 * 60 * 1000
}

pub(crate) const USER_AGENT: &str = concat!(
    "SportsDesk/",
    env!("CARGO_PKG_VERSION"),
    " (+personal desktop app)"
);

/// Installs the shared `ring` rustls crypto provider once before constructing
/// any `reqwest::Client` built with `rustls-no-provider`.
pub(crate) fn ensure_rustls_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

pub fn http_client() -> Result<reqwest::Client, String> {
    ensure_rustls_provider();
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(10))
        // Never follow redirects with API credentials attached.
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Не удалось инициализировать HTTP-клиент: {e}"))
}

pub(crate) struct UpstreamPayload {
    raw: Box<serde_json::value::RawValue>,
    parsed: Value,
}

impl From<Value> for UpstreamPayload {
    fn from(parsed: Value) -> Self {
        let text = serde_json::to_string(&parsed).expect("Value serializes to JSON");
        let raw = serde_json::value::RawValue::from_string(text).expect("serialized JSON is valid");
        Self { raw, parsed }
    }
}

async fn fetch_upstream(
    state: &AppStateInner,
    source: &str,
    path: &str,
) -> Result<UpstreamPayload, BridgeError> {
    let url = build_url(source, path)?;
    // Fast in-memory secret cache hit avoids spawning a blocking task and calling Win32 DPAPI.
    let key = if source == "pitch" {
        let secret_res = match secrets::cached_secret(SecretName::PitchApi) {
            Some(cached) => cached,
            None => {
                tauri::async_runtime::spawn_blocking(|| secrets::read_secret(SecretName::PitchApi))
                    .await
                    .map_err(|_| BridgeError::KeyUnreadable)?
            }
        };
        Some(secret_res.map_err(|error| match error {
            secrets::SecretError::NotFound => BridgeError::MissingKey,
            secrets::SecretError::Unsupported => BridgeError::Config,
            _ => BridgeError::KeyUnreadable,
        })?)
    } else {
        None
    };
    let mut request = state.client.get(url).header("accept", "application/json");
    if let Some(key) = key {
        request = request.header("x-api-key", key);
    }
    let request = request.build().map_err(|_| BridgeError::Config)?;
    let _permit = state.concurrency.acquire_request(source).await?;
    // From this point we attempt the network. Failed network attempts remain in
    // the rate ledger: bytes may have reached the provider before the timeout.
    let mut res = state.client.execute(request).await.map_err(|e| {
        if e.is_timeout() {
            BridgeError::Timeout
        } else {
            BridgeError::Upstream
        }
    })?;
    match res.status().as_u16() {
        200..=299 => {}
        401 | 403 => return Err(BridgeError::Unauthorized),
        404 => return Err(BridgeError::NotFound),
        400 | 422 => return Err(BridgeError::InvalidPath),
        429 => return Err(BridgeError::RateLimited),
        _ => return Err(BridgeError::Upstream),
    }
    if res
        .content_length()
        .is_some_and(|n| n > MAX_RESPONSE_BYTES as u64)
    {
        return Err(BridgeError::TooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| {
        if e.is_timeout() {
            BridgeError::Timeout
        } else {
            BridgeError::Upstream
        }
    })? {
        if chunk.len() > MAX_RESPONSE_BYTES.saturating_sub(bytes.len()) {
            return Err(BridgeError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    let parsed: Value = serde_json::from_slice(&bytes).map_err(|_| BridgeError::BadPayload)?;
    let raw = match String::from_utf8(bytes) {
        Ok(text) => {
            serde_json::value::RawValue::from_string(text).map_err(|_| BridgeError::BadPayload)?
        }
        Err(_) => {
            let text = serde_json::to_string(&parsed).map_err(|_| BridgeError::BadPayload)?;
            serde_json::value::RawValue::from_string(text).map_err(|_| BridgeError::BadPayload)?
        }
    };
    Ok(UpstreamPayload { raw, parsed })
}

type FetchResult = Result<native::ApiReply, BridgeError>;
type FetchFuture = Pin<Box<dyn Future<Output = FetchResult> + Send>>;
type RequestKey = (String, String, bool);

#[derive(Default)]
struct FlightRegistry {
    // Weak entries are removed as soon as the last caller drops its flight.
    flights: Mutex<HashMap<RequestKey, Weak<Flight>>>,
}

impl FlightRegistry {
    fn join_or_create(
        self: &Arc<Self>,
        key: RequestKey,
        create: impl FnOnce() -> FetchFuture,
    ) -> Arc<Flight> {
        let mut flights = self.flights.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(flight) = flights.get(&key).and_then(Weak::upgrade) {
            return flight;
        }
        let flight = Arc::new(Flight {
            key: key.clone(),
            registry: Arc::downgrade(self),
            state: AsyncMutex::new(FlightState {
                future: Some(create()),
                result: None,
            }),
        });
        flights.insert(key, Arc::downgrade(&flight));
        flight
    }
}

struct FlightState {
    future: Option<FetchFuture>,
    result: Option<FetchResult>,
}

struct Flight {
    key: RequestKey,
    registry: Weak<FlightRegistry>,
    state: AsyncMutex<FlightState>,
}

impl Flight {
    async fn result(&self) -> FetchResult {
        let mut state = self.state.lock().await;
        if let Some(result) = &state.result {
            return result.clone();
        }
        // The future lives in the flight, not the caller driving it. If that
        // caller is cancelled, another waiter can continue polling it.
        let result = state.future.as_mut().expect("unfinished flight").await;
        state.future = None;
        state.result = Some(result.clone());
        result
    }
}

impl Drop for Flight {
    fn drop(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            let mut flights = registry.flights.lock().unwrap_or_else(|e| e.into_inner());
            // A new flight may already have replaced this dying weak entry.
            if flights
                .get(&self.key)
                .is_some_and(|entry| entry.strong_count() == 0)
            {
                flights.remove(&self.key);
            }
        }
    }
}

pub async fn fetch_with_cache(
    state: Arc<AppStateInner>,
    source: String,
    path: String,
) -> Result<native::ApiReply, BridgeError> {
    fetch_with_cache_opts(state, source, path, false).await
}

pub async fn fetch_with_cache_opts(
    state: Arc<AppStateInner>,
    source: String,
    path: String,
    force: bool,
) -> Result<native::ApiReply, BridgeError> {
    fetch_with_cache_using_raw(
        state,
        source,
        path,
        force,
        |state, source, path| async move { fetch_upstream(&state, &source, &path).await },
    )
    .await
}

// The injected fetch lets tests exercise the actual cache/flight path
// without depending on providers, credentials, or network timing.
#[cfg(test)]
async fn fetch_with_cache_using<F, Fut>(
    state: Arc<AppStateInner>,
    source: String,
    path: String,
    force: bool,
    fetch: F,
) -> FetchResult
where
    F: FnOnce(Arc<AppStateInner>, String, String) -> Fut + Send + 'static,
    Fut: Future<Output = Result<Value, BridgeError>> + Send + 'static,
{
    fetch_with_cache_using_raw(state, source, path, force, move |s, src, p| async move {
        fetch(s, src, p).await.map(UpstreamPayload::from)
    })
    .await
}

async fn fetch_with_cache_using_raw<F, Fut>(
    state: Arc<AppStateInner>,
    source: String,
    path: String,
    force: bool,
    fetch: F,
) -> FetchResult
where
    F: FnOnce(Arc<AppStateInner>, String, String) -> Fut + Send + 'static,
    Fut: Future<Output = Result<UpstreamPayload, BridgeError>> + Send + 'static,
{
    if base_for(&source).is_none() {
        return Err(BridgeError::UnknownSource);
    }
    if !source_path_allowed(&source, &path) {
        return Err(BridgeError::InvalidPath);
    }

    let registry = Arc::clone(&state.concurrency.flights);
    let key = (source.clone(), path.clone(), force);
    let flight = registry.join_or_create(key, || {
        Box::pin(async move {
            let cached = {
                let state = Arc::clone(&state);
                let source = source.clone();
                let path = path.clone();
                tokio::task::spawn_blocking(move || state.cache.get(&source, &path))
                    .await
                    .ok()
                    .flatten()
            };
            if let Some(row) = cached {
                let now = now_ms();
                let age = now - row.fetched_at_ms;
                let within_ttl = match row.expires_at_ms {
                    Some(expires_at) => now < expires_at,
                    None => row
                        .parse_value()
                        .is_some_and(|val| age < ttl_ms(&source, &path, &val)),
                };
                if (!force || age < FORCE_MIN_AGE_MS) && within_ttl {
                    return Ok(native::ApiReply {
                        payload: row.payload,
                        source,
                        fetched_at: iso_utc_ms(row.fetched_at_ms),
                        stale: false,
                        failure: None,
                    });
                }
            }

            match fetch(Arc::clone(&state), source.clone(), path.clone()).await {
                Ok(UpstreamPayload { raw, parsed }) => {
                    let fetched = now_ms();
                    let ttl = ttl_ms(&source, &path, &parsed);
                    drop(parsed);
                    let expires_at = fetched.saturating_add(ttl);
                    let prune_due = LAST_PRUNE.lock().ok().is_some_and(|mut stamp| {
                        let due = stamp
                            .map(|t: i64| fetched - t > 6 * 60 * 60 * 1000)
                            .unwrap_or(true);
                        if due {
                            *stamp = Some(fetched);
                        }
                        due
                    });
                    {
                        let state = Arc::clone(&state);
                        let source = source.clone();
                        let path = path.clone();
                        let raw_for_cache = raw.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            let _ = state.cache.put_raw(
                                &source,
                                &path,
                                raw_for_cache.get(),
                                fetched,
                                expires_at,
                            );
                            if prune_due {
                                state.cache.prune(fetched - 30 * 24 * 60 * 60 * 1000);
                            }
                        })
                        .await;
                    }
                    Ok(native::ApiReply {
                        payload: raw,
                        source,
                        fetched_at: iso_utc_ms(fetched),
                        stale: false,
                        failure: None,
                    })
                }
                Err(err) => {
                    crate::diagnostics::record(&source, &path, &err);
                    let fallback = {
                        let state = Arc::clone(&state);
                        let source = source.clone();
                        let path = path.clone();
                        tokio::task::spawn_blocking(move || state.cache.get(&source, &path))
                            .await
                            .ok()
                            .flatten()
                    };
                    if let Some(row) = fallback {
                        if now_ms() - row.fetched_at_ms < 24 * 60 * 60 * 1000 {
                            return Ok(native::ApiReply {
                                payload: row.payload,
                                source,
                                fetched_at: iso_utc_ms(row.fetched_at_ms),
                                stale: true,
                                failure: Some(err.failure()),
                            });
                        }
                    }
                    Err(err)
                }
            }
        })
    });
    flight.result().await
}

static LAST_PRUNE: Mutex<Option<i64>> = Mutex::new(None);

#[cfg(test)]
mod runtime_tests {
    use super::*;
    #[test]
    fn adjacent_day_cache_policy_matches_frontend_and_handles_midnight() {
        let cases: Value =
            serde_json::from_str(include_str!("../../src/shared/pitchDateCacheCases.json"))
                .unwrap();
        for case in cases.as_array().unwrap() {
            let now = chrono::DateTime::parse_from_rfc3339(case["now"].as_str().unwrap())
                .unwrap()
                .timestamp_millis();
            let matches: Vec<_> = case["statuses"]
                .as_array()
                .unwrap()
                .iter()
                .map(|status| serde_json::json!({"status":status}))
                .collect();
            assert_eq!(
                pitch_date_ttl(
                    case["path"].as_str().unwrap(),
                    &serde_json::json!({"data":{"matches":matches}}),
                    now
                ),
                case["ttl"].as_i64().unwrap(),
                "{case}"
            );
        }
        assert_eq!(
            pitch_date_ttl(
                "date/2020-01-01",
                &serde_json::json!({"data":{}}),
                1_700_000_000_000
            ),
            60_000
        );
    }
    fn run(future: impl std::future::Future<Output = ()>) {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future);
    }

    fn test_state() -> Arc<AppStateInner> {
        Arc::new(AppStateInner {
            client: http_client().expect("test http client"),
            cache: Cache::open_in_memory(),
            concurrency: Concurrency::new(),
        })
    }

    fn registry_len(state: &AppStateInner) -> usize {
        state.concurrency.flights.flights.lock().unwrap().len()
    }

    async fn wait_for_callers(state: &AppStateInner, source: &str, path: &str, count: usize) {
        let key = (source.to_string(), path.to_string(), false);
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let callers = state
                    .concurrency
                    .flights
                    .flights
                    .lock()
                    .unwrap()
                    .get(&key)
                    .map_or(0, Weak::strong_count);
                if callers >= count {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("callers joined flight");
    }

    #[test]
    fn identical_cache_misses_share_a_reply_and_other_keys_progress() {
        run(async {
            let state = test_state();
            let calls = Arc::new(AtomicU32::new(0));
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let first_calls = calls.clone();
            let first = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |_, _, _| async move {
                    first_calls.fetch_add(1, Ordering::Relaxed);
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Ok(serde_json::json!({"version": 1}))
                },
            ));
            started_rx.await.unwrap();

            let second_calls = calls.clone();
            let second = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |_, _, _| async move {
                    second_calls.fetch_add(1, Ordering::Relaxed);
                    Ok(serde_json::json!({"version": 2}))
                },
            ));
            wait_for_callers(&state, "pitch", "leagues", 2).await;

            // Both parts of the key matter, and neither request waits for the
            // blocked flight above.
            for (source, path) in [("pitch", "teams"), ("espn", "leagues")] {
                let reply = tokio::time::timeout(
                    Duration::from_secs(2),
                    fetch_with_cache_using(
                        state.clone(),
                        source.into(),
                        path.into(),
                        false,
                        |_, _, _| async { Ok(serde_json::json!({"independent": true})) },
                    ),
                )
                .await
                .unwrap()
                .unwrap();
                assert_eq!(reply.parse_payload().unwrap()["independent"], true);
            }
            assert!(!first.is_finished());
            assert!(!second.is_finished());
            release_tx.send(()).unwrap();
            let first = first.await.unwrap().unwrap();
            let second = second.await.unwrap().unwrap();
            assert_eq!(
                serde_json::to_value(&first).unwrap(),
                serde_json::to_value(&second).unwrap()
            );
            assert_eq!(first.parse_payload().unwrap()["version"], 1);
            assert!(!first.stale);
            assert!(first.failure.is_none());
            assert_eq!(calls.load(Ordering::Relaxed), 1);
            assert_eq!(
                state.cache.get("pitch", "leagues").unwrap().payload.get(),
                first.payload.get()
            );
            assert_eq!(registry_len(&state), 0);

            let cached = fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                |_, _, _| async { panic!("fresh cache must be checked before fetch") },
            )
            .await
            .unwrap();
            assert_eq!(
                serde_json::to_value(&cached).unwrap(),
                serde_json::to_value(first).unwrap()
            );
            assert_eq!(registry_len(&state), 0);
        });
    }

    #[test]
    fn coalescing_spends_one_openf1_grant() {
        run(async {
            tokio::time::pause();
            let state = test_state();
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let first = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "openf1".into(),
                "sessions".into(),
                false,
                move |state, source, _| async move {
                    let _permit = state.concurrency.acquire_request(&source).await?;
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Ok(serde_json::json!({"session": 1}))
                },
            ));
            started_rx.await.unwrap();
            let second = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "openf1".into(),
                "sessions".into(),
                false,
                move |state, source, _| async move {
                    let _permit = state.concurrency.acquire_request(&source).await?;
                    Ok(serde_json::json!({"session": 2}))
                },
            ));
            wait_for_callers(&state, "openf1", "sessions", 2).await;
            assert_eq!(state.concurrency.snapshot().await.openf1_recent, 1);
            assert_eq!(state.concurrency.inflight(), 1);
            release_tx.send(()).unwrap();
            assert_eq!(
                first.await.unwrap().unwrap().parse_payload().unwrap()["session"],
                1
            );
            assert_eq!(
                second.await.unwrap().unwrap().parse_payload().unwrap()["session"],
                1
            );
            assert_eq!(state.concurrency.snapshot().await.openf1_recent, 1);
            assert_eq!(state.concurrency.inflight(), 0);
            assert_eq!(registry_len(&state), 0);
        });
    }

    #[test]
    fn callers_on_multiple_threads_share_one_flight() {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let state = test_state();
                let calls = Arc::new(AtomicU32::new(0));
                let (started_tx, started_rx) = tokio::sync::oneshot::channel();
                let (release_tx, release_rx) = tokio::sync::oneshot::channel();
                let first_calls = calls.clone();
                let first = tokio::spawn(fetch_with_cache_using(
                    state.clone(),
                    "pitch".into(),
                    "leagues".into(),
                    false,
                    move |_, _, _| async move {
                        first_calls.fetch_add(1, Ordering::Relaxed);
                        started_tx.send(()).unwrap();
                        release_rx.await.unwrap();
                        Ok(serde_json::json!({"shared": true}))
                    },
                ));
                started_rx.await.unwrap();
                let mut waiters = Vec::new();
                for _ in 0..31 {
                    let calls = calls.clone();
                    waiters.push(tokio::spawn(fetch_with_cache_using(
                        state.clone(),
                        "pitch".into(),
                        "leagues".into(),
                        false,
                        move |_, _, _| async move {
                            calls.fetch_add(1, Ordering::Relaxed);
                            Ok(serde_json::json!({"shared": false}))
                        },
                    )));
                }
                wait_for_callers(&state, "pitch", "leagues", 32).await;
                release_tx.send(()).unwrap();
                assert_eq!(
                    first.await.unwrap().unwrap().parse_payload().unwrap()["shared"],
                    true
                );
                for waiter in waiters {
                    assert_eq!(
                        waiter.await.unwrap().unwrap().parse_payload().unwrap()["shared"],
                        true
                    );
                }
                assert_eq!(calls.load(Ordering::Relaxed), 1);
                assert_eq!(registry_len(&state), 0);
            });
    }

    #[test]
    fn failures_and_stale_fallback_are_shared_then_can_retry() {
        run(async {
            let state = test_state();
            let stale_at = now_ms() - 10 * 60_000;
            let stale_payload = serde_json::json!({"cached": true});
            state
                .cache
                .put("pitch", "leagues", &stale_payload, stale_at)
                .unwrap();
            let calls = Arc::new(AtomicU32::new(0));
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let first_calls = calls.clone();
            let first = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |state, source, _| async move {
                    let _permit = state.concurrency.acquire_request(&source).await?;
                    first_calls.fetch_add(1, Ordering::Relaxed);
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Err(BridgeError::Timeout)
                },
            ));
            started_rx.await.unwrap();
            let second_calls = calls.clone();
            let second = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |_, _, _| async move {
                    second_calls.fetch_add(1, Ordering::Relaxed);
                    Err(BridgeError::Unauthorized)
                },
            ));
            wait_for_callers(&state, "pitch", "leagues", 2).await;
            release_tx.send(()).unwrap();
            let first = first.await.unwrap().unwrap();
            let second = second.await.unwrap().unwrap();
            assert_eq!(
                serde_json::to_value(&first).unwrap(),
                serde_json::to_value(second).unwrap()
            );
            assert_eq!(first.parse_payload().unwrap(), stale_payload);
            assert_eq!(first.fetched_at, iso_utc_ms(stale_at));
            assert!(first.stale);
            assert_eq!(first.failure.unwrap().code, "Timeout");
            assert_eq!(calls.load(Ordering::Relaxed), 1);
            assert_eq!(registry_len(&state), 0);

            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let first_calls = calls.clone();
            let first = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "missing".into(),
                false,
                move |_, _, _| async move {
                    first_calls.fetch_add(1, Ordering::Relaxed);
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Err(BridgeError::NotFound)
                },
            ));
            started_rx.await.unwrap();
            let second_calls = calls.clone();
            let second = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "missing".into(),
                false,
                move |_, _, _| async move {
                    second_calls.fetch_add(1, Ordering::Relaxed);
                    Err(BridgeError::Timeout)
                },
            ));
            wait_for_callers(&state, "pitch", "missing", 2).await;
            release_tx.send(()).unwrap();
            assert!(matches!(first.await.unwrap(), Err(BridgeError::NotFound)));
            assert!(matches!(second.await.unwrap(), Err(BridgeError::NotFound)));
            assert_eq!(calls.load(Ordering::Relaxed), 2);
            assert_eq!(registry_len(&state), 0);

            let retry = fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "missing".into(),
                false,
                |_, _, _| async { Ok(serde_json::json!({"retried": true})) },
            )
            .await
            .unwrap();
            assert_eq!(retry.parse_payload().unwrap()["retried"], true);
            assert_eq!(registry_len(&state), 0);
        });
    }

    #[test]
    fn cancellation_transfers_a_flight_or_drops_it_when_no_waiters_remain() {
        run(async {
            let state = test_state();
            let calls = Arc::new(AtomicU32::new(0));
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let first_calls = calls.clone();
            let first = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |state, source, _| async move {
                    let _permit = state.concurrency.acquire_request(&source).await?;
                    first_calls.fetch_add(1, Ordering::Relaxed);
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Ok(serde_json::json!({"continued": true}))
                },
            ));
            started_rx.await.unwrap();
            let second_calls = calls.clone();
            let second = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |_, _, _| async move {
                    second_calls.fetch_add(1, Ordering::Relaxed);
                    Ok(serde_json::json!({"unexpected": true}))
                },
            ));
            wait_for_callers(&state, "pitch", "leagues", 2).await;
            first.abort();
            assert!(first.await.unwrap_err().is_cancelled());
            assert_eq!(state.concurrency.inflight(), 1);
            release_tx.send(()).unwrap();
            let result = second.await.unwrap().unwrap();
            assert_eq!(result.parse_payload().unwrap()["continued"], true);
            assert_eq!(calls.load(Ordering::Relaxed), 1);
            assert_eq!(state.concurrency.inflight(), 0);
            assert_eq!(registry_len(&state), 0);

            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let abandoned = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "teams".into(),
                false,
                move |state, source, _| async move {
                    let _permit = state.concurrency.acquire_request(&source).await?;
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Ok(serde_json::json!({"unexpected": true}))
                },
            ));
            started_rx.await.unwrap();
            abandoned.abort();
            assert!(abandoned.await.unwrap_err().is_cancelled());
            assert!(release_tx.send(()).is_err());
            assert_eq!(state.concurrency.inflight(), 0);
            assert_eq!(registry_len(&state), 0);
            let retry = fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "teams".into(),
                false,
                |_, _, _| async { Ok(serde_json::json!({"retried": true})) },
            )
            .await
            .unwrap();
            assert_eq!(retry.parse_payload().unwrap()["retried"], true);
            assert_eq!(registry_len(&state), 0);
        });
    }

    #[test]
    fn flights_are_scoped_to_state_and_registry_does_not_grow() {
        run(async {
            let first_state = test_state();
            let second_state = test_state();
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let first = tokio::spawn(fetch_with_cache_using(
                first_state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |_, _, _| async move {
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Ok(serde_json::json!({"state": 1}))
                },
            ));
            started_rx.await.unwrap();
            let second = tokio::time::timeout(
                Duration::from_secs(2),
                fetch_with_cache_using(
                    second_state.clone(),
                    "pitch".into(),
                    "leagues".into(),
                    false,
                    |_, _, _| async { Ok(serde_json::json!({"state": 2})) },
                ),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(second.parse_payload().unwrap()["state"], 2);
            release_tx.send(()).unwrap();
            assert_eq!(
                first.await.unwrap().unwrap().parse_payload().unwrap()["state"],
                1
            );

            for index in 0..100 {
                fetch_with_cache_using(
                    first_state.clone(),
                    "pitch".into(),
                    format!("key/{index}"),
                    false,
                    |_, _, _| async { Ok(serde_json::json!({"ok": true})) },
                )
                .await
                .unwrap();
                assert_eq!(registry_len(&first_state), 0);
            }
            assert_eq!(registry_len(&second_state), 0);
        });
    }

    #[test]
    fn force_bypasses_ttl_after_floor_obeys_anti_spam_floor_and_falls_back_stale() {
        run(async {
            let state = test_state();
            let path = "standings/?sport=football&slug=english-premier-league";
            let initial_at = now_ms() - 10_000;
            state
                .cache
                .put(
                    "sportscore",
                    path,
                    &serde_json::json!({"version": 1}),
                    initial_at,
                )
                .unwrap();

            // Non-force request serves cached value while within 2-minute TTL.
            let cached = fetch_with_cache_using(
                state.clone(),
                "sportscore".into(),
                path.into(),
                false,
                |_, _, _| async { panic!("non-force must respect TTL") },
            )
            .await
            .unwrap();
            assert_eq!(cached.parse_payload().unwrap()["version"], 1);
            assert!(!cached.stale);

            // Force request with cached age >= 5s bypasses TTL and fetches upstream.
            let forced = fetch_with_cache_using(
                state.clone(),
                "sportscore".into(),
                path.into(),
                true,
                |_, _, _| async { Ok(serde_json::json!({"version": 2})) },
            )
            .await
            .unwrap();
            assert_eq!(forced.parse_payload().unwrap()["version"], 2);
            assert!(!forced.stale);

            // Immediate second force request obeys the 5-second anti-spam floor.
            let throttled = fetch_with_cache_using(
                state.clone(),
                "sportscore".into(),
                path.into(),
                true,
                |_, _, _| async { panic!("force within 5s anti-spam floor must serve cache") },
            )
            .await
            .unwrap();
            assert_eq!(throttled.parse_payload().unwrap()["version"], 2);
            assert!(!throttled.stale);

            // When age >= 5s and upstream errors, force falls back to stale cache with failure.
            let older_at = now_ms() - 12_000;
            state
                .cache
                .put(
                    "sportscore",
                    path,
                    &serde_json::json!({"version": 2}),
                    older_at,
                )
                .unwrap();
            let fallback = fetch_with_cache_using(
                state.clone(),
                "sportscore".into(),
                path.into(),
                true,
                |_, _, _| async { Err(BridgeError::Timeout) },
            )
            .await
            .unwrap();
            assert_eq!(fallback.parse_payload().unwrap()["version"], 2);
            assert!(fallback.stale);
            assert_eq!(fallback.failure.unwrap().code, "Timeout");
        });
    }

    #[test]
    fn force_request_uses_separate_flight_from_non_force() {
        run(async {
            let state = test_state();
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel();
            let normal = tokio::spawn(fetch_with_cache_using(
                state.clone(),
                "pitch".into(),
                "leagues".into(),
                false,
                move |_, _, _| async move {
                    started_tx.send(()).unwrap();
                    release_rx.await.unwrap();
                    Ok(serde_json::json!({"origin": "normal"}))
                },
            ));
            started_rx.await.unwrap();

            let forced = tokio::time::timeout(
                Duration::from_secs(2),
                fetch_with_cache_using(
                    state.clone(),
                    "pitch".into(),
                    "leagues".into(),
                    true,
                    |_, _, _| async { Ok(serde_json::json!({"origin": "forced"})) },
                ),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(forced.parse_payload().unwrap()["origin"], "forced");
            assert!(!normal.is_finished());

            release_tx.send(()).unwrap();
            assert_eq!(
                normal.await.unwrap().unwrap().parse_payload().unwrap()["origin"],
                "normal"
            );
            assert_eq!(registry_len(&state), 0);
        });
    }
    #[test]
    fn openf1_waiters_do_not_occupy_football_or_jolpica_slots() {
        run(async {
            tokio::time::pause();
            let c = Arc::new(Concurrency::new());
            {
                let mut budget = c.openf1.lock().await;
                budget.timestamps = vec![Instant::now(); 30];
                budget.last = Some(Instant::now());
            }
            let mut tasks = Vec::new();
            for _ in 0..4 {
                let c = c.clone();
                tasks.push(tokio::spawn(async move {
                    let _p = c.acquire_request("openf1").await;
                }));
            }
            tokio::task::yield_now().await;
            assert_eq!(c.snapshot().await.openf1_waiting, 4);
            let football =
                tokio::time::timeout(Duration::from_millis(1), c.acquire_request("pitch"))
                    .await
                    .unwrap()
                    .unwrap();
            let jolpica =
                tokio::time::timeout(Duration::from_millis(1), c.acquire_request("jolpica"))
                    .await
                    .unwrap()
                    .unwrap();
            assert_eq!(c.inflight(), 2);
            drop(football);
            drop(jolpica);
            for task in tasks {
                task.abort();
                let _ = task.await;
            }
            assert_eq!(c.inflight(), 0);
            assert_eq!(c.snapshot().await.openf1_waiting, 0);
        });
    }
    #[test]
    fn cancelled_preflight_and_closed_semaphore_spend_no_openf1_budget() {
        run(async {
            tokio::time::pause();
            let c = Arc::new(Concurrency::new());
            let mut held = Vec::new();
            for _ in 0..4 {
                held.push(c.acquire_request("pitch").await.unwrap());
            }
            let other = c.clone();
            let waiting = tokio::spawn(async move {
                let _p = other.acquire_request("openf1").await;
            });
            tokio::task::yield_now().await;
            assert_eq!(c.snapshot().await.openf1_recent, 0);
            waiting.abort();
            let _ = waiting.await;
            drop(held);
            c.sem.close();
            assert!(c.acquire_request("openf1").await.is_err());
            assert_eq!(c.snapshot().await.openf1_recent, 0);
            assert_eq!(c.inflight(), 0);
        });
    }
    #[test]
    fn actual_grants_remain_spaced_after_semaphore_congestion() {
        run(async {
            tokio::time::pause();
            let c = Arc::new(Concurrency::new());
            let mut held = Vec::new();
            for _ in 0..4 {
                held.push(c.acquire_request("pitch").await.unwrap());
            }
            let a = c.clone();
            let b = c.clone();
            let first = tokio::spawn(async move {
                let _p = a.acquire_request("openf1").await.unwrap();
            });
            let second = tokio::spawn(async move {
                let _p = b.acquire_request("openf1").await.unwrap();
            });
            tokio::task::yield_now().await;
            tokio::time::advance(Duration::from_secs(2)).await;
            assert_eq!(c.snapshot().await.openf1_recent, 0);
            drop(held);
            tokio::task::yield_now().await;
            tokio::task::yield_now().await;
            assert_eq!(c.snapshot().await.openf1_recent, 1);
            tokio::time::advance(OPENF1_MIN_INTERVAL).await;
            first.await.unwrap();
            second.await.unwrap();
            let budget = c.openf1.lock().await;
            assert_eq!(budget.timestamps.len(), 2);
            assert!(
                budget.timestamps[1].duration_since(budget.timestamps[0]) >= OPENF1_MIN_INTERVAL
            );
        });
    }
    #[test]
    fn inflight_counter_is_released_on_error_and_task_cancellation() {
        run(async {
            let c = Arc::new(Concurrency::new());
            let result: Result<(), BridgeError> = async {
                let _p = c.acquire_request("pitch").await?;
                Err(BridgeError::MissingKey)
            }
            .await;
            assert!(result.is_err());
            assert_eq!(c.inflight(), 0);
            let (tx, rx) = tokio::sync::oneshot::channel();
            let other = c.clone();
            let task = tokio::spawn(async move {
                let _p = other.acquire_request("jolpica").await.unwrap();
                let _ = tx.send(());
                std::future::pending::<()>().await;
            });
            rx.await.unwrap();
            assert_eq!(c.inflight(), 1);
            task.abort();
            let _ = task.await;
            assert_eq!(c.inflight(), 0);
        });
    }
    #[test]
    fn retry_policy_and_nested_live_ttl_are_explicit() {
        for error in [
            BridgeError::Timeout,
            BridgeError::RateLimited,
            BridgeError::Upstream,
        ] {
            assert!(error.failure().retryable);
        }
        for error in [
            BridgeError::MissingKey,
            BridgeError::KeyUnreadable,
            BridgeError::Unauthorized,
            BridgeError::InvalidPath,
            BridgeError::BadPayload,
            BridgeError::NotFound,
            BridgeError::TooLarge,
        ] {
            assert!(!error.failure().retryable);
        }
        assert_eq!(BridgeError::MissingKey.failure().code, "MissingKey");
        assert_eq!(
            ttl_ms(
                "pitch",
                "matches/test",
                &serde_json::json!({"data":{"status":"live"}})
            ),
            60_000
        );
        assert_eq!(
            ttl_ms(
                "pitch",
                "matches/test/players",
                &serde_json::json!({"data":[]})
            ),
            60_000
        );
    }

    #[test]
    fn unpublished_jolpica_results_expire_quickly_and_published_ones_do_not() {
        let empty = serde_json::json!({"MRData":{"RaceTable":{"Races":[]}}});
        let published = serde_json::json!({"MRData":{"RaceTable":{"Races":[{"Results":[]}]}}});
        assert_eq!(ttl_ms("jolpica", "2026/21/results.json", &empty), 120_000);
        assert_eq!(ttl_ms("jolpica", "2026/21/sprint.json", &empty), 120_000);
        assert_eq!(
            ttl_ms("jolpica", "2026/21/results.json", &published),
            15 * 60_000
        );
        // Другие источники и другие формы ответа правило не затрагивает.
        assert_eq!(ttl_ms("pitch", "matches/x/events", &empty), 60_000);
        assert_eq!(ttl_ms("pitch", "matches/x/shots", &empty), 60_000);
        assert_eq!(ttl_ms("pitch", "matches/x/momentum", &empty), 60_000);
    }
}

#[cfg(test)]
mod acceptance_tests {
    use super::*;

    #[test]
    fn source_urls_allow_encoded_seasons_but_reject_traversal() {
        assert!(build_url(
            "pitch",
            "leagues/l_0ErfuF/matches?season=2026%2F2027&status=all"
        )
        .is_ok());
        for path in [
            "https://example.com/",
            "../secrets",
            "%2e%2e/secrets",
            "/leagues",
            "leagues/%2fsecret",
        ] {
            assert!(build_url("pitch", path).is_err());
        }
        assert!(build_url("unknown", "leagues").is_err());
    }

    #[test]
    fn livescore_accepts_only_its_date_live_and_detail_paths() {
        for path in [
            "date/soccer/20261108/-12?MD=1",
            "date/soccer/20261108/0?MD=1",
            "date/soccer/20261108/14?MD=1",
            "live/soccer/-12?MD=1",
            "live/soccer/0?MD=1",
            "live/soccer/14?MD=1",
            "scoreboard/soccer/1873661",
            "incidents/soccer/1873661",
            "statistics/soccer/1873661",
            "lineups/soccer/1873661",
            "stage/soccer/england/premier-league/0?MD=1",
            "stage/soccer/spain/laliga/0?MD=1",
            "stage/soccer/italy/serie-a/0?MD=1",
            "stage/soccer/germany/bundesliga/0?MD=1",
            "stage/soccer/france/ligue-1/0?MD=1",
            "stage/soccer/champions-league/league-stage/0?MD=1",
            "stage/soccer/europa-league/league-stage/0?MD=1",
            "stage/soccer/conference-league/league-stage/0?MD=1",
        ] {
            assert!(build_url("livescore", path).is_ok(), "{path}");
        }
        assert_eq!(
            build_url("livescore", "date/soccer/20261108/9?MD=1")
                .unwrap()
                .as_str(),
            "https://prod-public-api.livescore.com/v1/api/app/date/soccer/20261108/9?MD=1"
        );
        let too_long = format!("stage/soccer/{}/premier-league/0?MD=1", "a".repeat(65));
        for path in [
            "date/soccer/20261108/15?MD=1",
            "date/soccer/20261108/-13?MD=1",
            "date/soccer/20261108/9",
            "date/soccer/20261108/9?MD=2",
            "date/soccer/20261108/9?MD=1&x=1",
            "date/soccer/20261308/9?MD=1",
            "date/soccer/2026118/9?MD=1",
            "date/soccer/20261108/+9?MD=1",
            "date/soccer/20261108/9.0?MD=1",
            "date/soccer/20261108/9/extra?MD=1",
            "live/soccer/9?MD=1&x=1",
            "live/soccer/15?MD=1",
            "live/soccer/9",
            "live/soccer/+9?MD=1",
            "live/soccer/9.0?MD=1",
            "live/soccer/9/extra?MD=1",
            "live/rugby/9?MD=1",
            "incidents/soccer/abc",
            "incidents/soccer/1873661?foo=1",
            "incidents/rugby/1873661",
            "statistics/soccer/",
            "stage/soccer/England/premier-league/0?MD=1",
            "stage/soccer/england/Premier-League/0?MD=1",
            "stage/soccer//premier-league/0?MD=1",
            "stage/soccer/england//0?MD=1",
            "stage/soccer/../premier-league/0?MD=1",
            "stage/soccer/england/premier-league/1?MD=1",
            "stage/soccer/england/premier-league/0",
            "stage/soccer/england/premier-league/0?MD=2",
            "stage/soccer/england/premier-league/0?MD=1&x=1",
            "stage/soccer/england/premier-league/extra/0?MD=1",
            "stage/rugby/england/premier-league/0?MD=1",
            "stage/soccer/eng_land/premier-league/0?MD=1",
            too_long.as_str(),
        ] {
            assert!(build_url("livescore", path).is_err(), "{path}");
        }
    }

    #[test]
    fn livescore_and_espn_live_cache_ttls_support_realtime_updates() {
        let empty = serde_json::json!({});
        assert_eq!(
            ttl_ms("livescore", "date/soccer/20261108/9?MD=1", &empty),
            600_000
        );
        assert_eq!(ttl_ms("livescore", "live/soccer/9?MD=1", &empty), 15_000);
        assert_eq!(
            ttl_ms("livescore", "incidents/soccer/1873661", &empty),
            15_000
        );
        assert_eq!(
            ttl_ms("livescore", "statistics/soccer/1873661", &empty),
            15_000
        );
        assert_eq!(
            ttl_ms("livescore", "lineups/soccer/1873661", &empty),
            60_000
        );
        let stage_path = "stage/soccer/england/premier-league/0?MD=1";
        let live_num = serde_json::json!({
            "Stages": [{ "LeagueTable": { "L": [{ "Tables": [{ "team": [{ "Ipr": 0 }, { "Ipr": 1 }] }] }] } }]
        });
        let live_bool = serde_json::json!({
            "Stages": [{ "LeagueTable": { "L": [{ "Tables": [{ "team": [{ "Ipr": true }] }] }] } }]
        });
        let idle = serde_json::json!({
            "Stages": [{ "LeagueTable": { "L": [{ "Tables": [{ "team": [{ "Ipr": 0 }, { "Ipr": false }] }] }] } }]
        });
        assert_eq!(ttl_ms("livescore", stage_path, &live_num), 25_000);
        assert_eq!(ttl_ms("livescore", stage_path, &live_bool), 25_000);
        assert_eq!(ttl_ms("livescore", stage_path, &idle), 120_000);
        assert_eq!(ttl_ms("livescore", stage_path, &empty), 120_000);
        assert_eq!(
            ttl_ms(
                "sportscore",
                "standings/?sport=football&slug=english-premier-league",
                &empty
            ),
            120_000
        );
        assert_eq!(
            ttl_ms(
                "sportscore",
                "standings/?sport=football&slug=united-states-major-league-soccer",
                &empty
            ),
            120_000
        );
        assert_eq!(
            ttl_ms("jolpica", "2026/driverStandings.json", &empty),
            15 * 60_000
        );
        assert_eq!(
            ttl_ms("espn", "eng.1/scoreboard?dates=20261108", &empty),
            20_000
        );
        assert_eq!(
            ttl_ms("espn", "eng.1/summary?event=401879233", &empty),
            15_000
        );
    }

    #[test]
    fn timestamps_are_iso_dates() {
        assert_eq!(iso_utc_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_utc_ms(1_700_000_000_123), "2023-11-14T22:13:20.123Z");
        assert_eq!(iso_utc_ms(-1), "1969-12-31T23:59:59.999Z");
    }

    #[test]
    fn user_agent_uses_crate_package_version() {
        assert_eq!(
            USER_AGENT,
            format!(
                "SportsDesk/{} (+personal desktop app)",
                env!("CARGO_PKG_VERSION")
            )
        );
    }

    #[test]
    #[ignore = "Uses the configured personal providers and Windows DPAPI"]
    fn windows_real_provider_acceptance() {
        assert!(secrets::read_secret(SecretName::PitchApi)
            .map(|s| !s.is_empty())
            .unwrap_or(false));
        assert!(secrets::read_secret(SecretName::KinoClient)
            .map(|s| serde_json::from_str::<Value>(&s).is_ok())
            .unwrap_or(false));
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("acceptance-cache");
        std::fs::create_dir_all(&dir).unwrap();
        let state = Arc::new(AppStateInner {
            client: http_client().expect("test http client"),
            cache: Cache::open(&dir).unwrap(),
            concurrency: Concurrency::new(),
        });
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let football = fetch_with_cache(state.clone(), "pitch".into(), "leagues".into())
                .await
                .expect("native PitchAPI request");
            let football_payload = football.parse_payload().unwrap();
            assert!(football_payload["data"]["leagues"]
                .as_array()
                .map(|a| a.iter().any(|l| l["id"] == "l_0bfbkO"))
                .unwrap_or(false));
            let f1 = fetch_with_cache(
                state.clone(),
                "jolpica".into(),
                "current/driverStandings.json".into(),
            )
            .await
            .expect("native Jolpica request");
            let f1_payload = f1.parse_payload().unwrap();
            assert!(f1_payload["MRData"]["StandingsTable"]["StandingsLists"]
                .as_array()
                .map(|a| !a.is_empty())
                .unwrap_or(false));
            assert!(football.fetched_at.ends_with('Z'));
        });
    }
}
