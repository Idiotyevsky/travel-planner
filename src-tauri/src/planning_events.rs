use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde::Serialize;

const RETENTION: i64 = 4096;
const DEFAULT_PAGE: i64 = 100;
const MAX_PAGE: i64 = 200;
const STORAGE: &str = "规划事件记录不可用，请重新打开行程。";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanningEvent {
    pub seq: i64,
    pub kind: String,
    pub run_id: Option<String>,
    pub trip_id: Option<String>,
    pub generation: Option<i64>,
    pub revision: Option<i64>,
    pub status: Option<String>,
    pub recorded_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventPage {
    pub events: Vec<PlanningEvent>,
    pub next_seq: i64,
    pub latest_seq: i64,
    pub has_more: bool,
    pub reset_required: bool,
}

/// Install the event projection after the queue and trip version tables exist.
pub fn initialize(database: &Connection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    transaction.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS planning_events (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            run_id TEXT,
            trip_id TEXT,
            generation INTEGER,
            revision INTEGER,
            status TEXT,
            recorded_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
        );
        CREATE TRIGGER IF NOT EXISTS planning_events_trim AFTER INSERT ON planning_events BEGIN
            DELETE FROM planning_events WHERE seq<=NEW.seq-{RETENTION};
        END;

        CREATE TRIGGER IF NOT EXISTS planning_events_job_create AFTER INSERT ON planning_jobs BEGIN
            INSERT INTO planning_events(kind,run_id,trip_id,generation,status)
            VALUES ('queued',NEW.id,NEW.trip_id,NEW.generation,NEW.status);
        END;
        CREATE TRIGGER IF NOT EXISTS planning_events_job_change AFTER UPDATE OF status,generation ON planning_jobs
        WHEN NEW.status IS NOT OLD.status OR NEW.generation IS NOT OLD.generation BEGIN
            INSERT INTO planning_events(kind,run_id,trip_id,generation,status)
            VALUES (
                CASE NEW.status
                    WHEN 'queued' THEN 'queued'
                    WHEN 'running' THEN 'claimed'
                    WHEN 'stopped' THEN 'stopped'
                    ELSE 'finished' END,
                NEW.id,NEW.trip_id,NEW.generation,NEW.status
            );
        END;
        CREATE TRIGGER IF NOT EXISTS planning_events_job_remove AFTER DELETE ON planning_jobs BEGIN
            INSERT INTO planning_events(kind,run_id,trip_id,generation)
            VALUES ('run_removed',OLD.id,OLD.trip_id,OLD.generation);
        END;

        CREATE VIEW IF NOT EXISTS planning_event_checkpoint_source AS
        WITH checkpoint AS (
            SELECT id,revision,
                CASE WHEN json_valid(data) THEN COALESCE(
                    json_extract(data,'$.tripId'),json_extract(data,'$.previous.id'),
                    json_extract(data,'$.result.id'),json_extract(data,'$.apiRun.tripId')
                ) END AS trip_id,
                CASE WHEN json_valid(data) THEN json_extract(data,'$.status') END AS state
            FROM planning_runs
        )
        SELECT checkpoint.id,checkpoint.revision,job.generation,
            COALESCE(job.trip_id,CASE WHEN typeof(checkpoint.trip_id)='text' THEN checkpoint.trip_id END) AS trip_id,
            CASE WHEN checkpoint.state IN ('running','interrupted','completed','discarded') THEN checkpoint.state END AS status
        FROM checkpoint LEFT JOIN planning_jobs job ON job.id=checkpoint.id;
        CREATE TRIGGER IF NOT EXISTS planning_events_checkpoint_create AFTER INSERT ON planning_runs BEGIN
            INSERT INTO planning_events(kind,run_id,trip_id,generation,revision,status)
            SELECT 'checkpoint',id,trip_id,generation,revision,status FROM planning_event_checkpoint_source WHERE id=NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS planning_events_checkpoint_update AFTER UPDATE OF revision ON planning_runs
        WHEN NEW.revision IS NOT OLD.revision BEGIN
            INSERT INTO planning_events(kind,run_id,trip_id,generation,revision,status)
            SELECT 'checkpoint',id,trip_id,generation,revision,status FROM planning_event_checkpoint_source WHERE id=NEW.id;
        END;

        CREATE TRIGGER IF NOT EXISTS planning_events_trip_commit AFTER INSERT ON trip_versions
        WHEN NEW.kind IN ('initial','revision') AND NEW.readable=1 BEGIN
            INSERT INTO planning_events(kind,trip_id,revision) VALUES ('trip_committed',NEW.trip_id,NEW.revision);
        END;
        CREATE TRIGGER IF NOT EXISTS planning_events_trip_delete AFTER DELETE ON trips
        WHEN typeof(OLD.id)='text' AND typeof(OLD.revision)='integer' BEGIN
            INSERT INTO planning_events(kind,trip_id,revision) VALUES ('trip_deleted',OLD.id,OLD.revision);
        END;"
    )).map_err(|_| STORAGE)?;
    transaction.commit().map_err(|_| STORAGE.into())
}

