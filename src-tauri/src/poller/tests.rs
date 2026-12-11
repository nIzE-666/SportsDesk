use super::config::*;
use super::events::*;
use super::matching::*;
use super::watch::*;
use super::*;

#[test]
fn spoiler_hidden_matches_hold_back_result_alerts() {
    let cfg: PollConfig =
        serde_json::from_str(r#"{"enabled":true,"favorites":[],"hiddenResults":["m1"]}"#).unwrap();
    assert!(cfg.result_hidden("m1"));
    assert!(!cfg.result_hidden("m2"));
    assert!(!cfg.result_hidden(""));
    let legacy: PollConfig = serde_json::from_str(r#"{"enabled":true,"favorites":[]}"#).unwrap();
    assert!(legacy.hidden_results.is_empty());

    let mut goal = pending("goal|m1|event");
    goal.kind = "goal".into();
    goal.target = NotificationTarget::Favorite;
    assert!(hidden_by_spoiler(&goal, &cfg));
    let mut reminder = goal.clone();
    reminder.kind = "reminder".into();
    assert!(!hidden_by_spoiler(&reminder, &cfg));
    let mut watched = goal.clone();
    watched.key = "watch-goal|x".into();
    watched.target = NotificationTarget::Watch {
        match_id: "m1".into(),
        generation: 1,
    };
    assert!(hidden_by_spoiler(&watched, &cfg));
    let mut other = goal.clone();
    other.key = "goal|m2|event".into();
    assert!(!hidden_by_spoiler(&other, &cfg));
}

#[test]
fn pitch_ids_override_name_aliases_and_fixture_151_is_not_truncated() {
    let cfg = PollConfig {
        favorites: vec!["Arsenal".into()],
        favorite_teams: vec![FavoriteTeam {
            id: "t_senior".into(),
            name: "Arsenal".into(),
            league_id: Some("l_EPL".into()),
        }],
        ..Default::default()
    };
    let mut matches: Vec<_> = (0..150)
        .map(|i| FlatMatch {
            id: format!("m_{i}"),
            home_id: "t_youth".into(),
            home: Some("Arsenal".into()),
            ..Default::default()
        })
        .collect();
    matches.push(FlatMatch {
        id: "m_senior".into(),
        home_id: "t_senior".into(),
        home: Some("Arsenal".into()),
        ..Default::default()
    });
    let found: Vec<_> = matches
        .iter()
        .filter(|m| !favorite_ids(m, &cfg).is_empty())
        .collect();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].id, "m_senior");
    let unresolved = PollConfig {
        favorites: vec!["Arsenal".into()],
        ..Default::default()
    };
    assert!(favorite_ids(
        &FlatMatch {
            home: Some("Arsenal U21".into()),
            ..Default::default()
        },
        &unresolved
    )
    .is_empty());
}

fn flat(status: &str, home_score: &str, away_score: &str) -> FlatMatch {
    FlatMatch {
        home: Some("Arsenal".into()),
        away: Some("Chelsea".into()),
        home_score: Some(Value::String(home_score.into())),
        away_score: Some(Value::String(away_score.into())),
        status: Some(status.into()),
        status_text: None,
        time: Some("2026-10-21 18:00:00".into()),
        competition: Some("EPL".into()),
        ..Default::default()
    }
}

fn goal(minute: i64, added: i64, player: i64, team: i64) -> Value {
    serde_json::json!({
        "event_type": "goal",
        "minute": minute,
        "minute_added": added,
        "period": 1,
        "player": { "id": player, "name": format!("Player {player}") },
        "team_id": team
    })
}

#[test]
fn status_tokens_are_allowlist_based() {
    let m = flat("Halftime", "1", "0");
    let (live, finished, scheduled) = canonical_status(&m);
    assert!(live && !finished && !scheduled);
    let m = flat("FT", "2", "1");
    let (live, finished, _) = canonical_status(&m);
    assert!(finished && !live);
    let m = flat("Scheduled", "", "");
    let (_, finished, scheduled) = canonical_status(&m);
    assert!(scheduled && !finished);
}

#[test]
fn favourite_matching_tolerates_case_and_accents() {
    assert!(is_favourite("FC Arsenal", &["Arsenal".into()]));
    assert!(is_favourite(
        "Atletico de Madrid",
        &["Atletico Madrid".into()]
    ));
    assert!(!is_favourite("Wolves", &["Arsenal".into()]));
}

#[test]
fn time_parser_accepts_datetime_and_iso() {
    assert_eq!(
        parse_time_ms("2026-10-21 18:00:00"),
        parse_time_ms("2026-10-21T18:00:00Z")
    );
    assert!(parse_time_ms("2026-10-21 18:00:00").is_some());
    assert!(parse_time_ms("nonsense").is_none());
}

#[test]
fn snapshot_diff_emits_start_score_and_finish() {
    let next = flat("FT", "2", "1");
    let prev = LiveSnapshot {
        live: true,
        finished: false,
        home_score: "0".into(),
        away_score: "0".into(),
        status: Some("inprogress".into()),
        status_text: None,
    };
    let (nlive, nfinished, _) = canonical_status(&next);
    // Live -> finished while the score moved from 0:0 to 2:1.
    assert!(nfinished && !nlive);
    let home_score = score_text(&next.home_score);
    let score_changed = !home_score.is_empty() && home_score != prev.home_score;
    assert!(score_changed);
    assert!(!prev.finished);
}

#[test]
fn score_rollback_is_never_a_new_goal() {
    assert!(!score_increased("1", "0", "0", "0"));
    assert!(!score_increased("2", "0", "1", "1"));
    assert!(!score_increased("", "0", "1", "0"));
    assert!(score_increased("1", "0", "1", "1"));
}

#[test]
fn silent_baseline_disabled_archive_and_stale_transitions() {
    let mut watch = Watch::new("m1".into(), 1);
    let first = goal(10, 0, 10, 1);
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&first),
        false,
        true,
        true,
        Some(1),
        Some(0)
    )
    .is_empty());
    assert!(!watch.baseline_ready);
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&first),
        true,
        true,
        true,
        Some(1),
        Some(0)
    )
    .is_empty());
    assert!(watch.baseline_ready);
    let second = goal(20, 0, 7, 2);
    assert!(advance_event_baseline(
        &mut watch,
        &[first.clone(), second.clone()],
        true,
        true,
        false,
        Some(1),
        Some(1)
    )
    .is_empty());
    assert!(advance_event_baseline(
        &mut watch,
        &[first.clone(), second.clone()],
        true,
        true,
        true,
        Some(1),
        Some(1)
    )
    .is_empty());
    let third = goal(30, 0, 9, 1);
    let all = [first.clone(), second.clone(), third.clone()];
    assert!(
        advance_event_baseline(&mut watch, &all, false, true, true, Some(2), Some(1)).is_empty()
    );
    assert_eq!(
        advance_event_baseline(&mut watch, &all, true, true, true, Some(2), Some(1)).len(),
        1
    );
    assert!(
        advance_event_baseline(&mut watch, &all, true, true, true, Some(2), Some(1)).is_empty()
    );
    let archived = [first, second, third, goal(50, 0, 8, 2)];
    assert!(
        advance_event_baseline(&mut watch, &archived, true, false, true, Some(2), Some(2))
            .is_empty()
    );
}

#[test]
fn incomplete_event_lists_never_turn_old_goals_into_new_alerts() {
    let mut watch = Watch::new("m1".into(), 1);
    let old = goal(10, 0, 10, 1);
    let new = goal(20, 0, 20, 1);
    assert!(advance_event_baseline(&mut watch, &[], true, true, true, Some(1), Some(0)).is_empty());
    assert!(!watch.baseline_ready);
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&old),
        true,
        true,
        true,
        Some(1),
        Some(0)
    )
    .is_empty());
    assert!(watch.baseline_ready);
    // The score advanced before the event list caught up; keep the old baseline.
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&old),
        true,
        true,
        true,
        Some(2),
        Some(0)
    )
    .is_empty());
    assert_eq!(watch.event_home_score, Some(1));
    assert_eq!(
        advance_event_baseline(
            &mut watch,
            &[old.clone(), new.clone()],
            true,
            true,
            true,
            Some(2),
            Some(0)
        ),
        vec![WatchedGoal::Event(new.clone())]
    );
    // An event identity correction with no score change is not a goal.
    let corrected = goal(20, 0, 21, 1);
    assert!(advance_event_baseline(
        &mut watch,
        &[old, corrected],
        true,
        true,
        true,
        Some(2),
        Some(0)
    )
    .is_empty());
}

