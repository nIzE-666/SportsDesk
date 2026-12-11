use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::cache::now_ms;

use super::config::{PollConfig, DEDUP_TTL_MS};
use super::watch::Watch;

/// Persistent de-dup store in the app cache DB (separate table).
pub(super) struct DedupStore<'a> {
    pub(super) cache: &'a crate::cache::Cache,
}

impl DedupStore<'_> {
    pub(super) fn seen(&self, key: &str) -> bool {
        // Reuses api_cache rows with a synthetic source; single lookup.
        self.cache.get("dedup", key).is_some()
    }

    pub(super) fn mark(&self, key: &str) -> Result<(), String> {
        let payload = serde_json::json!({ "seenAt": now_ms() });
        self.cache.put("dedup", key, &payload, now_ms())
    }

    pub(super) fn score_receipt(&self, key: &str) -> Option<ScoreReceipt> {
        let row = self.cache.get("dedup", key)?;
        let payload = row.parse_value()?;
        Some(
            payload
                .get("scoreReceipt")
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or(ScoreReceipt::Score),
        )
    }

    pub(super) fn mark_score(&self, key: &str, receipt: &ScoreReceipt) -> Result<(), String> {
        let payload = serde_json::json!({ "seenAt": now_ms(), "scoreReceipt": receipt });
        self.cache.put("dedup", key, &payload, now_ms())
    }

    pub(super) fn prune(&self) {
        self.cache.prune_source("dedup", now_ms() - DEDUP_TTL_MS);
    }
}

pub(super) const PENDING_SOURCE: &str = "football-pending";
pub(super) const PENDING_PATH: &str = "notifications";

#[derive(Debug, Clone, serde::Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum ScoreReceipt {
    Score,
    Named { batch: Option<String> },
}

#[derive(Debug, Clone, serde::Serialize, Deserialize)]
pub(super) struct ScoreState {
    pub(super) home: i64,
    pub(super) away: i64,
    pub(super) epoch: u64,
    pub(super) fetched_at: i64,
}

#[derive(Default)]
pub(super) struct ScoreTracker {
    pub(super) matches: HashMap<String, ScoreState>,
}

impl ScoreTracker {
    /// Ignore older endpoint snapshots. A confirmed decrease starts a new
    /// attainment epoch, shared by detail and global polling across restarts.
    pub(super) fn observe(
        &mut self,
        cache: &crate::cache::Cache,
        id: &str,
        home: i64,
        away: i64,
        fetched_at: i64,
    ) -> Option<(u64, bool)> {
        if home < 0 || away < 0 {
            return None;
        }
        if !self.matches.contains_key(id) {
            if let Some(state) = cache
                .get("football-score-state", id)
                .and_then(|row| serde_json::from_str::<ScoreState>(row.payload.get()).ok())
            {
                self.matches.insert(id.to_string(), state);
            }
        }
        let previous = self.matches.get(id);
        if previous.is_some_and(|v| {
            fetched_at < v.fetched_at
                || (fetched_at == v.fetched_at && (home != v.home || away != v.away))
        }) {
            return None;
        }
        let corrected = previous.is_some_and(|v| home < v.home || away < v.away);
        let epoch = previous
            .map(|v| v.epoch)
            .unwrap_or(0)
            .saturating_add(u64::from(corrected));
        let state = ScoreState {
            home,
            away,
            epoch,
            fetched_at,
        };
        if let Ok(payload) = serde_json::to_value(&state) {
            let _ = cache.put("football-score-state", id, &payload, now_ms());
        }
        self.matches.insert(id.to_string(), state);
        Some((epoch, corrected))
    }
}

pub(super) fn score_key(match_id: &str, home: i64, away: i64, epoch: u64) -> String {
    if epoch == 0 {
        format!("score|{match_id}|{home}|{away}")
    } else {
        format!("score|{match_id}|{home}|{away}|e{epoch}")
    }
}

pub(super) fn parse_score_key(key: &str, match_id: &str) -> Option<(i64, i64, u64)> {
    let prefix = format!("score|{match_id}|");
    let mut parts = key.strip_prefix(&prefix)?.split('|');
    let home = parts.next()?.parse().ok()?;
    let away = parts.next()?.parse().ok()?;
    let epoch = match parts.next() {
        None => 0,
        Some(value) => value.strip_prefix('e')?.parse().ok()?,
    };
    if parts.next().is_some() {
        return None;
    }
    Some((home, away, epoch))
}

