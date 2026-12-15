use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const CONFLICT: &str = "行程已由其他窗口修改或删除，本次旧结果未覆盖；请重新打开当前记录。";
const SAVE_FAILED: &str = "行程保存失败，原记录已保留，可重试保存。";
const COMMAND_CONFLICT: &str = "这次保存指令已用于不同内容，请从当前行程重新发起。";
const PLANNING_CONFLICT: &str = "待保存方案已由其他窗口更新或移除，请重新打开后操作。";
pub(crate) const TRIP_STORAGE_BYTES: usize = 32_000_000;
pub(crate) const TRIP_SCHEMA_VERSION: u64 = 9;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanningCommitGuard {
    run_id: String,
    revision: u64,
}

pub(crate) fn request_fingerprint(trip: &Value, expected: Option<&str>) -> String {
    let mut request = json!([expected, trip]);
    request.sort_all_objects();
    format!("{:x}", Sha256::digest(request.to_string()))
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn order_details(plan: &Value, booking: &Value) -> Value {
    let id = &booking["id"];
    let options: Vec<Value> = list(&booking["options"]).iter().map(|option| {
        let service = &option["transportService"];
        let segments: Vec<Value> = list(&service["segments"]).iter().map(|leg|
            json!([leg["operator"], leg["serviceId"], leg["departure"], leg["arrival"]])).collect();
        json!([option["name"], option["selected"] == true, option["url"].as_str().unwrap_or_default(), option["price"],
            option["priceBasis"].as_str().unwrap_or("unknown"), service["mode"], service["operator"], service["serviceId"],
            service["fareClass"], service["departure"], service["arrival"], segments])
    }).collect();
    let stays: Vec<Value> = list(&plan["stay"]["segments"]).iter().filter(|stay| &stay["bookingId"] == id)
        .map(|stay| json!([stay["checkIn"], stay["checkOut"], stay["city"], stay["optionIndex"]])).collect();
    let activities: Vec<Value> = list(&plan["days"]).iter().flat_map(|day| list(&day["items"]).iter().filter(|item| &item["bookingId"] == id)
        .map(|item| json!([day["date"], item["start"], item["end"], item["title"], item["location"], item["transport"], item["optionIndex"], item["cost"]]))).collect();
    json!([booking["title"], booking["category"], booking["city"].as_str().unwrap_or_default(),
        booking["url"].as_str().unwrap_or_default(), options, stays, activities])
}

fn booked_ids(trip: &Value) -> BTreeSet<&str> {
    list(&trip["bookedIds"]).iter().filter_map(Value::as_str)
        .filter(|id| list(&trip["plan"]["bookings"]).iter().any(|booking| booking["id"].as_str() == Some(id))).collect()
}

fn owned_costs(plan: &Value, booking: &Value) -> Vec<Value> {
    let options = list(&booking["options"]);
    let ids: BTreeSet<&str> = options.iter().filter_map(|option| option["costId"].as_str()).filter(|id| !id.is_empty()).collect();
    let extras: BTreeSet<&str> = options.iter().flat_map(|option| list(&option["extras"]).iter().filter_map(|fee| fee["costId"].as_str())).collect();
    let mut lines: Vec<(&str, &Value)> = list(&plan["budget"]).iter().flat_map(|row| list(&row["items"]))
        .filter_map(|line| line["costId"].as_str().map(|id| (id, line)))
        .filter(|(id, _)| ids.contains(id) || extras.contains(id) || ids.iter().any(|base| id.strip_prefix(*base).is_some_and(|rest| rest.starts_with(":extra:"))))
        .collect();
    lines.sort_by_key(|(id, _)| *id);
    lines.into_iter().map(|(id, line)| json!([id, line["unitPrice"], line["quantity"]])).collect()
}

fn assert_planning_orders(previous: &Value, next: &Value) -> Result<(), String> {
    let payments = list(&previous["bookingPayments"]);
    if payments != list(&next["bookingPayments"]) { return Err("方案不能改写已有实付、退款或冲减记录。".into()); }
    let mut locked = booked_ids(previous);
    if locked != booked_ids(next) { return Err("方案不能改写已有预订状态。".into()); }
    locked.extend(payments.iter().filter_map(|payment| payment["bookingId"].as_str()));
    let before = &previous["plan"];
    let after = &next["plan"];
    for booking in list(&before["bookings"]).iter().filter(|booking| booking["id"].as_str().is_some_and(|id| locked.contains(id))) {
        let mut matches = list(&after["bookings"]).iter().filter(|candidate| candidate["id"] == booking["id"]);
        if !matches.next().is_some_and(|candidate| order_details(before, booking) == order_details(after, candidate)) || matches.next().is_some() {
            return Err("方案不能改写已有预订或账目的项目、金额或使用日期。".into());
        }
        let budget_scope_changed = booking["category"] == "transport" && previous["draft"]["includeTransport"] != next["draft"]["includeTransport"];
        if !budget_scope_changed && owned_costs(before, booking) != owned_costs(after, booking) {
            return Err("方案不能改写已有预订或账目的费用明细。".into());
        }
    }
    Ok(())
}

pub(crate) fn receipt_matches(database: &Connection, command_id: &str, trip_id: &str, fingerprint: &str) -> Result<bool, String> {
    let prior = database.query_row(
        "SELECT trip_id,request_hash FROM trip_commit_receipts WHERE command_id=?1",
        [command_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    ).optional().map_err(|_| SAVE_FAILED)?;
    match prior {
        Some((id, hash)) if id != trip_id || hash != fingerprint => Err(COMMAND_CONFLICT.into()),
        Some(_) => Ok(true),
        None => Ok(false),
    }
}

pub(crate) fn has_submission_receipt(database: &Connection, run: &Value) -> Result<bool, String> {
    let submission = &run["submission"];
    let Some(command) = submission["commandId"].as_str().filter(|_| submission.get("review").is_none_or(|review| review == "approved")) else { return Ok(false); };
    let Some(id) = run["result"]["id"].as_str() else { return Ok(false); };
    let Some(base) = submission.get("baseUpdatedAt").filter(|base| base.is_null() || base.is_string()) else { return Ok(false); };
    let fingerprint = request_fingerprint(&run["result"], base.as_str());
    database.query_row("SELECT EXISTS(SELECT 1 FROM trip_commit_receipts WHERE command_id=?1 AND trip_id=?2 AND request_hash=?3)",
        params![command, id, fingerprint], |row| row.get(0)).map_err(|_| SAVE_FAILED.into())
}

pub fn planning_receipt(database: &Connection, run_id: &str, command_id: &str) -> Result<bool, String> {
    let Some(run) = crate::runtime_store::load_one(database, run_id)? else { return Ok(false); };
    if run["submission"]["commandId"] != command_id { return Ok(false); }
    has_submission_receipt(database, &run)
}

pub(crate) fn record_receipt(database: &Connection, command_id: &str, trip_id: &str, fingerprint: &str) -> Result<(), String> {
    database.execute("INSERT INTO trip_commit_receipts(command_id,trip_id,request_hash) VALUES(?1,?2,?3)", params![command_id,trip_id,fingerprint])
        .map(|_| ()).map_err(|_| SAVE_FAILED.into())
}

pub(crate) fn next_trip_timestamp(database: &Connection, previous: &str) -> Result<String, String> {
    let updated: String = database.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ',
        MAX(unixepoch('subsec'),unixepoch(?1,'subsec')+0.001),'unixepoch')", [previous], |row| row.get(0)).map_err(|_| SAVE_FAILED)?;
    if updated.as_str() <= previous { return Err(SAVE_FAILED.into()); }
    Ok(updated)
}

pub fn initialize(database: &Connection) -> Result<(), String> {
    let has_revision = database.prepare("PRAGMA table_info(trips)").map_err(|_| "行程版本检查失败")?
        .query_map([], |row| row.get::<_, String>(1)).map_err(|_| "行程版本检查失败")?
        .any(|name| name.is_ok_and(|name| name == "revision"));
    if !has_revision { database.execute("ALTER TABLE trips ADD COLUMN revision INTEGER NOT NULL DEFAULT 0", []).map_err(|_| "行程版本升级失败")?; }
    // Legacy executables cannot bypass the new concurrency contract with their old
    // unconditional UPDATE or reinsert a deleted ID into the shared database.
    database.execute_batch("CREATE TABLE IF NOT EXISTS trip_tombstones(id TEXT PRIMARY KEY,deleted_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS trip_commit_receipts(command_id TEXT PRIMARY KEY,trip_id TEXT NOT NULL,request_hash TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS trip_commit_receipts_trip ON trip_commit_receipts(trip_id);
        CREATE TRIGGER IF NOT EXISTS trip_revision_guard BEFORE UPDATE ON trips WHEN NEW.revision<=OLD.revision BEGIN SELECT RAISE(ABORT,'stale trip revision'); END;
        CREATE TRIGGER IF NOT EXISTS trip_deleted_guard BEFORE INSERT ON trips WHEN EXISTS(SELECT 1 FROM trip_tombstones WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'deleted trip'); END;
        CREATE TRIGGER IF NOT EXISTS trip_schema_guard BEFORE UPDATE ON trips WHEN COALESCE(json_extract(OLD.data,'$.schemaVersion'),1)>COALESCE(json_extract(NEW.data,'$.schemaVersion'),1) BEGIN SELECT RAISE(ABORT,'trip schema downgrade'); END;
        CREATE TRIGGER IF NOT EXISTS trip_delete_record AFTER DELETE ON trips BEGIN INSERT OR REPLACE INTO trip_tombstones(id,deleted_at) VALUES(OLD.id,strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
        CREATE TRIGGER IF NOT EXISTS trip_delete_dependents AFTER DELETE ON trips BEGIN
            DELETE FROM trip_commit_receipts WHERE trip_id=OLD.id;
            DELETE FROM planning_runs WHERE CASE WHEN json_valid(data) THEN OLD.id IN (
                json_extract(data,'$.tripId'), json_extract(data,'$.previous.id'),
                json_extract(data,'$.result.id'), json_extract(data,'$.apiRun.tripId')
            ) ELSE 0 END;
        END;")
        .map_err(|_| "行程并发保护初始化失败".to_string())?;
    crate::job_queue::initialize(database)?;
    crate::trip_changes::initialize(database)
}

pub fn save(database: &mut Connection, trip: &Value, expected: Option<&str>, command_id: Option<&str>, planning: Option<&PlanningCommitGuard>) -> Result<Value, String> {
    save_with_lease(database, trip, expected, command_id, planning, None)
}

pub fn save_with_lease(database: &mut Connection, trip: &Value, expected: Option<&str>, command_id: Option<&str>, planning: Option<&PlanningCommitGuard>, lease: Option<&crate::desktop_planning::Lease>) -> Result<Value, String> {
    let id = trip["id"].as_str().filter(|id| !id.is_empty()).ok_or("行程ID无效")?;
    let updated = trip["updatedAt"].as_str().ok_or("行程时间无效")?;
    let data = serde_json::to_string(trip).map_err(|_| "行程格式无效")?;
    if data.len() > TRIP_STORAGE_BYTES { return Err("行程资料超过 32 MB，请精简后保存".into()); }
    let receipt = command_id.map(|id| {
        if id.trim().is_empty() || id.len() > 100 { return Err("保存指令ID无效"); }
        Ok((id, request_fingerprint(trip, expected)))
    }).transpose()?;
    let transaction = database.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| SAVE_FAILED)?;
    if lease.is_some_and(|lease| !planning.is_some_and(|guard| guard.run_id == lease.run_id)) { return Err(PLANNING_CONFLICT.into()); }
    if let Some(guard) = planning {
        crate::job_queue::assert_write(&transaction, &guard.run_id, lease.map(|lease| lease.generation), crate::desktop_planning::now())?;
        if lease.is_some() { crate::job_queue::assert_trip(&transaction, &guard.run_id, id)?; }
    }
    if let Some((command_id, fingerprint)) = &receipt {
        if receipt_matches(&transaction, command_id, id, fingerprint)? {
            // An older command can be retried after a newer edit. Keep the latest committed view.
            let saved: String = transaction.query_row("SELECT data FROM trips WHERE id=?1", [id], |row| row.get(0))
                .optional().map_err(|_| SAVE_FAILED)?.ok_or(CONFLICT)?;
            return serde_json::from_str(&saved).map_err(|_| "行程数据损坏".into());
        }
    }
    let deleted = transaction.query_row("SELECT EXISTS(SELECT 1 FROM trip_tombstones WHERE id=?1)", [id], |row| row.get::<_, bool>(0)).map_err(|_| SAVE_FAILED)?;
    if deleted { return Err(CONFLICT.into()); }
    if let Some(guard) = planning {
        let (command_id, fingerprint) = receipt.as_ref().ok_or(PLANNING_CONFLICT)?;
        let data: String = transaction.query_row(
            "SELECT data FROM planning_runs WHERE id=?1 AND revision=?2",
            params![guard.run_id, guard.revision], |row| row.get(0),
        ).optional().map_err(|_| SAVE_FAILED)?.ok_or(PLANNING_CONFLICT)?;
        let run: Value = serde_json::from_str(&data).map_err(|_| PLANNING_CONFLICT)?;
        let submission = &run["submission"];
        if run["mode"] == "auxiliary" || run["auxiliary"].is_object() || run["status"] == "discarded"
            || submission.get("review").is_some_and(|review| review != "approved")
            || submission["commandId"].as_str() != Some(*command_id)
            || submission.get("baseUpdatedAt") != Some(&json!(expected))
            || request_fingerprint(&run["result"], expected) != *fingerprint
        {
            return Err(PLANNING_CONFLICT.into());
        }
        if let Some(expected) = expected {
            let original: String = transaction.query_row("SELECT data FROM trips WHERE id=?1 AND updated_at=?2", params![id, expected], |row| row.get(0))
                .optional().map_err(|_| SAVE_FAILED)?.ok_or(CONFLICT)?;
            let previous: Value = serde_json::from_str(&original).map_err(|_| SAVE_FAILED)?;
            assert_planning_orders(&previous, trip)?;
        }
        crate::trip_projects::assert_run_spec(&transaction, id, &run, true)?;
        if let Some(version) = run["specVersion"].as_i64() {
            let result_draft = &run["result"]["draft"];
            let applied_version = if result_draft == &run["draft"] {
                version
            } else {
                if submission["review"] != "approved" || result_draft != &run["adjustment"]["draft"] {
                    return Err("方案的需求与已确认版本不一致，请核对调整草案。".into());
                }
                crate::trip_projects::confirm_result_spec(&transaction, id, version, result_draft)?
            };
            crate::trip_projects::record_plan_spec(&transaction, id, applied_version)?;
        } else {
            crate::trip_projects::assert_direct_trip_spec(&transaction, id, trip)?;
        }
    } else {
        crate::trip_projects::assert_direct_trip_spec(&transaction, id, trip)?;
    }
    crate::evidence_archive::stage(&transaction, trip)?;
    let changed = if let Some(expected) = expected {
        transaction.execute("UPDATE trips SET data=?2,updated_at=?3,revision=revision+1
            WHERE id=?1 AND updated_at=?4 AND ?3>updated_at
            AND COALESCE(json_extract(data,'$.schemaVersion'),1)<=COALESCE(json_extract(?2,'$.schemaVersion'),1)", params![id, data, updated, expected])
    } else {
        transaction.execute("INSERT INTO trips(id,data,updated_at,revision) VALUES(?1,?2,?3,1) ON CONFLICT(id) DO NOTHING", params![id, data, updated])
    }.map_err(|_| SAVE_FAILED)?;
    if changed != 1 { return Err(CONFLICT.into()); }
    if let Some((command_id, fingerprint)) = receipt {
        record_receipt(&transaction, command_id, id, &fingerprint)?;
    }
    if let Some(lease) = lease {
        crate::job_queue::record_trip_commit(&transaction, &lease.run_id, lease.generation, updated)?;
    }
    transaction.commit().map_err(|_| SAVE_FAILED)?;
    Ok(trip.clone())
}

pub fn delete(database: &Connection, id: &str, expected: &str) -> Result<(), String> {
    if database.execute("DELETE FROM trips WHERE id=?1 AND updated_at=?2", params![id, expected]).map_err(|_| "删除行程失败")? != 1 { return Err(CONFLICT.into()); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
            CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);").unwrap();
        initialize(&db).unwrap(); initialize(&db).unwrap(); db
    }
    #[test] fn two_writers_cannot_erase_an_intervening_edit() {
        let mut db = database(); let original = json!({"id":"trip","updatedAt":"v1","packedItems":[]});
        save(&mut db, &original, None, None, None).unwrap();
        save(&mut db, &json!({"id":"trip","updatedAt":"v2","packedItems":["passport"]}), Some("v1"), None, None).unwrap();
        assert!(save(&mut db, &json!({"id":"trip","updatedAt":"v3","packedItems":[]}), Some("v1"), None, None).is_err());
        let saved: String = db.query_row("SELECT data FROM trips", [], |row| row.get(0)).unwrap();
        assert!(saved.contains("passport"));
    }
    #[test] fn stale_delete_and_recreation_are_rejected() {
        let mut db = database(); let trip = json!({"id":"trip","updatedAt":"v1"}); save(&mut db, &trip, None, None, None).unwrap();
        assert!(delete(&db, "trip", "old").is_err()); delete(&db, "trip", "v1").unwrap();
        assert!(save(&mut db, &trip, Some("v1"), None, None).is_err()); assert!(save(&mut db, &trip, None, None, None).is_err());
    }
    #[test] fn older_executable_sql_cannot_override_the_new_guard() {
        let mut db = database(); let trip = json!({"id":"trip","updatedAt":"v1"}); save(&mut db, &trip, None, None, None).unwrap();
        assert!(db.execute("INSERT INTO trips(id,data,updated_at) VALUES('trip','{}','v2') ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at", []).is_err());
        delete(&db, "trip", "v1").unwrap();
        assert!(db.execute("INSERT INTO trips(id,data,updated_at) VALUES('trip','{}','v2')", []).is_err());
    }
    #[test] fn older_writer_cannot_strip_dated_prices_even_with_a_current_revision() {
        let mut db = database();
        save(&mut db, &json!({"id":"trip","updatedAt":"v1","schemaVersion":2,"plan":{"stayPrices":[100,200]}}), None, None, None).unwrap();
        assert!(save(&mut db, &json!({"id":"trip","updatedAt":"v2"}), Some("v1"), None, None).is_err());
        assert!(db.execute("UPDATE trips SET data='{}',updated_at='v2',revision=revision+1 WHERE id='trip'", []).is_err());
        let saved: String = db.query_row("SELECT data FROM trips", [], |row| row.get(0)).unwrap();
        assert!(saved.contains("stayPrices"));
    }

    #[test]
    fn a_retried_command_returns_the_latest_snapshot_without_writing_again() {
        let mut db = database();
        let first = json!({"id":"trip","updatedAt":"v1","packedItems":[]});
        let newer = json!({"id":"trip","updatedAt":"v2","packedItems":["passport"]});
        assert_eq!(save(&mut db, &first, None, Some("create"), None).unwrap(), first);
        assert_eq!(save(&mut db, &first, None, Some("create"), None).unwrap(), first);
        assert_eq!(save(&mut db, &newer, Some("v1"), Some("pack"), None).unwrap(), newer);
        assert_eq!(save(&mut db, &first, None, Some("create"), None).unwrap(), newer);
        assert_eq!(save(&mut db, &first, Some("v0"), Some("create"), None).unwrap_err(), COMMAND_CONFLICT);
        assert_eq!(save(&mut db, &newer, None, Some("create"), None).unwrap_err(), COMMAND_CONFLICT);
        let revision: i64 = db.query_row("SELECT revision FROM trips", [], |row| row.get(0)).unwrap();
        assert_eq!(revision, 2);
    }

    #[test]
    fn receipt_failure_rolls_back_the_trip_edit() {
        let mut db = database();
        let first = json!({"id":"trip","updatedAt":"v1"});
        save(&mut db, &first, None, None, None).unwrap();
        db.execute_batch("CREATE TRIGGER fail_receipt BEFORE INSERT ON trip_commit_receipts BEGIN SELECT RAISE(ABORT,'simulated receipt failure'); END;").unwrap();
        assert_eq!(save(&mut db, &json!({"id":"trip","updatedAt":"v2"}), Some("v1"), Some("edit"), None).unwrap_err(), SAVE_FAILED);
        let updated_at: String = db.query_row("SELECT updated_at FROM trips", [], |row| row.get(0)).unwrap();
        assert_eq!(updated_at, "v1");
    }

    #[test]
    fn deleting_a_trip_cleans_receipts_and_all_checkpoint_linkage_formats() {
        let mut db = database();
        let trip = json!({"id":"trip","updatedAt":"v1"});
        save(&mut db, &trip, None, Some("create"), None).unwrap();
        for (id, run) in [
            ("new", json!({"tripId":"trip"})),
            ("previous", json!({"previous":{"id":"trip"}})),
            ("result", json!({"result":{"id":"trip"}})),
            ("usage", json!({"apiRun":{"tripId":"trip"}})),
            ("unrelated", json!({"tripId":"other"})),
        ] {
            db.execute("INSERT INTO planning_runs VALUES(?1,?2,'v1',1)", params![id, run.to_string()]).unwrap();
        }
        assert!(delete(&db, "trip", "stale").is_err());
        assert_eq!(db.query_row("SELECT count(*) FROM planning_runs", [], |row| row.get::<_, i64>(0)).unwrap(), 5);
        delete(&db, "trip", "v1").unwrap();
        assert_eq!(db.query_row("SELECT id FROM planning_runs", [], |row| row.get::<_, String>(0)).unwrap(), "unrelated");
        assert_eq!(db.query_row("SELECT count(*) FROM trip_commit_receipts", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        assert_eq!(save(&mut db, &trip, None, Some("create"), None).unwrap_err(), CONFLICT);
    }

    #[test]
    fn planning_writes_require_the_staged_checkpoint_but_receipts_survive_its_retirement() {
        let mut db = database();
        let trip = json!({"id":"trip","updatedAt":"v1"});
        let mut run = json!({
            "status":"interrupted", "result":trip,
            "submission":{"commandId":"create","baseUpdatedAt":null},
        });
        db.execute("INSERT INTO planning_runs VALUES('run',?1,'v1',2)", [run.to_string()]).unwrap();
        let mut guard = PlanningCommitGuard { run_id: "run".into(), revision: 1 };
        assert_eq!(save(&mut db, &trip, None, Some("create"), Some(&guard)).unwrap_err(), PLANNING_CONFLICT);
        guard.revision = 2;
        assert_eq!(save(&mut db, &json!({"id":"trip","updatedAt":"changed"}), None, Some("create"), Some(&guard)).unwrap_err(), PLANNING_CONFLICT);
        run["status"] = json!("discarded");
        db.execute("UPDATE planning_runs SET data=?1 WHERE id='run'", [run.to_string()]).unwrap();
        assert_eq!(save(&mut db, &trip, None, Some("create"), Some(&guard)).unwrap_err(), PLANNING_CONFLICT);
        assert_eq!(db.query_row("SELECT count(*) FROM trips", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        run["status"] = json!("interrupted");
        run["submission"]["review"] = json!("pending");
        db.execute("UPDATE planning_runs SET data=?1 WHERE id='run'", [run.to_string()]).unwrap();
        assert_eq!(save(&mut db, &trip, None, Some("create"), Some(&guard)).unwrap_err(), PLANNING_CONFLICT);
        run["submission"]["review"] = json!("approved");
        db.execute("UPDATE planning_runs SET data=?1 WHERE id='run'", [run.to_string()]).unwrap();
        assert_eq!(save(&mut db, &trip, None, Some("create"), Some(&guard)).unwrap(), trip);
        db.execute("DELETE FROM planning_runs WHERE id='run'", []).unwrap();
        assert_eq!(save(&mut db, &trip, None, Some("create"), Some(&guard)).unwrap(), trip);
    }

    #[test]
    fn a_staged_proposal_can_attach_rule_evidence_but_cannot_rewrite_paid_orders() {
        let mut db = database();
        let first = json!({"id":"trip","updatedAt":"v1","bookedIds":["train"],
            "bookingPayments":[{"bookingId":"ticket","amountMinor":8000,"entries":[{"kind":"refund","amountMinor":1000}]}],
            "plan":{"bookings":[{"id":"ticket","title":"Ticket","category":"ticket","options":[{"name":"Adult","selected":true,"price":80,"costId":"ticket-cost"}]},
                {"id":"train","title":"Train","category":"transport","options":[{"name":"G10","selected":true,"price":100}]}],
                "budget":[{"items":[{"costId":"ticket-cost","unitPrice":80,"quantity":1},{"label":"Unrelated","unitPrice":20,"quantity":1}]}],
                "days":[{"date":"2026-12-10","items":[{"bookingId":"train","optionIndex":0,"start":"10:00","end":"11:00","cost":100}]}]}});
        save(&mut db, &first, None, None, None).unwrap();
        let guard = PlanningCommitGuard { run_id: "run".into(), revision: 1 };
        let mut valid = first.clone();
        valid["updatedAt"] = json!("v2");
        valid["plan"]["bookings"][0]["ruleObservations"] = json!([{"quote":"Reservation required"}]);
        let stage = |db: &Connection, result: &Value| {
            let checkpoint = json!({"status":"interrupted","result":result,"submission":{"commandId":"change","baseUpdatedAt":"v1"}});
            db.execute("INSERT OR REPLACE INTO planning_runs VALUES('run',?1,'v2',1)", [checkpoint.to_string()]).unwrap();
        };
        let mut changed = valid.clone();
        changed["bookingPayments"][0]["entries"][0]["amountMinor"] = json!(500);
        stage(&db, &changed);
        assert!(save(&mut db, &changed, Some("v1"), Some("change"), Some(&guard)).unwrap_err().contains("退款"));
        changed = valid.clone();
        changed["plan"]["bookings"][0]["options"][0]["price"] = json!(90);
        stage(&db, &changed);
        assert!(save(&mut db, &changed, Some("v1"), Some("change"), Some(&guard)).unwrap_err().contains("金额"));
        changed = valid.clone();
        changed["plan"]["days"][0]["items"][0]["optionIndex"] = json!(1);
        stage(&db, &changed);
        assert!(save(&mut db, &changed, Some("v1"), Some("change"), Some(&guard)).is_err());
        changed = valid.clone();
        changed["plan"]["budget"][0]["items"][0]["unitPrice"] = json!(60);
        changed["plan"]["budget"][0]["items"][1]["unitPrice"] = json!(40);
        stage(&db, &changed);
        assert!(save(&mut db, &changed, Some("v1"), Some("change"), Some(&guard)).unwrap_err().contains("费用明细"));
        assert_eq!(db.query_row("SELECT revision FROM trips", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
        stage(&db, &valid);
        assert_eq!(save(&mut db, &valid, Some("v1"), Some("change"), Some(&guard)).unwrap(), valid);
        assert_eq!(db.query_row("SELECT COUNT(*) FROM trip_commit_receipts", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn a_booked_connection_protects_the_intermediate_flights() {
        let trip = json!({
            "bookedIds": ["air"], "plan": {"bookings": [{
                "id": "air", "category": "transport", "options": [{"selected": true, "transportService": {
                    "mode": "air", "serviceId": "XZ503", "segments": [
                        {"serviceId": "XZ503", "operator": "Airline", "arrival": {"time": "11:40", "station": "Terminal 3"}},
                        {"serviceId": "XZ707", "operator": "Airline", "departure": {"time": "13:10", "station": "Terminal 4"}}
                    ]
                }}]
            }]}
        });
        let mut refreshed = trip.clone();
        refreshed["plan"]["bookings"][0]["options"][0]["transportService"]["segments"][1]["quote"] = json!("New source");
        assert!(assert_planning_orders(&trip, &refreshed).is_ok());
        refreshed["plan"]["bookings"][0]["options"][0]["transportService"]["segments"][1]["departure"]["time"] = json!("13:30");
        assert!(assert_planning_orders(&trip, &refreshed).is_err());
    }
}
