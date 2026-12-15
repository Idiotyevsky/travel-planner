use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use std::collections::HashSet;

const CONFLICT: &str = "任务已由其他窗口更新或已移除，请重新打开后继续。";
const CHECKPOINT_BYTES: usize = 104_000_000;
const READ_FAILED: &str = "任务读取失败";

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn usable_day(day: &Value) -> bool {
    list(&day["items"]).iter().any(|item| item["title"].as_str().is_some_and(|title| !title.trim().is_empty() &&
        !title.contains("等待补充具体安排") && !title.contains("当天行程待完善")) && item["transport"] != "待规划")
}

fn planning_notes(run: &Value) -> impl Iterator<Item = &str> + Clone {
    list(&run["warnings"]).iter().filter_map(Value::as_str)
        .chain(list(&run["result"]["checks"]).iter().filter_map(|check| check["message"].as_str()))
}

fn ready_dates<'a>(run: &'a Value, days: &'a Value) -> HashSet<&'a str> {
    let pending: HashSet<&str> = planning_notes(run).filter_map(|note| note.get(..10)
        .filter(|date| note.strip_prefix(date).is_some_and(|rest| rest.starts_with("安排待完善：")))).collect();
    list(days).iter().filter(|day| usable_day(day)).filter_map(|day| day["date"].as_str())
        .filter(|date| !pending.contains(date) && !run["steps"][format!("date:{date}")]["status"]
            .as_str().is_some_and(|status| status != "passed")).collect()
}

fn completed_with_gaps(database: &Connection, run: &Value) -> Result<bool, String> {
    let result = &run["result"];
    if !result.is_object() || !run["mode"].is_null() || [&result["lastAdjustment"]["operation"], &run["adjustment"]["intent"]["operation"], &run["input"]["operation"]]
        .into_iter().find_map(Value::as_str).is_some_and(|operation| matches!(operation, "hotel_evidence" | "booking_evidence")) { return Ok(false); }
    let status = run["overviewStatus"].as_str();
    if status == Some("failed") || status.is_none() && planning_notes(run).any(|note| note.starts_with("方案总览待完善")) ||
        run["steps"]["overview"]["status"].as_str().is_some_and(|status| status != "passed") ||
        result["plan"]["summary"].as_str().is_some_and(|summary| summary.starts_with("查询成果已保留。") && summary.contains("可以先查看已打开的网页、购票与酒店线索，再继续完善行程。")) {
        return Ok(true);
    }
    let Some(start) = result["draft"]["startDate"].as_str() else { return Ok(false) };
    let Some(end) = result["draft"]["endDate"].as_str() else { return Ok(false) };
    let actual = ready_dates(run, &result["plan"]["days"]).into_iter().filter(|date| *date >= start && *date <= end).count();
    let expected: Option<i64> = database.query_row("SELECT CAST(julianday(?2)-julianday(?1) AS INTEGER)+1", params![start, end], |row| row.get(0)).map_err(|_| READ_FAILED)?;
    Ok(expected.is_some_and(|expected| actual < expected.clamp(0, 15) as usize))
}

fn summarize(database: &Connection, run: &Value) -> Result<Value, String> {
    let status = match run["status"].as_str() {
        Some("running") => "running",
        Some("interrupted") => "interrupted",
        Some("completed") if completed_with_gaps(database, run)? => "interrupted",
        _ => return Ok(Value::Null),
    };
    let draft = &run["draft"];
    let waypoints: Vec<&str> = list(&draft["waypoints"]).iter().filter_map(Value::as_str).take(40).collect();
    let trip_id = [&run["tripId"], &run["previous"]["id"], &run["result"]["id"], &run["apiRun"]["tripId"]].into_iter().find_map(Value::as_str);
    let days = [&run["result"]["plan"]["days"], &run["plan"]["days"], &run["days"]]
        .into_iter().find(|days| days.is_array()).unwrap_or(&Value::Null);
    Ok(json!({
        "id": run["id"], "revision": run["revision"], "tripId": trip_id, "status": status,
        "specVersion": run["specVersion"],
        "auxiliary": run["auxiliary"]["kind"],
        "reusable": run["specVersion"].as_i64().is_some() && run["mode"].is_null() && run["previous"].is_null() && run["input"].is_null() && run["adjustment"].is_null() && run["savedResultUpdatedAt"].is_null()
            && run["steps"].as_object().is_some_and(|steps| steps.iter().any(|(key, step)| (key == "overview" || key.starts_with("date:")) && step["status"] == "passed")),
        "draft": { "origin": draft["origin"].as_str().unwrap_or_default(), "destination": draft["destination"].as_str().unwrap_or_default(), "waypoints": waypoints },
        "readSourceCount": list(&run["research"]["sources"]).iter().filter(|source| source["state"] == "read").count(),
        "readyDayCount": ready_dates(run, days).len(),
        "hasSubmission": run["submission"].is_object(), "review": run["submission"]["review"],
        "rejected": run["result"]["lastAdjustment"]["disposition"] == "rejected",
    }))
}

