use crate::runtime_store;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use serde_json::{json, Value};

const LEASE_MS: i64 = 15_000;
const STORAGE: &str = "桌面任务队列操作失败，请重试。";
const STALE_BASE: &str = "关联行程已更新或删除，请从当前记录重新发起。";
const LOST_LEASE: &str = "桌面任务执行权已失效，请重新打开任务。";
const TRIP_MISMATCH: &str = "任务关联行程不一致。";
const AUXILIARY_MISMATCH: &str = "后台调查对应的行程或调查对象已变化，请从当前行程重新发起。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Claimed {
    pub run: Value,
    pub generation: i64,
    pub base_updated_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: String,
    pub trip_id: String,
    pub status: String,
    pub generation: i64,
    pub lease_until: Option<i64>,
    pub base_updated_at: Option<String>,
    pub updated_at: i64,
    pub error: Option<String>,
}

pub fn initialize(database: &Connection) -> Result<(), String> {
    database.execute_batch(
        "CREATE TABLE IF NOT EXISTS planning_jobs (
            id TEXT PRIMARY KEY,
            trip_id TEXT NOT NULL,
            base_updated_at TEXT,
            spec_version INTEGER,
            auxiliary_kind TEXT,
            auxiliary_anchor TEXT,
            auxiliary_request TEXT,
            status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed','stopped')),
            generation INTEGER NOT NULL CHECK(generation >= 0),
            lease_until INTEGER,
            queued_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            error TEXT,
            CHECK((status = 'running') = (lease_until IS NOT NULL))
        );
        CREATE INDEX IF NOT EXISTS planning_jobs_queue ON planning_jobs(status, queued_at);
        CREATE TRIGGER IF NOT EXISTS planning_job_delete AFTER DELETE ON planning_runs BEGIN
            DELETE FROM planning_jobs WHERE id = OLD.id;
        END;",
    ).map_err(|_| STORAGE)?;
    for (column, migration) in [
        ("spec_version", "ALTER TABLE planning_jobs ADD COLUMN spec_version INTEGER"),
        ("auxiliary_kind", "ALTER TABLE planning_jobs ADD COLUMN auxiliary_kind TEXT"),
        ("auxiliary_anchor", "ALTER TABLE planning_jobs ADD COLUMN auxiliary_anchor TEXT"),
        ("auxiliary_request", "ALTER TABLE planning_jobs ADD COLUMN auxiliary_request TEXT"),
    ] {
        let present: bool = database.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('planning_jobs') WHERE name=?1)", [column], |row| row.get(0)).map_err(|_| STORAGE)?;
        if !present { database.execute(migration, []).map_err(|_| STORAGE)?; }
    }
    database.execute("CREATE INDEX IF NOT EXISTS planning_jobs_auxiliary_active ON planning_jobs(trip_id,auxiliary_request)
        WHERE status IN ('queued','running') AND auxiliary_request IS NOT NULL", []).map_err(|_| STORAGE)?;
    Ok(())
}

fn associated_trip(run: &Value) -> Result<&str, String> {
    let associated = [run["tripId"].as_str(), run["previous"]["id"].as_str(), run["result"]["id"].as_str(), run["apiRun"]["tripId"].as_str()];
    let trip_id = associated.into_iter().flatten().find(|id| !id.is_empty()).ok_or("任务缺少关联行程")?;
    if associated.into_iter().flatten().any(|id| id != trip_id) { return Err(TRIP_MISMATCH.into()); }
    Ok(trip_id)
}

fn declared_base_matches(run: &Value, base: Option<&str>) -> bool {
    if let Some(saved) = run["savedResultUpdatedAt"].as_str() { return base == Some(saved); }
    let result_version = run["result"]["updatedAt"].as_str();
    base.is_some() && base == result_version || base == run["previous"]["updatedAt"].as_str()
}

