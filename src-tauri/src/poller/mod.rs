//! Background sports poller: a single Rust-side loop that keeps fresh data in
//! the shared SQLite cache and raises native notifications for favourite-team
//! match events even when no window is visible.
//!
//! Design points (matching the personal-app threat model):
//! - One shared tick; every poll goes through `fetch_with_cache`, so cache,
//!   TTLs, upstream validation and stale fallback all apply automatically.
//! - Notification de-duplication persists in the SQLite cache DB (own table),
//!   so restarts cannot replay "match started/score changed" for old events.
//! - Exponential backoff with a cap on consecutive failures: pause grows from
//!   the base interval to 15 minutes; one success resets it.
//! - Favourite team names and the enabled flag are pushed from the UI (which
//!   owns localStorage); the poller never reads localStorage itself.
//! - The detail-watch loop is always silent on its first observation of a
//!   match (baseline), never notifies for finished/archived matches, and
//!   persists a per-goal dedup key in the cache DB so reopening a match or
//!   restarting the app cannot replay goals.

mod config;
mod events;
mod matching;
mod watch;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tokio::time::sleep;

use crate::bridge::{fetch_with_cache, AppStateInner};
use crate::cache::now_ms;

#[allow(unused_imports)]
pub use config::FavoriteTeam;
pub use config::{FlatMatch, LiveFeed, PollConfig};
pub use watch::Watch;

pub(crate) use config::{parse_time_ms, retry_delay};
pub(crate) use matching::{
    canonical_status, favorite_ids, match_label, pitch_match, score_label, score_text,
};

use config::{BASE_TICK, LIVE_BASE_TICK, MAX_TICK, WATCH_TICK};
use events::{
    hidden_by_spoiler, parse_score_key, pending_allowed, score_key, DedupStore, NotificationQueue,
    NotificationTarget, PendingNotification, ScoreTracker,
};
use matching::{
    fresh_reply_timestamp, match_in_live_window, overlay_livescore_rows,
    parse_livescore_live_snapshot, resolve_feed_fetched_at, score_increased,
    selected_fixture_start, DailyBatch,
};

#[derive(Debug, Clone)]
struct LiveSnapshot {
    live: bool,
    finished: bool,
    home_score: String,
    away_score: String,
    status: Option<String>,
    status_text: Option<String>,
}

pub struct Poller {
    state: Arc<AppStateInner>,
    config: std::sync::Mutex<PollConfig>,
    snapshots: std::sync::Mutex<HashMap<String, LiveSnapshot>>,
    feed: std::sync::Mutex<LiveFeed>,
    revision: AtomicU64,
    config_initialized: AtomicBool,
    blocked: std::sync::Mutex<HashMap<String, (u64, Instant)>>,
    notifications: std::sync::Mutex<NotificationQueue>,
    score_tracker: std::sync::Mutex<ScoreTracker>,
    /// Detail-watch subscription: the match currently open in the UI.
    watch: std::sync::Mutex<Option<Watch>>,
    /// Monotonic watch generation counter: never resets across unwatch/re-watch.
    watch_gen: AtomicU64,
    /// Wall-clock timestamp of the last observed poller tick for sleep/wake gap detection.
    last_tick_ms: std::sync::Mutex<Option<i64>>,
    /// Shared wake signal that triggers `catchup` immediately after a sleep/wake gap.
    catchup_wake: Arc<tokio::sync::Notify>,
    /// Event-driven revision channel replacing 2s polling loops.
    revision_tx: tokio::sync::watch::Sender<u64>,
    /// Event-driven readiness channel replacing 2s startup wait loops.
    config_ready_tx: tokio::sync::watch::Sender<bool>,
    /// Event-driven detail-watch state channel replacing 1s idle sleep loops.
    watch_tx: tokio::sync::watch::Sender<Option<(String, u64)>>,
}

