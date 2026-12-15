use rusqlite::Connection;
use serde_json::{json, Value};

use crate::{desktop_planning::Lease, job_queue, runtime_store, scoped_trip_store::{apply, apply_with_lease, Change}, trip_store};

fn initialized() -> (Connection, Value) {
    let mut db = Connection::open_in_memory().unwrap();
    crate::trip_versions::migrate(&db, std::path::Path::new("."), |tx| {
        tx.execute_batch("CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
            CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
            CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);").unwrap();
        trip_store::initialize(tx)
    }).unwrap();
    runtime_store::initialize(&db).unwrap();
    crate::planning_events::initialize(&db).unwrap();
    let trip = json!({"id":"trip","updatedAt":"2099-01-01T00:00:00.000Z","schemaVersion":2,
        "draft":{"travelers":2,"rooms":1}, "packedItems":["护照"], "bookedIds":["train"],
        "importedNote":"保留旧档字段", "sources":[{"id":"evidence","content":"原始证据","state":"read","kind":"web",
            "title":"景点主页","excerpt":"保留","url":"https://example.com/park","queriedAt":"2099-01-01T00:00:00.000Z"}],
        "plan":{"title":"持久化测试","bookings":[{"id":"train","category":"transport"},
            {"id":"old-hotel","category":"hotel","options":[{"selected":true}]},
            {"id":"next-hotel","category":"hotel","options":[{"price":300}]}],
            "budget":[{"category":"往返交通","amount":150,"note":"已购"},{"category":"住宿","amount":490}],
            "stay":{"area":"测试城区","nights":1},"days":[]}});
    trip_store::save(&mut db, &trip, None, None, None).unwrap();
    (db, trip)
}

fn command(base: &Value, id: &str, scope: Value, edits: Value) -> Change {
    serde_json::from_value(json!({"tripId":"trip","commandId":id,"baseUpdatedAt":base["updatedAt"],"scope":scope,"edits":edits})).unwrap()
}

fn receipt(db: &mut Connection, change: &Change) -> Value {
    serde_json::to_value(apply(db, change).unwrap()).unwrap()
}

#[test]
fn geography_commands_preserve_full_trip_and_replay_the_latest_revision() {
    let (mut db, original) = initialized();
    let scope = json!({"kind":"geography"});
    let route = json!({"status":"ready","queriedAt":"2099-01-02T00:00:00.000Z","message":"有效时长"});
    let first = command(&original, "map-1", scope.clone(), json!([{"path":["directions","route"],"value":route}]));
    let stored = receipt(&mut db, &first);
    assert_eq!(stored["revision"], 2);
    assert_eq!(stored["trip"]["plan"], original["plan"]);
    assert_eq!(stored["trip"]["sources"], original["sources"]);
    assert_eq!(stored["trip"]["packedItems"], original["packedItems"]);
    assert_eq!(stored["trip"]["importedNote"], original["importedNote"]);
    assert_eq!(stored["trip"]["directions"]["route"], route);

    let stale = command(&original, "map-stale", scope.clone(), json!([{"path":["routeNeedsReview"],"value":true}]));
    assert_eq!(apply(&mut db, &stale).unwrap_err().code, "trip_scope_stale");
    let unrelated = command(&stored["trip"], "map-bad", scope.clone(), json!([{"path":["plan","title"],"value":"越界"}]));
    assert_eq!(apply(&mut db, &unrelated).unwrap_err().code, "trip_scope_invalid");
    let failed_query = command(&stored["trip"], "map-failed", scope.clone(), json!([{"path":["directions","route"],"value":{"status":"error","queriedAt":"2099-01-03T00:00:00.000Z"}}]));
    assert_eq!(apply(&mut db, &failed_query).unwrap_err().code, "trip_scope_invalid");
    let second = command(&stored["trip"], "map-2", scope, json!([{"path":["routeNeedsReview"],"value":true}]));
    let latest = receipt(&mut db, &second);
    assert_eq!(latest["revision"], 3);
    assert_eq!(receipt(&mut db, &first), latest);
}