fn raw_json(value: Value) -> Box<serde_json::value::RawValue> {
    serde_json::value::RawValue::from_string(serde_json::to_string(&value).unwrap()).unwrap()
}

fn day_reply(stale: bool, matches: Vec<Value>) -> crate::bridge::native::ApiReply {
    crate::bridge::native::ApiReply {
        payload: raw_json(serde_json::json!({"data": {"matches": matches}})),
        source: "pitch".into(),
        fetched_at: "2026-10-27T00:00:00Z".into(),
        stale,
        failure: stale.then(|| crate::bridge::BridgeError::Unauthorized.failure()),
    }
}

fn day_match(id: &str, score: i64) -> Value {
    serde_json::json!({
        "id": id, "home_team": {"id": "home"}, "away_team": {"id": "away"},
        "score_home": score, "score_away": 0, "status": "live"
    })
}

#[test]
fn failed_and_stale_days_do_not_block_fresh_days() {
    let mut batch = DailyBatch::default();
    batch.add(Err(crate::bridge::BridgeError::NotFound.failure()));
    batch.add(Ok(day_reply(false, vec![day_match("fresh", 1)])));
    batch.add(Ok(day_reply(true, vec![day_match("stale", 2)])));
    assert_eq!(batch.fresh_days, 1);
    assert!(batch.matches.contains_key("fresh"));
    assert!(!batch.matches.contains_key("stale"));
    assert!(batch.failure.is_some());
}

#[test]
fn conflicting_fresh_days_do_not_enter_alert_baselines() {
    let mut batch = DailyBatch::default();
    batch.add(Ok(day_reply(false, vec![day_match("shared", 1)])));
    batch.add(Ok(day_reply(
        false,
        vec![day_match("shared", 0), day_match("other", 2)],
    )));
    assert!(batch.ambiguous.contains("shared"));
    assert!(!batch.ambiguous.contains("other"));
    assert!(batch.failure.is_some());
}

fn pending(key: &str) -> PendingNotification {
    PendingNotification {
        kind: "goal".into(),
        key: key.into(),
        title: "Goal".into(),
        body: "1:0".into(),
        ids: vec!["home".into()],
        team_names: Vec::new(),
        score_dedup: None,
        score_batch: None,
        target: NotificationTarget::Favorite,
        created_at: now_ms(),
        sequence: None,
    }
}

#[test]
fn selected_reminders_require_a_scheduled_fixture_and_expire_at_kickoff() {
    let m = flat("Scheduled", "", "");
    let start = parse_time_ms(m.time.as_deref().unwrap()).unwrap();
    assert_eq!(selected_fixture_start(&m, start - 1, 900_000), Some(start));
    assert_eq!(selected_fixture_start(&m, start, 900_000), None);
    assert_eq!(selected_fixture_start(&m, start - 900_001, 900_000), None);
    let moved = flat("Postponed", "", "");
    assert_eq!(selected_fixture_start(&moved, start - 1, 900_000), None);

    let mut cfg = PollConfig {
        enabled: true,
        f1_reminders: false,
        ..Default::default()
    };
    let mut item = pending("reminder|m|start");
    item.kind = "reminder".into();
    item.target = NotificationTarget::Fixture {
        match_id: "m".into(),
        start,
    };
    assert!(!pending_allowed(&item, &cfg, None, start - 1));
    cfg.football_reminders.insert("m".into(), "league".into());
    assert!(pending_allowed(&item, &cfg, None, start - 1));
    assert!(!pending_allowed(&item, &cfg, None, start));
    cfg.f1_reminder_ids.push("2026|21|qualifying".into());
    assert!(cfg.includes_f1_reminder("2026|21|qualifying"));
    assert!(!cfg.includes_f1_reminder("2026|21|race"));
}

#[test]
fn failed_football_delivery_survives_reload_and_success_is_deduplicated() {
    let cache = crate::cache::Cache::open_in_memory();
    let mut queue = NotificationQueue::load(&cache);
    queue.enqueue(&cache, pending("score|m|1|0"));
    assert!(!queue.attempt(&cache, "score|m|1|0", true, || false));
    assert!(!DedupStore { cache: &cache }.seen("score|m|1|0"));
    let mut reloaded = NotificationQueue::load(&cache);
    assert!(reloaded.attempt(&cache, "score|m|1|0", true, || true));
    assert!(DedupStore { cache: &cache }.seen("score|m|1|0"));
    let mut after_delivery = NotificationQueue::load(&cache);
    after_delivery.enqueue(&cache, pending("score|m|1|0"));
    assert!(after_delivery.pending.is_empty());
    assert!(!after_delivery.attempt(&cache, "score|m|1|0", true, || panic!("duplicate delivery")));
}

#[test]
fn denied_delivery_discards_pending_item_without_sending() {
    let cache = crate::cache::Cache::open_in_memory();
    let mut queue = NotificationQueue::load(&cache);
    queue.enqueue(&cache, pending("start|m"));
    assert!(!queue.attempt(&cache, "start|m", false, || panic!("delivery was denied")));
    assert!(NotificationQueue::load(&cache).pending.is_empty());
}

#[test]
fn settings_and_key_changes_keep_only_still_eligible_pending_notifications() {
    let poller = Poller::new(Arc::new(AppStateInner {
        client: crate::bridge::http_client().unwrap(),
        cache: crate::cache::Cache::open_in_memory(),
        concurrency: crate::bridge::Concurrency::new(),
    }));
    let team = |id: &str| FavoriteTeam {
        id: id.into(),
        name: id.into(),
        league_id: None,
    };
    let mut cfg = PollConfig {
        enabled: true,
        favorite_teams: vec![team("home"), team("removed")],
        ..Default::default()
    };
    poller.set_config(cfg.clone());
    let generation = poller.watch_match("watched");
    poller.queue_notification(pending("keep"));
    let mut removed = pending("removed");
    removed.ids = vec!["removed".into()];
    poller.queue_notification(removed);
    let mut watched = pending("watch");
    watched.ids = vec!["other".into()];
    watched.target = NotificationTarget::Watch {
        match_id: "watched".into(),
        generation,
    };
    poller.queue_notification(watched);

    cfg.f1_reminders = false;
    poller.set_config(cfg.clone());
    assert_eq!(poller.notifications.lock().unwrap().pending.len(), 3);
    let current_generation = poller.watch_match("watched");
    assert!(current_generation > generation);
    assert!(matches!(
        poller.notifications.lock().unwrap().pending["watch"].target,
        NotificationTarget::Watch { generation, .. } if generation == current_generation
    ));

    poller.settings_changed(); // Pitch API key change.
    assert_eq!(poller.notifications.lock().unwrap().pending.len(), 3);
    assert_eq!(
        NotificationQueue::load(&poller.state.cache).pending.len(),
        3
    );
    cfg.favorite_teams.retain(|team| team.id != "removed");
    poller.set_config(cfg.clone());
    let keys = || {
        poller
            .notifications
            .lock()
            .unwrap()
            .pending
            .keys()
            .cloned()
            .collect::<HashSet<_>>()
    };
    assert_eq!(
        keys(),
        ["keep".into(), "watch".into()].into_iter().collect()
    );

    let mut name_match = pending("name_match");
    name_match.ids = vec!["unresolved".into()];
    name_match.team_names = vec!["Arsenal".into()];
    name_match.target = NotificationTarget::Watch {
        match_id: "watched".into(),
        generation: poller.watch_match("watched"),
    };
    poller.queue_notification(name_match);
    cfg.favorites.push("Arsenal".into());
    poller.set_config(cfg.clone());
    assert_eq!(
        keys(),
        ["keep".into(), "watch".into()].into_iter().collect()
    );

    poller.unwatch_match();
    poller.watch_match("watched");
    poller.settings_changed();
    assert_eq!(keys(), ["keep".into()].into_iter().collect());
    cfg.policy.events.goals = false;
    poller.set_config(cfg);
    assert!(keys().is_empty());
    assert!(NotificationQueue::load(&poller.state.cache)
        .pending
        .is_empty());
}