struct AuxiliaryIdentity { kind: &'static str, anchor: String, request: String }

fn valid_map_request(input: &Value, previous: &Value) -> bool {
    match input["kind"].as_str() {
        Some("routes" | "places" | "prepareMap" | "hotelComparison") => true,
        Some("transportSelection") => {
            let selection = &input["selection"];
            let Some(id) = selection["bookingId"].as_str().filter(|id| !id.is_empty() && id.encode_utf16().count() <= 200) else { return false; };
            let Some(key) = selection["serviceKey"].as_str().filter(|key| key.encode_utf16().count() <= 600) else { return false; };
            if !serde_json::from_str::<Vec<Value>>(key).is_ok_and(|fields| fields.len() == 8) { return false; }
            previous["plan"]["bookings"].as_array().is_some_and(|bookings| {
                let mut matches = bookings.iter().filter(|booking| booking["id"].as_str() == Some(id));
                matches.next().is_some_and(|booking| booking["category"] == "transport" &&
                    booking["options"].as_array().is_some_and(|options| options.len() > 1 &&
                        options.iter().filter(|option| option["selected"] == true).count() == 1)) && matches.next().is_none()
            })
        }
        _ => false,
    }
}

fn auxiliary_identity(run: &Value, trip_id: &str) -> Result<Option<AuxiliaryIdentity>, String> {
    let auxiliary = &run["auxiliary"];
    if auxiliary.is_null() && run["mode"] != "auxiliary" { return Ok(None); }
    if run["mode"] != "auxiliary" || run["tripId"] != trip_id || run["previous"]["id"] != trip_id || !run["specVersion"].is_null()
        || !run["result"].is_null() || !run["submission"].is_null() || !run["savedResultUpdatedAt"].is_null()
        || run["previous"]["updatedAt"].as_str().is_none_or(str::is_empty)
    {
        return Err(AUXILIARY_MISMATCH.into());
    }
    let (kind, request) = match auxiliary["kind"].as_str() {
        Some("map") if valid_map_request(&auxiliary["input"], &run["previous"]) =>
            ("map", &auxiliary["input"]),
        Some("media") if auxiliary["target"]["key"].as_str().is_some_and(|key|
            key.encode_utf16().count() <= 2048 && ["hotel", "sight"].iter().any(|kind| auxiliary["target"]["kind"] == *kind
                && key.split_once(':').is_some_and(|(prefix, value)| prefix == *kind && !value.is_empty()))) =>
            ("media", &auxiliary["target"]),
        Some("weather") => ("weather", &auxiliary["kind"]),
        _ => return Err(AUXILIARY_MISMATCH.into()),
    };
    let usage = &run["apiRun"];
    let usage_kind = match kind {
        "media" | "weather" => kind,
        _ if request["kind"] == "routes" => "routes",
        _ => "places",
    };
    if !usage.is_null() && (usage["id"] != run["id"] || usage["kind"] != usage_kind || usage["tripId"] != trip_id) {
        return Err(AUXILIARY_MISMATCH.into());
    }
    let request = crate::trip_store::request_fingerprint(&json!([kind, request]), None);
    let anchor = crate::trip_store::request_fingerprint(&json!([request, run["previous"]]), None);
    Ok(Some(AuxiliaryIdentity { kind, anchor, request }))
}

fn check_auxiliary_identity(run: &Value, trip_id: &str, recorded: (Option<&str>, Option<&str>)) -> Result<(), String> {
    let identity = auxiliary_identity(run, trip_id)?;
    let requested = identity.as_ref().map_or((None, None), |identity| (Some(identity.kind), Some(identity.anchor.as_str())));
    if requested != recorded { return Err(AUXILIARY_MISMATCH.into()); }
    Ok(())
}

pub fn enqueue(
    database: &Connection, run: &Value, expected_revision: Option<i64>, base: Option<&str>, now: i64,
) -> Result<(), String> {
    if run["status"] != "running" { return Err("只可将准备运行的任务加入队列。".into()); }
    let id = run["id"].as_str().ok_or("任务ID无效")?;
    let trip_id = associated_trip(run)?;
    let auxiliary = auxiliary_identity(run, trip_id)?;
    if auxiliary.is_none() && !declared_base_matches(run, base) || auxiliary.is_some() && base.is_none() { return Err(STALE_BASE.into()); }
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    let (current, deleted) = transaction.query_row(
        "SELECT (SELECT updated_at FROM trips WHERE id=?1), EXISTS(SELECT 1 FROM trip_tombstones WHERE id=?1)",
        [trip_id], |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, bool>(1)?)),
    ).map_err(|_| STORAGE)?;
    if deleted || current.as_deref() != base { return Err(STALE_BASE.into()); }
    let spec_version = if auxiliary.is_none() {
        crate::trip_projects::assert_run_spec(&transaction, trip_id, run, true)?;
        crate::trip_projects::confirmed_version(&transaction, trip_id)?
    } else { None };
    if let Some(identity) = &auxiliary {
        let duplicate: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM planning_jobs WHERE trip_id=?1 AND auxiliary_request=?2 AND id<>?3 AND status IN ('queued','running'))",
            params![trip_id,identity.request,id], |row| row.get(0),
        ).map_err(|_| STORAGE)?;
        if duplicate { return Err("相同的补查任务已排队或正在执行。".into()); }
    }
    if let Some((status, saved_base, saved_trip, saved_run, saved_kind, saved_anchor)) = transaction.query_row(
        "SELECT job.status,job.base_updated_at,job.trip_id,run.data,job.auxiliary_kind,job.auxiliary_anchor
        FROM planning_jobs job JOIN planning_runs run ON run.id=job.id WHERE job.id=?1",
        [id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?, row.get::<_, Option<String>>(5)?)),
    ).optional().map_err(|_| STORAGE)? {
        if saved_trip != trip_id { return Err(TRIP_MISMATCH.into()); }
        check_auxiliary_identity(run, trip_id, (saved_kind.as_deref(), saved_anchor.as_deref()))?;
        let unchanged = saved_run == run.to_string();
        if matches!(status.as_str(), "queued" | "running") {
            if unchanged && saved_base.as_deref() == base { return Ok(()); }
            return Err("任务已排队或正在执行。".into());
        }
        if unchanged { return Err("任务已结束，请用当前检查点发起继续操作。".into()); }
    } else if auxiliary.is_some() {
        let usage_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM api_runs WHERE id=?1) OR EXISTS(
                SELECT 1 FROM trips, json_each(CASE WHEN json_valid(trips.data) THEN trips.data ELSE '{}' END,'$.apiRuns') usage
                WHERE trips.id=?2 AND CASE WHEN usage.type='object' THEN json_extract(usage.value,'$.id')=?1 ELSE 0 END
            )", params![id,trip_id], |row| row.get(0),
        ).map_err(|_| STORAGE)?;
        if run["previous"]["updatedAt"].as_str() != base || !run["scopedSubmission"].is_null() || !run["apiRun"].is_null() || usage_exists {
            return Err(AUXILIARY_MISMATCH.into());
        }
    }
    runtime_store::save_in_transaction(&transaction, run, expected_revision)?;
    transaction.execute(
        "INSERT INTO planning_jobs(id,trip_id,base_updated_at,status,generation,queued_at,updated_at,spec_version,auxiliary_kind,auxiliary_anchor,auxiliary_request)
        VALUES (?1,?2,?3,'queued',0,?4,?4,?5,?6,?7,?8)
        ON CONFLICT(id) DO UPDATE SET base_updated_at=excluded.base_updated_at,status='queued',
            lease_until=NULL,queued_at=excluded.queued_at,updated_at=excluded.updated_at,error=NULL,spec_version=excluded.spec_version",
        params![id, trip_id, base, now, spec_version, auxiliary.as_ref().map(|identity| identity.kind),
            auxiliary.as_ref().map(|identity| &identity.anchor), auxiliary.as_ref().map(|identity| &identity.request)],
    ).map_err(|_| STORAGE)?;
    transaction.commit().map_err(|_| STORAGE.into())
}

