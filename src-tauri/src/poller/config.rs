use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;

pub(super) const BASE_TICK: Duration = Duration::from_secs(60);
/// Faster background cadence while at least one tracked favourite match is live or starting soon.
pub(super) const LIVE_BASE_TICK: Duration = Duration::from_secs(20);
pub(super) const MAX_TICK: Duration = Duration::from_secs(15 * 60);
pub(super) const DEDUP_TTL_MS: i64 = 48 * 60 * 60 * 1000;
/// Live match-detail refresh cadence.
pub(super) const WATCH_TICK: Duration = Duration::from_secs(20);

/// Every failure gets another bounded attempt, including errors classified as
/// non-retryable for interactive requests. Settings changes can wake sooner.
pub(crate) fn retry_delay(
    current: Duration,
    base: Duration,
    maximum: Duration,
    failure: Option<&crate::bridge::ApiFailure>,
) -> Duration {
    if failure.is_some() {
        (current * 2).min(maximum)
    } else {
        base
    }
}

pub(super) fn path_is_blocked(entry: Option<(u64, Instant)>, revision: u64, now: Instant) -> bool {
    entry.is_some_and(|(blocked_revision, retry_at)| blocked_revision == revision && now < retry_at)
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct PollConfig {
    pub enabled: bool,
    #[serde(default, rename = "favoriteTeams")]
    pub favorite_teams: Vec<FavoriteTeam>,
    #[serde(default)]
    pub policy: crate::notification_policy::NotificationPolicy,
    #[serde(default = "default_timezone")]
    pub timezone: String,
    pub favorites: Vec<String>,
    #[serde(default = "default_f1_reminders", rename = "f1Reminders")]
    pub f1_reminders: bool,
    /// Match ids marked "no spoilers" in the UI: no score-revealing alerts or
    /// Event Center entries are produced for them until the user reveals them.
    #[serde(default, rename = "hiddenResults")]
    pub hidden_results: Vec<String>,
    #[serde(default, rename = "footballReminders")]
    pub football_reminders: BTreeMap<String, String>,
    #[serde(default, rename = "f1ReminderIds")]
    pub f1_reminder_ids: Vec<String>,
    /// F1 session reminders styled as SportsDesk "team radio" (off by default).
    #[serde(default, rename = "f1Radio")]
    pub f1_radio: bool,
    #[serde(default, rename = "f1RadioName")]
    pub f1_radio_name: String,
    #[serde(skip)]
    pub(crate) prepared: OnceLock<PreparedFavorites>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct PreparedFavorites {
    /// Unresolved `(raw_name, canonical_key)` favourites whose canonical name is not already covered by `favorite_teams`.
    pub(crate) unresolved: Vec<(String, String)>,
}

impl PreparedFavorites {
    pub(crate) fn build(favorites: &[String], favorite_teams: &[FavoriteTeam]) -> Self {
        let resolved_keys: HashSet<String> = favorite_teams
            .iter()
            .map(|t| crate::sports::canonical_name(&t.name))
            .filter(|k| !k.is_empty())
            .collect();
        let unresolved = favorites
            .iter()
            .filter_map(|name| {
                let key = crate::sports::canonical_name(name);
                (!key.is_empty() && !resolved_keys.contains(&key)).then(|| (name.clone(), key))
            })
            .collect();
        Self { unresolved }
    }
}

impl PollConfig {
    pub fn prepare(&mut self) {
        self.prepared = OnceLock::from(PreparedFavorites::build(
            &self.favorites,
            &self.favorite_teams,
        ));
    }

    pub(crate) fn prepared_favorites(&self) -> &PreparedFavorites {
        self.prepared
            .get_or_init(|| PreparedFavorites::build(&self.favorites, &self.favorite_teams))
    }

    pub fn result_hidden(&self, match_id: &str) -> bool {
        !match_id.is_empty() && self.hidden_results.iter().any(|id| id == match_id)
    }

    pub fn includes_f1_reminder(&self, id: &str) -> bool {
        self.f1_reminders || self.f1_reminder_ids.iter().any(|selected| selected == id)
    }
}

#[derive(Debug, Clone, Deserialize, serde::Serialize, PartialEq)]
pub struct FavoriteTeam {
    pub id: String,
    pub name: String,
    #[serde(default, rename = "leagueId")]
    pub league_id: Option<String>,
}

fn default_timezone() -> String {
    "Asia/Yakutsk".into()
}

fn default_f1_reminders() -> bool {
    true
}

impl Default for PollConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            favorites: Vec::new(),
            f1_reminders: true,
            favorite_teams: Vec::new(),
            policy: Default::default(),
            timezone: default_timezone(),
            hidden_results: Vec::new(),
            football_reminders: BTreeMap::new(),
            f1_reminder_ids: Vec::new(),
            f1_radio: false,
            f1_radio_name: String::new(),
            prepared: OnceLock::new(),
        }
    }
}

/// A flat SportScore match row as used by the existing JS notifier.
#[derive(Debug, Clone, Default, Deserialize, serde::Serialize)]
pub struct FlatMatch {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub home_id: String,
    #[serde(default)]
    pub away_id: String,
    #[serde(default)]
    pub home: Option<String>,
    #[serde(default)]
    pub away: Option<String>,
    #[serde(default)]
    pub home_image_url: Option<String>,
    #[serde(default)]
    pub away_image_url: Option<String>,
    #[serde(default)]
    pub home_score: Option<Value>,
    #[serde(default)]
    pub away_score: Option<Value>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub status_text: Option<String>,
    #[serde(default)]
    pub time: Option<String>,
    #[serde(default)]
    pub competition: Option<String>,
    #[serde(default)]
    pub league_id: Option<String>,
}

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveFeed {
    pub matches: Vec<FlatMatch>,
    pub fetched_at: Option<String>,
    pub stale: bool,
    pub failure: Option<crate::bridge::ApiFailure>,
}

/// RFC3339-ish UTC parser for the `time` field ("2026-10-21 18:00:00" or ISO).
pub(crate) fn parse_time_ms(s: &str) -> Option<i64> {
    let text = s.trim();
    let iso = if text.len() == 19 {
        format!("{}Z", text.replace(' ', "T"))
    } else {
        text.into()
    };
    chrono::DateTime::parse_from_rfc3339(&iso)
        .ok()
        .map(|v| v.timestamp_millis())
}