#[test]
fn corrected_event_snapshot_replaces_stale_keys_without_duplicate_delivery() {
    let mut watch = Watch::new("m".into(), 1);
    let scored = goal(12, 0, 1, 1);
    assert!(advance_event_baseline(&mut watch, &[], true, true, true, Some(0), Some(0)).is_empty());
    assert_eq!(
        advance_event_baseline(
            &mut watch,
            std::slice::from_ref(&scored),
            true,
            true,
            true,
            Some(1),
            Some(0)
        ),
        vec![WatchedGoal::Event(scored.clone())]
    );
    let key = format!("goal|m|{}", event_key(&scored).unwrap());
    let cache = crate::cache::Cache::open_in_memory();
    let mut queue = NotificationQueue::load(&cache);
    queue.enqueue(&cache, pending(&key));
    assert!(queue.attempt(&cache, &key, true, || true));

    assert!(advance_event_baseline(&mut watch, &[], true, true, true, Some(0), Some(0)).is_empty());
    assert!(!watch.event_keys.contains(&event_key(&scored).unwrap()));
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&scored),
        true,
        true,
        true,
        Some(1),
        Some(0)
    )
    .is_empty());
    queue.enqueue(&cache, pending(&key));
    assert!(
        queue.pending.is_empty(),
        "a restored goal must not be delivered twice"
    );
}

#[test]
fn corrected_old_goal_does_not_hide_an_unseen_goal_or_replay_the_old_one() {
    let mut watch = Watch::new("m".into(), 1);
    let old = goal(10, 0, 1, 1);
    let correction = goal(10, 0, 2, 1);
    let genuinely_new = goal(20, 0, 3, 1);
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&old),
        true,
        true,
        true,
        Some(1),
        Some(0)
    )
    .is_empty());
    assert!(advance_event_baseline(
        &mut watch,
        std::slice::from_ref(&correction),
        true,
        true,
        true,
        Some(1),
        Some(0)
    )
    .is_empty());
    assert!(!watch.event_keys.contains(&event_key(&old).unwrap()));
    assert_eq!(
        advance_event_baseline(
            &mut watch,
            &[old, correction, genuinely_new.clone()],
            true,
            true,
            true,
            Some(3),
            Some(0)
        ),
        vec![WatchedGoal::Event(genuinely_new)]
    );
}

#[test]
fn simultaneous_goal_correction_and_new_goal_produces_one_score_alert() {
    let mut watch = Watch::new("m".into(), 1);
    let old = goal(10, 0, 1, 1);
    let corrected = goal(10, 0, 2, 1);
    let new = goal(20, 0, 3, 1);
    assert!(
        advance_event_baseline(&mut watch, &[old], true, true, true, Some(1), Some(0)).is_empty()
    );
    let changes = [corrected, new];
    let alerts = advance_event_baseline(&mut watch, &changes, true, true, true, Some(2), Some(0));
    assert_eq!(alerts, vec![WatchedGoal::Score { home: 2, away: 0 }]);
    let (key, title, body) = watched_goal_notification(&alerts[0], "m", "Home", "Away", 0).unwrap();
    assert_eq!(key, "score|m|2|0");
    assert_eq!(title, "Изменение счёта");
    assert_eq!(body, "Home 2 : 0 Away");
    assert!(
        advance_event_baseline(&mut watch, &changes, true, true, true, Some(2), Some(0)).is_empty()
    );
}

#[test]
fn named_and_score_alerts_share_dedup_in_both_delivery_orders() {
    for score_first in [true, false] {
        let cache = crate::cache::Cache::open_in_memory();
        let mut queue = NotificationQueue::load(&cache);
        let score_key = "score|m|2|0";
        let score = pending(score_key);
        let mut named = pending("goal|m|event");
        named.score_dedup = Some(score_key.into());
        named.score_batch = Some("batch".into());
        let (first, second) = if score_first {
            (score, named)
        } else {
            (named, score)
        };
        let first_key = first.key.clone();
        queue.enqueue(&cache, first);
        assert!(queue.attempt(&cache, &first_key, true, || true));
        queue.enqueue(&cache, second);
        assert!(queue.pending.is_empty());
    }

    // Different goals from the same complete observation are queued
    // together before any can mark their common score as delivered.
    let cache = crate::cache::Cache::open_in_memory();
    let mut queue = NotificationQueue::load(&cache);
    for key in ["goal|m|first", "goal|m|second"] {
        let mut item = pending(key);
        item.score_dedup = Some("score|m|2|0".into());
        item.score_batch = Some("batch".into());
        queue.enqueue(&cache, item);
    }
    assert!(queue.attempt(&cache, "goal|m|first", true, || true));
    assert!(queue.attempt(&cache, "goal|m|second", true, || true));

    let cfg = PollConfig {
        enabled: true,
        favorite_teams: vec![FavoriteTeam {
            id: "home".into(),
            name: "Home".into(),
            league_id: None,
        }],
        ..Default::default()
    };
    assert!(cfg.policy.events.goals);
    let mut watched = pending("goal|m|event");
    watched.target = NotificationTarget::Watch {
        match_id: "m".into(),
        generation: 1,
    };
    assert!(!pending_allowed(
        &watched,
        &cfg,
        Some(&Watch::new("m".into(), 1)),
        now_ms()
    ));
    assert!(pending_allowed(
        &pending("score|m|2|0"),
        &cfg,
        None,
        now_ms()
    ));
}

#[test]
fn prequeued_score_and_named_notifications_coalesce_in_both_orders() {
    for score_first in [true, false] {
        let cache = crate::cache::Cache::open_in_memory();
        let mut queue = NotificationQueue::load(&cache);
        let score = "score|m|2|0";
        queue.enqueue(&cache, pending(score));
        for key in ["goal|m|first", "goal|m|second"] {
            let mut item = pending(key);
            item.score_dedup = Some(score.into());
            item.score_batch = Some("same-complete-snapshot".into());
            queue.enqueue(&cache, item);
        }
        assert_eq!(queue.pending.len(), 3);
        // Reopen the queue before and after the first send to exercise
        // persisted pending items and the persisted receipt provenance.
        let mut queue = NotificationQueue::load(&cache);
        if score_first {
            assert!(queue.attempt(&cache, score, true, || true));
            let mut queue = NotificationQueue::load(&cache);
            for key in ["goal|m|first", "goal|m|second"] {
                assert!(!queue.attempt(&cache, key, true, || panic!("duplicate named alert")));
            }
            assert!(queue.pending.is_empty());
        } else {
            assert!(queue.attempt(&cache, "goal|m|first", true, || true));
            let mut queue = NotificationQueue::load(&cache);
            assert!(!queue.attempt(&cache, score, true, || panic!("duplicate score alert")));
            assert!(queue.attempt(&cache, "goal|m|second", true, || true));
            assert!(queue.pending.is_empty());
            let mut other_batch = pending("goal|m|third");
            other_batch.score_dedup = Some(score.into());
            other_batch.score_batch = Some("different-snapshot".into());
            queue.enqueue(&cache, other_batch);
            assert!(queue.pending.is_empty());
        }
    }
}