pub fn assert_dispatch_spec(database: &Connection, run_id: &str) -> Result<(), String> {
    let (trip_id, version, auxiliary): (String, Option<i64>, Option<String>) = database.query_row(
        "SELECT trip_id,spec_version,auxiliary_kind FROM planning_jobs WHERE id=?1", [run_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).map_err(|_| STORAGE)?;
    if auxiliary.is_some() { return Ok(()); }
    let current = crate::trip_projects::confirmed_version(database, &trip_id)?;
    if current == version { return Ok(()); }
    if version.is_none() {
        // Existing queues can predate version pinning for a legacy checkpoint.
        let anchor: String = database.query_row("SELECT json_object('draft',json_extract(data,'$.draft'),
            'previous',json_object('id',json_extract(data,'$.previous.id'),'specVersion',json_extract(data,'$.previous.specVersion')))
            FROM planning_runs WHERE id=?1", [run_id], |row| row.get(0)).map_err(|_| STORAGE)?;
        let anchor = serde_json::from_str(&anchor).map_err(|_| STORAGE)?;
        return crate::trip_projects::assert_run_spec(database, &trip_id, &anchor, true);
    }
    Err(crate::trip_projects::SPEC_STALE.into())
}

pub fn claim(database: &Connection, now: i64) -> Result<Option<Claimed>, String> {
    let until = now.checked_add(LEASE_MS).ok_or(STORAGE)?;
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    transaction.execute(
        "UPDATE planning_jobs AS job SET status='failed',lease_until=NULL,updated_at=?1,error=?2
        WHERE status IN ('queued','running') AND (
            EXISTS(SELECT 1 FROM trip_tombstones WHERE id=job.trip_id)
            OR CASE WHEN job.auxiliary_kind IS NOT NULL THEN NOT EXISTS(SELECT 1 FROM trips WHERE id=job.trip_id)
                ELSE job.base_updated_at IS NOT (SELECT updated_at FROM trips WHERE id=job.trip_id) END
        )", params![now, STALE_BASE],
    ).map_err(|_| STORAGE)?;
    let claimed = loop {
        let candidate = transaction.query_row(
        "SELECT job.id,job.generation,job.base_updated_at,job.trip_id,run.data
        FROM planning_jobs job JOIN planning_runs run ON run.id=job.id
        WHERE (job.status='queued' OR job.status='running' AND job.lease_until<=?1)
        AND COALESCE(json_extract(run.data,'$.status'),'') IN ('running','interrupted','completed')
        AND NOT EXISTS(SELECT 1 FROM planning_jobs active WHERE active.status='running' AND active.lease_until>?1)
        ORDER BY CASE WHEN job.status='running' THEN 0 ELSE 1 END,job.queued_at,job.rowid LIMIT 1",
        [now], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?)),
        ).optional().map_err(|_| STORAGE)?;
        let Some((id, generation, base_updated_at, trip_id, data)) = candidate else { break None; };
        let run: Value = serde_json::from_str(&data).map_err(|_| "任务检查点格式异常")?;
        if associated_trip(&run).as_deref() != Ok(trip_id.as_str()) {
            transaction.execute(
                "UPDATE planning_jobs SET status='failed',lease_until=NULL,updated_at=?2,error=?3 WHERE id=?1",
                params![id, now, TRIP_MISMATCH],
            ).map_err(|_| STORAGE)?;
            continue;
        }
        if let Err(error) = assert_dispatch_spec(&transaction, &id) {
            if error != crate::trip_projects::SPEC_STALE { return Err(error); }
            // A superseded task can acknowledge an already committed write. A queued
            // or abandoned task with no receipt can only retain its old checkpoint.
            if !crate::trip_store::has_submission_receipt(&transaction, &run)? {
                transaction.execute("UPDATE planning_jobs SET status='failed',lease_until=NULL,updated_at=?2,error=?3 WHERE id=?1",
                    params![id, now, error]).map_err(|_| STORAGE)?;
                continue;
            }
        }
        let generation = generation.checked_add(1).ok_or(STORAGE)?;
        transaction.execute(
            "UPDATE planning_jobs SET status='running',generation=?2,lease_until=?3,updated_at=?4,error=NULL WHERE id=?1",
            params![id, generation, until, now],
        ).map_err(|_| STORAGE)?;
        break Some(Claimed { run, generation, base_updated_at });
    };
    transaction.commit().map_err(|_| STORAGE)?;
    Ok(claimed)
}