/// Cursor and page are read from one snapshot. Clients that need a full refresh
/// load state after this response and then resume at the returned high-water mark.
pub fn read(database: &Connection, after_seq: Option<i64>, limit: Option<i64>) -> Result<EventPage, String> {
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Deferred).map_err(|_| STORAGE)?;
    let (latest_seq, first): (i64, Option<i64>) = transaction.query_row(
        "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name='planning_events'),0),
            (SELECT MIN(seq) FROM planning_events)",
        [], |row| Ok((row.get(0)?, row.get(1)?)),
    ).map_err(|_| STORAGE)?;
    let first_cursor = first.map_or(latest_seq, |first| first - 1);
    let Some(after_seq) = after_seq.filter(|after| *after >= first_cursor && *after <= latest_seq) else {
        return Ok(EventPage { events: Vec::new(), next_seq: latest_seq, latest_seq, has_more: false, reset_required: true });
    };
    let limit = limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    let mut statement = transaction.prepare(
        "SELECT seq,kind,run_id,trip_id,generation,revision,status,recorded_at
         FROM planning_events WHERE seq>?1 ORDER BY seq LIMIT ?2",
    ).map_err(|_| STORAGE)?;
    let rows = statement.query_map(params![after_seq, limit + 1], |row| Ok(PlanningEvent {
        seq: row.get(0)?, kind: row.get(1)?, run_id: row.get(2)?, trip_id: row.get(3)?,
        generation: row.get(4)?, revision: row.get(5)?, status: row.get(6)?, recorded_at: row.get(7)?,
    })).map_err(|_| STORAGE)?;
    let mut events = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|_| STORAGE)?;
    let has_more = events.len() > limit as usize;
    if has_more { events.pop(); }
    let next_seq = events.last().map_or(after_seq, |event| event.seq);
    Ok(EventPage { events, next_seq, latest_seq, has_more, reset_required: false })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{job_queue, runtime_store, trip_store, trip_versions};
    use serde_json::{json, Value};
    use std::path::Path;

    fn database() -> Connection {
        let database = Connection::open_in_memory().unwrap();
        trip_versions::migrate(&database, Path::new("."), |transaction| {
            transaction.execute_batch(
                "CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
                 CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
                 CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);"
            ).map_err(|error| error.to_string())?;
            trip_store::initialize(transaction)
        }).unwrap();
        initialize(&database).unwrap();
        initialize(&database).unwrap();
        runtime_store::initialize(&database).unwrap();
        database
    }

    fn checkpoint(id: &str, revision: i64) -> Value {
        json!({
            "version": 1, "id": id, "tripId": "trip", "status": "running",
            "revision": revision, "updatedAt": "2026-12-01T12:00:00Z",
            "draft": {"notes": "私人行程正文"}
        })
    }

    #[test]
    fn reserves_events_for_state_and_checkpoint_changes_instead_of_heartbeats() {
        let database = database();
        let run = checkpoint("run", 1);
        job_queue::enqueue(&database, &run, None, None, 100).unwrap();
        job_queue::enqueue(&database, &run, None, None, 100).unwrap();
        job_queue::claim(&database, 200).unwrap().unwrap();
        let old_cursor = read(&database, None, None).unwrap().next_seq;
        job_queue::renew(&database, "run", 1, 500).unwrap();
        assert_eq!(read(&database, None, None).unwrap().latest_seq, old_cursor);
        let mut checkpoint = run.clone();
        checkpoint["revision"] = json!(2);
        let transaction = Transaction::new_unchecked(&database, TransactionBehavior::Immediate).unwrap();
        job_queue::assert_checkpoint_write(&transaction, &checkpoint, Some(1), 600).unwrap();
        runtime_store::save_in_transaction(&transaction, &checkpoint, Some(1)).unwrap();
        transaction.commit().unwrap();
        job_queue::stop(&database, "run", 700).unwrap();
        job_queue::stop(&database, "run", 710).unwrap();
        checkpoint["revision"] = json!(3);
        job_queue::enqueue(&database, &checkpoint, Some(2), None, 800).unwrap();
        assert_eq!(job_queue::claim(&database, 900).unwrap().unwrap().generation, 2);
        job_queue::finish(&database, "run", "failed", 2, 1000, Some("不应进事件的私人错误")).unwrap();
        job_queue::finish(&database, "run", "failed", 2, 1000, Some("不应进事件的私人错误")).unwrap();

        let first = read(&database, Some(0), Some(3)).unwrap();
        assert_eq!(first.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(), ["checkpoint", "queued", "claimed"]);
        assert!(first.has_more);
        assert_eq!(first.next_seq, 3);
        let remaining = read(&database, Some(first.next_seq), None).unwrap();
        let kinds = remaining.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>();
        assert_eq!(kinds, ["checkpoint", "stopped", "checkpoint", "queued", "claimed", "finished"]);
        assert_eq!(remaining.events[0].revision, Some(2));
        assert_eq!(remaining.events[0].generation, Some(1));
        assert_eq!(remaining.events[5].generation, Some(2));
        assert_eq!(remaining.events[5].status.as_deref(), Some("failed"));
        assert!(!remaining.has_more);
        assert!(!serde_json::to_string(&remaining).unwrap().contains("私人"));
    }

    #[test]
    fn state_and_plan_events_rollback_with_failed_commits_and_idempotent_retries_are_quiet() {
        let mut database = database();
        let run = checkpoint("run", 1);
        database.execute_batch("CREATE TRIGGER reject_job BEFORE INSERT ON planning_jobs BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        assert!(job_queue::enqueue(&database, &run, None, None, 100).is_err());
        assert_eq!(read(&database, Some(0), None).unwrap().latest_seq, 0);

        let trip = json!({"id":"trip","updatedAt":"v1","summary":"私人行程正文"});
        database.execute_batch("CREATE TRIGGER reject_receipt BEFORE INSERT ON trip_commit_receipts BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        assert!(trip_store::save(&mut database, &trip, None, Some("command"), None).is_err());
        assert_eq!(read(&database, Some(0), None).unwrap().latest_seq, 0);
        assert!(trip_versions::list(&database, "trip").unwrap().is_empty());
        database.execute_batch("DROP TRIGGER reject_receipt;").unwrap();
        trip_store::save(&mut database, &trip, None, Some("command"), None).unwrap();
        trip_store::save(&mut database, &trip, None, Some("command"), None).unwrap();
        trip_store::delete(&database, "trip", "v1").unwrap();
        let page = read(&database, Some(0), None).unwrap();
        assert_eq!(page.latest_seq, 2);
        assert_eq!(page.events[0].kind, "trip_committed");
        assert_eq!(page.events[0].revision, Some(1));
        assert_eq!(page.events[1].kind, "trip_deleted");
        assert_eq!(page.events[1].trip_id.as_deref(), Some("trip"));
        assert!(!serde_json::to_string(&page).unwrap().contains("私人"));
    }

    #[test]
    fn cursors_recover_or_paginate_after_bounded_retention() {
        let database = database();
        let initial = read(&database, None, None).unwrap();
        assert!(initial.reset_required);
        assert_eq!(initial.next_seq, 0);
        assert!(!read(&database, Some(0), None).unwrap().reset_required);
        database.execute(
            "WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value+1 FROM n WHERE value<?1)
             INSERT INTO planning_runs(id,data,updated_at,revision) SELECT 'legacy-'||value,'{}','v1',1 FROM n",
            [RETENTION + 5],
        ).unwrap();
        let count: i64 = database.query_row("SELECT count(*) FROM planning_events", [], |row| row.get(0)).unwrap();
        assert_eq!(count, RETENTION);
        let reset = read(&database, Some(0), None).unwrap();
        assert!(reset.reset_required);
        assert!(reset.events.is_empty());
        assert_eq!(reset.next_seq, RETENTION + 5);
        assert!(read(&database, Some(reset.latest_seq + 1), None).unwrap().reset_required);
        let page = read(&database, Some(5), Some(i64::MAX)).unwrap();
        assert_eq!(page.events[0].seq, 6);
        assert_eq!(page.events.len(), MAX_PAGE as usize);
        assert_eq!(page.next_seq, 5 + MAX_PAGE);
        assert!(page.has_more);
        assert!(!page.reset_required);
        assert!(!read(&database, Some(reset.next_seq), None).unwrap().has_more);
    }
}