fn save_summary(database: &Connection, id: &str, revision: i64, updated: &str, run: &Value) -> Result<(), String> {
    let data = summarize(database, run)?.to_string();
    database.execute("INSERT INTO planning_run_summaries(id,revision,updated_at,data) VALUES (?1,?2,?3,?4)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at,data=excluded.data",
        params![id, revision, updated, data]).map_err(|_| "任务摘要保存失败")?;
    Ok(())
}

pub fn initialize(database: &Connection) -> Result<(), String> {
    // Full checkpoints remain JSON for guard and audit queries. The workbench
    // reads this small index, with the checkpoint and index written together.
    database.execute_batch("CREATE TABLE IF NOT EXISTS planning_run_summaries(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,updated_at TEXT NOT NULL,data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS planning_run_summaries_recent ON planning_run_summaries(updated_at DESC);
        CREATE TRIGGER IF NOT EXISTS planning_run_summary_delete AFTER DELETE ON planning_runs BEGIN DELETE FROM planning_run_summaries WHERE id=OLD.id; END;").map_err(|_| "任务摘要初始化失败")?;
    let transaction = Transaction::new_unchecked(database, rusqlite::TransactionBehavior::Immediate).map_err(|_| READ_FAILED)?;
    {
        let mut statement = transaction.prepare("SELECT run.id,run.revision,run.updated_at,run.data FROM planning_runs run
            WHERE NOT EXISTS(SELECT 1 FROM planning_run_summaries summary WHERE summary.id=run.id AND summary.revision=run.revision)").map_err(|_| READ_FAILED)?;
        let mut rows = statement.query([]).map_err(|_| READ_FAILED)?;
        while let Some(row) = rows.next().map_err(|_| READ_FAILED)? {
            let (Ok(id), Ok(revision), Ok(updated)) = (row.get::<_, String>(0), row.get::<_, i64>(1), row.get::<_, String>(2)) else { continue };
            let run: Value = row.get_ref(3).ok().and_then(|data| data.as_str().ok()).and_then(|data| serde_json::from_str(data).ok()).unwrap_or(Value::Null);
            save_summary(&transaction, &id, revision, &updated, &run)?;
        }
    }
    transaction.commit().map_err(|_| READ_FAILED.into())
}

pub fn save_usage(database: &Connection, run: &Value) -> Result<(), String> {
    let id = run["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 100).ok_or("用量记录ID无效")?;
    let updated = run["updatedAt"].as_str().filter(|value| value.len() <= 40).ok_or("用量记录时间无效")?;
    let data = serde_json::to_string(run).map_err(|_| "用量记录格式无效")?;
    if data.len() > 1_000_000 || run["calls"].as_array().is_none_or(|calls| calls.len() > 1000) { return Err("用量记录过大或格式异常".into()); }
    database.execute("INSERT INTO api_runs(id,data,updated_at) VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE excluded.updated_at>=api_runs.updated_at", params![id, data, updated]).map_err(|_| "API用量记录保存失败")?;
    Ok(())
}

#[cfg(test)]
fn save(database: &Connection, run: &Value, expected_revision: Option<i64>) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(database, rusqlite::TransactionBehavior::Immediate).map_err(|_| "任务检查点保存失败")?;
    save_in_transaction(&transaction, run, expected_revision)?;
    transaction.commit().map_err(|_| "任务检查点保存失败".into())
}

pub fn save_in_transaction(database: &Transaction<'_>, run: &Value, expected_revision: Option<i64>) -> Result<(), String> {
    let id = run["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 100).ok_or("任务ID无效")?;
    let revision = run["revision"].as_i64().filter(|revision| *revision > 0).ok_or("任务版本无效")?;
    let updated = run["updatedAt"].as_str().ok_or("任务时间无效")?;
    if run["version"] != 1 { return Err("任务格式版本不支持".into()); }
    if expected_revision.is_some_and(|expected| expected <= 0) || expected_revision.unwrap_or(0).checked_add(1) != Some(revision) {
        return Err("任务检查点必须按连续版本保存".into());
    }
    let data = serde_json::to_string(run).map_err(|_| "任务格式无效")?;
    if data.len() > CHECKPOINT_BYTES { return Err("任务检查点超过 104 MB，请精简本次调查资料后重试。".into()); }

    // Check deletion and write against the same database snapshot, including when two app processes use this store.
    let deleted: bool = database.query_row("SELECT EXISTS(SELECT 1 FROM trip_tombstones AS deleted WHERE deleted.id IN (
        json_extract(?1,'$.tripId'),json_extract(?1,'$.previous.id'),json_extract(?1,'$.result.id'),json_extract(?1,'$.apiRun.tripId')
    ) OR EXISTS(SELECT 1 FROM planning_runs AS run WHERE run.id=?2 AND deleted.id IN (
        json_extract(run.data,'$.tripId'),json_extract(run.data,'$.previous.id'),json_extract(run.data,'$.result.id'),json_extract(run.data,'$.apiRun.tripId')
    )))", params![data, id], |row| row.get(0)).map_err(|_| "任务关联行程读取失败")?;
    if deleted { return Err(CONFLICT.into()); }
    let current = database.query_row("SELECT data, revision, json_extract(data,'$.status'), json_extract(data,'$.tripId'), json_extract(data,'$.specVersion') FROM planning_runs WHERE id=?1", [id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, Option<String>>(3)?, row.get::<_, Option<i64>>(4)?))
    }).optional().map_err(|_| "任务版本读取失败")?;
    if current.as_ref().is_some_and(|(value, saved, ..)| *saved == revision && *value == data) { return Ok(()); }
    if let Some(claim) = run.get("specVersion") {
        let version = claim.as_i64().filter(|version| *version > 0).ok_or(CONFLICT)?;
        let trip_id = run["tripId"].as_str().ok_or(CONFLICT)?;
        let linked = [&run["previous"]["id"], &run["result"]["id"], &run["apiRun"]["tripId"]];
        if linked.into_iter().any(|value| !value.is_null() && value.as_str() != Some(trip_id)) || current.as_ref().is_some_and(|(_, _, _, id, spec)| id.as_deref() != Some(trip_id) || *spec != Some(version)) {
            return Err(CONFLICT.into());
        }
        crate::trip_projects::assert_run_spec(database, trip_id, run, false)?;
    } else if current.as_ref().is_some_and(|(_, _, _, _, spec)| spec.is_some()) {
        return Err(CONFLICT.into());
    }
    let changed = match (current, expected_revision) {
        (None, None) => database.execute("INSERT INTO planning_runs(id,data,updated_at,revision) VALUES (?1,?2,?3,?4)", params![id, data, updated, revision]),
        (Some((_, saved, status, ..)), Some(expected)) if saved == expected && status.as_deref() != Some("discarded") => {
            database.execute("UPDATE planning_runs SET data=?2,updated_at=?3,revision=?4 WHERE id=?1 AND revision=?5", params![id, data, updated, revision, expected])
        }
        _ => return Err(CONFLICT.into()),
    }.map_err(|_| "任务检查点保存失败")?;
    if changed != 1 { return Err(CONFLICT.into()); }
    save_summary(database, id, revision, updated, run)?;
    if let Some(usage) = run.get("apiRun") { save_usage(database, usage)?; }
    Ok(())
}