#[test]
fn ledger_receipts_replay_one_write_and_preserve_later_changes_and_source_fields() {
    let (mut db, mut original) = initialized();
    let base = original["updatedAt"].as_str().unwrap().to_string();
    original["updatedAt"] = json!("2099-01-02T00:00:00.000Z");
    original["plan"]["bookings"][0]["title"] = json!("验收车票");
    let other = json!({"key":"旧格式独立账目","bookingId":"old-hotel","category":"hotel","amountMinor":35000,
        "title":"独立账目","recordedAt":original["updatedAt"],"originalReceipt":"保留原始字段"});
    original["bookingPayments"] = json!([other]);
    trip_store::save(&mut db, &original, Some(&base), None, None).unwrap();
    let key = json!(["train","transport","验收车票",[[],["成人票"]]]).to_string();
    let scope = json!({"kind":"ledger","key":key});
    let payment = json!({"key":key,"bookingId":"train","category":"transport","title":"验收车票","amountMinor":8000,"recordedAt":original["updatedAt"]});
    let change = command(&original, "pay", scope.clone(), json!([{"path":["bookingPayments"],"value":payment}]));
    let paid = receipt(&mut db, &change);
    assert_eq!(paid["trip"]["bookingPayments"], json!([other, payment]));
    assert_eq!(paid["trip"]["schemaVersion"], 2);
    let mut refund = payment.clone();
    refund["entries"] = json!([{"id":"first","kind":"refund","amountMinor":2500,"basis":"到账凭证","recordedAt":original["updatedAt"]}]);
    let edits = json!([{"path":["bookingPayments"],"value":refund}]);
    let stale = command(&original, "stale-refund", scope.clone(), edits.clone());
    assert_eq!(apply(&mut db, &stale).unwrap_err().code, "trip_scope_stale");
    let change = command(&paid["trip"], "refund", scope.clone(), edits);
    let refunded = receipt(&mut db, &change);
    assert_eq!(refunded["trip"]["schemaVersion"], 3);
    assert_eq!(refunded["trip"]["bookingPayments"][1], refund);
    let map = command(&refunded["trip"], "new-map", json!({"kind":"geography"}), json!([{"path":["routeNeedsReview"],"value":true}]));
    let latest = receipt(&mut db, &map);
    assert_eq!(receipt(&mut db, &change), latest);
    assert_eq!(latest["trip"]["bookingPayments"][0], other);
    assert_eq!(latest["trip"]["plan"], original["plan"]);
    assert_eq!(latest["trip"]["sources"], original["sources"]);
    let erase = command(&latest["trip"], "erase-refund", scope.clone(), json!([{"path":["bookingPayments"],"remove":true}]));
    assert_eq!(apply(&mut db, &erase).unwrap_err().code, "trip_scope_invalid");
    refund["entries"][0]["amountMinor"] = json!(1);
    let rewrite = command(&latest["trip"], "rewrite-refund", scope, json!([{"path":["bookingPayments"],"value":refund}]));
    assert_eq!(apply(&mut db, &rewrite).unwrap_err().code, "trip_scope_invalid");
    assert_eq!(receipt(&mut db, &change), latest);
}

#[test]
fn lodging_commands_replace_only_lodging_cost_and_the_chosen_room() {
    let (mut db, original) = initialized();
    let scope = json!({"kind":"hotel","bookingId":"next-hotel","optionIndex":0});
    let edits = json!([
        {"path":["plan","bookings",1,"options",0,"selected"],"value":false},
        {"path":["plan","bookings",2,"options",0,"selected"],"value":true},
        {"path":["plan","lodgingBudget"],"value":[{"category":"住宿","amount":300}]},
        {"path":["localChange"],"value":{"bookingId":"next-hotel","optionIndex":0}}
    ]);
    let stored = receipt(&mut db, &command(&original, "hotel-1", scope.clone(), edits));
    assert_eq!(stored["trip"]["plan"]["budget"][0], original["plan"]["budget"][0]);
    assert_eq!(stored["trip"]["plan"]["budget"][1]["amount"], 300);
    assert_eq!(stored["trip"]["plan"]["bookings"][0], original["plan"]["bookings"][0]);
    assert_eq!(stored["trip"]["bookedIds"], original["bookedIds"]);
    let attempt = command(&stored["trip"], "hotel-bad", scope, json!([{"path":["plan","lodgingBudget"],"value":[{"category":"往返交通","amount":0}]}]));
    assert_eq!(apply(&mut db, &attempt).unwrap_err().code, "trip_scope_invalid");
}

const NOW: i64 = 100_000;

fn start_auxiliary(db: &Connection, prior: &Value, auxiliary: Value) -> Value {
    let run = json!({"version":1,"id":"background","tripId":prior["id"],"revision":1,"status":"running","mode":"auxiliary",
        "updatedAt":prior["updatedAt"],"draft":prior["draft"],"previous":prior,"auxiliary":auxiliary});
    job_queue::enqueue(db, &run, None, prior["updatedAt"].as_str(), NOW).unwrap();
    run
}