pub fn assert_write(database: &Connection, id: &str, generation: Option<i64>, now: i64) -> Result<(), String> {
    let current = database.query_row(
        "SELECT job.status,job.generation,job.lease_until,
            (CASE WHEN job.auxiliary_kind IS NOT NULL THEN EXISTS(SELECT 1 FROM trips WHERE id=job.trip_id)
                ELSE job.base_updated_at IS (SELECT updated_at FROM trips WHERE id=job.trip_id) END)
                AND NOT EXISTS(SELECT 1 FROM trip_tombstones WHERE id=job.trip_id)
        FROM planning_jobs job JOIN planning_runs run ON run.id=job.id WHERE job.id=?1",
        [id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<i64>>(2)?, row.get::<_, bool>(3)?)),
    ).optional().map_err(|_| STORAGE)?;
    match (generation, current) {
        (Some(generation), Some((status, saved, Some(until), true))) if status == "running" && saved == generation && until > now => Ok(()),
        (None, Some((status, _, _, _))) if matches!(status.as_str(), "queued" | "running") => Err(LOST_LEASE.into()),
        (None, _) => Ok(()),
        _ => Err(LOST_LEASE.into()),
    }
}

pub fn assert_trip(database: &Connection, id: &str, trip_id: &str) -> Result<(), String> {
    let matched = database.query_row(
        "SELECT EXISTS(SELECT 1 FROM planning_jobs WHERE id=?1 AND trip_id=?2)",
        params![id, trip_id], |row| row.get::<_, bool>(0),
    ).map_err(|_| STORAGE)?;
    if matched { Ok(()) } else { Err(TRIP_MISMATCH.into()) }
}