pub(super) fn goal_batch(keys: &HashSet<String>) -> String {
    let mut keys: Vec<_> = keys.iter().filter(|key| key.starts_with("goal|")).collect();
    keys.sort();
    let bytes = serde_json::to_vec(&keys).unwrap_or_default();
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Debug, Clone, serde::Serialize, Deserialize)]
pub(super) enum NotificationTarget {
    Favorite,
    Watch { match_id: String, generation: u64 },
    Fixture { match_id: String, start: i64 },
}

#[derive(Debug, Clone, serde::Serialize, Deserialize)]
pub(super) struct PendingNotification {
    pub(super) kind: String,
    pub(super) key: String,
    pub(super) title: String,
    pub(super) body: String,
    pub(super) ids: Vec<String>,
    #[serde(default)]
    pub(super) team_names: Vec<String>,
    /// Score reached by a named watch goal, shared with global score alerts.
    #[serde(default)]
    pub(super) score_dedup: Option<String>,
    #[serde(default)]
    pub(super) score_batch: Option<String>,
    pub(super) target: NotificationTarget,
    pub(super) created_at: i64,
    /// None denotes a legacy entry persisted before enqueue sequencing.
    #[serde(default)]
    pub(super) sequence: Option<u64>,
}

/// Match id a queued notification belongs to (favourite keys are `kind|match|...`).
fn notification_match_id(item: &PendingNotification) -> &str {
    match &item.target {
        NotificationTarget::Watch { match_id, .. }
        | NotificationTarget::Fixture { match_id, .. } => match_id.as_str(),
        NotificationTarget::Favorite => item.key.split('|').nth(1).unwrap_or_default(),
    }
}

/// Reminders carry no result; everything else is held back for hidden matches.
pub(super) fn hidden_by_spoiler(item: &PendingNotification, cfg: &PollConfig) -> bool {
    item.kind != "reminder" && cfg.result_hidden(notification_match_id(item))
}

#[derive(serde::Serialize, Deserialize)]
struct StoredNotifications {
    #[serde(default)]
    last_sequence: u64,
    #[serde(default)]
    items: Vec<PendingNotification>,
}

/// Failed native deliveries survive the next observation and application
/// restart. Successful deliveries are marked separately for de-duplication.
#[derive(Default)]
pub(super) struct NotificationQueue {
    pub(super) pending: HashMap<String, PendingNotification>,
    // A successful OS delivery must not be repeated in-process if SQLite fails.
    pub(super) sent: HashSet<String>,
    pub(super) score_sent: HashMap<String, ScoreReceipt>,
    pub(super) last_sequence: u64,
    // Keys reserved for synchronous OS delivery outside the queue mutex.
    pub(super) in_flight: HashSet<String>,
}

impl NotificationQueue {
    pub(super) fn load(cache: &crate::cache::Cache) -> Self {
        let stored = cache
            .get(PENDING_SOURCE, PENDING_PATH)
            .and_then(|row| {
                let raw = row.payload.get();
                serde_json::from_str::<StoredNotifications>(raw)
                    .ok()
                    .or_else(|| {
                        serde_json::from_str::<Vec<PendingNotification>>(raw)
                            .ok()
                            .map(|items| StoredNotifications {
                                last_sequence: 0,
                                items,
                            })
                    })
            })
            .unwrap_or(StoredNotifications {
                last_sequence: 0,
                items: Vec::new(),
            });
        let last_sequence = stored
            .items
            .iter()
            .filter_map(|item| item.sequence)
            .max()
            .unwrap_or(0)
            .max(stored.last_sequence);
        let pending = stored
            .items
            .into_iter()
            .filter(|item| item.created_at >= now_ms() - DEDUP_TTL_MS)
            .map(|item| (item.key.clone(), item))
            .collect();
        Self {
            pending,
            sent: HashSet::new(),
            score_sent: HashMap::new(),
            last_sequence,
            in_flight: HashSet::new(),
        }
    }