fn checkpoint(db: &mut Connection, run: &mut Value, lease: &Lease, prepared: &Change) {
    let revision = run["revision"].as_i64().unwrap();
    run["revision"] = json!(revision + 1);
    run["scopedSubmission"] = serde_json::to_value(prepared).unwrap();
    run["scopedOperationKey"] = json!("part:one");
    let transaction = db.transaction().unwrap();
    job_queue::assert_checkpoint_write(&transaction, run, Some(lease.generation), NOW + 20).unwrap();
    runtime_store::save_in_transaction(&transaction, run, Some(revision)).unwrap();
    transaction.commit().unwrap();
}

fn pack_after(db: &mut Connection, base: &Value, items: Value) -> Value {
    let mut updated = base.clone();
    let previous = base["updatedAt"].as_str().unwrap();
    updated["updatedAt"] = json!(trip_store::next_trip_timestamp(db, previous).unwrap());
    updated["packedItems"] = items;
    trip_store::save(db, &updated, Some(previous), None, None).unwrap();
    updated
}

#[test]
fn background_scope_rebases_only_from_an_exact_staged_checkpoint_and_lease() {
    let (mut db, original) = initialized();
    let mut run = start_auxiliary(&db, &original, json!({"kind":"map","input":{"kind":"prepareMap"}}));
    let latest = pack_after(&mut db, &original, json!(["护照","雨伞"]));
    let mut duplicate = run.clone();
    duplicate["id"] = json!("other-window");
    duplicate["previous"] = latest.clone();
    assert!(job_queue::enqueue(&db, &duplicate, None, latest["updatedAt"].as_str(), NOW + 5).unwrap_err().contains("相同"));
    let claimed = serde_json::to_value(job_queue::claim(&db, NOW + 10).unwrap().unwrap()).unwrap();
    let lease = Lease { run_id: "background".into(), generation: claimed["generation"].as_i64().unwrap() };
    job_queue::renew(&db, &lease.run_id, lease.generation, NOW + 11).unwrap();

    let scope = json!({"kind":"geography"});
    let patch = json!([{"path":["directions","route"],"value":{"status":"ready","queriedAt":"2099-01-02T00:00:00.000Z"}}]);
    let stale = command(&original, "background-1", scope.clone(), patch.clone());
    checkpoint(&mut db, &mut run, &lease, &stale);
    assert_eq!(apply_with_lease(&mut db, &stale, Some((&lease,2)), NOW + 22).unwrap_err().code, "trip_scope_stale");
    let change = command(&latest, "background-2", scope.clone(), patch);
    checkpoint(&mut db, &mut run, &lease, &change);
    let forged = command(&latest, "background-2", scope, json!([{"path":["routeNeedsReview"],"value":true}]));
    assert_eq!(apply_with_lease(&mut db, &forged, Some((&lease,3)), NOW + 22).unwrap_err().code, "trip_scope_unauthorized");
    assert_eq!(apply_with_lease(&mut db, &change, Some((&lease,2)), NOW + 22).unwrap_err().code, "trip_scope_unauthorized");
    let lost = Lease { run_id: "background".into(), generation: lease.generation + 1 };
    assert_eq!(apply_with_lease(&mut db, &change, Some((&lost,3)), NOW + 22).unwrap_err().code, "trip_scope_unauthorized");

    let saved = serde_json::to_value(apply_with_lease(&mut db, &change, Some((&lease,3)), NOW + 23).unwrap()).unwrap();
    assert_eq!(saved["trip"]["packedItems"], latest["packedItems"]);
    assert_eq!(saved["trip"]["plan"], original["plan"]);
    assert_eq!(saved["revision"], 3);
    let head = pack_after(&mut db, &saved["trip"], json!(["护照","雨伞","水杯"]));
    let replay = serde_json::to_value(apply_with_lease(&mut db, &change, Some((&lease,3)), NOW + 25).unwrap()).unwrap();
    assert_eq!(replay["trip"], head);
    assert_eq!(replay["revision"], 4);

    let mut changed_request = run.clone();
    changed_request["auxiliary"]["input"]["kind"] = json!("places");
    assert!(job_queue::assert_checkpoint_write(&db, &changed_request, Some(lease.generation), NOW + 30).is_err());
    job_queue::stop(&db, &lease.run_id, NOW + 31).unwrap();
    assert_eq!(apply_with_lease(&mut db, &change, Some((&lease,3)), NOW + 32).unwrap_err().code, "trip_scope_unauthorized");
}

