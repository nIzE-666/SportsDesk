//! Local season history: a durable SQLite store of every league season the
//! app has fully loaded (matches with final scores), enabling offline season
//! browsing, head-to-head lookups, form lines and points-progression charts.
//!
//! Writes happen when the football layer loads a league dataset — the rows
//! are upserted, so refreshes are idempotent. Queries run locally: no
//! network, works fully offline.

use std::sync::Arc;

use crate::cache::now_ms;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMatch {
    pub id: String,
    pub league_id: String,
    pub season: String,
    pub home_id: String,
    pub home_name: String,
    pub away_id: String,
    pub away_name: String,
    pub home_score: i64,
    pub away_score: i64,
    pub status: String,
    /// ISO date (yyyy-mm-dd) or empty.
    pub date: String,
    /// Round name/number as reported by the provider.
    pub round: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryUpsert {
    pub league_id: String,
    pub season: String,
    pub league_name: String,
    pub matches: Vec<HistoryMatchIn>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMatchIn {
    pub id: String,
    pub home_id: String,
    pub home_name: String,
    pub away_id: String,
    pub away_name: String,
    #[serde(default)]
    pub home_score: Option<i64>,
    #[serde(default)]
    pub away_score: Option<i64>,
    pub status: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub round: String,
}

pub struct History {
    pub(crate) conn: std::sync::Mutex<rusqlite::Connection>,
    pub(crate) generation: std::sync::atomic::AtomicU64,
}

type SnapshotRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    i64,
    i64,
    String,
    String,
    String,
    i64,
);

/// Schema version stamped into `PRAGMA user_version`. Snapshots from older
/// apps carry 0 and stay restorable; snapshots from newer apps are refused.
/// See docs/DATA_FORMATS.md before changing the table layout.
pub const HISTORY_SCHEMA_VERSION: i64 = 2;

struct Snapshot {
    rows: Vec<SnapshotRow>,
    packages: Vec<crate::offline::OfflineSeason>,
}
fn read_snapshot(path: &std::path::Path) -> Result<Snapshot, String> {
    let source =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "Повреждён снимок истории.")?;
    let check: String = source
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(|_| "Повреждён снимок истории.")?;
    let unsafe_schema:i64=source.query_row("SELECT count(*) FROM sqlite_master WHERE type IN ('trigger','view') OR (type='table' AND name NOT IN ('history_matches','offline_seasons'))",[],|r|r.get(0)).map_err(|_|"Некорректная база истории.")?;
    if check != "ok" || unsafe_schema != 0 {
        return Err("Некорректная база истории.".into());
    }
    let schema: i64 = source
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|_| "Некорректная база истории.")?;
    if schema > HISTORY_SCHEMA_VERSION {
        return Err(
            "Снимок истории создан более новой версией SportsDesk. Обновите приложение.".into(),
        );
    }
    // Materialise the vetted rows before changing the live database. Its
    // schema and indexes stay owned by the app; imported SQL is never run.
    let mut stmt=source.prepare("SELECT id,league_id,league_name,season,home_id,home_name,away_id,away_name,home_score,away_score,status,date,round,stored_at FROM history_matches LIMIT 500001").map_err(|_|"Неподдерживаемая структура истории.")?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, i64>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, i64>(13)?,
            ))
        })
        .map_err(|_| "История не читается.")?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "История не читается.")?;
    if rows.len() > 500_000 {
        return Err("Слишком много матчей в истории.".into());
    }
    let has_packages: bool = source.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='offline_seasons')", [], |r| r.get(0)).map_err(|_| "Некорректная база истории.")?;
    if schema >= 2 && !has_packages {
        return Err("В снимке отсутствуют офлайн-пакеты.".into());
    }
    let packages = if has_packages {
        crate::offline::read_packages(&source)?
    } else {
        Vec::new()
    };
    Ok(Snapshot { rows, packages })
}

