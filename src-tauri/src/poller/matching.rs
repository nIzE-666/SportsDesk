use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::config::{parse_time_ms, FlatMatch, PollConfig};

const LIVESCORE_KICKOFF_TOLERANCE_MS: i64 = 4 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct LiveScoreOverlayRow {
    pub(super) eid: Option<String>,
    pub(super) league_id: Option<&'static str>,
    pub(super) kickoff_ms: Option<i64>,
    pub(super) home: String,
    pub(super) away: String,
    pub(super) eps: String,
    pub(super) finished: bool,
    pub(super) home_score: i64,
    pub(super) away_score: i64,
}

fn parse_livescore_int(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn parse_livescore_string(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => n.as_i64().map(|v| v.to_string()),
        _ => None,
    }
}

fn parse_livescore_eid(value: Option<&Value>) -> Option<String> {
    let text = parse_livescore_string(value)?;
    if text.len() <= 24 && text.bytes().all(|b| b.is_ascii_digit()) {
        Some(text)
    } else {
        None
    }
}

/// Parses LiveScore's 14-digit `Esd` (`YYYYMMDDHHMMSS`) when requested at UTC offset 0.
fn parse_livescore_esd_utc_ms(value: Option<&Value>) -> Option<i64> {
    let text = parse_livescore_string(value)?;
    if text.len() != 14 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let year = text[0..4].parse::<i32>().ok()?;
    let month = text[4..6].parse::<u32>().ok()?;
    let day = text[6..8].parse::<u32>().ok()?;
    let hour = text[8..10].parse::<u32>().ok()?;
    let minute = text[10..12].parse::<u32>().ok()?;
    let second = text[12..14].parse::<u32>().ok()?;
    chrono::NaiveDate::from_ymd_opt(year, month, day)?
        .and_hms_opt(hour, minute, second)
        .map(|dt| dt.and_utc().timestamp_millis())
}

fn normalize_livescore_label(value: Option<&Value>) -> String {
    parse_livescore_string(value)
        .unwrap_or_default()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Mirrors `LIVESCORE_LEAGUES` in `src/features/football/liveSources.ts`.
fn livescore_league_id(stage: &Value) -> Option<&'static str> {
    let comp_n = normalize_livescore_label(stage.get("CompN"));
    if comp_n == "world cup" {
        return Some("l_1XLtP0");
    }
    let comp_d = normalize_livescore_label(stage.get("CompD"));
    match (comp_d.as_str(), comp_n.as_str()) {
        ("england", "premier league") => Some("l_4WFCIZ"),
        ("spain", "laliga") => Some("l_0ErfuF"),
        ("italy", "serie a") => Some("l_0ALvwF"),
        ("germany", "bundesliga") => Some("l_1Isor4"),
        ("france", "ligue 1") => Some("l_3FJFUl"),
        ("usa", "mls") => Some("l_0eg6C9"),
        ("uefa", "champions league") => Some("l_0bfbkO"),
        ("uefa", "europa league") => Some("l_38d9HA"),
        ("uefa", "conference league") => Some("l_2WZ2tt"),
        _ => None,
    }
}

/// Returns the reply's verified observation timestamp only when the reply is fresh
/// and carries a valid RFC3339 timestamp; stale replies or bad dates are rejected.
pub(super) fn fresh_reply_timestamp(reply: &crate::bridge::native::ApiReply) -> Option<i64> {
    if reply.stale {
        return None;
    }
    parse_time_ms(&reply.fetched_at)
}

