//! SQLite cache keyed by source/path with fetchedAt and precomputed expiresAt.
//! Lives in the app-local data directory. Stale rows are returned after transient errors.

use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::value::RawValue;

const EVENT_TRIM_INTERVAL: usize = 32;

pub struct Cache {
    conn: Mutex<Connection>,
    event_inserts: AtomicUsize,
}

#[derive(Debug, Clone)]
pub struct CacheRow {
    pub payload: Box<RawValue>,
    pub fetched_at_ms: i64,
    pub expires_at_ms: Option<i64>,
}

impl CacheRow {
    pub fn parse_value(&self) -> Option<serde_json::Value> {
        serde_json::from_str(self.payload.get()).ok()
    }
}

fn ensure_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS api_cache (
             source TEXT NOT NULL,
             path TEXT NOT NULL,
             payload TEXT NOT NULL,
             fetched_at INTEGER NOT NULL,
             expires_at INTEGER,
             PRIMARY KEY (source, path)
         );
         CREATE INDEX IF NOT EXISTS idx_cache_fetched ON api_cache (fetched_at);
         CREATE INDEX IF NOT EXISTS idx_cache_source_fetched ON api_cache (source, fetched_at);
         CREATE TABLE IF NOT EXISTS event_center (id TEXT PRIMARY KEY, payload TEXT NOT NULL, occurred_at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX IF NOT EXISTS idx_events_occurred ON event_center (occurred_at DESC);
         CREATE TABLE IF NOT EXISTS sync_cursor (source TEXT PRIMARY KEY, covered_until INTEGER NOT NULL, updated_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS catchup_summary (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updated_at INTEGER NOT NULL);",
    )?;
    let has_expires_at = {
        let mut stmt = conn.prepare("PRAGMA table_info(api_cache)")?;
        let mut rows = stmt.query([])?;
        let mut found = false;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name == "expires_at" {
                found = true;
                break;
            }
        }
        found
    };
    if !has_expires_at {
        conn.execute_batch("ALTER TABLE api_cache ADD COLUMN expires_at INTEGER;")?;
    }
    Ok(())
}

fn trim_event_center(conn: &Connection, cutoff_ms: i64) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM event_center WHERE occurred_at < ?1",
        [cutoff_ms],
    )?;
    conn.execute(
        "DELETE FROM event_center WHERE id IN (SELECT id FROM event_center ORDER BY occurred_at DESC, id DESC LIMIT -1 OFFSET 500)",
        [],
    )?;
    Ok(())
}

