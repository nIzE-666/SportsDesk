use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::bridge::fetch_with_cache;
use crate::cache::now_ms;

use super::config::{parse_time_ms, path_is_blocked, PollConfig, MAX_TICK};
use super::events::{
    goal_batch, parse_score_key, score_key, NotificationTarget, PendingNotification,
};
use super::matching::{
    favorite_ids, find_unique_livescore_row, fresh_reply_timestamp, match_in_live_window,
    parse_livescore_goal_events, parse_livescore_live_snapshot, pitch_match,
};
use super::Poller;

/// Stable identity of a match event for new-goal detection. Includes
/// minute_added and period so two genuinely different goals in the same
/// displayed minute (e.g. 45+2 vs 45+5) get distinct keys.
pub(super) fn event_key(ev: &Value) -> Option<String> {
    let kind = ev
        .get("event_type")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let minute = ev
        .get("minute")
        .and_then(Value::as_i64)
        .filter(|n| *n >= 0)?;
    let added = ev
        .get("minute_added")
        .and_then(|m| m.as_i64())
        .or_else(|| ev.get("extra_minute").and_then(|m| m.as_i64()))
        .unwrap_or(0);
    let period = ev
        .get("period")
        .and_then(|p| p.as_i64())
        .or_else(|| ev.get("period_number").and_then(|p| p.as_i64()))
        .unwrap_or(0);
    let player = ev
        .get("player")
        .and_then(|p| p.get("id"))
        .and_then(|n| {
            n.as_str()
                .map(str::to_owned)
                .or_else(|| n.as_i64().map(|v| v.to_string()))
        })
        .or_else(|| {
            ev.get("player")
                .and_then(|p| p.get("name"))
                .and_then(|n| n.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_default();
    let team = ev
        .get("team_id")
        .and_then(|t| {
            t.as_str()
                .map(str::to_owned)
                .or_else(|| t.as_i64().map(|v| v.to_string()))
        })
        .or_else(|| {
            ev.get("team").and_then(|t| t.get("id")).and_then(|n| {
                n.as_str()
                    .map(str::to_owned)
                    .or_else(|| n.as_i64().map(|v| v.to_string()))
            })
        })
        .unwrap_or_default();
    if player.is_empty() && team.is_empty() {
        return None;
    }
    Some(format!("{kind}|{minute}|{added}|{period}|{player}|{team}"))
}

/// A single match the UI asked to follow live.
#[derive(Debug, Clone)]
pub struct Watch {
    pub match_id: String,
    /// Last observed score (for change detection on the detail endpoint).
    pub home_score: Option<i64>,
    pub away_score: Option<i64>,
    pub status: String,
    /// Known event keys (for new-goal detection).
    pub event_keys: HashSet<String>,
    pub generation: u64,
    /// True once a first (silent) baseline has been recorded for this watch.
    pub baseline_ready: bool,
    /// Score associated with the last complete event list.
    pub(super) event_home_score: Option<i64>,
    pub(super) event_away_score: Option<i64>,
    /// Goal identities observed in complete snapshots, including corrections.
    pub(super) seen_goal_keys: HashSet<String>,
    pub(super) event_snapshot_revision: u64,
}

impl Watch {
    pub(super) fn new(match_id: String, generation: u64) -> Self {
        Self {
            match_id,
            home_score: None,
            away_score: None,
            status: String::new(),
            event_keys: Default::default(),
            generation,
            baseline_ready: false,
            event_home_score: None,
            event_away_score: None,
            seen_goal_keys: HashSet::new(),
            event_snapshot_revision: 0,
        }
    }
}

/// Pure decision: may this event list produce notifications?
/// - `baseline_ready == false` -> first observation, always silent.
/// - `finished == true` -> archived/final match, never notify.
fn notifications_eligible(baseline_ready: bool, live: bool, enabled: bool, fresh: bool) -> bool {
    baseline_ready && live && enabled && fresh
}

/// Pure diff: keys in `events` not present in `baseline`.
pub(super) fn diff_event_keys(
    events: &[Value],
    baseline: &HashSet<String>,
) -> Vec<(String, Value)> {
    let mut known = baseline.clone();
    let mut out = Vec::new();
    for ev in events {
        let Some(key) = event_key(ev) else { continue };
        if known.insert(key.clone()) {
            out.push((key, ev.clone()));
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum WatchedGoal {
    Event(Value),
    /// The score rose, but event corrections make the new goal ambiguous.
    Score {
        home: i64,
        away: i64,
    },
}

pub(super) fn watched_goal_notification(
    goal: &WatchedGoal,
    match_id: &str,
    home: &str,
    away: &str,
    epoch: u64,
) -> Option<(String, String, String)> {
    match goal {
        WatchedGoal::Event(event) => {
            let identity = event_key(event)?;
            let player = event
                .get("player")
                .and_then(|p| p.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("Игрок");
            let minute = event.get("minute").and_then(Value::as_i64).unwrap_or(0);
            let added = event
                .get("minute_added")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let clock = if added > 0 {
                format!("{minute}+{added}")
            } else {
                minute.to_string()
            };
            Some((
                format!("goal|{match_id}|{identity}"),
                "Гол!".into(),
                format!("{clock}′ {player} · {home} — {away}"),
            ))
        }
        WatchedGoal::Score {
            home: home_score,
            away: away_score,
        } => Some((
            score_key(match_id, *home_score, *away_score, epoch),
            "Изменение счёта".into(),
            format!("{home} {home_score} : {away_score} {away}"),
        )),
    }
}

pub(super) fn watched_event(
    key: &str,
    title: &str,
    body: &str,
    match_id: &str,
    league_id: Option<String>,
    at: i64,
) -> crate::event_center::Event {
    crate::event_center::Event {
        id: format!("football|{key}"),
        sport: "football".into(),
        kind: "goal".into(),
        title: title.into(),
        body: body.into(),
        occurred_at: at,
        read: false,
        match_id: Some(match_id.into()),
        league_id,
        season: None,
        round: None,
    }
}

/// An event list is usable only when its distinct goals account for the
/// complete score. This avoids announcing old goals when an initially empty or
/// partial event list catches up with an already-scored match.
pub(super) fn advance_event_baseline(
    watch: &mut Watch,
    events: &[Value],
    fresh: bool,
    live: bool,
    enabled: bool,
    home_score: Option<i64>,
    away_score: Option<i64>,
) -> Vec<WatchedGoal> {
    if !fresh {
        return Vec::new();
    }
    let (Some(home), Some(away)) = (home_score, away_score) else {
        return Vec::new();
    };
    if home < 0 || away < 0 {
        return Vec::new();
    }
    let goal_keys: HashSet<_> = events
        .iter()
        .filter(|event| event.get("event_type").and_then(Value::as_str) == Some("goal"))
        .filter_map(event_key)
        .collect();
    if i64::try_from(goal_keys.len()).ok() != home.checked_add(away) {
        return Vec::new();
    }
    let eligible = notifications_eligible(watch.baseline_ready, live, enabled, fresh);
    let changes = diff_event_keys(events, &watch.event_keys);
    let goal_changes: Vec<_> = changes
        .iter()
        .filter(|(_, event)| event.get("event_type").and_then(Value::as_str) == Some("goal"))
        .collect();
    // Corrections and changed event identities can add historical keys. If
    // individual identities cannot be reconciled with the score increase,
    // report the confirmed score change without guessing a player.
    let added = match (watch.event_home_score, watch.event_away_score) {
        (Some(old_home), Some(old_away)) if home >= old_home && away >= old_away => {
            (home - old_home).checked_add(away - old_away)
        }
        _ => None,
    };
    let goals = match added {
        Some(n) if eligible && n > 0 && usize::try_from(n).ok() == Some(goal_changes.len()) => {
            goal_changes
                .into_iter()
                .filter(|(key, _)| !watch.seen_goal_keys.contains(key))
                .map(|(_, event)| WatchedGoal::Event(event.clone()))
                .collect()
        }
        Some(n) if eligible && n > 0 => vec![WatchedGoal::Score { home, away }],
        _ => Vec::new(),
    };
    // Keep the latest complete snapshot, rather than accumulating removed or
    // corrected events forever. Persistent delivery dedup still prevents a
    // previously notified identity from being sent again if it reappears.
    watch.event_keys = events.iter().filter_map(event_key).collect();
    watch.seen_goal_keys.extend(goal_keys);
    watch.event_snapshot_revision = watch.event_snapshot_revision.saturating_add(1);
    watch.baseline_ready = true;
    watch.event_home_score = Some(home);
    watch.event_away_score = Some(away);
    goals
}

/// Pure decision: should the events endpoint be retried on this tick?
/// Always while live (the events endpoint can lag the score); only when the
/// score moved otherwise.
pub(super) fn should_fetch_events(live: bool, score_changed: bool) -> bool {
    live || score_changed
}

impl Poller {
    /// The UI opens a match: start/refresh the detail-watch subscription.
    /// Returns the watch generation so stale responses are dropped.
    /// Generation is monotonic across unwatch/re-watch.
    pub fn watch_match(&self, match_id: &str) -> u64 {
        let (gen, changed) = {
            let mut guard = self.watch.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                Some(existing) if existing.match_id == match_id => (existing.generation, false),
                _ => {
                    let gen = self.watch_gen.fetch_add(1, Ordering::Relaxed) + 1;
                    *guard = Some(Watch::new(match_id.to_string(), gen));
                    (gen, true)
                }
            }
        };
        if changed {
            self.notify_watch_state(Some((match_id.to_string(), gen)));
        }
        gen
    }

    /// The UI closed the match view: stop watching.
    pub fn unwatch_match(&self) {
        let had_watch = if let Ok(mut guard) = self.watch.lock() {
            guard.take().is_some()
        } else {
            false
        };
        if had_watch {
            self.notify_watch_state(None);
        }
    }

    /// One detail-watch cycle for the currently open match. Emits
    /// `sportsdesk://match-update` on every successful tick so the UI can
    /// refresh statistics/cards, and raises a native notification only for
    /// genuinely new goals observed after the silent baseline, on a
    /// non-finished match, with the enabled flag read at delivery time.
    pub(super) async fn tick_watch(self: &Arc<Self>, app: &AppHandle) {
        if self.has_pending_notifications() {
            let poller = Arc::clone(self);
            let app = app.clone();
            let _ = tokio::task::spawn_blocking(move || {
                poller.retry_notifications(&app, None);
            })
            .await;
        }
        let watch = match self.watch.lock().ok().and_then(|g| g.clone()) {
            Some(w) => w,
            None => return,
        };
        let Some(reply) = self
            .fetch_watched(format!("matches/{}", watch.match_id))
            .await
        else {
            return;
        };
        let Some(reply_payload) = reply.parse_payload() else {
            return;
        };
        let detail_payload = reply_payload.get("data").unwrap_or(&reply_payload).clone();
        let Some(detail) = detail_payload.as_object() else {
            return;
        };
        let team_str = |side: &str, field: &str| {
            detail
                .get(side)
                .and_then(|team| team.get(field))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let home_id = team_str("home_team", "id");
        let away_id = team_str("away_team", "id");
        let home_name = team_str("home_team", "name");
        let away_name = team_str("away_team", "name");
        let detail_league_id = detail
            .get("league")
            .and_then(|l| l.get("id"))
            .and_then(|v| {
                v.as_str()
                    .map(str::to_owned)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            });
        let match_summary = pitch_match(&detail_payload);
        let pitch_home_score = detail.get("score_home").and_then(Value::as_i64);
        let pitch_away_score = detail.get("score_away").and_then(Value::as_i64);
        let pitch_status = detail.get("status").and_then(Value::as_str).unwrap_or("");
        let pitch_canonical = crate::sports::status(&[pitch_status]);

        let mut home_score = pitch_home_score;
        let mut away_score = pitch_away_score;
        let mut status = pitch_status.to_string();
        let mut effective_fetched_at = reply.fetched_at.clone();
        let mut effective_stale = reply.stale;
        let mut livescore_eid: Option<String> = None;

        // PitchAPI only reports not_started/finished; while the watched match is in
        // its live window and PitchAPI has not published a final state, consult a
        // fresh LiveScore snapshot with strict 1-to-1 kickoff and competition checks.
        if pitch_canonical != "live"
            && !matches!(pitch_canonical, "finished" | "cancelled" | "postponed")
        {
            let now = now_ms();
            if let Some(summary) = match_summary.as_ref() {
                if match_in_live_window(summary, now) {
                    if let Ok(live_reply) = fetch_with_cache(
                        self.state.clone(),
                        "livescore".into(),
                        "live/soccer/0?MD=1".into(),
                    )
                    .await
                    {
                        if fresh_reply_timestamp(&live_reply).is_some() {
                            if let Some(live_payload) = live_reply.parse_payload() {
                                let live_rows = parse_livescore_live_snapshot(&live_payload);
                                if let Some(row) =
                                    find_unique_livescore_row(summary, &live_rows, now)
                                {
                                    home_score = Some(row.home_score);
                                    away_score = Some(row.away_score);
                                    status = if row.finished {
                                        "finished".into()
                                    } else {
                                        "inprogress".into()
                                    };
                                    effective_fetched_at = live_reply.fetched_at.clone();
                                    effective_stale = false;
                                    livescore_eid = row.eid.clone();
                                }
                            }
                        }
                    }
                }
            }
        }

        let live = crate::sports::status(&[&status]) == "live";
        let changed = home_score != watch.home_score || away_score != watch.away_score;
        let mut next = watch.clone();
        let mut goals = Vec::new();
        if !effective_stale && (should_fetch_events(live, changed) || !watch.baseline_ready) {
            if let Some(eid) = livescore_eid.as_deref() {
                if let Ok(incidents) = fetch_with_cache(
                    self.state.clone(),
                    "livescore".into(),
                    format!("incidents/soccer/{eid}"),
                )
                .await
                {
                    if fresh_reply_timestamp(&incidents).is_some() {
                        if let Some(incidents_payload) = incidents.parse_payload() {
                            let list =
                                parse_livescore_goal_events(&incidents_payload, &home_id, &away_id);
                            goals = advance_event_baseline(
                                &mut next, &list, true, live, true, home_score, away_score,
                            );
                        }
                    }
                }
            } else if let Some(events) = self
                .fetch_watched(format!("matches/{}/events", watch.match_id))
                .await
            {
                if let Some(events_payload) = events.parse_payload() {
                    if let Some(list) = events_payload
                        .get("data")
                        .and_then(|d| d.get("events"))
                        .or_else(|| events_payload.get("events"))
                        .and_then(Value::as_array)
                    {
                        goals = advance_event_baseline(
                            &mut next,
                            list,
                            !events.stale,
                            live,
                            true,
                            home_score,
                            away_score,
                        );
                    }
                }
            }
        }
        // Keep the latest live score across a transient LiveScore drop while PitchAPI
        // still reports not_started; final PitchAPI scores always take precedence.
        let preserve_live_across_gap = livescore_eid.is_none()
            && pitch_canonical == "scheduled"
            && matches!(crate::sports::status(&[&watch.status]), "live" | "finished");
        if !effective_stale && !preserve_live_across_gap {
            next.home_score = home_score;
            next.away_score = away_score;
            next.status = status;
        }

        // Group all post-fetch SQLite / event-center / notification operations into one blocking task.
        let poller = Arc::clone(self);
        let app = app.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let observed_keys = (next.event_snapshot_revision != watch.event_snapshot_revision)
                .then(|| next.event_keys.clone());
            let batch = observed_keys.as_ref().map(goal_batch);
            let watch_is_favorite = |config: &PollConfig| {
                config
                    .favorite_teams
                    .iter()
                    .any(|team| team.id == home_id || team.id == away_id)
                    || match_summary
                        .as_ref()
                        .is_some_and(|m| !favorite_ids(m, config).is_empty())
            };
            // The scheduled day feed owns the score baseline for favorite teams.
            let watch_owns_score = !watch_is_favorite(&poller.config());
            let mut score_epoch = None;
            let mut correction = false;
            // A response from an old subscription or settings revision cannot change state.
            {
                let Ok(mut guard) = poller.watch.lock() else {
                    return;
                };
                let Some(current) = guard.as_mut() else {
                    return;
                };
                if current.match_id != watch.match_id || current.generation != watch.generation {
                    return;
                }
                if watch_owns_score && observed_keys.is_some() {
                    let (Some(home), Some(away), Some(fetched_at)) =
                        (home_score, away_score, parse_time_ms(&effective_fetched_at))
                    else {
                        return;
                    };
                    let Some((epoch, corrected)) =
                        poller.observe_score(&watch.match_id, home, away, fetched_at)
                    else {
                        return;
                    };
                    score_epoch = Some(epoch);
                    correction = corrected;
                }
                *current = next;
            }
            if let Some(keys) = observed_keys.filter(|_| watch_owns_score) {
                if correction {
                    poller.cancel_corrected_score_notifications(
                        &watch.match_id,
                        score_epoch.unwrap_or(0),
                    );
                }
                poller.reconcile_watched_notifications(
                    &watch.match_id,
                    watch.generation,
                    &keys,
                    home_score,
                    away_score,
                    score_epoch.unwrap_or(0),
                );
            }
            let _ = app.emit(
                "sportsdesk://match-update",
                serde_json::json!({
                    "matchId": watch.match_id,
                    "fetchedAt": effective_fetched_at,
                    "stale": effective_stale,
                    "generation": watch.generation
                }),
            );
            let mut pending_goals = Vec::new();
            for goal in goals {
                // Favourite scores are delivered by the global feed, once.
                if !watch_owns_score || watch_is_favorite(&poller.config()) {
                    break;
                }
                let current = poller
                    .watch
                    .lock()
                    .ok()
                    .and_then(|g| {
                        g.as_ref().map(|w| {
                            w.generation == watch.generation && w.match_id == watch.match_id
                        })
                    })
                    .unwrap_or(false);
                if !current {
                    break;
                }
                let Some((key, title, body)) = watched_goal_notification(
                    &goal,
                    &watch.match_id,
                    &home_name,
                    &away_name,
                    score_epoch.unwrap_or(0),
                ) else {
                    continue;
                };
                let score_dedup = match (&goal, home_score, away_score) {
                    (WatchedGoal::Event(_), Some(home), Some(away)) => Some(score_key(
                        &watch.match_id,
                        home,
                        away,
                        score_epoch.unwrap_or(0),
                    )),
                    _ => None,
                };
                if poller.config().result_hidden(&watch.match_id) {
                    continue;
                }
                crate::event_center::record(
                    &app,
                    &poller.state.cache,
                    &watched_event(
                        &key,
                        &title,
                        &body,
                        &watch.match_id,
                        detail_league_id.clone(),
                        now_ms(),
                    ),
                );
                if poller.delivery_allowed("goal", &[home_id.as_str(), away_id.as_str()]) {
                    pending_goals.push(PendingNotification {
                        kind: "goal".into(),
                        key,
                        title,
                        body,
                        ids: vec![home_id.clone(), away_id.clone()],
                        team_names: vec![home_name.clone(), away_name.clone()],
                        score_dedup,
                        score_batch: batch.clone(),
                        target: NotificationTarget::Watch {
                            match_id: watch.match_id.clone(),
                            generation: watch.generation,
                        },
                        created_at: now_ms(),
                        sequence: None,
                    });
                }
            }
            // Queue all goals from one observation under one lock before a retry
            // can mark their common score key as delivered.
            if let Ok(mut queue) = poller.notifications.lock() {
                for item in pending_goals {
                    queue.enqueue(&poller.state.cache, item);
                }
            }
            poller.retry_notifications(&app, None);
        })
        .await;
    }

    pub(super) async fn fetch_watched(
        &self,
        path: String,
    ) -> Option<crate::bridge::native::ApiReply> {
        let revision = self.revision();
        let blocked = self.blocked.lock().ok().and_then(|v| v.get(&path).copied());
        if path_is_blocked(blocked, revision, Instant::now()) {
            return None;
        }
        match fetch_with_cache(self.state.clone(), "pitch".into(), path.clone()).await {
            Ok(reply) => {
                if reply.failure.as_ref().is_some_and(|f| !f.retryable) {
                    if let Ok(mut v) = self.blocked.lock() {
                        v.insert(path, (revision, Instant::now() + MAX_TICK));
                    }
                } else if let Ok(mut v) = self.blocked.lock() {
                    v.remove(&path);
                }
                Some(reply)
            }
            Err(error) => {
                if !error.failure().retryable {
                    if let Ok(mut v) = self.blocked.lock() {
                        v.insert(path, (revision, Instant::now() + MAX_TICK));
                    }
                }
                None
            }
        }
    }

    /// A complete corrected event list may remove a goal whose OS delivery
    /// previously failed. Do not retry that now-invalid notification.
    pub(super) fn reconcile_watched_notifications(
        &self,
        match_id: &str,
        generation: u64,
        keys: &HashSet<String>,
        home_score: Option<i64>,
        away_score: Option<i64>,
        epoch: u64,
    ) {
        let Ok(mut queue) = self.notifications.lock() else {
            return;
        };
        let prefix = format!("goal|{match_id}|");
        let old_len = queue.pending.len();
        queue.pending.retain(|key, item| match &item.target {
            NotificationTarget::Watch {
                match_id: id,
                generation: gen,
            } if id == match_id && *gen == generation => {
                if let Some(identity) = key.strip_prefix(&prefix) {
                    keys.contains(identity)
                } else if let (
                    Some((pending_home, pending_away, pending_epoch)),
                    Some(home),
                    Some(away),
                ) = (parse_score_key(key, match_id), home_score, away_score)
                {
                    pending_epoch == epoch && pending_home <= home && pending_away <= away
                } else {
                    true
                }
            }
            _ => true,
        });
        if queue.pending.len() != old_len {
            queue.persist(&self.state.cache);
        }
    }
}