#[test]
fn runtime_delivery_uses_enqueue_order_after_failure_and_reload() {
    let cache = crate::cache::Cache::open_in_memory();
    let mut queue = NotificationQueue::load(&cache);
    let now = now_ms();
    let keys = ["score|m|1|0", "score|m|2|0", "goal|m|z", "goal|m|a"];
    for (index, key) in keys.iter().enumerate() {
        let mut item = pending(key);
        // A wall-clock change or same-millisecond events must not reorder
        // later enqueues or reverse two goals from the same observation.
        item.created_at = now - index as i64;
        queue.enqueue(&cache, item);
    }
    let mut attempted = Vec::new();
    let delivered = queue.process(
        &cache,
        |_| true,
        |_| true,
        |item| {
            attempted.push(item.key.clone());
            false
        },
    );
    assert!(delivered.is_empty());
    assert_eq!(attempted, vec![keys[0]]);
    assert_eq!(queue.pending.len(), keys.len());

    let mut restored = NotificationQueue::load(&cache);
    let mut sent = Vec::new();
    let delivered = restored.process(
        &cache,
        |_| true,
        |_| true,
        |item| {
            sent.push(item.key.clone());
            true
        },
    );
    assert_eq!(sent, keys);
    assert_eq!(
        delivered
            .iter()
            .map(|item| item.key.as_str())
            .collect::<Vec<_>>(),
        keys
    );
    assert!(restored.pending.is_empty());
    let mut empty_reloaded = NotificationQueue::load(&cache);
    assert_eq!(empty_reloaded.last_sequence, 4);
    empty_reloaded.enqueue(&cache, pending("next"));
    assert_eq!(empty_reloaded.pending["next"].sequence, Some(5));
    empty_reloaded.enqueue(&cache, pending("next"));
    assert_eq!(empty_reloaded.last_sequence, 5);
    assert_eq!(
        NotificationQueue::load(&cache).pending["next"].sequence,
        Some(5)
    );
}

#[test]
fn legacy_pending_entries_have_stable_timestamp_and_key_order() {
    let cache = crate::cache::Cache::open_in_memory();
    let mut later = pending("legacy-z");
    let mut earlier = pending("legacy-b");
    let mut tied = pending("legacy-a");
    let now = now_ms();
    later.created_at = now;
    earlier.created_at = now - 1;
    tied.created_at = now - 1;
    let mut legacy = serde_json::to_value(vec![later, earlier, tied]).unwrap();
    for item in legacy.as_array_mut().unwrap() {
        item.as_object_mut().unwrap().remove("sequence");
    }
    cache
        .put(PENDING_SOURCE, PENDING_PATH, &legacy, now)
        .unwrap();
    let mut queue = NotificationQueue::load(&cache);
    let mut new = pending("new");
    new.created_at = now - 2;
    queue.enqueue(&cache, new);
    let mut restored = NotificationQueue::load(&cache);
    let mut sent = Vec::new();
    restored.process(
        &cache,
        |_| true,
        |_| true,
        |item| {
            sent.push(item.key.clone());
            true
        },
    );
    assert_eq!(sent, ["legacy-a", "legacy-b", "legacy-z", "new"]);
}

#[test]
fn in_memory_score_receipt_suppresses_generic_after_failed_cache_write() {
    let cache = crate::cache::Cache::open_in_memory();
    let mut queue = NotificationQueue::load(&cache);
    let score = "score|m|2|0";
    queue.score_sent.insert(
        score.into(),
        ScoreReceipt::Named {
            batch: Some("batch".into()),
        },
    );
    queue.enqueue(&cache, pending(score));
    assert!(queue.pending.is_empty());
    let mut peer = pending("goal|m|peer");
    peer.score_dedup = Some(score.into());
    peer.score_batch = Some("batch".into());
    queue.enqueue(&cache, peer);
    assert!(queue.pending.contains_key("goal|m|peer"));
}

#[test]
fn score_epoch_survives_restart_and_old_source_cannot_undo_a_correction() {
    let cache = crate::cache::Cache::open_in_memory();
    let mut tracker = ScoreTracker::default();
    let mut watch = Watch::new("m".into(), 1);
    assert_eq!(tracker.observe(&cache, "m", 0, 0, 10), Some((0, false)));
    assert!(advance_event_baseline(&mut watch, &[], true, true, true, Some(0), Some(0)).is_empty());
    let a = goal(10, 0, 1, 1);
    assert_eq!(tracker.observe(&cache, "m", 1, 0, 20), Some((0, false)));
    let first = advance_event_baseline(&mut watch, &[a], true, true, true, Some(1), Some(0));
    let (key_a, title_a, body_a) =
        watched_goal_notification(&first[0], "m", "Home", "Away", 0).unwrap();
    let at = now_ms();
    assert!(cache
        .insert_event(&watched_event(&key_a, &title_a, &body_a, "m", None, at), at)
        .unwrap());
    let mut queue = NotificationQueue::load(&cache);
    let mut item_a = pending(&key_a);
    item_a.score_dedup = Some(score_key("m", 1, 0, 0));
    item_a.score_batch = Some(goal_batch(&watch.event_keys));
    queue.enqueue(&cache, item_a);
    assert!(queue.attempt(&cache, &key_a, true, || true));

    // The global endpoint sees the rollback first. A delayed detail
    // endpoint cannot undo it, even after the tracker is recreated.
    assert_eq!(tracker.observe(&cache, "m", 0, 0, 30), Some((1, true)));
    assert!(advance_event_baseline(&mut watch, &[], true, true, true, Some(0), Some(0)).is_empty());
    let mut restarted = ScoreTracker::default();
    assert_eq!(restarted.observe(&cache, "m", 1, 0, 20), None);
    assert_eq!(restarted.observe(&cache, "m", 1, 0, 30), None);
    assert_eq!(restarted.observe(&cache, "m", 0, 0, 40), Some((1, false)));
    assert_eq!(restarted.observe(&cache, "m", 1, 0, 50), Some((1, false)));
    assert_ne!(score_key("m", 1, 0, 0), score_key("m", 1, 0, 1));

    let b = goal(20, 0, 2, 1);
    let second = advance_event_baseline(&mut watch, &[b], true, true, true, Some(1), Some(0));
    let (key_b, title_b, body_b) =
        watched_goal_notification(&second[0], "m", "Home", "Away", 1).unwrap();
    assert!(cache
        .insert_event(
            &watched_event(&key_b, &title_b, &body_b, "m", None, at + 1),
            at + 1
        )
        .unwrap());
    let mut item_b = pending(&key_b);
    item_b.score_dedup = Some(score_key("m", 1, 0, 1));
    item_b.score_batch = Some(goal_batch(&watch.event_keys));
    queue.enqueue(&cache, item_b);
    assert!(queue.attempt(&cache, &key_b, true, || true));
    assert_eq!(cache.list_events(at + 1).unwrap().len(), 2);

    // Neutral score events likewise have distinct event-center IDs.
    let first_score = watched_event(&score_key("m", 1, 0, 0), "Score", "1:0", "m", None, at + 2);
    let second_score = watched_event(&score_key("m", 1, 0, 1), "Score", "1:0", "m", None, at + 3);
    assert!(cache.insert_event(&first_score, at + 2).unwrap());
    assert!(cache.insert_event(&second_score, at + 3).unwrap());
    assert_eq!(cache.list_events(at + 3).unwrap().len(), 4);
}