impl History {
    pub fn snapshot(&self, path: &std::path::Path) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|_| "История недоступна.")?;
        conn.backup(rusqlite::DatabaseName::Main, path, None)
            .map_err(|_| "Не удалось создать снимок истории.")?;
        Ok(self.generation.load(std::sync::atomic::Ordering::Relaxed))
    }
    pub fn generation(&self) -> u64 {
        self.generation.load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn validate_snapshot(path: &std::path::Path) -> Result<(), String> {
        read_snapshot(path).map(|_| ())
    }
    pub fn restore_snapshot(
        &self,
        path: &std::path::Path,
        expected_generation: u64,
    ) -> Result<(), String> {
        let snapshot = read_snapshot(path)?;
        let mut conn = self.conn.lock().map_err(|_| "История недоступна.")?;
        if self.generation.load(std::sync::atomic::Ordering::Relaxed) != expected_generation {
            return Err(
                "История изменилась после создания защитной копии. Повторите восстановление."
                    .into(),
            );
        }
        let tx = conn
            .transaction()
            .map_err(|_| "Не удалось начать восстановление.")?;
        tx.execute("DELETE FROM history_matches", [])
            .map_err(|_| "Не удалось восстановить историю.")?;
        tx.execute("DELETE FROM offline_seasons", [])
            .map_err(|_| "Не удалось восстановить офлайн-пакеты.")?;
        {
            let mut insert_match = tx
                .prepare_cached(
                    "INSERT INTO history_matches VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
                )
                .map_err(|_| "Не удалось восстановить историю.")?;
            for r in snapshot.rows {
                insert_match
                    .execute(rusqlite::params![
                        r.0, r.1, r.2, r.3, r.4, r.5, r.6, r.7, r.8, r.9, r.10, r.11, r.12, r.13
                    ])
                    .map_err(|_| "Не удалось восстановить историю.")?;
            }
            let mut insert_package = tx
                .prepare_cached("INSERT INTO offline_seasons VALUES (?1,?2,?3)")
                .map_err(|_| "Не удалось восстановить офлайн-пакеты.")?;
            for p in snapshot.packages {
                let payload = serde_json::to_string(&p).map_err(|_| "Повреждён офлайн-пакет.")?;
                insert_package
                    .execute(rusqlite::params![p.league_id, p.season, payload])
                    .map_err(|_| "Не удалось восстановить офлайн-пакеты.")?;
            }
        }
        tx.commit()
            .map_err(|_| "Не удалось завершить восстановление.")?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }
    pub fn open(dir: &std::path::Path) -> Result<Self, Box<dyn std::error::Error>> {
        let path = dir.join("history.sqlite3");
        let mut conn = rusqlite::Connection::open(path)?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        let schema: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if schema > HISTORY_SCHEMA_VERSION {
            return Err("История создана новой версией SportsDesk. Обновите приложение.".into());
        }
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "wal_autocheckpoint", 1000)?;
        conn.pragma_update(None, "journal_size_limit", 1_048_576)?;
        let tx = conn.transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS history_matches (
                 id TEXT NOT NULL,
                 league_id TEXT NOT NULL,
                 league_name TEXT NOT NULL,
                 season TEXT NOT NULL,
                 home_id TEXT NOT NULL,
                 home_name TEXT NOT NULL,
                 away_id TEXT NOT NULL,
                 away_name TEXT NOT NULL,
                 home_score INTEGER NOT NULL,
                 away_score INTEGER NOT NULL,
                 status TEXT NOT NULL,
                 date TEXT NOT NULL,
                 round TEXT NOT NULL,
                 stored_at INTEGER NOT NULL,
                 PRIMARY KEY (league_id, season, id)
             );
             DROP INDEX IF EXISTS idx_history_home;
             DROP INDEX IF EXISTS idx_history_away;
             CREATE INDEX IF NOT EXISTS idx_history_date ON history_matches (date);
             CREATE INDEX IF NOT EXISTS idx_history_home_date ON history_matches (home_id, date DESC, id DESC);
             CREATE INDEX IF NOT EXISTS idx_history_away_date ON history_matches (away_id, date DESC, id DESC);
             CREATE INDEX IF NOT EXISTS idx_history_h2h ON history_matches (home_id, away_id, date DESC);",
        )?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS offline_seasons (league_id TEXT NOT NULL, season TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (league_id,season));")?;
        // v0/v1 history rows remain unchanged. v2 adds durable fixture packages.
        if schema < HISTORY_SCHEMA_VERSION {
            tx.pragma_update(None, "user_version", HISTORY_SCHEMA_VERSION)?;
        }
        tx.commit()?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(Self {
            conn: std::sync::Mutex::new(conn),
            generation: std::sync::atomic::AtomicU64::new(0),
        })
    }

    /// Upsert one league season snapshot. Returns the stored row count.
    pub fn upsert_season(&self, batch: &HistoryUpsert) -> Result<usize, String> {
        let stored_at = now_ms();
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "История недоступна.".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut stored = 0usize;
        {
            let mut stmt = tx
                .prepare_cached(
                    "INSERT INTO history_matches
                         (id, league_id, league_name, season, home_id, home_name, away_id, away_name,
                          home_score, away_score, status, date, round, stored_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                     ON CONFLICT(league_id, season, id) DO UPDATE SET
                         league_name = excluded.league_name,
                         home_id = excluded.home_id,
                         home_name = excluded.home_name,
                         away_id = excluded.away_id,
                         away_name = excluded.away_name,
                         home_score = excluded.home_score,
                         away_score = excluded.away_score,
                         status = excluded.status,
                         date = excluded.date,
                         round = excluded.round,
                         stored_at = excluded.stored_at",
                )
                .map_err(|e| e.to_string())?;
            for m in &batch.matches {
                let changed = stmt
                    .execute(rusqlite::params![
                        m.id,
                        batch.league_id,
                        batch.league_name,
                        batch.season,
                        m.home_id,
                        m.home_name,
                        m.away_id,
                        m.away_name,
                        m.home_score.unwrap_or(-1),
                        m.away_score.unwrap_or(-1),
                        m.status,
                        m.date,
                        m.round,
                        stored_at,
                    ])
                    .map_err(|e| e.to_string())?;
                stored += changed;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        let gen = self
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        if stored >= 50 || gen.is_multiple_of(20) {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
        }
        Ok(stored)
    }

    /// Blocking WAL truncation reserved for rare background maintenance and shutdown.
    pub fn checkpoint_truncate(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    /// All matches between two teams (any league/season), newest first.
    pub fn head_to_head(&self, team_a: &str, team_b: &str) -> Result<Vec<HistoryMatch>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "История недоступна.".to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                        home_score, away_score, status, date, round
                 FROM history_matches
                 WHERE (home_id = ?1 AND away_id = ?2) OR (home_id = ?2 AND away_id = ?1)
                 ORDER BY date DESC, id DESC
                 LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![team_a, team_b], row_to_match)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// Matches of one team, newest first (finished with real scores by default).
    pub fn team_matches(
        &self,
        team_id: &str,
        finished_only: bool,
    ) -> Result<Vec<HistoryMatch>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "История недоступна.".to_string())?;
        let sql = if finished_only {
            "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE home_id = ?1 AND home_score >= 0 AND away_score >= 0
             UNION ALL
             SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE away_id = ?1 AND home_id != ?1 AND home_score >= 0 AND away_score >= 0
             ORDER BY date DESC, id DESC"
        } else {
            "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE home_id = ?1
             UNION ALL
             SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE away_id = ?1 AND home_id != ?1
             ORDER BY date DESC, id DESC"
        };
        let mut stmt = conn.prepare_cached(sql).map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(rusqlite::params![team_id], row_to_match)
            .map_err(|e| e.to_string())?;
        let mut matches = Vec::new();
        while matches.len() < 200 {
            let Some(row) = rows.next() else { break };
            let row = row.map_err(|e| e.to_string())?;
            if !finished_only || crate::sports::status(&[&row.status]) == "finished" {
                matches.push(row);
            }
        }
        Ok(matches)
    }

    /// League seasons we have stored, with match counts.
    pub fn list_seasons(&self) -> Result<Vec<HistorySeasonInfo>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "История недоступна.".to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT league_id, MAX(league_name), season, COUNT(*) AS n
                 FROM history_matches
                 GROUP BY league_id, season
                 ORDER BY season DESC, league_name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(HistorySeasonInfo {
                    league_id: r.get(0)?,
                    league_name: r.get(1)?,
                    season: r.get(2)?,
                    matches: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// One stored season, oldest-first (for progression charts).
    pub fn season_matches(
        &self,
        league_id: &str,
        season: &str,
    ) -> Result<Vec<HistoryMatch>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "История недоступна.".to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                        home_score, away_score, status, date, round
                 FROM history_matches
                 WHERE league_id = ?1 AND season = ?2
                 ORDER BY date ASC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![league_id, season], row_to_match)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }
}