pub fn assert_checkpoint_write(database: &Connection, run: &Value, generation: Option<i64>, now: i64) -> Result<(), String> {
    let id = run["id"].as_str().ok_or("任务ID无效")?;
    assert_write(database, id, generation, now)?;
    if generation.is_some() {
        let trip_id = associated_trip(run)?;
        assert_trip(database, id, trip_id)?;
        let (kind, anchor): (Option<String>, Option<String>) = database.query_row(
            "SELECT auxiliary_kind,auxiliary_anchor FROM planning_jobs WHERE id=?1", [id], |row| Ok((row.get(0)?,row.get(1)?)),
        ).map_err(|_| STORAGE)?;
        check_auxiliary_identity(run, trip_id, (kind.as_deref(), anchor.as_deref()))?;
    }
    Ok(())
}

pub fn auxiliary_checkpoint(database: &Connection, run_id: &str, generation: i64, now: i64, trip_id: &str, revision: i64) -> Result<Value, String> {
    assert_write(database, run_id, Some(generation), now)?;
    assert_trip(database, run_id, trip_id)?;
    let checkpoint = database.query_row(
        "SELECT run.data,job.auxiliary_kind,job.auxiliary_anchor FROM planning_jobs job JOIN planning_runs run ON run.id=job.id
        WHERE job.id=?1 AND run.revision=?2 AND job.auxiliary_kind IS NOT NULL",
        params![run_id,revision], |row| Ok((row.get::<_, String>(0)?,row.get::<_, String>(1)?,row.get::<_, String>(2)?)),
    ).optional().map_err(|_| STORAGE)?.ok_or(AUXILIARY_MISMATCH)?;
    let run = serde_json::from_str(&checkpoint.0).map_err(|_| AUXILIARY_MISMATCH)?;
    check_auxiliary_identity(&run, trip_id, (Some(&checkpoint.1), Some(&checkpoint.2)))?;
    Ok(run)
}

pub fn renew(database: &Connection, id: &str, generation: i64, now: i64) -> Result<(), String> {
    let until = now.checked_add(LEASE_MS).ok_or(STORAGE)?;
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    assert_write(&transaction, id, Some(generation), now)?;
    transaction.execute(
        "UPDATE planning_jobs SET lease_until=MAX(lease_until,?2),updated_at=MAX(updated_at,?3) WHERE id=?1",
        params![id, until, now],
    ).map_err(|_| STORAGE)?;
    transaction.commit().map_err(|_| STORAGE.into())
}

/// Update the lease base in the transaction that commits its own result.
pub fn record_trip_commit(transaction: &Transaction<'_>, id: &str, generation: i64, updated_at: &str) -> Result<(), String> {
    let written = transaction.execute(
        "UPDATE planning_jobs SET base_updated_at=?3 WHERE id=?1 AND generation=?2 AND status='running'",
        params![id, generation, updated_at],
    ).map_err(|_| STORAGE)?;
    if written != 1 { return Err(LOST_LEASE.into()); }
    Ok(())
}

pub fn finish(database: &Connection, id: &str, status: &str, generation: i64, now: i64, error: Option<&str>) -> Result<(), String> {
    if !matches!(status, "done" | "failed") { return Err("任务结束状态无效。".into()); }
    let error = error.filter(|_| status == "failed").map(|error| error.chars().take(500).collect::<String>());
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    let repeated = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM planning_jobs WHERE id=?1 AND status=?2 AND generation=?3 AND error IS ?4)",
        params![id, status, generation, error], |row| row.get::<_, bool>(0),
    ).map_err(|_| STORAGE)?;
    if repeated { return Ok(()); }
    assert_write(&transaction, id, Some(generation), now)?;
    transaction.execute(
        "UPDATE planning_jobs SET status=?2,lease_until=NULL,updated_at=?3,error=?4 WHERE id=?1",
        params![id, status, now, error],
    ).map_err(|_| STORAGE)?;
    transaction.commit().map_err(|_| STORAGE.into())
}

pub fn stop(database: &Connection, id: &str, now: i64) -> Result<(), String> {
    database.execute(
        "UPDATE planning_jobs SET status='stopped',lease_until=NULL,updated_at=?2,error=NULL WHERE id=?1 AND status IN ('queued','running')",
        params![id, now],
    ).map_err(|_| STORAGE)?;
    Ok(())
}

pub fn remove(database: &Connection, id: &str) -> Result<(), String> {
    let active: bool = database.query_row(
        "SELECT EXISTS(SELECT 1 FROM planning_jobs WHERE id=?1 AND status IN ('queued','running'))",
        [id],
        |row| row.get(0),
    ).map_err(|_| STORAGE)?;
    if active {
        return Err("运行中的任务请先停止再删除。".into());
    }
    database.execute("DELETE FROM planning_jobs WHERE id=?1", [id]).map_err(|_| STORAGE)?;
    database.execute("DELETE FROM planning_runs WHERE id=?1", [id]).map_err(|_| STORAGE)?;
    Ok(())
}

