use crate::{desktop_planning::Lease, job_queue, provider_rate_limit};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

const STORAGE: &str = "无法确认调用许可是否写入，已停止本次外发。";
const INVALID: &str = "调用参数与已保存的派发意图不符。";

#[derive(Deserialize)]
pub struct Permit {
    pub id: String,
    pub input: String,
}

pub fn initialize(database: &Connection) -> Result<(), String> {
    database.execute_batch(
        "CREATE TABLE IF NOT EXISTS planning_dispatches (
            run_id TEXT NOT NULL, call_id TEXT NOT NULL, generation INTEGER NOT NULL,
            operation TEXT NOT NULL, stage TEXT NOT NULL, digest TEXT NOT NULL, admitted_at INTEGER NOT NULL,
            model_limit INTEGER NOT NULL, service_limit INTEGER NOT NULL,
            receipt TEXT CHECK(receipt IN ('success','rejected','unknown')),
            PRIMARY KEY(run_id,call_id)
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS planning_dispatch_delete AFTER DELETE ON planning_runs BEGIN
            DELETE FROM planning_dispatches WHERE run_id=OLD.id;
        END;
        CREATE TABLE IF NOT EXISTS planning_provider_replies (
            run_id TEXT NOT NULL, call_id TEXT NOT NULL, observed_at INTEGER NOT NULL, body TEXT,
            PRIMARY KEY(run_id,call_id)
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS planning_provider_reply_delete AFTER DELETE ON planning_runs BEGIN
            DELETE FROM planning_provider_replies WHERE run_id=OLD.id;
        END;
        CREATE TABLE IF NOT EXISTS planning_imported_dispatches (
            run_id TEXT PRIMARY KEY, generation INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS planning_imported_dispatch_delete AFTER DELETE ON planning_runs BEGIN
            DELETE FROM planning_imported_dispatches WHERE run_id=OLD.id;
        END;"
    ).map_err(|_| STORAGE.into())
}

pub fn record_imported_generations(database: &Connection) -> Result<(), String> {
    database.execute(
        "INSERT INTO planning_imported_dispatches(run_id,generation)
         SELECT id,generation FROM planning_jobs WHERE generation>0
         ON CONFLICT(run_id) DO UPDATE SET generation=MAX(generation,excluded.generation)",
        [],
    ).map_err(|_| STORAGE)?;
    Ok(())
}

pub fn rejected(message: &str, code: &str) -> String {
    json!({"error":message,"code":code,"dispatchState":"not_admitted"}).to_string()
}

fn unknown() -> String {
    json!({"error":"这次调用已有派发许可，回执可能仍在返回，请保留已有成果。","code":"interrupted"}).to_string()
}

fn known_completion(call: &Value) -> bool {
    call["dispatched"] != false && (call["status"] == "success" || call["status"] == "error" && call["failure"]["outcome"] == "not_completed")
}

pub fn record_receipt(database: &Connection, lease: &Lease, permit: &Permit, observed_at: i64, response: &Result<Value, String>) -> Result<(), String> {
    let failure = response.as_ref().err().and_then(|error| serde_json::from_str::<Value>(error).ok());
    let receipt = match response {
        Ok(_) => "success",
        Err(_) if failure.as_ref().and_then(|value| value["status"].as_u64()).is_some_and(|status| matches!(status, 401 | 402 | 403 | 429)) => "rejected",
        Err(_) => "unknown",
    };
    let tx = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    let changed = tx.execute("UPDATE planning_dispatches SET receipt=?1 WHERE run_id=?2 AND call_id=?3 AND generation=?4 AND receipt IS NULL",
        params![receipt, lease.run_id, permit.id, lease.generation]).map_err(|_| STORAGE)?;
    if let Ok(value) = response {
        if changed == 1 {
            let (auxiliary, used): (bool, usize) = tx.query_row(
                "SELECT json_type(data,'$.auxiliary')='object', COALESCE((SELECT sum(length(CAST(body AS BLOB))) FROM planning_provider_replies WHERE run_id=?1),0)
                 FROM planning_runs WHERE id=?1", [&lease.run_id], |row| Ok((row.get::<_,Option<bool>>(0)?.unwrap_or(false),row.get(1)?)),
            ).map_err(|_| STORAGE)?;
            let (single, total): (usize, usize) = if auxiliary { (5_000_000, 24_000_000) } else { (1_500_000, 8_000_000) };
            let raw = value.to_string();
            let body = (raw.len() <= single && raw.len() <= total.saturating_sub(used)).then_some(raw);
            tx.execute("INSERT INTO planning_provider_replies(run_id,call_id,observed_at,body) VALUES (?1,?2,?3,?4)",
                params![lease.run_id,permit.id,observed_at,body]).map_err(|_| STORAGE)?;
        }
    }
    if changed == 1 {
        if let Some(limited) = failure.as_ref().and_then(|error| provider_rate_limit::receipt(error, observed_at)) {
            tx.execute("INSERT INTO planning_provider_replies(run_id,call_id,observed_at,body) VALUES (?1,?2,?3,?4)",
                params![lease.run_id,permit.id,observed_at,limited.to_string()]).map_err(|_| STORAGE)?;
        }
    }
    tx.commit().map_err(|_| STORAGE.into())
}

pub fn recoverable_replies(database: &Connection, run_id: &str) -> Result<Vec<Value>, String> {
    let mut query = database.prepare(
        "SELECT dispatch.call_id,dispatch.operation,dispatch.stage,dispatch.digest,reply.observed_at,reply.body,dispatch.receipt
         FROM planning_runs run, json_each(run.data,'$.apiRun.calls') AS call
         JOIN planning_dispatches dispatch ON dispatch.run_id=run.id AND dispatch.call_id=json_extract(call.value,'$.id')
         JOIN planning_provider_replies reply ON reply.run_id=dispatch.run_id AND reply.call_id=dispatch.call_id
         WHERE run.id=?1 AND json_extract(run.data,'$.status') NOT IN ('discarded','completed')
           AND (json_extract(call.value,'$.status') IN ('running','cancelled')
             OR json_extract(call.value,'$.failure.outcome')='unknown') ORDER BY reply.observed_at,dispatch.call_id",
    ).map_err(|_| STORAGE)?;
    let rows = query.query_map([run_id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,i64>(4)?,row.get::<_,Option<String>>(5)?,row.get::<_,String>(6)?))).map_err(|_| STORAGE)?;
    rows.map(|row| {
        let (id, operation, stage, digest, observed_at, body, disposition) = row.map_err(|_| STORAGE)?;
        let mut receipt = json!({"id":id,"operation":operation,"stage":stage,"digest":digest,"observedAtMs":observed_at});
        if let Some(body) = body {
            let value = serde_json::from_str(&body).map_err(|_| STORAGE)?;
            if disposition == "rejected" { receipt["kind"] = json!("rate_limited"); receipt["rejection"] = value; }
            else { receipt["value"] = value; }
        }
        Ok(receipt)
    }).collect()
}

/// An old execution is fenced before its missing admission row can be trusted.
pub fn recover(database: &Connection, lease: &Lease, now: i64) -> Result<Vec<Value>, String> {
    let tx = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    job_queue::assert_write(&tx, &lease.run_id, Some(lease.generation), now)?;
    job_queue::assert_dispatch_spec(&tx, &lease.run_id)?;
    let mut recovered = recoverable_replies(&tx, &lease.run_id)?;
    let mut query = tx.prepare(
        "SELECT json_extract(call.value,'$.id'),json_extract(call.value,'$.operation'),json_extract(call.value,'$.stage'),
                json_extract(call.value,'$.requestDigest'),json_extract(call.value,'$.hostAdmission.generation')
         FROM planning_runs run, json_each(run.data,'$.apiRun.calls') AS call
         LEFT JOIN planning_dispatches dispatch ON dispatch.run_id=run.id AND dispatch.call_id=json_extract(call.value,'$.id')
         WHERE run.id=?1 AND dispatch.call_id IS NULL AND json_extract(run.data,'$.status') NOT IN ('discarded','completed')
           AND json_extract(call.value,'$.dispatched')=1 AND json_extract(call.value,'$.hostAdmission.kind')='desktop'
           AND json_type(call.value,'$.hostAdmission.generation')='integer'
           AND json_extract(call.value,'$.hostAdmission.generation') BETWEEN 1 AND ?2-1
           AND json_extract(call.value,'$.hostAdmission.generation') >
               COALESCE((SELECT generation FROM planning_imported_dispatches WHERE run_id=run.id), 0)
           AND json_type(call.value,'$.requestDigest')='text'
           AND (json_extract(call.value,'$.status') IN ('running','cancelled') OR json_extract(call.value,'$.failure.outcome')='unknown')",
    ).map_err(|_| STORAGE)?;
    let rows = query.query_map(params![lease.run_id, lease.generation], |row| Ok(json!({
        "kind":"not_admitted", "id":row.get::<_,String>(0)?, "operation":row.get::<_,String>(1)?,
        "stage":row.get::<_,String>(2)?, "digest":row.get::<_,String>(3)?,
        "owner":{"kind":"desktop","generation":row.get::<_,i64>(4)?}
    }))).map_err(|_| STORAGE)?;
    recovered.extend(rows.collect::<Result<Vec<_>, _>>().map_err(|_| STORAGE)?);
    drop(query);
    tx.commit().map_err(|_| STORAGE)?;
    Ok(recovered)
}

pub fn admit(database: &Connection, lease: &Lease, now: i64, operation: &str, payload: &Value, permit: &Permit) -> Result<(), String> {
    let invalid = || rejected(INVALID, "invalid_input");
    if permit.id.is_empty() || permit.id.len() > 100 || permit.input.len() > 2_000_000 ||
        !matches!(operation, "chat" | "search" | "read_page" | "amap_poi" | "amap_nearby" | "amap_geocode" | "amap_weather" | "open_meteo" | "amap_route" | "amap_route_detail") {
        return Err(invalid());
    }
    let normalized: Value = serde_json::from_str(&permit.input).map_err(|_| invalid())?;
    if &normalized != payload { return Err(invalid()); }
    let digest = format!("{:x}", Sha256::new().chain_update(operation).chain_update(b":").chain_update(&permit.input).finalize());

    let tx = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    let mut statement = tx.prepare("SELECT dispatch.call_id,dispatch.operation,dispatch.digest,dispatch.model_limit,dispatch.service_limit,dispatch.receipt,
        CASE WHEN dispatch.receipt='rejected' THEN json_extract(reply.body,'$.retryAtMs') END
        FROM planning_dispatches dispatch LEFT JOIN planning_provider_replies reply USING(run_id,call_id)
        WHERE dispatch.run_id=?1 ORDER BY dispatch.admitted_at, dispatch.call_id").map_err(|_| STORAGE)?;
    let rows = statement.query_map([&lease.run_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, u64>(3)?, row.get::<_, u64>(4)?, row.get::<_, Option<String>>(5)?, row.get::<_, Option<i64>>(6)?))).map_err(|_| STORAGE)?;
    let admitted = rows.collect::<Result<Vec<_>, _>>().map_err(|_| STORAGE)?;
    for (id, _, _, _, _, _, _) in &admitted {
        if id == &permit.id { return Err(unknown()); }
    }
    job_queue::assert_write(&tx, &lease.run_id, Some(lease.generation), now).map_err(|error| rejected(&error, "interrupted"))?;
    job_queue::assert_dispatch_spec(&tx, &lease.run_id).map_err(|error| rejected(&error, "interrupted"))?;
    let (saved, auxiliary) = tx.query_row("SELECT json_extract(data,'$.apiRun'),json_extract(data,'$.auxiliary.kind') FROM planning_runs WHERE id=?1 AND json_extract(data,'$.status')='running'",
        [&lease.run_id], |row| Ok((row.get::<_, Option<String>>(0)?,row.get::<_, Option<String>>(1)?))).optional().map_err(|_| STORAGE)?.ok_or_else(invalid)?;
    if auxiliary.as_deref() == Some("media") && operation != "read_page" { return Err(invalid()); }
    if auxiliary.as_deref() == Some("weather") && !matches!(operation, "amap_geocode" | "amap_weather" | "open_meteo") { return Err(invalid()); }
    let saved = saved.ok_or_else(invalid)?;
    let usage: Value = serde_json::from_str(&saved).map_err(|_| STORAGE)?;
    let calls = usage["calls"].as_array().ok_or_else(invalid)?;
    let mut by_id = HashMap::new();
    for call in calls {
        let id = call["id"].as_str().ok_or_else(invalid)?;
        if by_id.insert(id, call).is_some() { return Err(invalid()); }
    }
    let current = by_id.get(permit.id.as_str()).copied().ok_or_else(invalid)?;
    let stage = current["stage"].as_str().filter(|s| !s.is_empty() && s.len() <= 160).ok_or_else(invalid)?;
    if current["status"] != "running" || current["dispatched"] != true || current["operation"] != operation || current["requestDigest"] != digest { return Err(invalid()); }
    let owner = &current["hostAdmission"];
    if !owner.is_null() && (owner["kind"] != "desktop" || owner["generation"].as_i64() != Some(lease.generation)) {
        return Err(rejected("派发意图属于上一次执行，请从当前任务重新核对。", "interrupted"));
    }
    let policy = &current["dispatchPolicy"];
    let essential = policy["essential"].as_bool().ok_or_else(invalid)?;
    let reserve = |key: &str, max| policy[key].as_u64().filter(|value| *value <= max).ok_or_else(invalid);
    let (reserved_models, reserved_services, keep_models) = (reserve("reservedModels", 36)?, reserve("reservedServices", 100)?, reserve("keepModels", 36)?);

    let (mut model_limit, mut service_limit) = match usage["policy"].as_str() {
        Some("economy") => (14, 30), Some("balanced") => (24, 60), Some("thorough") => (36, 100), _ => return Err(invalid()),
    };
    model_limit = model_limit.min(usage["limits"]["modelCalls"].as_u64().unwrap_or(model_limit));
    service_limit = service_limit.min(usage["limits"]["serviceCalls"].as_u64().unwrap_or(service_limit));
    let is_model = operation == "chat";
    let mut spent = 0;
    let mut retry_at = 0;
    let mut limited = 0;
    let mut seen = HashSet::new();
    for (id, previous, hash, model_cap, service_cap, receipt, deadline) in &admitted {
        seen.insert(id.as_str());
        model_limit = model_limit.min(*model_cap);
        service_limit = service_limit.min(*service_cap);
        if (previous == "chat") == is_model { spent += 1; }
        if previous == operation {
            if let Some(deadline) = deadline { retry_at = retry_at.max(*deadline); }
            if hash == &digest {
                match receipt.as_deref() {
                    Some("success") => limited = 0,
                    Some("rejected") if deadline.is_some() => limited += 1,
                    Some("rejected") => {},
                    _ => return Err(unknown()),
                }
            }
        }
    }
    if limited >= 2 { return Err(rejected("本次任务的同一请求已收到两次明确限流，已停止自动重试。", "limit")); }
    if retry_at > now { return Err(provider_rate_limit::deferred(retry_at, now)); }
    let imported_generation = tx.query_row(
        "SELECT generation FROM planning_imported_dispatches WHERE run_id=?1",
        [&lease.run_id], |row| row.get::<_, i64>(0),
    ).optional().map_err(|_| STORAGE)?;
    for (id, call) in by_id {
        if id == permit.id || seen.contains(id) || call["status"] == "cached" || call["dispatched"] == false { continue; }
        // Waiting intents from this version have no host admission yet. Older calls
        // and terminal unknown intents must still be accounted for after migration.
        let imported = imported_generation.is_some_and(|limit|
            call["hostAdmission"]["generation"].as_i64().is_some_and(|generation| generation <= limit));
        if call["status"] == "running" && call["dispatchPolicy"].is_object() && !imported { continue; }
        if (call["operation"] == "chat") == is_model { spent += 1; }
        if call["operation"] == operation && call["requestDigest"] == digest && !known_completion(call) { return Err(unknown()); }
    }
    let allowed = if is_model {
        model_limit.saturating_sub(keep_models.max(if essential { 0 } else { reserved_models }))
    } else { service_limit.saturating_sub(if essential { 0 } else { reserved_services }) };
    if spent >= allowed { return Err(rejected("本阶段的调用额度已用完，已保留取得的资料。", "limit")); }
    drop(statement);
    tx.execute("INSERT INTO planning_dispatches(run_id,call_id,generation,operation,stage,digest,admitted_at,model_limit,service_limit) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![lease.run_id, permit.id, lease.generation, operation, stage, digest, now, model_limit, service_limit]).map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(name: &str, calls: &[Value], models: u64, services: u64) -> (Connection, Connection, Lease) {
        let path = format!("file:{name}?mode=memory&cache=shared");
        let database = Connection::open(&path).unwrap();
        database.execute_batch("CREATE TABLE trips(id TEXT PRIMARY KEY,updated_at TEXT NOT NULL); CREATE TABLE trip_tombstones(id TEXT PRIMARY KEY);
            CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
            CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);").unwrap();
        job_queue::initialize(&database).unwrap();
        crate::runtime_store::initialize(&database).unwrap();
        initialize(&database).unwrap();
        let run = json!({"version":1,"id":"run","tripId":"trip","revision":1,"status":"running","updatedAt":"2026-12-03T00:00:00Z",
            "apiRun":{"id":"run-usage","tripId":"trip","updatedAt":"2026-12-03T00:00:00Z","policy":"economy",
                "limits":{"modelCalls":models,"serviceCalls":services},"calls":calls}});
        job_queue::enqueue(&database, &run, None, None, 100).unwrap();
        let claimed = job_queue::claim(&database, 101).unwrap().unwrap();
        let second = Connection::open(path).unwrap();
        (database, second, Lease { run_id: "run".into(), generation: claimed.generation })
    }

    fn intent(id: &str, operation: &str, input: &str, essential: bool, reserve: u64) -> (Value, Permit) {
        let digest = format!("{:x}", Sha256::digest(format!("{operation}:{input}")));
        (json!({"id":id,"operation":operation,"stage":"research","status":"running","dispatched":true,"requestDigest":digest,
            "dispatchPolicy":{"essential":essential,"reservedModels":reserve,"reservedServices":reserve,"keepModels":0}}), Permit { id:id.into(),input:input.into() })
    }

    fn reason(error: String, code: &str, not_admitted: bool) {
        let error: Value = serde_json::from_str(&error).unwrap();
        assert_eq!(error["code"], code, "{error}");
        assert_eq!(error["dispatchState"] == "not_admitted", not_admitted, "{error}");
    }

    #[test]
    fn a_receipt_and_quota_survive_reconnection_and_the_same_id_cannot_dispatch_twice() {
        let (one, first) = intent("a", "chat", "{\"query\":\"同一请求\"}", false, 0);
        let (two, fresh) = intent("b", "chat", &first.input, false, 0);
        let (three, other) = intent("c", "chat", "{}", false, 0);
        let (service, page) = intent("d", "read_page", "{\"url\":\"https://example.com\"}", false, 0);
        let (original, reopened, lease) = setup("dispatch-reconnect", &[one,two,three,service], 2, 1);
        let identical = json!({"query":"同一请求"});
        reason(admit(&original,&lease,102,"chat",&json!({}),&first).unwrap_err(),"invalid_input",true);
        admit(&original,&lease,102,"chat",&identical,&first).unwrap();
        reason(admit(&reopened,&lease,103,"chat",&identical,&first).unwrap_err(),"interrupted",false);
        reason(admit(&reopened,&lease,103,"chat",&identical,&fresh).unwrap_err(),"interrupted",false);
        record_receipt(&original,&lease,&first,104,&Ok(json!({"choices":[]}))).unwrap();
        let replies = recoverable_replies(&reopened,"run").unwrap();
        assert_eq!(replies.len(),1);
        assert_eq!(replies[0]["id"],"a");
        assert_eq!(replies[0]["value"],json!({"choices":[]}));
        assert_eq!(replies[0]["observedAtMs"],104);
        admit(&reopened,&lease,104,"chat",&identical,&fresh).unwrap();
        reopened.execute("UPDATE planning_runs SET data=json_set(data,'$.apiRun.limits.modelCalls',14)", []).unwrap();
        reason(admit(&reopened,&lease,105,"chat",&json!({}),&other).unwrap_err(),"limit",true);
        admit(&reopened,&lease,106,"read_page",&json!({"url":"https://example.com"}),&page).unwrap();
        let rows: i64 = reopened.query_row("SELECT count(*) FROM planning_dispatches", [], |row| row.get(0)).unwrap();
        assert_eq!(rows,3);
        reopened.execute("DELETE FROM planning_runs WHERE id='run'", []).unwrap();
        let rows: i64 = reopened.query_row("SELECT count(*) FROM planning_dispatches", [], |row| row.get(0)).unwrap();
        assert_eq!(rows,0);
        let replies: i64 = reopened.query_row("SELECT count(*) FROM planning_provider_replies", [], |row| row.get(0)).unwrap();
        assert_eq!(replies,0);
    }

    #[test]
    fn stage_reserves_and_legacy_uncertain_use_cannot_be_spent_after_a_lease_change() {
        let legacy = json!({"id":"legacy","operation":"chat","status":"error","failure":{"outcome":"unknown"}});
        let (one,research) = intent("research","chat","{}",false,1);
        let (two,result) = intent("result","chat","{\"result\":true}",true,1);
        let (database,reopened,lease) = setup("dispatch-reserves",&[legacy,one,two],2,1);
        reason(admit(&database,&lease,102,"chat",&json!({}),&research).unwrap_err(),"limit",true);
        reason(admit(&database,&lease,15101,"chat",&json!({"result":true}),&result).unwrap_err(),"interrupted",true);
        let claimed = job_queue::claim(&reopened,15101).unwrap().unwrap();
        let current = Lease { run_id:"run".into(),generation:claimed.generation };
        admit(&reopened,&current,15102,"chat",&json!({"result":true}),&result).unwrap();
        reason(admit(&database,&lease,15103,"chat",&json!({"result":true}),&result).unwrap_err(),"interrupted",false);
        job_queue::stop(&database,"run",15103).unwrap();
        reason(admit(&reopened,&current,15104,"chat",&json!({}),&research).unwrap_err(),"interrupted",true);
    }

    #[test]
    fn only_an_unadmitted_intent_from_a_fenced_generation_can_be_refunded() {
        let (mut unsent, waiting) = intent("waiting", "chat", "{}", true, 0);
        unsent["hostAdmission"] = json!({"kind":"desktop","generation":1});
        let (mut sent, dispatched) = intent("sent", "chat", "{\"sent\":true}", true, 0);
        sent["hostAdmission"] = unsent["hostAdmission"].clone();
        let (legacy, _) = intent("legacy", "chat", "{\"legacy\":true}", true, 0);
        let (database, reopened, first) = setup("dispatch-fenced-recovery", &[unsent, sent, legacy], 3, 1);
        admit(&database,&first,102,"chat",&json!({"sent":true}),&dispatched).unwrap();
        assert!(recover(&database,&first,103).unwrap().is_empty());

        let claimed = job_queue::claim(&reopened,15101).unwrap().unwrap();
        let current = Lease { run_id:"run".into(),generation:claimed.generation };
        assert_eq!(current.generation,2);
        let recovery = recover(&reopened,&current,15102).unwrap();
        assert_eq!(recovery.len(),1);
        assert_eq!(recovery[0]["id"],"waiting");
        assert_eq!(recovery[0]["kind"],"not_admitted");
        assert_eq!(recovery[0]["owner"]["generation"],1);
        assert!(recover(&database,&first,15102).is_err());
        reason(admit(&database,&first,15102,"chat",&json!({}),&waiting).unwrap_err(),"interrupted",true);
        reason(admit(&reopened,&current,15102,"chat",&json!({}),&waiting).unwrap_err(),"interrupted",true);
        let count: i64 = reopened.query_row("SELECT count(*) FROM planning_dispatches", [], |row| row.get(0)).unwrap();
        assert_eq!(count,1);
    }

    #[test]
    fn a_recorded_rate_limit_survives_takeover_and_bounds_subsequent_attempts() {
        let (one, first) = intent("first", "chat", "{}", true, 0);
        let (two, retry) = intent("retry", "chat", "{}", true, 0);
        let (three, extra) = intent("extra", "chat", "{}", true, 0);
        let (other, other_request) = intent("other", "chat", "{\"other\":true}", true, 0);
        let (page, page_request) = intent("page", "read_page", "{\"url\":\"https://example.com\"}", true, 0);
        let (database, reopened, first_lease) = setup("dispatch-rate-limit-recovery", &[one,two,three,other,page], 3, 1);
        admit(&database,&first_lease,102,"chat",&json!({}),&first).unwrap();
        record_receipt(&database,&first_lease,&first,103,&Err(json!({"status":429,"retryAfter":20_000,"error":"已收到限流"}).to_string())).unwrap();

        let claimed = job_queue::claim(&reopened,15101).unwrap().unwrap();
        let current = Lease { run_id:"run".into(),generation:claimed.generation };
        let restored = recover(&reopened,&current,15102).unwrap();
        assert_eq!(restored[0]["kind"], "rate_limited");
        assert_eq!(restored[0]["rejection"]["retryAtMs"],20103);
        let blocked: Value = serde_json::from_str(&admit(&reopened,&current,15103,"chat",&json!({}),&retry).unwrap_err()).unwrap();
        assert_eq!(blocked["retryAfter"],5000);
        assert_eq!(blocked["dispatchState"],"not_admitted");
        reason(admit(&reopened,&current,15104,"chat",&json!({"other":true}),&other_request).unwrap_err(),"rate_limit",true);
        admit(&reopened,&current,15104,"read_page",&json!({"url":"https://example.com"}),&page_request).unwrap();
        admit(&reopened,&current,20103,"chat",&json!({}),&retry).unwrap();
        record_receipt(&reopened,&current,&retry,20104,&Err(json!({"status":429,"retryAfter":0,"error":"再次限流"}).to_string())).unwrap();
        reason(admit(&reopened,&current,20105,"chat",&json!({}),&extra).unwrap_err(),"limit",true);
        admit(&reopened,&current,20105,"chat",&json!({"other":true}),&other_request).unwrap();
    }
}