pub(super) fn parse_livescore_live_snapshot(payload: &Value) -> Vec<LiveScoreOverlayRow> {
    let mut rows = Vec::new();
    let Some(stages) = payload.get("Stages").and_then(Value::as_array) else {
        return rows;
    };
    for stage in stages {
        let league_id = livescore_league_id(stage);
        let Some(events) = stage.get("Events").and_then(Value::as_array) else {
            continue;
        };
        for ev in events {
            let eps = ev
                .get("Eps")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if eps.is_empty() || eps == "NS" {
                continue;
            }
            let finished = matches!(eps, "FT" | "AET" | "AP");
            let is_live = eps == "HT"
                || eps
                    .trim_end_matches('\'')
                    .split('+')
                    .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
            if !finished && !is_live {
                continue;
            }
            let home = ev
                .get("T1")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|t| t.get("Nm"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let away = ev
                .get("T2")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|t| t.get("Nm"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let (Some(home_score), Some(away_score)) = (
                parse_livescore_int(ev.get("Tr1")),
                parse_livescore_int(ev.get("Tr2")),
            ) else {
                continue;
            };
            if home.is_empty() || away.is_empty() {
                continue;
            }
            rows.push(LiveScoreOverlayRow {
                eid: parse_livescore_eid(ev.get("Eid")),
                league_id,
                kickoff_ms: parse_livescore_esd_utc_ms(ev.get("Esd")),
                home: home.to_string(),
                away: away.to_string(),
                eps: eps.to_string(),
                finished,
                home_score,
                away_score,
            });
        }
    }
    rows
}

fn livescore_incident_player_name(entry: &Value) -> Option<String> {
    if let Some(short) = parse_livescore_string(entry.get("Pn")) {
        return Some(short);
    }
    let full = [
        parse_livescore_string(entry.get("Fn")),
        parse_livescore_string(entry.get("Ln")),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" ");
    if !full.is_empty() {
        return Some(full);
    }
    parse_livescore_string(entry.get("Snm"))
}

fn collect_livescore_goal_incidents(
    out: &mut Vec<Value>,
    entry: &Value,
    period: i64,
    home_id: &str,
    away_id: &str,
) {
    if let Some(nested) = entry.get("Incs").and_then(Value::as_array) {
        if !nested.is_empty() {
            for child in nested {
                collect_livescore_goal_incidents(out, child, period, home_id, away_id);
            }
            return;
        }
    }
    let Some(code) = parse_livescore_int(entry.get("IT")) else {
        return;
    };
    // 36 = goal, 37 = penalty goal, 39 = own goal. Assists (63), cards, subs and shootout kicks are ignored.
    if !matches!(code, 36 | 37 | 39) {
        return;
    }
    let Some(minute) = parse_livescore_int(entry.get("Min")).filter(|m| *m >= 0) else {
        return;
    };
    let minute_added = parse_livescore_int(entry.get("MinEx"))
        .filter(|m| *m > 0)
        .unwrap_or(0);
    let side = parse_livescore_int(entry.get("Nm"));
    let team_id = match side {
        Some(1) => home_id,
        Some(2) => away_id,
        _ => "",
    };
    let player_name = livescore_incident_player_name(entry);
    let player_id = parse_livescore_string(entry.get("Pid"))
        .or_else(|| parse_livescore_string(entry.get("ID")))
        .or_else(|| parse_livescore_string(entry.get("Aid")));
    if player_name.is_none() && player_id.is_none() && team_id.is_empty() {
        return;
    }
    let mut player_obj = serde_json::Map::new();
    if let Some(id) = player_id {
        player_obj.insert("id".into(), Value::String(id));
    }
    if let Some(name) = player_name {
        player_obj.insert("name".into(), Value::String(name));
    }
    let mut obj = serde_json::Map::new();
    obj.insert("event_type".into(), Value::String("goal".into()));
    obj.insert("minute".into(), Value::from(minute));
    if minute_added > 0 {
        obj.insert("minute_added".into(), Value::from(minute_added));
    }
    obj.insert("period".into(), Value::from(period));
    if !team_id.is_empty() {
        obj.insert("team_id".into(), Value::String(team_id.to_string()));
    }
    if !player_obj.is_empty() {
        obj.insert("player".into(), Value::Object(player_obj));
    }
    out.push(Value::Object(obj));
}

/// Converts LiveScore `incidents/soccer/{eid}` payloads into the normalized event
/// JSON shape consumed by `advance_event_baseline` and `watched_goal_notification`.
pub(super) fn parse_livescore_goal_events(
    payload: &Value,
    home_id: &str,
    away_id: &str,
) -> Vec<Value> {
    let mut out = Vec::new();
    let Some(incs) = payload.get("Incs").and_then(Value::as_object) else {
        return out;
    };
    let mut periods: Vec<(i64, &Vec<Value>)> = incs
        .iter()
        .filter_map(|(key, value)| {
            let period = key.trim().parse::<i64>().ok()?;
            let list = value.as_array()?;
            Some((period, list))
        })
        .collect();
    periods.sort_by_key(|(period, _)| *period);
    for (period, items) in periods {
        for item in items {
            collect_livescore_goal_incidents(&mut out, item, period, home_id, away_id);
        }
    }
    out
}

pub(super) fn teams_match_overlay(pitch_name: &str, live_name: &str) -> bool {
    let pitch_key = crate::sports::club_key(pitch_name);
    let live_key = crate::sports::club_key(live_name);
    !pitch_key.is_empty() && pitch_key == live_key
}

pub(super) fn match_in_live_window(m: &FlatMatch, now: i64) -> bool {
    let status = crate::sports::status(&[
        m.status.as_deref().unwrap_or(""),
        m.status_text.as_deref().unwrap_or(""),
    ]);
    if status == "live" {
        return true;
    }
    if matches!(status, "finished" | "cancelled" | "postponed") {
        return false;
    }
    let Some(kickoff) = m.time.as_deref().and_then(parse_time_ms) else {
        return false;
    };
    now >= kickoff - 15 * 60_000 && now <= kickoff + 210 * 60_000
}

fn livescore_row_matches_fixture(m: &FlatMatch, row: &LiveScoreOverlayRow, now: i64) -> bool {
    if !match_in_live_window(m, now) {
        return false;
    }
    let (Some(home), Some(away)) = (m.home.as_deref(), m.away.as_deref()) else {
        return false;
    };
    if !teams_match_overlay(home, &row.home) || !teams_match_overlay(away, &row.away) {
        return false;
    }
    if let (Some(pitch_lid), Some(live_lid)) = (m.league_id.as_deref(), row.league_id) {
        if pitch_lid != live_lid {
            return false;
        }
    }
    if let Some(pitch_kickoff) = m.time.as_deref().and_then(parse_time_ms) {
        let Some(live_kickoff) = row.kickoff_ms else {
            return false;
        };
        if (live_kickoff - pitch_kickoff).abs() > LIVESCORE_KICKOFF_TOLERANCE_MS {
            return false;
        }
    } else if let Some(live_kickoff) = row.kickoff_ms {
        if now < live_kickoff - 15 * 60_000 || now > live_kickoff + 210 * 60_000 {
            return false;
        }
    } else {
        return false;
    }
    true
}

pub(super) fn find_unique_livescore_row<'a>(
    m: &FlatMatch,
    live_rows: &'a [LiveScoreOverlayRow],
    now: i64,
) -> Option<&'a LiveScoreOverlayRow> {
    let mut matched = None;
    for row in live_rows {
        if livescore_row_matches_fixture(m, row, now) {
            if matched.is_some() {
                return None;
            }
            matched = Some(row);
        }
    }
    matched
}