    pub(super) fn persist(&self, cache: &crate::cache::Cache) {
        let stored = StoredNotifications {
            last_sequence: self.last_sequence,
            items: self.pending.values().cloned().collect(),
        };
        if let Ok(payload) = serde_json::to_value(stored) {
            let _ = cache.put(PENDING_SOURCE, PENDING_PATH, &payload, now_ms());
        }
    }

    fn score_allows(&self, cache: &crate::cache::Cache, key: &str, batch: Option<&str>) -> bool {
        let receipt = self
            .score_sent
            .get(key)
            .cloned()
            .or_else(|| DedupStore { cache }.score_receipt(key));
        match receipt {
            None => true,
            Some(ScoreReceipt::Named {
                batch: Some(previous),
            }) => batch == Some(previous.as_str()),
            _ => false,
        }
    }

    pub(super) fn enqueue(&mut self, cache: &crate::cache::Cache, mut item: PendingNotification) {
        let store = DedupStore { cache };
        if self.pending.contains_key(&item.key)
            || self.sent.contains(&item.key)
            || self.score_sent.contains_key(&item.key)
            || store.seen(&item.key)
            || item
                .score_dedup
                .as_ref()
                .is_some_and(|score| !self.score_allows(cache, score, item.score_batch.as_deref()))
        {
            return;
        }
        self.last_sequence = self.last_sequence.saturating_add(1);
        item.sequence = Some(self.last_sequence);
        self.pending.insert(item.key.clone(), item);
        self.persist(cache);
    }

    fn sort_pending(items: &mut [PendingNotification]) {
        items.sort_by(|a, b| match (a.sequence, b.sequence) {
            (Some(a_seq), Some(b_seq)) => a_seq
                .cmp(&b_seq)
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.key.cmp(&b.key)),
            (None, None) => a
                .created_at
                .cmp(&b.created_at)
                .then_with(|| a.key.cmp(&b.key)),
            (None, Some(_)) => std::cmp::Ordering::Less,
            (Some(_), None) => std::cmp::Ordering::Greater,
        });
    }

    fn is_discardable(
        &self,
        cache: &crate::cache::Cache,
        item: &PendingNotification,
        allowed: bool,
    ) -> bool {
        let store = DedupStore { cache };
        !allowed
            || item.created_at < now_ms() - DEDUP_TTL_MS
            || self.sent.contains(&item.key)
            || self.score_sent.contains_key(&item.key)
            || store.seen(&item.key)
            || item
                .score_dedup
                .as_ref()
                .is_some_and(|score| !self.score_allows(cache, score, item.score_batch.as_deref()))
    }

    fn record_delivery(&mut self, cache: &crate::cache::Cache, item: &PendingNotification) {
        let store = DedupStore { cache };
        if item.key.starts_with("score|") {
            if store.mark_score(&item.key, &ScoreReceipt::Score).is_err() {
                self.score_sent
                    .insert(item.key.clone(), ScoreReceipt::Score);
                self.sent.insert(item.key.clone());
            }
        } else if store.mark(&item.key).is_err() {
            self.sent.insert(item.key.clone());
        }
        if let Some(score_key) = &item.score_dedup {
            let receipt = ScoreReceipt::Named {
                batch: item.score_batch.clone(),
            };
            if store.mark_score(score_key, &receipt).is_err() {
                self.score_sent.insert(score_key.clone(), receipt);
            }
        }
        self.pending.remove(&item.key);
        self.persist(cache);
    }

    /// Selects and reserves the next available item in enqueue order so the
    /// caller can release the queue mutex before performing synchronous OS
    /// notification delivery.
    pub(super) fn take_next_for_delivery(
        &mut self,
        cache: &crate::cache::Cache,
        available: impl Fn(&PendingNotification) -> bool,
        mut allowed: impl FnMut(&PendingNotification) -> bool,
    ) -> Option<PendingNotification> {
        let mut items: Vec<_> = self
            .pending
            .values()
            .filter(|item| available(item))
            .cloned()
            .collect();
        Self::sort_pending(&mut items);
        for item in items {
            if self.in_flight.contains(&item.key) {
                return None;
            }
            if self.is_discardable(cache, &item, allowed(&item)) {
                self.pending.remove(&item.key);
                self.persist(cache);
                continue;
            }
            self.in_flight.insert(item.key.clone());
            return Some(item);
        }
        None
    }

    /// Completes an out-of-lock delivery attempt reserved by `take_next_for_delivery`.
    pub(super) fn finish_delivery(
        &mut self,
        cache: &crate::cache::Cache,
        item: &PendingNotification,
        sent_ok: bool,
        discard: bool,
    ) -> bool {
        self.in_flight.remove(&item.key);
        if discard {
            if self.pending.remove(&item.key).is_some() {
                self.persist(cache);
            }
            return false;
        }
        if !sent_ok {
            return false;
        }
        self.record_delivery(cache, item);
        true
    }

    /// Process the actual queue in enqueue order. Legacy entries predate
    /// sequenced ones and use a deterministic timestamp/key fallback.
    #[cfg(test)]
    pub(super) fn process(
        &mut self,
        cache: &crate::cache::Cache,
        available: impl Fn(&PendingNotification) -> bool,
        mut allowed: impl FnMut(&PendingNotification) -> bool,
        mut send: impl FnMut(&PendingNotification) -> bool,
    ) -> Vec<PendingNotification> {
        let mut items: Vec<_> = self
            .pending
            .values()
            .filter(|item| available(item))
            .cloned()
            .collect();
        Self::sort_pending(&mut items);
        let mut delivered = Vec::new();
        for item in items {
            let permit = allowed(&item);
            if self.attempt(cache, &item.key, permit, || allowed(&item) && send(&item)) {
                delivered.push(item);
            } else if self.pending.contains_key(&item.key) {
                // A failed delivery stays at the head so a later score or
                // goal cannot be delivered before it on a subsequent retry.
                break;
            }
        }
        delivered
    }

    /// A denied, expired, or already delivered item is discarded. An OS
    /// failure keeps it queued, and only a successful send writes the dedup key.
    #[cfg(test)]
    pub(super) fn attempt(
        &mut self,
        cache: &crate::cache::Cache,
        key: &str,
        allowed: bool,
        send: impl FnOnce() -> bool,
    ) -> bool {
        let Some(item) = self.pending.get(key).cloned() else {
            return false;
        };
        if self.is_discardable(cache, &item, allowed) {
            self.pending.remove(key);
            self.persist(cache);
            return false;
        }
        if !send() {
            return false;
        }
        self.record_delivery(cache, &item);
        true
    }
}