impl Poller {
    pub fn new(state: Arc<AppStateInner>) -> Self {
        let notifications = NotificationQueue::load(&state.cache);
        let (revision_tx, _) = tokio::sync::watch::channel(0u64);
        let (config_ready_tx, _) = tokio::sync::watch::channel(false);
        let (watch_tx, _) = tokio::sync::watch::channel(None);
        Self {
            state,
            config: std::sync::Mutex::new(PollConfig::default()),
            snapshots: std::sync::Mutex::new(HashMap::new()),
            feed: Default::default(),
            revision: AtomicU64::new(0),
            config_initialized: AtomicBool::new(false),
            blocked: Default::default(),
            notifications: std::sync::Mutex::new(notifications),
            score_tracker: Default::default(),
            watch: std::sync::Mutex::new(None),
            watch_gen: AtomicU64::new(0),
            last_tick_ms: std::sync::Mutex::new(None),
            catchup_wake: Arc::new(tokio::sync::Notify::new()),
            revision_tx,
            config_ready_tx,
            watch_tx,
        }
    }

    pub fn subscribe_revision(&self) -> tokio::sync::watch::Receiver<u64> {
        self.revision_tx.subscribe()
    }

    pub async fn wait_config_ready(&self) {
        if self.config_ready() {
            return;
        }
        let mut rx = self.config_ready_tx.subscribe();
        let _ = rx.wait_for(|&ready| ready).await;
    }

    pub(super) fn subscribe_watch(&self) -> tokio::sync::watch::Receiver<Option<(String, u64)>> {
        self.watch_tx.subscribe()
    }

    pub(super) fn notify_watch_state(&self, value: Option<(String, u64)>) {
        self.watch_tx.send_replace(value);
    }

    pub(super) fn has_pending_notifications(&self) -> bool {
        self.notifications
            .lock()
            .is_ok_and(|queue| !queue.pending.is_empty())
    }

    pub fn catchup_wake(&self) -> Arc<tokio::sync::Notify> {
        Arc::clone(&self.catchup_wake)
    }

    /// Detects a wall-clock sleep/wake gap (`>= catchup::GAP_MS`) since `last_tick_ms`.
    /// Clears stale pre-sleep `snapshots` (forcing a silent re-baseline so live diffs
    /// never emit stale alerts or insert `football|end|{id}` ahead of `catchup`),
    /// updates `last_tick_ms`, marks the cached live feed stale, and wakes `catchup`.
    pub(crate) fn check_wake_gap(&self, now: i64) -> bool {
        let gap_detected = if let Ok(mut last) = self.last_tick_ms.lock() {
            match *last {
                Some(prev) if now.saturating_sub(prev) >= crate::catchup::GAP_MS => {
                    *last = Some(now);
                    true
                }
                _ => false,
            }
        } else {
            false
        };
        if gap_detected {
            if let Ok(mut snapshots) = self.snapshots.lock() {
                snapshots.clear();
            }
            if let Ok(mut feed) = self.feed.lock() {
                feed.stale = true;
            }
            self.catchup_wake.notify_one();
        }
        gap_detected
    }

    fn record_tick_time(&self, now: i64) {
        if let Ok(mut last) = self.last_tick_ms.lock() {
            *last = Some(now);
        }
    }

    pub fn set_config(&self, mut cfg: PollConfig) {
        cfg.prepare();
        let enabled = cfg.enabled;
        let next_rev = self.revision.fetch_add(1, Ordering::Relaxed) + 1;
        let changed = if let Ok(mut guard) = self.config.lock() {
            // A selection in «Главное» does not invalidate the score baseline.
            let mut baseline = cfg.clone();
            baseline
                .football_reminders
                .clone_from(&guard.football_reminders);
            baseline.f1_reminder_ids.clone_from(&guard.f1_reminder_ids);
            let changed =
                serde_json::to_string(&*guard).ok() != serde_json::to_string(&baseline).ok();
            *guard = cfg;
            changed
        } else {
            false
        };
        if changed {
            if let Ok(mut snapshots) = self.snapshots.lock() {
                snapshots.clear();
            }
        }
        let mut rebound = None;
        if changed {
            if let Ok(mut guard) = self.watch.lock() {
                if let Some(w) = guard.as_mut() {
                    let previous = w.generation;
                    w.generation = self.watch_gen.fetch_add(1, Ordering::Relaxed) + 1;
                    w.baseline_ready = false;
                    rebound = Some((w.match_id.clone(), previous, w.generation));
                }
            }
        }
        if let Some((ref id, _, gen)) = rebound {
            self.notify_watch_state(Some((id.clone(), gen)));
        }
        if !enabled {
            if let Ok(mut snapshots) = self.snapshots.lock() {
                // Disable resets the baseline so re-enabling never replays
                // events that happened while polling was off.
                snapshots.clear();
            }
        }
        self.config_initialized.store(true, Ordering::Relaxed);
        self.revalidate_notifications(rebound.as_ref());
        let _ = self.config_ready_tx.send(true);
        let _ = self.revision_tx.send(next_rev);
    }