pub(super) fn overlay_livescore_rows(
    matches: &mut [FlatMatch],
    live_rows: &[LiveScoreOverlayRow],
    fetched_at: &mut HashMap<String, i64>,
    fetched_ms: i64,
    now: i64,
) -> usize {
    let mut candidate_for_match: Vec<Option<usize>> = vec![None; matches.len()];
    let mut claims_per_live_row: Vec<usize> = vec![0; live_rows.len()];

    for (mi, m) in matches.iter().enumerate() {
        let mut found: Option<usize> = None;
        let mut ambiguous = false;
        for (ri, row) in live_rows.iter().enumerate() {
            if livescore_row_matches_fixture(m, row, now) {
                if found.is_some() {
                    ambiguous = true;
                    break;
                }
                found = Some(ri);
            }
        }
        if !ambiguous {
            if let Some(ri) = found {
                candidate_for_match[mi] = Some(ri);
                claims_per_live_row[ri] += 1;
            }
        }
    }

    let mut updated = 0usize;
    for (mi, m) in matches.iter_mut().enumerate() {
        let Some(ri) = candidate_for_match[mi] else {
            continue;
        };
        if claims_per_live_row[ri] != 1 {
            continue;
        }
        let row = &live_rows[ri];
        m.status = Some(if row.finished {
            "finished".into()
        } else {
            "inprogress".into()
        });
        m.status_text = Some(row.eps.clone());
        m.home_score = Some(Value::from(row.home_score));
        m.away_score = Some(Value::from(row.away_score));
        fetched_at.insert(m.id.clone(), fetched_ms);
        updated += 1;
    }
    updated
}