pub fn load_summaries(database: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = database.prepare("SELECT summary.data FROM planning_run_summaries summary JOIN planning_runs run ON run.id=summary.id AND run.revision=summary.revision
        WHERE summary.data<>'null' AND NOT EXISTS(SELECT 1 FROM trip_tombstones WHERE id=json_extract(summary.data,'$.tripId'))
        ORDER BY summary.updated_at DESC LIMIT 40").map_err(|_| READ_FAILED)?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|_| READ_FAILED)?;
    rows.map(|row| serde_json::from_str(&row.map_err(|_| READ_FAILED)?).map_err(|_| "任务摘要格式异常".into())).collect()
}

pub fn load_one(database: &Connection, id: &str) -> Result<Option<Value>, String> {
    let data: Option<String> = database.query_row("SELECT data FROM planning_runs run WHERE id=?1 AND CASE WHEN json_valid(run.data)
        THEN json_extract(run.data,'$.status') IN ('running','interrupted','completed') AND NOT EXISTS(SELECT 1 FROM trip_tombstones WHERE id IN (
            json_extract(run.data,'$.tripId'),json_extract(run.data,'$.previous.id'),json_extract(run.data,'$.result.id'),json_extract(run.data,'$.apiRun.tripId')
        )) ELSE 0 END", [id], |row| row.get(0)).optional().map_err(|_| READ_FAILED)?;
    data.map(|data| serde_json::from_str(&data).map_err(|_| "任务格式异常".into())).transpose()
}

pub fn load(database: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = database.prepare("SELECT data FROM planning_runs AS run
        WHERE CASE WHEN json_valid(run.data) THEN json_extract(data,'$.status') IN ('running','interrupted','completed')
        AND NOT EXISTS(SELECT 1 FROM trip_tombstones WHERE id IN (
            json_extract(run.data,'$.tripId'),json_extract(run.data,'$.previous.id'),json_extract(run.data,'$.result.id'),json_extract(run.data,'$.apiRun.tripId')
        )) ELSE 0 END
        ORDER BY CASE WHEN json_extract(data,'$.status')='completed' THEN 1 ELSE 0 END, updated_at DESC LIMIT 40").map_err(|_| "任务读取失败")?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|_| "任务读取失败")?;
    let mut result = Vec::new();
    let mut bytes: usize = 2;
    for row in rows {
        let data = row.map_err(|_| READ_FAILED)?;
        bytes += data.len() + 1;
        if bytes > CHECKPOINT_BYTES + 4096 { break; }
        result.push(serde_json::from_str(&data).map_err(|_| "任务格式异常")?);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn database() -> Connection {
        let database = Connection::open_in_memory().unwrap();
        database.execute_batch("CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
            CREATE TABLE trip_tombstones(id TEXT PRIMARY KEY,deleted_at TEXT NOT NULL);
            CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);").unwrap();
        initialize(&database).unwrap();
        database
    }

    fn checkpoint(revision: i64) -> Value {
        json!({"version":1,"id":"test","revision":revision,"status":"running","updatedAt":"2026-10-25T12:00:00.000Z"})
    }

    #[test]
    fn summary_counts_passed_dates_but_keeps_old_artifacts() {
        let database = database();
        let mut run = checkpoint(1);
        run["status"] = json!("completed");
        run["overviewStatus"] = json!("ready");
        run["result"] = json!({
            "draft":{"startDate":"2026-10-25","endDate":"2026-10-26"},
            "plan":{"days":[
                {"date":"2026-10-25","items":[{"title":"已核对的第一天"}]},
                {"date":"2026-10-26","items":[{"title":"第二天的原安排"}]}
            ]}
        });
        run["steps"] = json!({"overview":{"status":"passed"}, "date:2026-10-26":{"status":"pending"}});
        let summary = summarize(&database, &run).unwrap();
        assert_eq!(summary["status"], "interrupted");
        assert_eq!(summary["readyDayCount"], 1);
        assert_eq!(run["result"]["plan"]["days"][1]["items"][0]["title"], "第二天的原安排");
        run["steps"]["date:2026-10-26"]["status"] = json!("passed");
        assert!(summarize(&database, &run).unwrap().is_null());
    }

    #[test]
    fn large_checkpoints_restore_exact_bytes_after_reopen_and_keep_brief_summaries() {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("checkpoint-{nonce}"));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("fixture.sqlite3");
        let sources: Vec<Value> = (0..88).map(|index| json!({"id": format!("source-{index}"), "state":"read", "content":"中文".repeat(20_000)})).collect();
        let mut run = checkpoint(1);
        let draft = json!({"origin":"上海","destination":"杭州","waypoints":[]});
        run["draft"] = draft.clone();
        run["previous"] = json!({"id":"trip","draft":draft,"sources":sources});
        let first = Connection::open(&path).unwrap();
        first.execute_batch("CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
            CREATE TABLE trip_tombstones(id TEXT PRIMARY KEY,deleted_at TEXT NOT NULL);
            CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);").unwrap();
        initialize(&first).unwrap();
        assert!(run.to_string().len() > 10_000_000);
        save(&first, &run, None).unwrap();
        run["revision"] = json!(2);
        run["status"] = json!("interrupted");
        run["result"] = run["previous"].clone();
        run["submission"] = json!({"commandId":"proposal","review":"pending"});
        assert!(run.to_string().len() > 20_000_000);
        save(&first, &run, Some(1)).unwrap();
        drop(first);

        let reopened = Connection::open(&path).unwrap();
        initialize(&reopened).unwrap();
        let summaries = load_summaries(&reopened).unwrap();
        assert_eq!(summaries.len(), 1);
        assert!(summaries[0].to_string().len() < 500);
        assert_eq!(summaries[0]["review"], "pending");
        assert_eq!(load_one(&reopened, "test").unwrap(), Some(run));
        reopened.execute("DELETE FROM planning_runs WHERE id='test'", []).unwrap();
        assert!(load_summaries(&reopened).unwrap().is_empty());
        drop(reopened);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn only_the_exact_checkpoint_base_can_advance() {
        let database = database();
        let initial = checkpoint(1);
        save(&database, &initial, None).unwrap();
        let mut current = checkpoint(2);
        current["sources"] = json!(["已读资料"]);
        save(&database, &current, Some(1)).unwrap();
        save(&database, &current, Some(1)).unwrap();
        assert_eq!(save(&database, &checkpoint(2), Some(1)), Err(CONFLICT.into()));
        assert!(save(&database, &checkpoint(3), Some(1)).is_err());
        assert_eq!(load(&database).unwrap(), vec![current]);
    }

    #[test]
    fn discarded_checkpoint_cannot_be_reactivated() {
        let database = database();
        save(&database, &checkpoint(1), None).unwrap();
        let mut discarded = checkpoint(2);
        discarded["status"] = json!("discarded");
        save(&database, &discarded, Some(1)).unwrap();
        save(&database, &discarded, Some(1)).unwrap();
        assert_eq!(save(&database, &checkpoint(3), Some(2)), Err(CONFLICT.into()));
        assert!(load(&database).unwrap().is_empty());
    }

    #[test]
    fn deleted_trip_hides_legacy_checkpoint_and_rejects_late_writes() {
        let database = database();
        let mut old = checkpoint(1);
        old["previous"] = json!({"id":"deleted-trip"});
        save(&database, &old, None).unwrap();
        database.execute("INSERT INTO trip_tombstones VALUES('deleted-trip','deleted')", []).unwrap();
        assert!(load(&database).unwrap().is_empty());
        assert_eq!(save(&database, &checkpoint(2), Some(1)), Err(CONFLICT.into()));
        database.execute("DELETE FROM planning_runs", []).unwrap();
        assert_eq!(save(&database, &old, None), Err(CONFLICT.into()));
        assert_eq!(save(&database, &checkpoint(2), Some(1)), Err(CONFLICT.into()));
    }

    #[test]
    fn rejected_checkpoint_cannot_overwrite_usage() {
        let database = database();
        save(&database, &checkpoint(1), None).unwrap();
        let mut winner = checkpoint(2);
        winner["apiRun"] = json!({"id":"usage","updatedAt":"2026-10-25T12:01:00.000Z","calls":["retained request"]});
        save(&database, &winner, Some(1)).unwrap();
        let mut loser = checkpoint(2);
        loser["apiRun"] = json!({"id":"usage","updatedAt":"2026-10-25T12:02:00.000Z","calls":[]});
        assert_eq!(save(&database, &loser, Some(1)), Err(CONFLICT.into()));
        let usage: String = database.query_row("SELECT data FROM api_runs WHERE id='usage'", [], |row| row.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&usage).unwrap(), winner["apiRun"]);
        let mut invalid = checkpoint(3);
        invalid["apiRun"] = json!({"id":"usage"});
        assert!(save(&database, &invalid, Some(2)).is_err());
        assert_eq!(load(&database).unwrap(), vec![winner]);
    }
}