    pub fn config(&self) -> PollConfig {
        self.config.lock().map(|c| c.clone()).unwrap_or_default()
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::Relaxed)
    }

    /// True once the UI has pushed its real configuration (favourites).
    pub fn config_ready(&self) -> bool {
        self.config_initialized.load(Ordering::Relaxed)
    }

    pub fn live_feed(&self) -> LiveFeed {
        self.feed.lock().map(|v| v.clone()).unwrap_or_default()
    }

    pub fn settings_changed(&self) {
        let next_rev = self.revision.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut s) = self.snapshots.lock() {
            s.clear();
        }
        let mut rebound = None;
        if let Ok(mut w) = self.watch.lock() {
            if let Some(w) = w.as_mut() {
                w.baseline_ready = false;
                let previous = w.generation;
                w.generation = self.watch_gen.fetch_add(1, Ordering::Relaxed) + 1;
                rebound = Some((w.match_id.clone(), previous, w.generation));
            }
        }
        if let Some((ref id, _, gen)) = rebound {
            self.notify_watch_state(Some((id.clone(), gen)));
        }
        self.revalidate_notifications(rebound.as_ref());
        let _ = self.revision_tx.send(next_rev);
    }

    pub fn delivery_allowed(&self, kind: &str, ids: &[&str]) -> bool {
        let cfg = self.config();
        cfg.enabled && cfg.policy.allows(kind, ids, &cfg.timezone, now_ms())
    }

    fn queue_notification(&self, item: PendingNotification) {
        if let Ok(mut queue) = self.notifications.lock() {
            queue.enqueue(&self.state.cache, item);
        }
    }

    fn observe_score(
        &self,
        match_id: &str,
        home: i64,
        away: i64,
        fetched_at: i64,
    ) -> Option<(u64, bool)> {
        self.score_tracker
            .lock()
            .ok()?
            .observe(&self.state.cache, match_id, home, away, fetched_at)
    }

    fn cancel_corrected_score_notifications(&self, match_id: &str, epoch: u64) {
        let Ok(mut queue) = self.notifications.lock() else {
            return;
        };
        let Ok(tracker) = self.score_tracker.lock() else {
            return;
        };
        let Some(current) = tracker.matches.get(match_id) else {
            return;
        };
        if current.epoch != epoch {
            return;
        }
        let old_len = queue.pending.len();
        queue.pending.retain(|key, _| {
            parse_score_key(key, match_id).is_none_or(|(home, away, score_epoch)| {
                score_epoch == epoch && home <= current.home && away <= current.away
            })
        });
        if old_len != queue.pending.len() {
            queue.persist(&self.state.cache);
        }
    }

    /// Settings and API-key revisions invalidate in-flight watch responses,
    /// but do not by themselves invalidate a previously detected event.
    fn revalidate_notifications(&self, rebound: Option<&(String, u64, u64)>) {
        if !self.config_initialized.load(Ordering::Relaxed) {
            return;
        }
        let Ok(mut queue) = self.notifications.lock() else {
            return;
        };
        let cfg = self.config();
        let watch = self.watch.lock().ok().and_then(|w| w.clone());
        let mut changed = false;
        if let (Some((match_id, previous, next)), Some(w)) = (rebound, watch.as_ref()) {
            if w.match_id == *match_id && w.generation == *next {
                for item in queue.pending.values_mut() {
                    if let NotificationTarget::Watch {
                        match_id: id,
                        generation,
                    } = &mut item.target
                    {
                        if id == match_id && *generation == *previous {
                            *generation = *next;
                            changed = true;
                        }
                    }
                }
            }
        }
        let old_len = queue.pending.len();
        queue
            .pending
            .retain(|_, item| pending_allowed(item, &cfg, watch.as_ref(), now_ms()));
        if changed || old_len != queue.pending.len() {
            queue.persist(&self.state.cache);
        }
    }

    fn notification_allowed_now(&self, item: &PendingNotification) -> bool {
        let cfg = self.config();
        if hidden_by_spoiler(item, &cfg) {
            return false;
        }
        let watch = self.watch.lock().ok().and_then(|w| w.clone());
        pending_allowed(item, &cfg, watch.as_ref(), now_ms())
    }

    fn retry_notifications_with(
        &self,
        due_fixtures: Option<&HashMap<&str, i64>>,
        mut send: impl FnMut(&PendingNotification) -> bool,
    ) -> Vec<PendingNotification> {
        if !self.config_initialized.load(Ordering::Relaxed) {
            return Vec::new();
        }
        {
            let Ok(mut queue) = self.notifications.lock() else {
                return Vec::new();
            };
            let now = now_ms();
            let pending = queue.pending.len();
            queue.pending.retain(|_, item| {
                !matches!(item.target, NotificationTarget::Fixture { start, .. } if start <= now)
            });
            if pending != queue.pending.len() {
                queue.persist(&self.state.cache);
            }
        }
        let mut delivered = Vec::new();
        loop {
            let next = {
                let Ok(mut queue) = self.notifications.lock() else {
                    break;
                };
                queue.take_next_for_delivery(
                    &self.state.cache,
                    |item| match &item.target {
                        NotificationTarget::Fixture { match_id, start } => {
                            due_fixtures.and_then(|due| due.get(match_id.as_str())) == Some(start)
                        }
                        _ => true,
                    },
                    |item| self.notification_allowed_now(item),
                )
            };
            let Some(item) = next else {
                break;
            };
            // `self.notifications` is released before invoking synchronous OS delivery.
            let still_allowed = self.notification_allowed_now(&item);
            let sent_ok = still_allowed && send(&item);
            let completed = {
                let Ok(mut queue) = self.notifications.lock() else {
                    break;
                };
                queue.finish_delivery(&self.state.cache, &item, sent_ok, !still_allowed)
            };
            if completed {
                delivered.push(item);
            } else if still_allowed {
                // Failed OS delivery stays at the head so later alerts keep enqueue order.
                break;
            }
        }
        delivered
    }

    /// Score alerts retry independently of the source. A queued fixture reminder
    /// requires a fresh schedule confirming it is still due at the same time.
    fn retry_notifications(&self, app: &AppHandle, due_fixtures: Option<&HashMap<&str, i64>>) {
        let delivered = self.retry_notifications_with(due_fixtures, |item| {
            app.notification()
                .builder()
                .title(&item.title)
                .body(&item.body)
                .show()
                .is_ok()
        });
        for item in delivered {
            if matches!(item.target, NotificationTarget::Favorite) {
                let _ = app.emit(
                    "sportsdesk://match-event",
                    serde_json::json!({"title":item.title,"body":item.body}),
                );
            }
        }
    }

    async fn tick(self: &Arc<Self>, app: &AppHandle) -> Result<(), crate::bridge::ApiFailure> {
        if self.has_pending_notifications() {
            let poller = Arc::clone(self);
            let app = app.clone();
            let _ = tokio::task::spawn_blocking(move || {
                poller.retry_notifications(&app, None);
            })
            .await;
        }
        let revision = self.revision();
        let cfg = self.config();
        // A full league schedule supplies the next event even when no club
        // plays in the next three days. Only fresh day snapshots drive alerts.
        let mut future = HashMap::new();
        let leagues: Vec<String> = cfg
            .favorite_teams
            .iter()
            .filter_map(|t| t.league_id.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        for league in leagues {
            if let Some(reply) = self
                .fetch_watched(format!("leagues/{league}/matches?status=all"))
                .await
            {
                let Some(payload) = reply.parse_payload() else {
                    continue;
                };
                let data = payload.get("data").unwrap_or(&payload);
                let league_name = data
                    .get("league")
                    .and_then(|l| l.get("name"))
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if let Some(list) = data.get("matches").and_then(Value::as_array) {
                    for value in list {
                        if let Some(mut m) = pitch_match(value) {
                            if m.competition.is_none() {
                                m.competition = league_name.clone();
                            }
                            if m.time
                                .as_deref()
                                .and_then(parse_time_ms)
                                .is_some_and(|t| t > now_ms())
                                && !favorite_ids(&m, &cfg).is_empty()
                            {
                                future.insert(m.id.clone(), m);
                            }
                        }
                    }
                }
            }
        }
        let today = chrono::Utc::now().date_naive();
        let mut batch = DailyBatch::default();
        for offset in [-1, 0, 1] {
            let date = today + chrono::Duration::days(offset);
            let path = format!("date/{date}?status=all");
            let result = fetch_with_cache(self.state.clone(), "pitch".into(), path)
                .await
                .map_err(|e| e.failure());
            batch.add(result);
        }
        let mut matches: Vec<_> = batch
            .matches
            .values()
            .filter(|m| !batch.ambiguous.contains(&m.id) && !favorite_ids(m, &cfg).is_empty())
            .cloned()
            .collect();
        // PitchAPI only reports not_started/finished; when a favourite match is in its
        // live window, overlay real-time score, minute and inprogress state from a fresh
        // LiveScore snapshot with strict per-match kickoff, competition and 1-to-1 checks.
        let now = now_ms();
        if matches.iter().any(|m| match_in_live_window(m, now)) {
            if let Ok(live_reply) = fetch_with_cache(
                self.state.clone(),
                "livescore".into(),
                "live/soccer/0?MD=1".into(),
            )
            .await
            {
                if let (Some(fetched_ms), Some(live_payload)) = (
                    fresh_reply_timestamp(&live_reply),
                    live_reply.parse_payload(),
                ) {
                    let live_rows = parse_livescore_live_snapshot(&live_payload);
                    if !live_rows.is_empty()
                        && overlay_livescore_rows(
                            &mut matches,
                            &live_rows,
                            &mut batch.fetched_at,
                            fetched_ms,
                            now,
                        ) > 0
                    {
                        batch.latest_fetched_at = Some(
                            batch
                                .latest_fetched_at
                                .map_or(fetched_ms, |prev| prev.max(fetched_ms)),
                        );
                        for updated in &matches {
                            batch.matches.insert(updated.id.clone(), updated.clone());
                        }
                    }
                }
            }
        }
        matches.sort_by_key(|m| m.time.clone().unwrap_or_default());
        if self.revision() != revision {
            return Ok(());
        }

        // Group all SQLite / dedup / event-center / tray updates of this tick into one blocking task.
        let poller = Arc::clone(self);
        let app = app.clone();
        tokio::task::spawn_blocking(move || {
            if poller.revision() != revision {
                return Ok(());
            }
            poller.check_wake_gap(now_ms());
            poller.ingest(&app, &matches, &batch.fetched_at, batch.failure.is_none());
            if batch.fresh_days > 0 {
                poller.record_tick_time(now_ms());
            }
            poller.remind_selected_fixtures(&app, &batch);
            // Retain the last displayed rows when any day is unavailable, but
            // never use those saved rows to detect new match events.
            let prev_feed = poller.live_feed();
            if batch.failure.is_some() {
                for m in prev_feed.matches {
                    if !favorite_ids(&m, &cfg).is_empty() {
                        future.entry(m.id.clone()).or_insert(m);
                    }
                }
            }
            for m in batch.matches.into_values() {
                if !favorite_ids(&m, &cfg).is_empty() {
                    future.insert(m.id.clone(), m);
                }
            }
            let mut all: Vec<_> = future.into_values().collect();
            poller.preserve_live_in_feed(&mut all);
            all.sort_by_key(|m| m.time.clone().unwrap_or_default());
            let feed = LiveFeed {
                matches: all,
                fetched_at: resolve_feed_fetched_at(
                    batch.fresh_days,
                    batch.latest_fetched_at,
                    prev_feed.fetched_at.as_deref(),
                ),
                stale: batch.failure.is_some(),
                failure: batch.failure.clone(),
            };
            if let Ok(mut guard) = poller.feed.lock() {
                *guard = feed.clone();
            }
            let _ = app.emit("sportsdesk://live-feed", &feed);
            crate::tray::update_football(&app, &feed.matches, &cfg.timezone);
            if batch.fresh_days == 0 {
                Err(batch
                    .failure
                    .unwrap_or_else(|| crate::bridge::BridgeError::Upstream.failure()))
            } else {
                Ok(())
            }
        })
        .await
        .map_err(|_| crate::bridge::BridgeError::Upstream.failure())?
    }

    fn remind_selected_fixtures(&self, app: &AppHandle, batch: &DailyBatch) {
        let cfg = self.config();
        let now = now_ms();
        let mut due = HashMap::new();
        for (id, league_id) in &cfg.football_reminders {
            let Some(m) = batch.matches.get(id) else {
                continue;
            };
            if batch.ambiguous.contains(id) || !batch.fetched_at.contains_key(id) {
                continue;
            }
            let Some(start) = selected_fixture_start(m, now, cfg.policy.lead_ms()) else {
                continue;
            };
            due.insert(id.as_str(), start);
            let key = format!("reminder|{id}|{start}");
            let title = "Скоро матч".to_string();
            let body = format!(
                "{} · через {} мин.",
                match_label(m),
                (start - now + 59_999) / 60_000
            );
            crate::event_center::record(
                app,
                &self.state.cache,
                &crate::event_center::Event {
                    id: format!("football|{key}"),
                    sport: "football".into(),
                    kind: "reminder".into(),
                    title: title.clone(),
                    body: body.clone(),
                    occurred_at: now,
                    read: false,
                    match_id: Some(id.clone()),
                    league_id: Some(league_id.clone()),
                    season: None,
                    round: None,
                },
            );
            let ids = favorite_ids(m, &cfg);
            if self.delivery_allowed(
                "reminder",
                &ids.iter().map(String::as_str).collect::<Vec<_>>(),
            ) {
                self.queue_notification(PendingNotification {
                    kind: "reminder".into(),
                    key,
                    title,
                    body,
                    ids,
                    team_names: Vec::new(),
                    score_dedup: None,
                    score_batch: None,
                    target: NotificationTarget::Fixture {
                        match_id: id.clone(),
                        start,
                    },
                    created_at: now,
                    sequence: None,
                });
            }
        }
        self.retry_notifications(app, Some(&due));
    }

    /// Preserves the last known live/finished score and status in `LiveFeed` rows
    /// across a transient LiveScore drop while PitchAPI still reports `scheduled`/`not_started`.
    fn preserve_live_in_feed(&self, matches: &mut [FlatMatch]) {
        let Ok(snapshots) = self.snapshots.lock() else {
            return;
        };
        for m in matches {
            let (_, _, scheduled) = canonical_status(m);
            if !scheduled {
                continue;
            }
            let Some(prev) = snapshots.get(&m.id) else {
                continue;
            };
            if !prev.live && !prev.finished {
                continue;
            }
            m.status = prev.status.clone().or_else(|| {
                Some(if prev.finished {
                    "finished".into()
                } else {
                    "inprogress".into()
                })
            });
            m.status_text = prev.status_text.clone();
            if let (Ok(home), Ok(away)) = (
                prev.home_score.parse::<i64>(),
                prev.away_score.parse::<i64>(),
            ) {
                m.home_score = Some(Value::from(home));
                m.away_score = Some(Value::from(away));
            }
        }
    }

    fn diff_snapshots(
        &self,
        matches: &[FlatMatch],
        fetched_at: &HashMap<String, i64>,
        prune_missing: bool,
        now: i64,
    ) -> Vec<(String, String, String, String, Vec<String>)> {
        let cfg = self.config();
        let mut events: Vec<(String, String, String, String, Vec<String>)> = Vec::new();
        if let Ok(mut snapshots) = self.snapshots.lock() {
            // Keep a missing row briefly: provider day-boundary gaps must not reset a live baseline.
            for m in matches {
                let key = m.id.clone();
                let (live, finished, scheduled) = canonical_status(m);
                let home = score_text(&m.home_score);
                let away = score_text(&m.away_score);
                let ids = favorite_ids(m, &cfg);
                // Unknown status and partial scores must not replace a valid
                // baseline and later manufacture start/score transitions.
                if !live && !finished && !scheduled {
                    continue;
                }
                // Keep the latest live/finished snapshot across a transient LiveScore
                // drop while PitchAPI still reports scheduled/not_started; final PitchAPI
                // scores always take precedence once published.
                let preserve_live_across_gap = scheduled
                    && snapshots
                        .get(&key)
                        .is_some_and(|prev| prev.live || prev.finished);
                if preserve_live_across_gap {
                    continue;
                }
                let score_epoch = match (home.parse::<i64>(), away.parse::<i64>()) {
                    (Ok(home), Ok(away)) => {
                        let Some(&at) = fetched_at.get(&key) else {
                            continue;
                        };
                        let Some((epoch, corrected)) = self.observe_score(&key, home, away, at)
                        else {
                            continue;
                        };
                        if corrected {
                            self.cancel_corrected_score_notifications(&key, epoch);
                        }
                        epoch
                    }
                    _ => 0,
                };
                if let Some(prev) = snapshots.get(&key) {
                    if live && !prev.live && !prev.finished {
                        events.push((
                            "start".into(),
                            format!("start|{key}"),
                            "Матч начался".into(),
                            match_label(m),
                            ids.clone(),
                        ));
                    }
                    if (live || finished)
                        && !prev.finished
                        && score_increased(&prev.home_score, &prev.away_score, &home, &away)
                    {
                        events.push((
                            "goal".into(),
                            score_key(
                                &key,
                                home.parse().unwrap_or(0),
                                away.parse().unwrap_or(0),
                                score_epoch,
                            ),
                            "Изменение счёта".into(),
                            score_label(m),
                            ids.clone(),
                        ));
                    }
                    if finished && !prev.finished {
                        events.push((
                            "end".into(),
                            format!("end|{key}"),
                            "Матч завершён".into(),
                            score_label(m),
                            ids.clone(),
                        ));
                    }
                }
                let (snapshot_home, snapshot_away) = if !home.is_empty() && !away.is_empty() {
                    (home, away)
                } else if let Some(prev) = snapshots.get(&key) {
                    (prev.home_score.clone(), prev.away_score.clone())
                } else {
                    (String::new(), String::new())
                };
                snapshots.insert(
                    key.clone(),
                    LiveSnapshot {
                        live,
                        finished,
                        home_score: snapshot_home,
                        away_score: snapshot_away,
                        status: m.status.clone(),
                        status_text: m.status_text.clone(),
                    },
                );
                if scheduled && !cfg.football_reminders.contains_key(&key) {
                    if let Some(start) = m.time.as_deref().and_then(parse_time_ms) {
                        let delta = start - now;
                        if delta > 0 && delta <= cfg.policy.lead_ms() {
                            events.push((
                                "reminder".into(),
                                format!("reminder|{key}|{start}"),
                                "Скоро матч".into(),
                                format!(
                                    "{} · через {} мин.",
                                    match_label(m),
                                    (delta + 59_999) / 60_000
                                ),
                                ids,
                            ));
                        }
                    }
                }
            }
            // Three UTC days of fixtures are sufficient for late-night live games.
            if prune_missing && snapshots.len() > 2000 {
                let keys: HashSet<_> = matches.iter().map(|m| m.id.clone()).collect();
                snapshots.retain(|k, _| keys.contains(k));
            }
        }
        events
    }

    fn ingest(
        &self,
        app: &AppHandle,
        matches: &[FlatMatch],
        fetched_at: &HashMap<String, i64>,
        prune_missing: bool,
    ) {
        let now = now_ms();
        let events = self.diff_snapshots(matches, fetched_at, prune_missing, now);
        let store = DedupStore {
            cache: &self.state.cache,
        };
        store.prune();
        for (kind, key, title, body, ids) in events {
            let current = self.config();
            let fresh_ids: Vec<_> = ids
                .iter()
                .filter(|id| {
                    current.favorite_teams.iter().any(|t| &t.id == *id)
                        || current.favorites.iter().any(|n| n == *id)
                })
                .map(String::as_str)
                .collect();
            if fresh_ids.is_empty() {
                continue;
            }
            let match_id = key.split('|').nth(1).unwrap_or_default().to_string();
            if kind != "reminder" && current.result_hidden(&match_id) {
                continue;
            }
            let league_id = current
                .favorite_teams
                .iter()
                .find(|team| fresh_ids.contains(&team.id.as_str()))
                .and_then(|team| team.league_id.clone());
            crate::event_center::record(
                app,
                &self.state.cache,
                &crate::event_center::Event {
                    id: format!("football|{key}"),
                    sport: "football".into(),
                    kind: kind.clone(),
                    title: title.clone(),
                    body: body.clone(),
                    occurred_at: now,
                    read: false,
                    match_id: Some(match_id),
                    league_id,
                    season: None,
                    round: None,
                },
            );
            if self.delivery_allowed(&kind, &fresh_ids) {
                self.queue_notification(PendingNotification {
                    kind,
                    key,
                    title,
                    body,
                    ids: fresh_ids.into_iter().map(str::to_owned).collect(),
                    team_names: Vec::new(),
                    score_dedup: None,
                    score_batch: None,
                    target: NotificationTarget::Favorite,
                    created_at: now,
                    sequence: None,
                });
            }
        }
        self.retry_notifications(app, None);
    }
}