#[test]
fn complete_score_correction_cancels_only_removed_watch_goals() {
    let poller = Poller::new(Arc::new(AppStateInner {
        client: crate::bridge::http_client().unwrap(),
        cache: crate::cache::Cache::open_in_memory(),
        concurrency: crate::bridge::Concurrency::new(),
    }));
    let generation = poller.watch_match("m");
    let first = event_key(&goal(12, 0, 1, 1)).unwrap();
    let removed = event_key(&goal(13, 0, 2, 1)).unwrap();
    for identity in [&first, &removed] {
        let mut item = pending(&format!("goal|m|{identity}"));
        item.target = NotificationTarget::Watch {
            match_id: "m".into(),
            generation,
        };
        poller.queue_notification(item);
    }
    for score in [1, 2] {
        let mut item = pending(&format!("score|m|{score}|0"));
        item.target = NotificationTarget::Watch {
            match_id: "m".into(),
            generation,
        };
        poller.queue_notification(item);
    }
    poller.queue_notification(pending("favorite"));
    poller.reconcile_watched_notifications(
        "m",
        generation,
        &[first.clone()].into_iter().collect(),
        Some(1),
        Some(0),
        0,
    );
    let queue = poller.notifications.lock().unwrap();
    assert!(queue.pending.contains_key(&format!("goal|m|{first}")));
    assert!(!queue.pending.contains_key(&format!("goal|m|{removed}")));
    assert!(queue.pending.contains_key("score|m|1|0"));
    assert!(!queue.pending.contains_key("score|m|2|0"));
    assert!(queue.pending.contains_key("favorite"));
    assert_eq!(
        NotificationQueue::load(&poller.state.cache).pending.len(),
        3
    );
}

#[test]
fn distinct_added_time_goals_have_distinct_keys() {
    let a = event_key(&goal(45, 2, 10, 1)).unwrap();
    let b = event_key(&goal(45, 5, 10, 1)).unwrap();
    assert_ne!(a, b);
    let baseline: HashSet<String> = [a].into_iter().collect();
    let diffs = diff_event_keys(&[goal(45, 5, 10, 1)], &baseline);
    assert_eq!(diffs.len(), 1);
}

#[test]
fn generation_survives_unwatch_rewatch() {
    let poller = Poller::new(Arc::new(AppStateInner {
        client: crate::bridge::http_client().unwrap(),
        cache: crate::cache::Cache::open_in_memory(),
        concurrency: crate::bridge::Concurrency::new(),
    }));
    let first = poller.watch_match("m1");
    poller.unwatch_match();
    let second = poller.watch_match("m1");
    assert!(second > first);
    poller.set_config(PollConfig {
        enabled: true,
        favorites: Vec::new(),
        ..PollConfig::default()
    });
    let third = poller.watch_match("m1");
    assert!(third > second);
}

#[test]
fn events_retry_policy() {
    // Live: always retry (events endpoint may lag the score).
    assert!(should_fetch_events(true, false));
    // Non-live: only when the score moved.
    assert!(should_fetch_events(false, true));
    assert!(!should_fetch_events(false, false));
}

#[test]
fn nonretryable_background_failures_still_get_bounded_retries() {
    let failure = crate::bridge::BridgeError::Unauthorized.failure();
    assert!(!failure.retryable);
    let mut pause = BASE_TICK;
    for _ in 0..10 {
        pause = retry_delay(pause, BASE_TICK, MAX_TICK, Some(&failure));
    }
    assert_eq!(pause, MAX_TICK);
    assert_eq!(retry_delay(pause, BASE_TICK, MAX_TICK, None), BASE_TICK);
    let now = Instant::now();
    let blocked = Some((3, now + MAX_TICK));
    assert!(path_is_blocked(blocked, 3, now));
    assert!(!path_is_blocked(blocked, 3, now + MAX_TICK));
    assert!(!path_is_blocked(blocked, 4, now));
}