pub fn pause_imported_jobs(database: &Connection, now: i64) -> Result<(), String> {
    database.execute(
        "UPDATE planning_jobs SET status='stopped',lease_until=NULL,updated_at=MAX(updated_at,?1),error=NULL
         WHERE status IN ('queued','running')", [now],
    ).map_err(|_| STORAGE)?;
    Ok(())
}

pub fn list(database: &Connection) -> Result<Vec<JobStatus>, String> {
    let mut statement = database.prepare(
        "SELECT job.id,job.trip_id,job.status,job.generation,job.lease_until,job.base_updated_at,job.updated_at,job.error
        FROM planning_jobs job JOIN planning_runs run ON run.id=job.id
        ORDER BY CASE WHEN job.status IN ('queued','running') THEN 0 ELSE 1 END,job.updated_at DESC,job.rowid DESC LIMIT 80",
    ).map_err(|_| STORAGE)?;
    let rows = statement.query_map([], |row| Ok(JobStatus {
        id: row.get(0)?, trip_id: row.get(1)?, status: row.get(2)?, generation: row.get(3)?,
        lease_until: row.get(4)?, base_updated_at: row.get(5)?, updated_at: row.get(6)?, error: row.get(7)?,
    })).map_err(|_| STORAGE)?;
    rows.map(|row| row.map_err(|_| STORAGE.into())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn initialize_test(database: &Connection) {
        database.execute_batch(
            "CREATE TABLE trips(id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
            CREATE TABLE trip_tombstones(id TEXT PRIMARY KEY);
            CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
            CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);",
        ).unwrap();
        initialize(database).unwrap();
        initialize(database).unwrap();
        runtime_store::initialize(database).unwrap();
    }

    fn database() -> Connection {
        let database = Connection::open_in_memory().unwrap();
        initialize_test(&database);
        database
    }

    fn checkpoint(id: &str, trip: &str, revision: i64) -> Value {
        json!({"version":1,"id":id,"tripId":trip,"revision":revision,"status":"running","updatedAt":"2026-10-25T12:00:00.000Z"})
    }

    fn advance(database: &Connection, run: &Value, generation: i64, now: i64) -> Result<(), String> {
        let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).unwrap();
        assert_checkpoint_write(&transaction, run, Some(generation), now)?;
        runtime_store::save_in_transaction(&transaction, run, Some(run["revision"].as_i64().unwrap() - 1))?;
        transaction.commit().unwrap();
        Ok(())
    }

    #[test]
    fn transport_station_tasks_bind_the_original_selection_and_reject_other_bookings() {
        let database = database();
        database.execute("INSERT INTO trips(id,updated_at) VALUES('trip','base')", []).unwrap();
        let mut run = checkpoint("candidate-map", "trip", 1);
        run["mode"] = json!("auxiliary");
        run["previous"] = json!({"id":"trip","updatedAt":"base","plan":{"bookings":[
            {"id":"rail","category":"transport","options":[{"selected":true},{"selected":false}]},
            {"id":"ticket","category":"ticket","options":[{"selected":true},{"selected":false}]}
        ]}});
        let key = json!(["rail", null, "G103", "二等座", "2026-12-08", "上海南站", "2026-12-08", "杭州西站"]).to_string();
        run["auxiliary"] = json!({"kind":"map","input":{"kind":"transportSelection","selection":{"bookingId":"ticket","serviceKey":key}}});
        assert_eq!(enqueue(&database, &run, None, Some("base"), 100), Err(AUXILIARY_MISMATCH.into()));
        run["auxiliary"]["input"]["selection"]["bookingId"] = json!("rail");
        enqueue(&database, &run, None, Some("base"), 101).unwrap();
        let claimed = claim(&database, 102).unwrap().unwrap();
        assert_eq!(claimed.run["auxiliary"], run["auxiliary"]);
        run["revision"] = json!(2);
        run["auxiliary"]["input"]["selection"]["serviceKey"] =
            json!(json!(["rail", null, "G105", "二等座", "2026-12-08", "上海南站", "2026-12-08", "杭州西站"]).to_string());
        assert_eq!(advance(&database, &run, claimed.generation, 103), Err(AUXILIARY_MISMATCH.into()));
    }

    #[test]
    fn renewal_serializes_workers_and_the_next_lease_resumes_the_exact_checkpoint() {
        let uri = "file:shitu-test-leases?mode=memory&cache=shared";
        let first = Connection::open(uri).unwrap();
        initialize_test(&first);
        let second = Connection::open(uri).unwrap();
        let run = checkpoint("first", "trip-one", 1);
        enqueue(&first, &run, None, None, 100).unwrap();
        enqueue(&second, &run, None, None, 101).unwrap();
        enqueue(&second, &checkpoint("second", "trip-two", 1), None, None, 102).unwrap();
        assert!(assert_write(&second, "first", None, 103).is_err());
        let claimed = claim(&first, 104).unwrap().unwrap();
        assert_eq!(claimed.run, run);
        assert_eq!(claimed.generation, 1);
        assert!(claim(&second, 105).unwrap().is_none());

        renew(&first, "first", 1, 1000).unwrap();
        let mut saved = checkpoint("first", "trip-one", 2);
        saved["research"] = json!({"done":true});
        advance(&first, &saved, 1, 15000).unwrap();
        assert!(claim(&second, 15001).unwrap().is_none());
        assert!(advance(&first, &checkpoint("first", "trip-one", 3), 1, 16000).is_err());
        let reloaded = claim(&second, 16000).unwrap().unwrap();
        assert_eq!(reloaded.generation, 2);
        assert_eq!(reloaded.run, saved);
        assert!(renew(&first, "first", 1, 16001).is_err());
        assert!(finish(&first, "first", "done", 1, 16001, None).is_err());
        finish(&second, "first", "done", 2, 16002, None).unwrap();
        assert!(assert_write(&first, "first", None, 16003).is_ok());
        assert!(assert_write(&first, "first", Some(2), 16003).is_err());
        assert_eq!(claim(&first, 16004).unwrap().unwrap().run["id"], "second");
    }

    #[test]
    fn stop_fences_an_active_generation_and_preserves_its_checkpoint_for_continuing() {
        let database = database();
        let initial = checkpoint("task", "trip", 1);
        enqueue(&database, &initial, None, None, 100).unwrap();
        claim(&database, 101).unwrap().unwrap();
        let current = checkpoint("task", "trip", 2);
        advance(&database, &current, 1, 102).unwrap();
        stop(&database, "task", 103).unwrap();
        assert_eq!(list(&database).unwrap()[0].status, "stopped");
        assert!(claim(&database, 104).unwrap().is_none());
        assert!(advance(&database, &checkpoint("task", "trip", 3), 1, 105).is_err());
        assert!(finish(&database, "task", "done", 1, 105, None).is_err());
        assert_eq!(runtime_store::load(&database).unwrap(), vec![current.clone()]);
        assert!(enqueue(&database, &current, Some(1), None, 106).is_err());
        enqueue(&database, &checkpoint("task", "trip", 3), Some(2), None, 107).unwrap();
        let claimed = claim(&database, 108).unwrap().unwrap();
        assert_eq!(claimed.generation, 2);
        assert_eq!(claimed.run["revision"], 3);
    }

    #[test]
    fn trip_version_and_queue_write_share_one_transaction() {
        let database = database();
        database.execute_batch(
            "INSERT INTO trips(id,updated_at) VALUES('trip','base');
            CREATE TRIGGER reject_enqueue BEFORE INSERT ON planning_jobs WHEN NEW.id='reject'
            BEGIN SELECT RAISE(ABORT,'simulated queue failure'); END;",
        ).unwrap();
        assert!(enqueue(&database, &checkpoint("stale", "trip", 1), None, Some("old"), 100).is_err());
        let mut invalid = checkpoint("reject", "trip", 1);
        invalid["previous"] = json!({"id":"trip","updatedAt":"base"});
        invalid["apiRun"] = json!({"id":"usage","updatedAt":"2026-10-25T12:00:00.000Z","calls":[]});
        assert!(enqueue(&database, &invalid, None, Some("base"), 102).is_err());
        assert!(runtime_store::load(&database).unwrap().is_empty());
        assert_eq!(database.query_row("SELECT count(*) FROM api_runs", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        let mut valid = checkpoint("valid", "trip", 1);
        valid["previous"] = json!({"id":"trip","updatedAt":"base"});
        enqueue(&database, &valid, None, Some("base"), 103).unwrap();
        let mut replacement = valid.clone();
        replacement["revision"] = json!(2);
        assert!(enqueue(&database, &replacement, Some(1), Some("base"), 104).is_err());
        database.execute("UPDATE trips SET updated_at='new' WHERE id='trip'", []).unwrap();
        assert_eq!(enqueue(&database, &replacement, Some(1), Some("new"), 105), Err(STALE_BASE.into()));
        assert!(claim(&database, 105).unwrap().is_none());
        assert_eq!(list(&database).unwrap()[0].error.as_deref(), Some(STALE_BASE));
        assert_eq!(runtime_store::load(&database).unwrap(), vec![valid]);
    }

    #[test]
    fn a_completed_checkpoint_can_be_finalized_after_a_crash_and_deletion_removes_the_job() {
        let database = database();
        enqueue(&database, &checkpoint("task", "trip", 1), None, None, 100).unwrap();
        claim(&database, 101).unwrap().unwrap();
        let mut completed = checkpoint("task", "trip", 2);
        completed["status"] = json!("completed");
        advance(&database, &completed, 1, 102).unwrap();
        let recovered = claim(&database, 101 + LEASE_MS).unwrap().unwrap();
        assert_eq!(recovered.run, completed);
        finish(&database, "task", "done", 2, 102 + LEASE_MS, None).unwrap();
        finish(&database, "task", "done", 2, 103 + LEASE_MS, None).unwrap();
        database.execute("DELETE FROM planning_runs WHERE id='task'", []).unwrap();
        assert!(list(&database).unwrap().is_empty());
        assert_eq!(database.query_row("SELECT count(*) FROM planning_jobs", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        assert!(assert_write(&database, "task", Some(2), 104 + LEASE_MS).is_err());
    }

    #[test]
    fn a_committed_result_keeps_its_lease_and_pending_receipt_recoverable() {
        let database = database();
        enqueue(&database, &checkpoint("task", "trip", 1), None, None, 100).unwrap();
        claim(&database, 101).unwrap().unwrap();
        let mut submission = checkpoint("task", "trip", 2);
        submission["submission"] = json!({"baseUpdatedAt":null,"commandId":"original"});
        advance(&database, &submission, 1, 102).unwrap();
        let transaction = Transaction::new_unchecked(&database, TransactionBehavior::Immediate).unwrap();
        assert_write(&transaction, "task", Some(1), 103).unwrap();
        transaction.execute("INSERT INTO trips(id,updated_at) VALUES('trip','saved')", []).unwrap();
        record_trip_commit(&transaction, "task", 1, "saved").unwrap();
        transaction.commit().unwrap();
        assert!(assert_write(&database, "task", Some(1), 104).is_ok());
        let recovered = claim(&database, 101 + LEASE_MS).unwrap().unwrap();
        assert_eq!(recovered.base_updated_at.as_deref(), Some("saved"));
        assert_eq!(recovered.run, submission);
        assert_eq!(recovered.generation, 2);
    }

    #[test]
    fn a_valid_lease_only_writes_its_own_trip_and_recovery_skips_a_bad_legacy_checkpoint() {
        let database = database();
        enqueue(&database, &checkpoint("first", "trip-one", 1), None, None, 100).unwrap();
        enqueue(&database, &checkpoint("next", "trip-two", 1), None, None, 101).unwrap();
        claim(&database, 102).unwrap().unwrap();
        assert!(assert_trip(&database, "first", "trip-one").is_ok());
        assert_eq!(assert_trip(&database, "first", "trip-two"), Err(TRIP_MISMATCH.into()));
        let mut changed = checkpoint("first", "trip-one", 2);
        changed["result"] = json!({"id":"trip-two"});
        assert_eq!(advance(&database, &changed, 1, 103), Err(TRIP_MISMATCH.into()));
        let old_binary = checkpoint("first", "trip-three", 2);
        let old_transaction = Transaction::new_unchecked(&database, TransactionBehavior::Immediate).unwrap();
        runtime_store::save_in_transaction(&old_transaction, &old_binary, Some(1)).unwrap();
        old_transaction.commit().unwrap();
        assert_eq!(claim(&database, 102 + LEASE_MS).unwrap().unwrap().run["id"], "next");
        assert_eq!(list(&database).unwrap().iter().find(|job| job.id == "first").unwrap().error.as_deref(), Some(TRIP_MISMATCH));
    }

    #[test]
    fn remove_deletes_finished_or_stopped_jobs_and_protects_active_jobs() {
        let database = database();
        enqueue(&database, &checkpoint("active", "trip-a", 1), None, None, 100).unwrap();
        enqueue(&database, &checkpoint("done-job", "trip-b", 1), None, None, 101).unwrap();
        claim(&database, 102).unwrap().unwrap();
        assert!(remove(&database, "active").is_err());
        stop(&database, "done-job", 103).unwrap();
        remove(&database, "done-job").unwrap();
        assert!(list(&database).unwrap().iter().all(|job| job.id != "done-job"));
        stop(&database, "active", 104).unwrap();
        remove(&database, "active").unwrap();
        assert!(list(&database).unwrap().is_empty());
    }
}