pub(super) fn pending_allowed(
    item: &PendingNotification,
    cfg: &PollConfig,
    watch: Option<&Watch>,
    now: i64,
) -> bool {
    if !cfg.enabled {
        return false;
    }
    let ids: Vec<&str> = match &item.target {
        NotificationTarget::Fixture { match_id, start } => {
            if *start <= now || !cfg.football_reminders.contains_key(match_id) {
                return false;
            }
            item.ids.iter().map(String::as_str).collect()
        }
        NotificationTarget::Favorite => item
            .ids
            .iter()
            .filter(|id| {
                cfg.favorite_teams.iter().any(|team| &team.id == *id)
                    || cfg.favorites.iter().any(|name| name == *id)
            })
            .map(String::as_str)
            .collect(),
        NotificationTarget::Watch {
            match_id,
            generation,
        } => {
            let unresolved = &cfg.prepared_favorites().unresolved;
            let name_is_favorite = !unresolved.is_empty() && {
                let team_keys: Vec<String> = item
                    .team_names
                    .iter()
                    .map(|team| crate::sports::canonical_name(team))
                    .filter(|k| !k.is_empty())
                    .collect();
                unresolved
                    .iter()
                    .any(|(_, fav_key)| team_keys.iter().any(|tk| tk == fav_key))
            };
            if !watch.is_some_and(|w| w.match_id == *match_id && w.generation == *generation)
                || cfg
                    .favorite_teams
                    .iter()
                    .any(|team| item.ids.contains(&team.id))
                || name_is_favorite
            {
                return false;
            }
            item.ids.iter().map(String::as_str).collect()
        }
    };
    if matches!(item.target, NotificationTarget::Favorite) && ids.is_empty() {
        return false;
    }
    cfg.policy.allows(&item.kind, &ids, &cfg.timezone, now)
}