#[test]
fn livescore_overlay_updates_live_scores_without_overwriting_finished_matches() {
    let now = parse_time_ms("2026-10-27T19:15:00Z").unwrap();
    let payload = serde_json::json!({
        "Stages": [{
            "CompD": "England",
            "CompN": "Premier League",
            "Events": [
                {
                    "Eid": "1793599",
                    "Esd": 20261027180000_i64,
                    "Eps": "67'",
                    "T1": [{ "Nm": "Arsenal" }],
                    "T2": [{ "Nm": "Chelsea" }],
                    "Tr1": "2",
                    "Tr2": "1"
                },
                {
                    "Eid": "1793600",
                    "Esd": 20261027200000_i64,
                    "Eps": "NS",
                    "T1": [{ "Nm": "Everton" }],
                    "T2": [{ "Nm": "Fulham" }],
                    "Tr1": "0",
                    "Tr2": "0"
                }
            ]
        }]
    });
    let rows = parse_livescore_live_snapshot(&payload);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].eid.as_deref(), Some("1793599"));
    assert_eq!(rows[0].league_id, Some("l_4WFCIZ"));
    assert_eq!(rows[0].eps, "67'");
    assert_eq!(rows[0].home_score, 2);
    assert_eq!(rows[0].away_score, 1);

    let mut matches = vec![
        FlatMatch {
            id: "m_live".into(),
            home: Some("Arsenal".into()),
            away: Some("Chelsea".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_4WFCIZ".into()),
            ..FlatMatch::default()
        },
        FlatMatch {
            id: "m_done".into(),
            home: Some("Arsenal".into()),
            away: Some("Chelsea".into()),
            status: Some("finished".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_4WFCIZ".into()),
            home_score: Some(Value::from(3)),
            away_score: Some(Value::from(0)),
            ..FlatMatch::default()
        },
    ];
    let mut fetched_at = HashMap::new();
    let updated = overlay_livescore_rows(&mut matches, &rows, &mut fetched_at, 123_456, now);
    assert_eq!(updated, 1);
    assert_eq!(matches[0].status.as_deref(), Some("inprogress"));
    assert_eq!(matches[0].status_text.as_deref(), Some("67'"));
    assert_eq!(matches[0].home_score, Some(Value::from(2)));
    assert_eq!(matches[0].away_score, Some(Value::from(1)));
    assert_eq!(fetched_at.get("m_live"), Some(&123_456));
    assert_eq!(matches[1].status.as_deref(), Some("finished"));
    assert_eq!(matches[1].home_score, Some(Value::from(3)));
}

#[test]
fn livescore_overlay_rejects_mismatched_kickoff_competition_and_ambiguous_pairs() {
    let now = parse_time_ms("2026-10-27T19:15:00Z").unwrap();
    let rows = parse_livescore_live_snapshot(&serde_json::json!({
        "Stages": [
            {
                "CompD": "England",
                "CompN": "Premier League",
                "Events": [
                    {
                        "Eid": "1001",
                        "Esd": 20261027180000_i64,
                        "Eps": "55'",
                        "T1": [{ "Nm": "Arsenal" }],
                        "T2": [{ "Nm": "Chelsea" }],
                        "Tr1": "1",
                        "Tr2": "0"
                    }
                ]
            },
            {
                "CompD": "UEFA",
                "CompN": "Champions League",
                "Events": [
                    {
                        "Eid": "2001",
                        "Esd": 20261027180000_i64,
                        "Eps": "40'",
                        "T1": [{ "Nm": "Real Madrid" }],
                        "T2": [{ "Nm": "Barcelona" }],
                        "Tr1": "2",
                        "Tr2": "2"
                    },
                    {
                        "Eid": "2002",
                        "Esd": 20261027183000_i64,
                        "Eps": "10'",
                        "T1": [{ "Nm": "Real Madrid" }],
                        "T2": [{ "Nm": "Barcelona" }],
                        "Tr1": "0",
                        "Tr2": "0"
                    }
                ]
            }
        ]
    }));

    let mut matches = vec![
        // Same teams, scheduled tomorrow (> 4h away and outside live window).
        FlatMatch {
            id: "m_tomorrow".into(),
            home: Some("Arsenal".into()),
            away: Some("Chelsea".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-28T18:00:00Z".into()),
            league_id: Some("l_4WFCIZ".into()),
            ..FlatMatch::default()
        },
        // Same teams and kickoff, but different known competition (LaLiga vs Premier League).
        FlatMatch {
            id: "m_wrong_comp".into(),
            home: Some("Arsenal".into()),
            away: Some("Chelsea".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_0ErfuF".into()),
            ..FlatMatch::default()
        },
        // Two LiveScore rows match the same pair inside the kickoff window -> ambiguous.
        FlatMatch {
            id: "m_ambig_live".into(),
            home: Some("Real Madrid".into()),
            away: Some("Barcelona".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_0bfbkO".into()),
            ..FlatMatch::default()
        },
    ];
    let mut fetched_at = HashMap::new();
    assert_eq!(
        overlay_livescore_rows(&mut matches, &rows, &mut fetched_at, 555, now),
        0
    );
    assert!(fetched_at.is_empty());
    assert!(find_unique_livescore_row(&matches[2], &rows, now).is_none());

    // Two Pitch fixtures claiming the exact same LiveScore row -> neither overlaid.
    let mut dup_pitch = vec![
        FlatMatch {
            id: "m_a".into(),
            home: Some("Arsenal".into()),
            away: Some("Chelsea".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_4WFCIZ".into()),
            ..FlatMatch::default()
        },
        FlatMatch {
            id: "m_b".into(),
            home: Some("Arsenal".into()),
            away: Some("Chelsea".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:05:00Z".into()),
            league_id: Some("l_4WFCIZ".into()),
            ..FlatMatch::default()
        },
    ];
    assert_eq!(
        overlay_livescore_rows(&mut dup_pitch, &rows, &mut fetched_at, 555, now),
        0
    );
    assert!(dup_pitch.iter().all(|m| m.home_score.is_none()));
}

#[test]
fn livescore_fresh_reply_timestamp_rejects_stale_and_invalid_dates() {
    let stale = crate::bridge::native::ApiReply {
        payload: raw_json(serde_json::json!({})),
        source: "livescore".into(),
        fetched_at: "2026-10-27T19:15:00Z".into(),
        stale: true,
        failure: None,
    };
    assert_eq!(fresh_reply_timestamp(&stale), None);

    let bad_date = crate::bridge::native::ApiReply {
        payload: raw_json(serde_json::json!({})),
        source: "livescore".into(),
        fetched_at: "not-a-timestamp".into(),
        stale: false,
        failure: None,
    };
    assert_eq!(fresh_reply_timestamp(&bad_date), None);

    let fresh = crate::bridge::native::ApiReply {
        payload: raw_json(serde_json::json!({})),
        source: "livescore".into(),
        fetched_at: "2026-10-27T19:15:00Z".into(),
        stale: false,
        failure: None,
    };
    assert_eq!(
        fresh_reply_timestamp(&fresh),
        parse_time_ms("2026-10-27T19:15:00Z")
    );
}

#[test]
fn livescore_incidents_drive_watch_baseline_named_goals_and_score_correction() {
    let mut watch = Watch::new("m_watch".into(), 1);
    let inc_1_0 = serde_json::json!({
        "Incs": {
            "1": [
                {
                    "Incs": [
                        { "IT": 36, "Min": 22, "Nm": 1, "Pid": "p1", "Pn": "Bukayo Saka" },
                        { "IT": 63, "Min": 22, "Nm": 1, "Pid": "p2", "Pn": "Martin Odegaard" }
                    ]
                },
                { "IT": 43, "Min": 30, "Nm": 2, "Pid": "p9", "Pn": "Moises Caicedo" }
            ]
        }
    });
    let events_1_0 = parse_livescore_goal_events(&inc_1_0, "home_1", "away_2");
    assert_eq!(events_1_0.len(), 1);
    // First observation establishes a silent baseline (no old goal spam).
    let first = advance_event_baseline(&mut watch, &events_1_0, true, true, true, Some(1), Some(0));
    assert!(first.is_empty());
    assert!(watch.baseline_ready);

    // Second tick: penalty goal in added time notifies cleanly.
    let inc_2_0 = serde_json::json!({
        "Incs": {
            "1": [
                {
                    "Incs": [
                        { "IT": 36, "Min": 22, "Nm": 1, "Pid": "p1", "Pn": "Bukayo Saka" },
                        { "IT": 63, "Min": 22, "Nm": 1, "Pid": "p2", "Pn": "Martin Odegaard" }
                    ]
                }
            ],
            "2": [
                { "IT": 37, "Min": 90, "MinEx": 4, "Nm": 1, "Pid": "p3", "Pn": "Kai Havertz" }
            ]
        }
    });
    let events_2_0 = parse_livescore_goal_events(&inc_2_0, "home_1", "away_2");
    assert_eq!(events_2_0.len(), 2);
    let second =
        advance_event_baseline(&mut watch, &events_2_0, true, true, true, Some(2), Some(0));
    assert_eq!(second.len(), 1);
    let (_, title, body) =
        watched_goal_notification(&second[0], "m_watch", "Arsenal", "Chelsea", 0).unwrap();
    assert_eq!(title, "Гол!");
    assert_eq!(body, "90+4′ Kai Havertz · Arsenal — Chelsea");

    // VAR rollback back to 1-0 produces no goal alert; subsequent own goal (IT=39) at 1-1 notifies cleanly.
    let rollback =
        advance_event_baseline(&mut watch, &events_1_0, true, true, true, Some(1), Some(0));
    assert!(rollback.is_empty());

    let inc_1_1 = serde_json::json!({
        "Incs": {
            "1": [
                { "IT": 36, "Min": 22, "Nm": 1, "Pid": "p1", "Pn": "Bukayo Saka" }
            ],
            "2": [
                { "IT": 39, "Min": 78, "Nm": 2, "Pid": "p4", "Pn": "William Saliba" }
            ]
        }
    });
    let events_1_1 = parse_livescore_goal_events(&inc_1_1, "home_1", "away_2");
    let third = advance_event_baseline(&mut watch, &events_1_1, true, true, true, Some(1), Some(1));
    assert_eq!(third.len(), 1);
    let (_, _, og_body) =
        watched_goal_notification(&third[0], "m_watch", "Arsenal", "Chelsea", 1).unwrap();
    assert_eq!(og_body, "78′ William Saliba · Arsenal — Chelsea");
}

#[test]
fn live_feed_fetched_at_never_fabricates_now_when_stale() {
    assert_eq!(resolve_feed_fetched_at(0, None, None), None);
    assert_eq!(
        resolve_feed_fetched_at(0, Some(999_000), Some("2026-10-27T09:00:00Z")),
        Some("2026-10-27T09:00:00Z".into())
    );
    let fresh_ms = parse_time_ms("2026-10-27T10:30:00Z").unwrap();
    assert_eq!(
        resolve_feed_fetched_at(1, Some(fresh_ms), Some("2026-10-27T09:00:00Z")),
        Some(crate::cache::iso_utc_ms(fresh_ms))
    );
    assert_eq!(
        resolve_feed_fetched_at(1, None, Some("2026-10-27T09:00:00Z")),
        Some("2026-10-27T09:00:00Z".into())
    );
}

#[test]
fn livescore_overlay_matches_contract_club_keys_for_aliases_and_forms() {
    let pairs = [
        ("AFC Bournemouth", "Bournemouth"),
        ("Bayern München", "FC Bayern Munich"),
        ("Inter", "Inter Milan"),
        ("Bayer 04 Leverkusen", "Bayer Leverkusen"),
        ("LOSC Lille", "Lille"),
        ("1. FSV Mainz 05", "Mainz 05"),
        ("VfB Stuttgart", "Stuttgart"),
    ];
    for (pitch, live) in pairs {
        assert!(
            teams_match_overlay(pitch, live),
            "expected overlay match: {pitch} == {live}"
        );
        assert!(
            teams_match_overlay(live, pitch),
            "expected symmetric overlay match: {live} == {pitch}"
        );
    }
    assert!(!teams_match_overlay("", ""));
    assert!(!teams_match_overlay("...", "---"));
    assert!(!teams_match_overlay("Inter", "Inter Miami"));

    // End-to-end overlay match where a favourite team plays a club with different form/alias.
    let now = parse_time_ms("2026-10-27T19:15:00Z").unwrap();
    let payload = serde_json::json!({
        "Stages": [
            {
                "CompD": "England",
                "CompN": "Premier League",
                "Events": [{
                    "Eid": "3001",
                    "Esd": 20261027180000_i64,
                    "Eps": "33'",
                    "T1": [{ "Nm": "Arsenal" }],
                    "T2": [{ "Nm": "Bournemouth" }],
                    "Tr1": "1",
                    "Tr2": "0"
                }]
            },
            {
                "CompD": "Germany",
                "CompN": "Bundesliga",
                "Events": [
                    {
                        "Eid": "3002",
                        "Esd": 20261027180000_i64,
                        "Eps": "51'",
                        "T1": [{ "Nm": "FC Bayern Munich" }],
                        "T2": [{ "Nm": "Bayer Leverkusen" }],
                        "Tr1": "2",
                        "Tr2": "1"
                    },
                    {
                        "Eid": "3003",
                        "Esd": 20261027180000_i64,
                        "Eps": "70'",
                        "T1": [{ "Nm": "Mainz 05" }],
                        "T2": [{ "Nm": "Stuttgart" }],
                        "Tr1": "0",
                        "Tr2": "2"
                    }
                ]
            },
            {
                "CompD": "Italy",
                "CompN": "Serie A",
                "Events": [{
                    "Eid": "3004",
                    "Esd": 20261027180000_i64,
                    "Eps": "HT",
                    "T1": [{ "Nm": "Inter Milan" }],
                    "T2": [{ "Nm": "AC Milan" }],
                    "Tr1": "1",
                    "Tr2": "1"
                }]
            },
            {
                "CompD": "France",
                "CompN": "Ligue 1",
                "Events": [{
                    "Eid": "3005",
                    "Esd": 20261027180000_i64,
                    "Eps": "88'",
                    "T1": [{ "Nm": "Lille" }],
                    "T2": [{ "Nm": "PSG" }],
                    "Tr1": "2",
                    "Tr2": "2"
                }]
            }
        ]
    });
    let rows = parse_livescore_live_snapshot(&payload);
    let mut matches = vec![
        FlatMatch {
            id: "m_pl".into(),
            home: Some("Arsenal".into()),
            away: Some("AFC Bournemouth".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_4WFCIZ".into()),
            ..FlatMatch::default()
        },
        FlatMatch {
            id: "m_bl1".into(),
            home: Some("Bayern München".into()),
            away: Some("Bayer 04 Leverkusen".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_1Isor4".into()),
            ..FlatMatch::default()
        },
        FlatMatch {
            id: "m_bl2".into(),
            home: Some("1. FSV Mainz 05".into()),
            away: Some("VfB Stuttgart".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_1Isor4".into()),
            ..FlatMatch::default()
        },
        FlatMatch {
            id: "m_sa".into(),
            home: Some("Inter".into()),
            away: Some("Milan".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_0ALvwF".into()),
            ..FlatMatch::default()
        },
        FlatMatch {
            id: "m_l1".into(),
            home: Some("LOSC Lille".into()),
            away: Some("PSG".into()),
            status: Some("not_started".into()),
            time: Some("2026-10-27T18:00:00Z".into()),
            league_id: Some("l_3FJFUl".into()),
            ..FlatMatch::default()
        },
    ];
    let mut fetched_at = HashMap::new();
    let updated = overlay_livescore_rows(&mut matches, &rows, &mut fetched_at, 999_000, now);
    assert_eq!(updated, 5);
    assert_eq!(matches[0].home_score, Some(Value::from(1)));
    assert_eq!(matches[1].home_score, Some(Value::from(2)));
    assert_eq!(matches[2].away_score, Some(Value::from(2)));
    assert_eq!(matches[3].status_text.as_deref(), Some("HT"));
    assert_eq!(matches[4].status_text.as_deref(), Some("88'"));

    // Strict favorite_ids matching still excludes youth/women's squads.
    let cfg = PollConfig {
        favorites: vec!["Arsenal".into()],
        ..Default::default()
    };
    assert!(favorite_ids(
        &FlatMatch {
            home: Some("Arsenal W".into()),
            ..Default::default()
        },
        &cfg
    )
    .is_empty());
}

fn test_poller() -> Poller {
    let poller = Poller::new(Arc::new(AppStateInner {
        client: crate::bridge::http_client().unwrap(),
        cache: crate::cache::Cache::open_in_memory(),
        concurrency: crate::bridge::Concurrency::new(),
    }));
    poller.set_config(PollConfig {
        enabled: true,
        favorite_teams: vec![FavoriteTeam {
            id: "home".into(),
            name: "Arsenal".into(),
            league_id: Some("l_4WFCIZ".into()),
        }],
        ..Default::default()
    });
    poller
}

#[test]
fn wake_gap_clears_snapshots_wakes_catchup_and_suppresses_stale_live_and_end_events() {
    let poller = test_poller();
    let t0 = parse_time_ms("2026-10-27T18:30:00Z").unwrap();

    // Establish pre-sleep live snapshot (1:0 in progress).
    let pre_sleep = FlatMatch {
        id: "m_sleep".into(),
        home_id: "home".into(),
        away_id: "away".into(),
        home: Some("Arsenal".into()),
        away: Some("Chelsea".into()),
        home_score: Some(Value::from(1)),
        away_score: Some(Value::from(0)),
        status: Some("inprogress".into()),
        status_text: Some("40'".into()),
        time: Some("2026-10-27T17:50:00Z".into()),
        ..Default::default()
    };
    let fetched_before = HashMap::from([("m_sleep".into(), t0)]);
    let initial_events = poller.diff_snapshots(&[pre_sleep], &fetched_before, true, t0);
    assert!(initial_events.is_empty());
    poller.record_tick_time(t0);
    if let Ok(mut feed) = poller.feed.lock() {
        feed.stale = false;
        feed.fetched_at = Some(crate::cache::iso_utc_ms(t0));
    }
    assert_eq!(poller.snapshots.lock().unwrap().len(), 1);

    // Short tick interval and backward clock jump must not trigger a wake-gap.
    assert!(!poller.check_wake_gap(t0 + crate::catchup::GAP_MS - 1));
    assert!(!poller.check_wake_gap(t0 - 60_000));
    assert_eq!(poller.snapshots.lock().unwrap().len(), 1);

    // Long OS sleep (>= GAP_MS): detects wake-gap, clears snapshots, marks feed stale,
    // updates last_tick_ms, and notifies catchup immediately.
    let wake = poller.catchup_wake();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let wake_notified = rt.block_on(async {
        tokio::time::pause();
        let waiter = tokio::spawn({
            let wake = Arc::clone(&wake);
            async move {
                tokio::time::timeout(Duration::from_secs(60), wake.notified())
                    .await
                    .is_ok()
            }
        });
        tokio::task::yield_now().await;
        let t_wake = t0 + crate::catchup::GAP_MS + 60_000;
        assert!(poller.check_wake_gap(t_wake));
        assert!(poller.snapshots.lock().unwrap().is_empty());
        assert!(poller.live_feed().stale);
        assert_eq!(*poller.last_tick_ms.lock().unwrap(), Some(t_wake));
        waiter.await.unwrap()
    });
    assert!(wake_notified, "catchup must wake immediately on wake-gap");

    // First post-wake tick sees the match finished 2:1 -> silent re-baseline (no stale
    // score/end notifications and no football|end|{id} event stolen from catchup).
    let t_wake = t0 + crate::catchup::GAP_MS + 60_000;
    let post_sleep_finished = FlatMatch {
        id: "m_sleep".into(),
        home_id: "home".into(),
        away_id: "away".into(),
        home: Some("Arsenal".into()),
        away: Some("Chelsea".into()),
        home_score: Some(Value::from(2)),
        away_score: Some(Value::from(1)),
        status: Some("finished".into()),
        status_text: Some("FT".into()),
        time: Some("2026-10-27T17:50:00Z".into()),
        ..Default::default()
    };
    let post_sleep_live = FlatMatch {
        id: "m_still_live".into(),
        home_id: "home".into(),
        away_id: "other".into(),
        home: Some("Arsenal".into()),
        away: Some("Fulham".into()),
        home_score: Some(Value::from(1)),
        away_score: Some(Value::from(0)),
        status: Some("inprogress".into()),
        status_text: Some("62'".into()),
        time: Some("2026-10-27T18:00:00Z".into()),
        ..Default::default()
    };
    let fetched_after =
        HashMap::from([("m_sleep".into(), t_wake), ("m_still_live".into(), t_wake)]);
    let rebaseline_events = poller.diff_snapshots(
        &[post_sleep_finished, post_sleep_live],
        &fetched_after,
        true,
        t_wake,
    );
    assert!(
        rebaseline_events.is_empty(),
        "post-wake re-baseline must not emit stale live/end events: {rebaseline_events:?}"
    );
    assert_eq!(poller.snapshots.lock().unwrap().len(), 2);

    // Subsequent normal live tick resumes diffs cleanly for matches still playing.
    let next_goal = FlatMatch {
        id: "m_still_live".into(),
        home_id: "home".into(),
        away_id: "other".into(),
        home: Some("Arsenal".into()),
        away: Some("Fulham".into()),
        home_score: Some(Value::from(2)),
        away_score: Some(Value::from(0)),
        status: Some("inprogress".into()),
        status_text: Some("65'".into()),
        time: Some("2026-10-27T18:00:00Z".into()),
        ..Default::default()
    };
    let fetched_next = HashMap::from([("m_still_live".into(), t_wake + 20_000)]);
    let resumed_events = poller.diff_snapshots(&[next_goal], &fetched_next, true, t_wake + 20_000);
    assert_eq!(resumed_events.len(), 1);
    assert_eq!(resumed_events[0].0, "goal");
}

#[test]
fn transient_livescore_drop_preserves_live_snapshot_and_feed_until_pitch_finishes() {
    let poller = test_poller();
    let t0 = parse_time_ms("2026-10-27T18:30:00Z").unwrap();
    let live_1_0 = FlatMatch {
        id: "m_gap".into(),
        home_id: "home".into(),
        away_id: "away".into(),
        home: Some("Arsenal".into()),
        away: Some("Chelsea".into()),
        home_score: Some(Value::from(1)),
        away_score: Some(Value::from(0)),
        status: Some("inprogress".into()),
        status_text: Some("52'".into()),
        time: Some("2026-10-27T17:30:00Z".into()),
        ..Default::default()
    };
    let fetched = HashMap::from([("m_gap".into(), t0)]);
    assert!(poller
        .diff_snapshots(&[live_1_0], &fetched, true, t0)
        .is_empty());

    // LiveScore drops transiently: PitchAPI still reports not_started with null scores.
    let pitch_not_started = FlatMatch {
        id: "m_gap".into(),
        home_id: "home".into(),
        away_id: "away".into(),
        home: Some("Arsenal".into()),
        away: Some("Chelsea".into()),
        home_score: None,
        away_score: None,
        status: Some("not_started".into()),
        status_text: None,
        time: Some("2026-10-27T17:30:00Z".into()),
        ..Default::default()
    };
    let fetched_gap = HashMap::from([("m_gap".into(), t0 + 20_000)]);
    let gap_events = poller.diff_snapshots(
        std::slice::from_ref(&pitch_not_started),
        &fetched_gap,
        true,
        t0 + 20_000,
    );
    assert!(gap_events.is_empty());
    {
        let snaps = poller.snapshots.lock().unwrap();
        let snap = &snaps["m_gap"];
        assert!(snap.live && !snap.finished);
        assert_eq!(snap.home_score, "1");
        assert_eq!(snap.away_score, "0");
        assert_eq!(snap.status_text.as_deref(), Some("52'"));
    }

    // LiveFeed must preserve the live score/status instead of flashing back to not_started/null.
    let mut feed_rows = vec![pitch_not_started.clone()];
    poller.preserve_live_in_feed(&mut feed_rows);
    assert_eq!(feed_rows[0].status.as_deref(), Some("inprogress"));
    assert_eq!(feed_rows[0].status_text.as_deref(), Some("52'"));
    assert_eq!(feed_rows[0].home_score, Some(Value::from(1)));
    assert_eq!(feed_rows[0].away_score, Some(Value::from(0)));

    // LiveScore recovers with the same score -> no duplicate "match started" or goal alert.
    let recovered_same = FlatMatch {
        status: Some("inprogress".into()),
        status_text: Some("55'".into()),
        home_score: Some(Value::from(1)),
        away_score: Some(Value::from(0)),
        ..pitch_not_started.clone()
    };
    let fetched_rec = HashMap::from([("m_gap".into(), t0 + 40_000)]);
    assert!(poller
        .diff_snapshots(&[recovered_same], &fetched_rec, true, t0 + 40_000)
        .is_empty());

    // Final PitchAPI score always takes precedence over preserved live state.
    let pitch_finished = FlatMatch {
        status: Some("finished".into()),
        status_text: None,
        home_score: Some(Value::from(2)),
        away_score: Some(Value::from(0)),
        ..pitch_not_started
    };
    let fetched_end = HashMap::from([("m_gap".into(), t0 + 60_000)]);
    let end_events = poller.diff_snapshots(
        std::slice::from_ref(&pitch_finished),
        &fetched_end,
        true,
        t0 + 60_000,
    );
    let kinds: Vec<&str> = end_events.iter().map(|e| e.0.as_str()).collect();
    assert_eq!(kinds, vec!["goal", "end"]);
    let mut finished_feed = vec![pitch_finished];
    poller.preserve_live_in_feed(&mut finished_feed);
    assert_eq!(finished_feed[0].status.as_deref(), Some("finished"));
    assert_eq!(finished_feed[0].home_score, Some(Value::from(2)));
}

#[test]
fn retry_notifications_releases_mutex_before_os_delivery() {
    let poller = test_poller();
    poller.queue_notification(pending("score|m1|1|0"));
    poller.queue_notification(pending("score|m1|2|0"));

    let mut lock_free_during_send = Vec::new();
    let delivered = poller.retry_notifications_with(None, |item| {
        let can_lock = poller.notifications.try_lock().is_ok();
        lock_free_during_send.push((item.key.clone(), can_lock));
        // While item 1 is in flight, a concurrent retry sees it reserved and skips duplicate send.
        if item.key == "score|m1|1|0" {
            let concurrent = poller.retry_notifications_with(None, |_| {
                panic!("in-flight item must not be sent twice")
            });
            assert!(concurrent.is_empty());
        }
        true
    });
    assert_eq!(delivered.len(), 2);
    assert_eq!(
        lock_free_during_send,
        vec![("score|m1|1|0".into(), true), ("score|m1|2|0".into(), true),]
    );
    assert!(poller.notifications.lock().unwrap().pending.is_empty());
    assert!(poller.notifications.lock().unwrap().in_flight.is_empty());
}

#[test]
fn livescore_overlay_matches_221_bundesliga_and_european_club_aliases() {
    let pairs = [
        ("FC Cologne", "FC Köln"),
        ("1. FC Köln", "FC Cologne"),
        ("Borussia M'gladbach", "Borussia Monchengladbach"),
        ("Borussia Mönchengladbach", "Borussia M'gladbach"),
        ("FK Bodo/Glimt", "Bodø/Glimt"),
        ("FK Bodo/Glimt", "Bodoe/Glimt"),
        ("SK Slavia Praha", "Slavia Prague"),
        ("Red Bull Salzburg", "FC Salzburg"),
        ("Ferencvaros", "Ferencvarosi TC"),
        ("Hearts", "Heart of Midlothian F.C."),
    ];
    for (left, right) in pairs {
        assert_eq!(
            crate::sports::club_key(left),
            crate::sports::club_key(right),
            "expected shared club_key match: {left} == {right}"
        );
        assert!(
            teams_match_overlay(left, right),
            "expected overlay match: {left} == {right}"
        );
        assert!(
            teams_match_overlay(right, left),
            "expected symmetric overlay match: {right} == {left}"
        );
    }
}