impl Cache {
    pub fn diagnostics(&self) -> Vec<serde_json::Value> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut q) = conn.prepare("SELECT source,count(*),max(fetched_at),min(fetched_at) FROM api_cache WHERE source IN ('pitch','sportscore','espn','livescore','jolpica','openf1') GROUP BY source") else {
            return Vec::new();
        };
        q.query_map([], |r| {
            Ok(serde_json::json!({
                "source": r.get::<_, String>(0)?,
                "entries": r.get::<_, i64>(1)?,
                "latestAt": r.get::<_, i64>(2)?,
                "oldestAt": r.get::<_, i64>(3)?
            }))
        })
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
    }

    pub fn open(dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let path = dir.join("cache.sqlite3");
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "wal_autocheckpoint", 1000)?;
        conn.pragma_update(None, "journal_size_limit", 1_048_576)?;
        ensure_schema(&conn)?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(Self {
            conn: Mutex::new(conn),
            event_inserts: AtomicUsize::new(0),
        })
    }

    /// In-memory cache for tests and tooling (no file, no WAL).
    #[cfg(test)]
    pub fn open_in_memory() -> Self {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        ensure_schema(&conn).expect("create in-memory table");
        Self {
            conn: Mutex::new(conn),
            event_inserts: AtomicUsize::new(0),
        }
    }

    pub fn insert_event(
        &self,
        event: &crate::event_center::Event,
        now: i64,
    ) -> Result<bool, String> {
        let payload = serde_json::to_string(event).map_err(|e| e.to_string())?;
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        let should_trim = (self.event_inserts.fetch_add(1, Ordering::Relaxed) + 1)
            .is_multiple_of(EVENT_TRIM_INTERVAL);
        if should_trim {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let inserted = tx
                .execute(
                    "INSERT OR IGNORE INTO event_center (id, payload, occurred_at) VALUES (?1, ?2, ?3)",
                    params![event.id, payload, event.occurred_at],
                )
                .map_err(|e| e.to_string())?
                > 0;
            trim_event_center(&tx, now - crate::event_center::RETENTION_MS)
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(inserted)
        } else {
            let mut stmt = conn
                .prepare_cached(
                    "INSERT OR IGNORE INTO event_center (id, payload, occurred_at) VALUES (?1, ?2, ?3)",
                )
                .map_err(|e| e.to_string())?;
            let inserted = stmt
                .execute(params![event.id, payload, event.occurred_at])
                .map_err(|e| e.to_string())?
                > 0;
            Ok(inserted)
        }
    }

    /// Complete a previously saved result without making the event unread again.
    pub(crate) fn complete_football_result(
        &self,
        event: &crate::event_center::Event,
        missing_score_suffix: &str,
    ) -> Result<bool, String> {
        let payload = serde_json::to_string(event).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        conn.execute(
            "UPDATE event_center SET payload = ?2, occurred_at = ?3
             WHERE id = ?1 AND substr(json_extract(payload, '$.body'), -length(?4)) = ?4",
            params![event.id, payload, event.occurred_at, missing_score_suffix],
        )
        .map(|changed| changed > 0)
        .map_err(|e| e.to_string())
    }

    pub fn list_events(&self, now: i64) -> Result<Vec<crate::event_center::Event>, String> {
        let cutoff = now - crate::event_center::RETENTION_MS;
        let raw_rows = {
            let conn = self
                .conn
                .lock()
                .map_err(|_| "Кеш недоступен.".to_string())?;
            let mut stmt = conn
                .prepare_cached(
                    "SELECT payload, read FROM event_center WHERE occurred_at >= ?1 ORDER BY occurred_at DESC, id DESC LIMIT 500",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([cutoff], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut collected = Vec::new();
            for row in rows {
                collected.push(row.map_err(|e| e.to_string())?);
            }
            collected
        };
        let mut events = Vec::with_capacity(raw_rows.len());
        for (payload, read) in raw_rows {
            let mut event: crate::event_center::Event =
                serde_json::from_str(&payload).map_err(|e| e.to_string())?;
            event.read = read;
            events.push(event);
        }
        Ok(events)
    }

    pub fn mark_events_read(&self, ids: &[String]) -> Result<(), String> {
        if ids.len() > 500 || ids.iter().any(|id| id.is_empty() || id.len() > 1024) {
            return Err("Некорректный список событий.".into());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for id in ids {
            tx.execute("UPDATE event_center SET read = 1 WHERE id = ?1", [id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Coverage cursor of the missed-events recovery for one source. Lives
    /// outside `api_cache`, so cache pruning never resets it.
    pub fn sync_cursor(&self, source: &str) -> Result<Option<i64>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        conn.query_row(
            "SELECT covered_until FROM sync_cursor WHERE source = ?1",
            [source],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_sync_cursor(
        &self,
        source: &str,
        covered_until: i64,
        now: i64,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        conn.execute(
            "INSERT INTO sync_cursor (source, covered_until, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(source) DO UPDATE SET covered_until = excluded.covered_until, updated_at = excluded.updated_at",
            params![source, covered_until, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn catchup_summary(&self) -> Result<Option<String>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        conn.query_row(
            "SELECT payload FROM catchup_summary WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Stores (Some) or clears (None) the single missed-events summary.
    pub fn set_catchup_summary(&self, payload: Option<&str>, now: i64) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        match payload {
            Some(text) => conn.execute(
                "INSERT INTO catchup_summary (id, payload, updated_at) VALUES (1, ?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
                params![text, now],
            ),
            None => conn.execute("DELETE FROM catchup_summary", []),
        }
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get(&self, source: &str, path: &str) -> Option<CacheRow> {
        let (payload_text, fetched_at_ms, expires_at_ms) = {
            let conn = self.conn.lock().ok()?;
            let mut stmt = conn
                .prepare_cached(
                    "SELECT payload, fetched_at, expires_at FROM api_cache WHERE source = ?1 AND path = ?2",
                )
                .ok()?;
            stmt.query_row(params![source, path], |r| {
                let payload: String = r.get(0)?;
                let fetched_at: i64 = r.get(1)?;
                let expires_at: Option<i64> = r.get(2)?;
                Ok((payload, fetched_at, expires_at))
            })
            .optional()
            .ok()??
        };
        let payload = RawValue::from_string(payload_text).ok()?;
        Some(CacheRow {
            payload,
            fetched_at_ms,
            expires_at_ms,
        })
    }

    pub fn put(
        &self,
        source: &str,
        path: &str,
        payload: &serde_json::Value,
        fetched_at_ms: i64,
    ) -> Result<(), String> {
        let ttl = crate::bridge::ttl_ms(source, path, payload);
        let expires_at_ms = fetched_at_ms.saturating_add(ttl);
        let text =
            serde_json::to_string(payload).map_err(|_| "Кеш: некорректные данные.".to_string())?;
        self.put_raw(source, path, &text, fetched_at_ms, expires_at_ms)
    }

    pub fn put_raw(
        &self,
        source: &str,
        path: &str,
        raw_json: &str,
        fetched_at_ms: i64,
        expires_at_ms: i64,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Кеш недоступен.".to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO api_cache (source, path, payload, fetched_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(source, path) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at",
            )
            .map_err(|_| "Кеш: запись не удалась.".to_string())?;
        stmt.execute(params![
            source,
            path,
            raw_json,
            fetched_at_ms,
            expires_at_ms
        ])
        .map_err(|_| "Кеш: запись не удалась.".to_string())?;
        Ok(())
    }

    pub fn prune(&self, older_than_ms: i64) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute(
                "DELETE FROM api_cache WHERE fetched_at < ?1",
                params![older_than_ms],
            );
            let _ = trim_event_center(&conn, older_than_ms);
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    /// Prunes rows of one synthetic source (used by the notification dedup
    /// store, which lives in the same DB under source 'dedup').
    pub fn prune_source(&self, source: &str, older_than_ms: i64) {
        if let Ok(conn) = self.conn.lock() {
            if let Ok(mut stmt) =
                conn.prepare_cached("DELETE FROM api_cache WHERE source = ?1 AND fetched_at < ?2")
            {
                let _ = stmt.execute(params![source, older_than_ms]);
            }
        }
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// ISO-8601 UTC from epoch millis (public helper shared by other modules).
pub fn iso_utc_ms(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    fn temp_dir() -> std::path::PathBuf {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "sd-cache-test-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn open_sets_sqlite_pragmas_indexes_and_checkpoints_wal() {
        let dir = temp_dir();
        let cache = Cache::open(&dir).unwrap();
        {
            let conn = cache.conn.lock().unwrap();
            let journal: String = conn
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .unwrap();
            let sync_mode: i64 = conn
                .query_row("PRAGMA synchronous", [], |r| r.get(0))
                .unwrap();
            let busy: i64 = conn
                .query_row("PRAGMA busy_timeout", [], |r| r.get(0))
                .unwrap();
            let temp_store: i64 = conn
                .query_row("PRAGMA temp_store", [], |r| r.get(0))
                .unwrap();
            let autockpt: i64 = conn
                .query_row("PRAGMA wal_autocheckpoint", [], |r| r.get(0))
                .unwrap();
            let journal_limit: i64 = conn
                .query_row("PRAGMA journal_size_limit", [], |r| r.get(0))
                .unwrap();
            assert_eq!(journal.to_ascii_lowercase(), "wal");
            assert_eq!(sync_mode, 1); // NORMAL
            assert_eq!(busy, 5000);
            assert_eq!(temp_store, 2); // MEMORY
            assert_eq!(autockpt, 1000);
            assert_eq!(journal_limit, 1_048_576);

            let has_source_fetched_idx: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_cache_source_fetched')",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(has_source_fetched_idx);
        }

        // Write rows and prune: passive checkpoint must complete without error and keep rows consistent.
        cache
            .put("pitch", "old", &serde_json::json!({"n": 1}), 100)
            .unwrap();
        cache
            .put("pitch", "fresh", &serde_json::json!({"n": 2}), 500)
            .unwrap();
        cache.prune(200);
        assert!(cache.get("pitch", "old").is_none());
        let fresh = cache.get("pitch", "fresh").unwrap();
        assert_eq!(fresh.parse_value().unwrap()["n"], 2);
        assert_eq!(fresh.fetched_at_ms, 500);
        assert_eq!(fresh.expires_at_ms, Some(500 + 5 * 60 * 1000));
        drop(cache);

        // Reopen triggers WAL checkpoint cleanly without losing persisted rows.
        let reopened = Cache::open(&dir).unwrap();
        assert_eq!(
            reopened
                .get("pitch", "fresh")
                .unwrap()
                .parse_value()
                .unwrap()["n"],
            2
        );
        drop(reopened);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn legacy_api_cache_migrates_expires_at_and_preserves_raw_json_payload() {
        let dir = temp_dir();
        let db_path = dir.join("cache.sqlite3");
        {
            let legacy = Connection::open(&db_path).unwrap();
            legacy
                .execute_batch(
                    "CREATE TABLE api_cache (
                         source TEXT NOT NULL,
                         path TEXT NOT NULL,
                         payload TEXT NOT NULL,
                         fetched_at INTEGER NOT NULL,
                         PRIMARY KEY (source, path)
                     );",
                )
                .unwrap();
            legacy
                .execute(
                    "INSERT INTO api_cache (source, path, payload, fetched_at) VALUES (?1, ?2, ?3, ?4)",
                    params!["openf1", "sessions", r#"{"session_key":9158,"title":"Monza"}"#, 1_000i64],
                )
                .unwrap();
        }

        let cache = Cache::open(&dir).unwrap();
        let legacy_row = cache.get("openf1", "sessions").unwrap();
        assert_eq!(legacy_row.fetched_at_ms, 1_000);
        assert_eq!(legacy_row.expires_at_ms, None);
        assert_eq!(
            legacy_row.payload.get(),
            r#"{"session_key":9158,"title":"Monza"}"#
        );

        // Updating via put populates precomputed expires_at (24h for openf1).
        cache
            .put(
                "openf1",
                "sessions",
                &serde_json::json!({"session_key": 9159}),
                2_000,
            )
            .unwrap();
        let updated = cache.get("openf1", "sessions").unwrap();
        assert_eq!(updated.fetched_at_ms, 2_000);
        assert_eq!(updated.expires_at_ms, Some(2_000 + 24 * 60 * 60 * 1000));
        assert_eq!(updated.parse_value().unwrap()["session_key"], 9159);

        drop(cache);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn insert_event_batches_trimming_every_32_inserts() {
        let cache = Cache::open_in_memory();
        let now = 10_000 + crate::event_center::RETENTION_MS;
        let expired = crate::event_center::Event {
            id: "ev-expired".into(),
            sport: "football".into(),
            kind: "goal".into(),
            title: "Old".into(),
            body: "0:1".into(),
            occurred_at: 1_000,
            read: false,
            match_id: None,
            league_id: None,
            season: None,
            round: None,
        };
        assert!(cache.insert_event(&expired, now).unwrap());
        for i in 1..31 {
            let ev = crate::event_center::Event {
                id: format!("ev-{i}"),
                occurred_at: now - 100 + i,
                ..expired.clone()
            };
            cache.insert_event(&ev, now).unwrap();
        }
        // Before 32nd insert, expired row has not triggered periodic DELETE yet.
        let before_32: i64 = cache
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM event_center", [], |r| r.get(0))
            .unwrap();
        assert_eq!(before_32, 31);

        // 32nd insert triggers periodic retention/cap trim.
        let ev32 = crate::event_center::Event {
            id: "ev-32".into(),
            occurred_at: now,
            ..expired
        };
        cache.insert_event(&ev32, now).unwrap();
        let after_32: i64 = cache
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM event_center", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_32, 31); // 31 fresh rows remain, expired row deleted
    }

    #[test]
    fn list_events_is_read_only_and_enforces_retention_on_read() {
        let cache = Cache::open_in_memory();
        let event = crate::event_center::Event {
            id: "ev-1".into(),
            sport: "football".into(),
            kind: "goal".into(),
            title: "Goal".into(),
            body: "1:0".into(),
            occurred_at: 1_000,
            read: false,
            match_id: Some("m1".into()),
            league_id: None,
            season: None,
            round: None,
        };
        assert!(cache.insert_event(&event, 1_000).unwrap());

        let expired_now = 1_001 + crate::event_center::RETENTION_MS;
        // Expired event is filtered out by list_events without mutating the DB.
        assert!(cache.list_events(expired_now).unwrap().is_empty());
        let raw_count: i64 = cache
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM event_center", [], |r| r.get(0))
            .unwrap();
        assert_eq!(raw_count, 1);

        // Retention cleanup runs on write/prune paths.
        cache.prune(expired_now - crate::event_center::RETENTION_MS);
        let raw_count_after_prune: i64 = cache
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM event_center", [], |r| r.get(0))
            .unwrap();
        assert_eq!(raw_count_after_prune, 0);
    }

    #[test]
    fn wal_checkpoint_truncate_shrinks_wal_file_to_zero_bytes() {
        let dir = temp_dir();
        let wal_path = dir.join("cache.sqlite3-wal");
        let cache = Cache::open(&dir).unwrap();
        let big = serde_json::json!({ "blob": "x".repeat(8192) });
        for i in 0..40 {
            cache
                .put("pitch", &format!("batch/{i}"), &big, 1_000 + i)
                .unwrap();
        }
        let wal_before = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        assert!(
            wal_before > 0,
            "expected batch writes to grow WAL before checkpoint, got {wal_before}"
        );

        cache.prune(0);
        let wal_after = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        assert_eq!(
            wal_after, 0,
            "wal_checkpoint(TRUNCATE) must shrink -wal file to 0 bytes"
        );
        assert_eq!(
            cache
                .get("pitch", "batch/39")
                .unwrap()
                .parse_value()
                .unwrap()["blob"],
            big["blob"]
        );
        drop(cache);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn iso_utc_ms_formats_utc_millisecond_timestamps() {
        assert_eq!(iso_utc_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_utc_ms(1_700_000_000_123), "2023-11-14T22:13:20.123Z");
        assert_eq!(iso_utc_ms(1_709_251_199_999), "2024-02-29T23:59:59.999Z");
        assert_eq!(iso_utc_ms(-1), "1969-12-31T23:59:59.999Z");
    }
}