impl Drop for History {
    fn drop(&mut self) {
        if let Ok(conn) = self.conn.get_mut() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySeasonInfo {
    pub league_id: String,
    pub league_name: String,
    pub season: String,
    pub matches: i64,
}

fn row_to_match(r: &rusqlite::Row<'_>) -> rusqlite::Result<HistoryMatch> {
    Ok(HistoryMatch {
        id: r.get(0)?,
        league_id: r.get(1)?,
        season: r.get(2)?,
        home_id: r.get(3)?,
        home_name: r.get(4)?,
        away_id: r.get(5)?,
        away_name: r.get(6)?,
        home_score: r.get(7)?,
        away_score: r.get(8)?,
        status: r.get(9)?,
        date: r.get(10)?,
        round: r.get(11)?,
    })
}

/// Shared state extension: history DB lives next to the cache DB.
pub struct HistoryState(pub Arc<History>);

pub fn open_history(data_dir: &std::path::Path) -> Result<History, String> {
    History::open(data_dir).map_err(|e| format!("Не удалось открыть историю: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_history() -> History {
        static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("sd-history-test-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        History::open(&dir).unwrap()
    }

    fn batch(league: &str, season: &str, matches: Vec<HistoryMatchIn>) -> HistoryUpsert {
        HistoryUpsert {
            league_id: league.into(),
            league_name: "Test League".into(),
            season: season.into(),
            matches,
        }
    }

    fn m(id: &str, home: &str, away: &str, hs: i64, as_: i64, date: &str) -> HistoryMatchIn {
        HistoryMatchIn {
            id: id.into(),
            home_id: home.into(),
            home_name: home.into(),
            away_id: away.into(),
            away_name: away.into(),
            home_score: Some(hs),
            away_score: Some(as_),
            status: "finished".into(),
            date: date.into(),
            round: "1".into(),
        }
    }

    #[test]
    fn open_stamps_the_schema_version() {
        let h = temp_history();
        let schema: i64 = h
            .conn
            .lock()
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(schema, HISTORY_SCHEMA_VERSION);
    }

    #[test]
    fn upsert_and_query_roundtrip() {
        let h = temp_history();
        let stored = h
            .upsert_season(&batch(
                "l_x",
                "2025/2026",
                vec![
                    m("m1", "A", "B", 2, 1, "2026-01-10"),
                    m("m2", "B", "A", 0, 0, "2026-02-01"),
                ],
            ))
            .unwrap();
        assert_eq!(stored, 2);
        let h2h = h.head_to_head("A", "B").unwrap();
        assert_eq!(h2h.len(), 2);
        // Newest first.
        assert_eq!(h2h[0].id, "m2");
        // Upsert same id with a new score — idempotent update.
        h.upsert_season(&batch(
            "l_x",
            "2025/2026",
            vec![m("m2", "B", "A", 1, 0, "2026-02-01")],
        ))
        .unwrap();
        let again = h.head_to_head("A", "B").unwrap();
        assert_eq!(again.len(), 2);
        assert_eq!(again[0].home_score, 1);
    }

    #[test]
    fn team_matches_and_seasons() {
        let h = temp_history();
        let mut finished_alias = m("k2", "E", "C", 3, 0, "2026-03-08");
        finished_alias.status = "FT".into();
        h.upsert_season(&batch(
            "l_y",
            "2026",
            vec![m("k1", "C", "D", 1, 1, "2026-03-01"), finished_alias],
        ))
        .unwrap();
        let team = h.team_matches("C", true).unwrap();
        assert_eq!(team.len(), 2);
        let seasons = h.list_seasons().unwrap();
        assert_eq!(seasons.len(), 1);
        assert_eq!(seasons[0].matches, 2);
        let season = h.season_matches("l_y", "2026").unwrap();
        assert_eq!(season.len(), 2);
        assert_eq!(season[0].id, "k1");
    }

    #[test]
    fn upsert_refreshes_names_and_team_ids() {
        let h = temp_history();
        h.upsert_season(&batch(
            "league",
            "2026",
            vec![m("id", "old", "away", 1, 0, "2026-01-01")],
        ))
        .unwrap();
        let mut corrected = m("id", "new", "away2", 2, 0, "2026-01-01");
        corrected.home_name = "New name".into();
        corrected.away_name = "Away name".into();
        let mut update = batch("league", "2026", vec![corrected]);
        update.league_name = "Renamed league".into();
        h.upsert_season(&update).unwrap();
        assert!(h.team_matches("old", true).unwrap().is_empty());
        let found = h.head_to_head("new", "away2").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].home_name, "New name");
        assert_eq!(found[0].away_name, "Away name");
        assert_eq!(h.list_seasons().unwrap()[0].league_name, "Renamed league");
    }

    #[test]
    fn open_sets_pragmas_composite_indexes_and_bulk_upsert_shares_timestamp() {
        let h = temp_history();
        {
            let conn = h.conn.lock().unwrap();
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

            for idx in [
                "idx_history_home_date",
                "idx_history_away_date",
                "idx_history_h2h",
            ] {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name=?1)",
                        [idx],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert!(exists, "missing index {idx}");
            }
            for redundant in ["idx_history_home", "idx_history_away"] {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name=?1)",
                        [redundant],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert!(!exists, "redundant index {redundant} should be absent");
            }
        }
        // Opening a database that previously had legacy single-column indexes drops them cleanly.
        {
            static LEGACY_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "sd-history-legacy-idx-{}-{}",
                std::process::id(),
                LEGACY_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&dir).unwrap();
            let opened = History::open(&dir).unwrap();
            opened
                .conn
                .lock()
                .unwrap()
                .execute_batch(
                    "CREATE INDEX idx_history_home ON history_matches (home_id);
                     CREATE INDEX idx_history_away ON history_matches (away_id);",
                )
                .unwrap();
            drop(opened);
            let reopened = History::open(&dir).unwrap();
            let conn = reopened.conn.lock().unwrap();
            for redundant in ["idx_history_home", "idx_history_away"] {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name=?1)",
                        [redundant],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert!(
                    !exists,
                    "reopen must drop legacy redundant index {redundant}"
                );
            }
            drop(conn);
            drop(reopened);
            let _ = std::fs::remove_dir_all(dir);
        }

        let bulk: Vec<_> = (0..60)
            .map(|i| {
                m(
                    &format!("bulk-{i}"),
                    "T1",
                    "T2",
                    i % 4,
                    (i + 1) % 3,
                    &format!("2026-01-{:02}", (i % 28) + 1),
                )
            })
            .collect();
        let stored = h.upsert_season(&batch("l_bulk", "2026", bulk)).unwrap();
        assert_eq!(stored, 60);
        let distinct_timestamps: i64 = h
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(DISTINCT stored_at) FROM history_matches WHERE league_id = 'l_bulk'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(distinct_timestamps, 1);
    }

    fn query_plan(
        conn: &rusqlite::Connection,
        sql: &str,
        params: &[&dyn rusqlite::ToSql],
    ) -> Vec<String> {
        let explain = format!("EXPLAIN QUERY PLAN {sql}");
        let mut stmt = conn.prepare(&explain).unwrap();
        stmt.query_map(params, |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    }

    #[test]
    fn history_queries_use_composite_indexes_without_temp_btree_for_team_matches() {
        let h = temp_history();
        let bulk: Vec<_> = (0..60)
            .map(|i| {
                m(
                    &format!("m-{i}"),
                    if i % 2 == 0 { "T1" } else { "T2" },
                    if i % 2 == 0 { "T2" } else { "T1" },
                    i % 4,
                    (i + 1) % 3,
                    &format!("2026-01-{:02}", (i % 28) + 1),
                )
            })
            .collect();
        h.upsert_season(&batch("l_plan", "2026", bulk)).unwrap();
        // Rare self-match must appear at most once in team_matches.
        h.upsert_season(&batch(
            "l_plan",
            "2026",
            vec![m("self-1", "T1", "T1", 1, 1, "2026-02-01")],
        ))
        .unwrap();
        let t1_matches = h.team_matches("T1", true).unwrap();
        assert_eq!(
            t1_matches.iter().filter(|row| row.id == "self-1").count(),
            1
        );
        assert_eq!(t1_matches[0].id, "self-1");

        let conn = h.conn.lock().unwrap();
        let team_finished = query_plan(
            &conn,
            "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE home_id = ?1 AND home_score >= 0 AND away_score >= 0
             UNION ALL
             SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE away_id = ?1 AND home_id != ?1 AND home_score >= 0 AND away_score >= 0
             ORDER BY date DESC, id DESC",
            &[&"T1"],
        );
        let team_all = query_plan(
            &conn,
            "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE home_id = ?1
             UNION ALL
             SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE away_id = ?1 AND home_id != ?1
             ORDER BY date DESC, id DESC",
            &[&"T1"],
        );
        let h2h = query_plan(
            &conn,
            "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE (home_id = ?1 AND away_id = ?2) OR (home_id = ?2 AND away_id = ?1)
             ORDER BY date DESC, id DESC
             LIMIT 200",
            &[&"T1", &"T2"],
        );
        let seasons = query_plan(
            &conn,
            "SELECT league_id, MAX(league_name), season, COUNT(*) AS n
             FROM history_matches
             GROUP BY league_id, season
             ORDER BY season DESC, league_name",
            &[],
        );
        let season_rows = query_plan(
            &conn,
            "SELECT id, league_id, season, home_id, home_name, away_id, away_name,
                    home_score, away_score, status, date, round
             FROM history_matches
             WHERE league_id = ?1 AND season = ?2
             ORDER BY date ASC, id ASC",
            &[&"l_plan", &"2026"],
        );
        for plan in [&team_finished, &team_all] {
            let joined = plan.join(" | ");
            assert!(joined.contains("MERGE (UNION ALL)"), "{joined}");
            assert!(joined.contains("idx_history_home_date"), "{joined}");
            assert!(joined.contains("idx_history_away_date"), "{joined}");
            assert!(!joined.contains("TEMP B-TREE"), "{joined}");
        }
        let h2h_joined = h2h.join(" | ");
        assert!(h2h_joined.contains("idx_history_h2h"), "{h2h_joined}");
        let seasons_joined = seasons.join(" | ");
        assert!(
            seasons_joined.contains("sqlite_autoindex_history_matches_1"),
            "{seasons_joined}"
        );
        let season_joined = season_rows.join(" | ");
        assert!(
            season_joined
                .contains("SEARCH history_matches USING INDEX sqlite_autoindex_history_matches_1"),
            "{season_joined}"
        );
    }

    #[test]
    fn batch_upsert_checkpoints_wal_passively_and_truncates_on_maintenance() {
        static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "sd-history-wal-test-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let wal_path = dir.join("history.sqlite3-wal");
        let h = History::open(&dir).unwrap();

        // Small write grows the WAL without triggering the batch checkpoint.
        h.upsert_season(&batch(
            "l_wal",
            "2026",
            vec![m("seed-1", "A", "B", 1, 0, "2026-01-01")],
        ))
        .unwrap();
        let wal_before = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        assert!(wal_before > 0, "expected write to populate -wal");

        // Batch write (>= 50 rows) runs non-blocking PRAGMA wal_checkpoint(PASSIVE):
        // all frames are checkpointed into the main DB without a blocking TRUNCATE lock.
        let bulk: Vec<_> = (0..60)
            .map(|i| {
                m(
                    &format!("wal-{i}"),
                    "T1",
                    "T2",
                    i % 3,
                    i % 2,
                    &format!("2026-01-{:02}", (i % 28) + 1),
                )
            })
            .collect();
        h.upsert_season(&batch("l_wal", "2026", bulk)).unwrap();
        {
            let conn = h.conn.lock().unwrap();
            let (busy, log_frames, ckpt_frames): (i64, i64, i64) = conn
                .query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .unwrap();
            assert_eq!(busy, 0);
            assert_eq!(
                log_frames, ckpt_frames,
                "PASSIVE checkpoint must flush all WAL frames"
            );
        }
        assert_eq!(h.season_matches("l_wal", "2026").unwrap().len(), 61);

        // Maintenance/close TRUNCATE shrinks the -wal file to 0 bytes.
        h.checkpoint_truncate();
        let wal_after_truncate = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        assert_eq!(
            wal_after_truncate, 0,
            "checkpoint_truncate must shrink history -wal to 0 bytes"
        );
        drop(h);
        let _ = std::fs::remove_dir_all(dir);
    }
}