#[test]
fn media_edits_keep_evidence_linkage_and_the_accounting_of_other_tasks() {
    let (mut db, original) = initialized();
    let mut baseline = original.clone();
    let old_usage = json!({"id":"older","tripId":"trip","kind":"routes","startedAt":"2099-01-01T09:00:00.000Z","updatedAt":"2099-01-01T09:01:00.000Z","calls":[]});
    let mut raw_usage = old_usage.clone();
    raw_usage["legacyDebitContext"] = json!({"preserved":true});
    baseline["apiRuns"] = json!([raw_usage]);
    let previous = baseline["updatedAt"].as_str().unwrap().to_string();
    baseline["updatedAt"] = json!(trip_store::next_trip_timestamp(&db, &previous).unwrap());
    trip_store::save(&mut db, &baseline, Some(&previous), None, None).unwrap();

    let key = "sight:park";
    let scope = json!({"kind":"media","key":key});
    let mut run = start_auxiliary(&db, &baseline, json!({"kind":"media","target":{"key":key,"kind":"sight","title":"park"}}));
    let claimed = serde_json::to_value(job_queue::claim(&db, NOW + 10).unwrap().unwrap()).unwrap();
    let lease = Lease { run_id: "background".into(), generation: claimed["generation"].as_i64().unwrap() };
    let mut forged = run.clone();
    forged["apiRun"] = json!({"id":"older","tripId":"trip","kind":"media"});
    assert!(job_queue::assert_checkpoint_write(&db, &forged, Some(lease.generation), NOW + 11).is_err());
    let accounting = json!({"id":"background","tripId":"trip","kind":"media","startedAt":"2099-01-02T09:00:00.000Z","updatedAt":"2099-01-02T09:01:00.000Z","calls":[]});
    run["apiRun"] = accounting.clone();
    let mut supplement = original["sources"][0].clone();
    supplement["images"] = json!([{"id":"photo-1","url":"https://cdn.example.com/photo.png","kind":"photo"}]);
    let appended = json!({"id":"S2","title":"景区导览","url":"https://example.com/guide","state":"read","kind":"web","excerpt":"导览",
        "content":"图文介绍","queriedAt":"2099-01-02T00:00:00.000Z","guideLinks":[{"title":"导览图","url":"https://example.com/guide.png"}]});
    let edits = json!([
        {"path":["mediaLookups",key],"value":{"checkedAt":"2099-01-02T00:00:00.000Z","message":"已读取"}},
        {"path":["sources",0],"value":supplement},{"path":["sources",1],"value":appended},
        {"path":["apiRuns"],"value":[old_usage,accounting]}
    ]);
    let good = command(&baseline, "media-accepted", scope.clone(), edits.clone());
    let mut mismatched = edits.clone();
    mismatched[1]["value"]["content"] = json!("替换已引用证据");
    let moved = command(&baseline, "media-overwrite", scope.clone(), mismatched.clone());
    assert_eq!(apply(&mut db, &moved).unwrap_err().code, "trip_scope_invalid");
    mismatched = edits.clone();
    mismatched[3]["value"] = json!([accounting]);
    let dropped_accounting = command(&baseline, "media-drop-usage", scope.clone(), mismatched);
    checkpoint(&mut db, &mut run, &lease, &dropped_accounting);
    assert_eq!(apply_with_lease(&mut db, &dropped_accounting, Some((&lease,2)), NOW + 22).unwrap_err().code, "trip_scope_invalid");

    let wrong_target = command(&baseline, "media-wrong-target", json!({"kind":"media","key":"sight:other"}), json!([]));
    checkpoint(&mut db, &mut run, &lease, &wrong_target);
    assert_eq!(apply_with_lease(&mut db, &wrong_target, Some((&lease,3)), NOW + 22).unwrap_err().code, "trip_scope_unauthorized");
    checkpoint(&mut db, &mut run, &lease, &good);
    let saved = serde_json::to_value(apply_with_lease(&mut db, &good, Some((&lease,4)), NOW + 22).unwrap()).unwrap();
    assert_eq!(saved["trip"]["plan"], original["plan"]);
    assert_eq!(saved["trip"]["sources"][0]["content"], original["sources"][0]["content"]);
    assert_eq!(saved["trip"]["sources"][0]["images"][0]["id"], "photo-1");
    assert_eq!(saved["trip"]["sources"][1]["id"], "S2");
    assert_eq!(saved["trip"]["apiRuns"], json!([raw_usage,accounting]));
}