pub(crate) fn pitch_match(value: &Value) -> Option<FlatMatch> {
    let team = |side: &str, field: &str| {
        value
            .get(side)
            .and_then(|v| v.get(field))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    Some(FlatMatch {
        id: value.get("id")?.as_str()?.into(),
        home_id: team("home_team", "id")?,
        away_id: team("away_team", "id")?,
        home: team("home_team", "name"),
        away: team("away_team", "name"),
        home_image_url: team("home_team", "image_url"),
        away_image_url: team("away_team", "image_url"),
        home_score: value.get("score_home").cloned(),
        away_score: value.get("score_away").cloned(),
        status: value
            .get("status")
            .and_then(Value::as_str)
            .map(str::to_owned),
        status_text: None,
        time: value
            .get("time_utc")
            .and_then(Value::as_str)
            .filter(|s| s.contains('T') || s.len() >= 19)
            .map(str::to_owned),
        competition: value
            .get("league")
            .and_then(|l| l.get("name"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        league_id: value.get("league").and_then(|l| l.get("id")).and_then(|v| {
            v.as_str()
                .map(str::to_owned)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        }),
    })
}

pub(crate) fn favorite_ids(m: &FlatMatch, cfg: &PollConfig) -> Vec<String> {
    let mut out: Vec<String> = cfg
        .favorite_teams
        .iter()
        .filter(|t| t.id == m.home_id || t.id == m.away_id)
        .map(|t| t.id.clone())
        .collect();
    // Defaults may remain unresolved until the club catalogue loads. Once a
    // name has a Pitch ID, a different Pitch ID must never match its name.
    let unresolved = &cfg.prepared_favorites().unresolved;
    if !unresolved.is_empty() {
        let home_key = m
            .home
            .as_deref()
            .map(crate::sports::canonical_name)
            .unwrap_or_default();
        let away_key = m
            .away
            .as_deref()
            .map(crate::sports::canonical_name)
            .unwrap_or_default();
        for (name, fav_key) in unresolved {
            if (!home_key.is_empty() && home_key == *fav_key)
                || (!away_key.is_empty() && away_key == *fav_key)
            {
                out.push(name.clone());
            }
        }
    }
    out
}

pub(crate) fn score_text(v: &Option<Value>) -> String {
    match v {
        Some(Value::String(s)) => s
            .trim()
            .parse::<u64>()
            .map(|n| n.to_string())
            .unwrap_or_default(),
        Some(Value::Number(n)) => n.as_u64().map(|n| n.to_string()).unwrap_or_default(),
        _ => String::new(),
    }
}

pub(super) fn score_increased(old_home: &str, old_away: &str, home: &str, away: &str) -> bool {
    let (Ok(old_home), Ok(old_away), Ok(home), Ok(away)) = (
        old_home.parse::<u64>(),
        old_away.parse::<u64>(),
        home.parse::<u64>(),
        away.parse::<u64>(),
    ) else {
        return false;
    };
    home >= old_home && away >= old_away && (home > old_home || away > old_away)
}

pub(crate) fn canonical_status(m: &FlatMatch) -> (bool, bool, bool) {
    let status = crate::sports::status(&[
        m.status.as_deref().unwrap_or(""),
        m.status_text.as_deref().unwrap_or(""),
    ]);
    (
        status == "live",
        status == "finished",
        status == "scheduled",
    )
}

#[cfg(test)]
pub(super) fn is_favourite(team: &str, favorites: &[String]) -> bool {
    crate::sports::favorite_name(team, favorites)
}

pub(crate) fn match_label(m: &FlatMatch) -> String {
    let base = format!(
        "{} — {}",
        m.home.as_deref().unwrap_or("—"),
        m.away.as_deref().unwrap_or("—")
    );
    match m.competition.as_deref() {
        Some(c) if !c.is_empty() => format!("{base} · {c}"),
        _ => base,
    }
}

pub(crate) fn score_label(m: &FlatMatch) -> String {
    let home = {
        let t = score_text(&m.home_score);
        if t.is_empty() {
            "—".into()
        } else {
            t
        }
    };
    let away = {
        let t = score_text(&m.away_score);
        if t.is_empty() {
            "—".into()
        } else {
            t
        }
    };
    format!(
        "{} {} : {} {}",
        m.home.as_deref().unwrap_or("—"),
        home,
        away,
        m.away.as_deref().unwrap_or("—")
    )
}

/// Each day is independent. Stale, malformed or failed replies never enter
/// the alert baseline, while other fresh days remain usable.
#[derive(Default)]
pub(super) struct DailyBatch {
    pub(super) matches: HashMap<String, FlatMatch>,
    pub(super) fetched_at: HashMap<String, i64>,
    pub(super) latest_fetched_at: Option<i64>,
    pub(super) ambiguous: HashSet<String>,
    pub(super) failure: Option<crate::bridge::ApiFailure>,
    pub(super) fresh_days: usize,
}

pub(super) fn resolve_feed_fetched_at(
    fresh_days: usize,
    latest_batch_fetched_at: Option<i64>,
    prev_fetched_at: Option<&str>,
) -> Option<String> {
    if fresh_days == 0 {
        return prev_fetched_at.map(str::to_owned);
    }
    latest_batch_fetched_at
        .map(crate::cache::iso_utc_ms)
        .or_else(|| prev_fetched_at.map(str::to_owned))
}

impl DailyBatch {
    pub(super) fn add(
        &mut self,
        result: Result<crate::bridge::native::ApiReply, crate::bridge::ApiFailure>,
    ) {
        let reply = match result {
            Ok(reply) if !reply.stale => reply,
            Ok(reply) => {
                self.failure.get_or_insert_with(|| {
                    reply
                        .failure
                        .unwrap_or_else(|| crate::bridge::BridgeError::Upstream.failure())
                });
                return;
            }
            Err(error) => {
                self.failure.get_or_insert(error);
                return;
            }
        };
        let Some(payload) = reply.parse_payload() else {
            self.failure
                .get_or_insert_with(|| crate::bridge::BridgeError::BadPayload.failure());
            return;
        };
        let fetched_at = parse_time_ms(&reply.fetched_at);
        let data = payload.get("data").unwrap_or(&payload);
        let Some(list) = data.get("matches").and_then(Value::as_array) else {
            self.failure
                .get_or_insert_with(|| crate::bridge::BridgeError::BadPayload.failure());
            return;
        };
        self.fresh_days += 1;
        if let Some(timestamp) = fetched_at {
            self.latest_fetched_at = Some(
                self.latest_fetched_at
                    .map_or(timestamp, |prev| prev.max(timestamp)),
            );
        }
        for value in list {
            if let Some(m) = pitch_match(value) {
                if let Some(existing) = self.matches.get(&m.id) {
                    if canonical_status(existing) != canonical_status(&m)
                        || score_text(&existing.home_score) != score_text(&m.home_score)
                        || score_text(&existing.away_score) != score_text(&m.away_score)
                    {
                        self.ambiguous.insert(m.id.clone());
                        self.failure.get_or_insert_with(|| {
                            crate::bridge::BridgeError::BadPayload.failure()
                        });
                    }
                }
                if let Some(timestamp) = fetched_at {
                    self.fetched_at.insert(m.id.clone(), timestamp);
                } else {
                    self.fetched_at.remove(&m.id);
                }
                self.matches.insert(m.id.clone(), m);
            }
        }
    }
}

pub(super) fn selected_fixture_start(m: &FlatMatch, now: i64, lead: i64) -> Option<i64> {
    if !canonical_status(m).2 {
        return None;
    }
    let start = m.time.as_deref().and_then(parse_time_ms)?;
    (start > now && start - now <= lead).then_some(start)
}