/// Shared handle managed by Tauri.
pub struct PollerState(pub Arc<Poller>);

pub fn start(app: AppHandle, poller: Arc<Poller>) {
    // Detail-watch loop: sleeps cleanly on `watch_rx` with 0 idle wakeups when no match is watched.
    let watch_app = app.clone();
    let watch_poller = poller.clone();
    tauri::async_runtime::spawn(async move {
        sleep(Duration::from_secs(5)).await; // let the first match load settle
        let mut watch_rx = watch_poller.subscribe_watch();
        loop {
            if watch_rx.borrow_and_update().is_none() {
                if watch_rx.changed().await.is_err() {
                    break;
                }
                continue;
            }
            watch_poller.tick_watch(&watch_app).await;
            tokio::select! {
                _ = sleep(WATCH_TICK) => {}
                res = watch_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                }
            }
        }
    });

    tauri::async_runtime::spawn(async move {
        sleep(Duration::from_secs(8)).await;
        let mut pause = BASE_TICK;
        let mut revision_rx = poller.subscribe_revision();
        loop {
            poller.check_wake_gap(now_ms());
            let revision = *revision_rx.borrow_and_update();
            match poller.tick(&app).await {
                Ok(()) => {
                    let now = now_ms();
                    let active_live = poller
                        .live_feed()
                        .matches
                        .iter()
                        .any(|m| match_in_live_window(m, now));
                    let target = if active_live {
                        LIVE_BASE_TICK
                    } else {
                        BASE_TICK
                    };
                    pause = retry_delay(pause, target, MAX_TICK, None);
                }
                Err(error) => {
                    pause = retry_delay(pause, BASE_TICK, MAX_TICK, Some(&error));
                    if let Ok(mut feed) = poller.feed.lock() {
                        feed.stale = true;
                        feed.failure = Some(error.clone());
                    }
                    let _ = app.emit(
                        "sportsdesk://poller",
                        serde_json::json!({"backoff":pause.as_secs(),"failure":error}),
                    );
                }
            }
            if *revision_rx.borrow_and_update() == revision {
                tokio::select! {
                    _ = sleep(pause) => {}
                    _ = revision_rx.wait_for(|&rev| rev != revision) => {}
                }
            }
        }
    });
}
