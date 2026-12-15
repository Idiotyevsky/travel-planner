use rusqlite::Connection;
use serde_json::{json, Value};

use crate::{job_queue, planning_events, runtime_store, trip_projects, trip_store};

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    crate::trip_versions::migrate(&db, std::path::Path::new("."), |tx| {
        tx.execute_batch("CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
            CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
            CREATE TABLE api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);").unwrap();
        trip_store::initialize(tx)?;
        trip_projects::initialize(tx)
    }).unwrap();
    runtime_store::initialize(&db).unwrap();
    planning_events::initialize(&db).unwrap();
    db
}

fn draft(travelers: u32) -> Value {
    json!({"origin":"上海","destination":"杭州","waypoints":[],"startDate":"2099-01-14","endDate":"2099-01-16",
        "startTime":"08:30","endTime":"18:00","budget":3000,"budgetType":"total","includeTransport":true,"travelers":travelers,
        "companions":"朋友结伴","pace":"balanced","interests":[],"transport":"铁路","hotel":"舒适型","diet":"","mustVisit":"","notes":"","description":""})
}

fn result(id: &str, draft: &Value, index: u32) -> Value {
    json!({"id":id,"createdAt":"2099-01-01T10:00:00.000Z","updatedAt":format!("2099-01-01T10:00:0{index}.000Z"),
        "draft":draft,"plan":{"title":"按已确认要求编排"},"schemaVersion":2})
}

fn staged(id: &str, trip: &Value, requirements: &Value, spec: u32, base: Option<&Value>, command: &str) -> Value {
    json!({"id":id,"version":1,"revision":1,"status":"interrupted","updatedAt":"2099-01-01T11:00:00.000Z",
        "tripId":trip["id"],"specVersion":spec,"draft":requirements,"result":trip,
        "submission":{"baseUpdatedAt":base.cloned().unwrap_or(Value::Null),"commandId":command}})
}

fn checkpoint(db: &mut Connection, run: &Value) {
    let tx = db.transaction().unwrap();
    runtime_store::save_in_transaction(&tx, run, None).unwrap();
    tx.commit().unwrap();
}

fn guard(id: &str) -> trip_store::PlanningCommitGuard {
    serde_json::from_value(json!({"runId":id,"revision":1})).unwrap()
}

#[test]
fn stale_result_is_retained_and_only_current_spec_can_publish_a_first_plan() {
    let mut db = database();
    let id = "stable-travel";
    let first = draft(2);
    let second = draft(3);
    trip_projects::create(&mut db, id, &first).unwrap();
    trip_projects::confirm(&mut db, id, 1).unwrap();
    let old_plan = result(id, &first, 1);
    let old = staged("old-run", &old_plan, &first, 1, None, "old-submit");
    checkpoint(&mut db, &old);
    trip_projects::save_draft(&mut db, id, 2, &second).unwrap();
    trip_projects::confirm(&mut db, id, 3).unwrap();

    assert_eq!(trip_store::save(&mut db, &old_plan, None, Some("old-submit"), Some(&guard("old-run"))).unwrap_err(), trip_projects::SPEC_STALE);
    assert!(!trip_store::planning_receipt(&db, "old-run", "old-submit").unwrap());
    assert_eq!(runtime_store::load_one(&db, "old-run").unwrap().unwrap()["result"], old_plan);
    assert!(trip_store::save(&mut db, &old_plan, None, None, None).is_err());

    let current_plan = result(id, &second, 2);
    let current = staged("current-run", &current_plan, &second, 2, None, "current-submit");
    checkpoint(&mut db, &current);
    assert_eq!(trip_store::save(&mut db, &current_plan, None, Some("current-submit"), Some(&guard("current-run"))).unwrap(), current_plan);
    let project = serde_json::to_value(trip_projects::load(&db, id).unwrap().unwrap()).unwrap();
    assert_eq!(project["planRevision"], 1);
    assert_eq!(project["planSpecVersion"], 2);
    assert_eq!(serde_json::to_value(trip_projects::load_spec(&db, id, 1).unwrap().unwrap()).unwrap()["draft"], first);

    let revised = draft(4);
    let revised_plan = result(id, &revised, 3);
    let mut adjustment = staged("reviewed-run", &revised_plan, &second, 2, Some(&current_plan["updatedAt"]), "reviewed-submit");
    adjustment["adjustment"] = json!({"draft":revised});
    adjustment["submission"]["review"] = json!("approved");
    checkpoint(&mut db, &adjustment);
    trip_store::save(&mut db, &revised_plan, current_plan["updatedAt"].as_str(), Some("reviewed-submit"), Some(&guard("reviewed-run"))).unwrap();
    assert!(trip_store::planning_receipt(&db, "reviewed-run", "reviewed-submit").unwrap());
    assert!(!trip_store::planning_receipt(&db, "reviewed-run", "current-submit").unwrap());
    let project = serde_json::to_value(trip_projects::load(&db, id).unwrap().unwrap()).unwrap();
    assert_eq!(project["confirmedSpecVersion"], 3);
    assert_eq!(project["planSpecVersion"], 3);
    assert_eq!(project["draft"], revised);
    let original: i64 = db.query_row("SELECT spec_version FROM trip_plan_spec_versions WHERE trip_id=?1 AND trip_revision=1", [id], |row| row.get(0)).unwrap();
    assert_eq!(original, 2);
    // A late retry acknowledges the original write without re-adopting the old spec.
    assert_eq!(trip_store::save(&mut db, &current_plan, None, Some("current-submit"), Some(&guard("current-run"))).unwrap(), revised_plan);
}

#[test]
fn confirming_a_new_spec_fences_external_dispatch_and_deleting_draft_retires_its_job() {
    let mut db = database();
    let id = "queued-travel";
    let first = draft(2);
    trip_projects::create(&mut db, id, &first).unwrap();
    trip_projects::confirm(&mut db, id, 1).unwrap();
    let run = json!({"id":"draft-run","tripId":id,"specVersion":1,"version":1,"revision":1,"status":"running","draft":first,"updatedAt":"2099-01-01T11:00:00.000Z"});
    job_queue::enqueue(&db, &run, None, None, 10).unwrap();
    job_queue::assert_dispatch_spec(&db, "draft-run").unwrap();
    trip_projects::save_draft(&mut db, id, 2, &draft(3)).unwrap();
    trip_projects::confirm(&mut db, id, 3).unwrap();
    assert_eq!(job_queue::assert_dispatch_spec(&db, "draft-run").unwrap_err(), trip_projects::SPEC_STALE);
    assert!(job_queue::claim(&db, 11).unwrap().is_none());
    assert_eq!(serde_json::to_value(job_queue::list(&db).unwrap()).unwrap()[0]["error"], trip_projects::SPEC_STALE);
    assert_eq!(runtime_store::load_one(&db, "draft-run").unwrap().unwrap(), run);
    trip_projects::delete(&mut db, id, 4).unwrap();
    assert!(runtime_store::load_one(&db, "draft-run").unwrap().is_none());
    assert!(job_queue::list(&db).unwrap().is_empty());
    assert!(job_queue::enqueue(&db, &run, None, None, 20).is_err());
    assert!(trip_projects::create(&mut db, id, &draft(2)).is_err());
}

#[test]
fn an_unversioned_checkpoint_cannot_dispatch_after_its_adopted_requirements_change() {
    let mut db = database();
    let id = "legacy-planned-trip";
    let first = draft(2);
    let published = result(id, &first, 1);
    trip_store::save(&mut db, &published, None, None, None).unwrap();
    let project = serde_json::to_value(trip_projects::create(&mut db, id, &first).unwrap()).unwrap();
    let legacy = json!({"id":"legacy-job","tripId":id,"version":1,"revision":1,"status":"running",
        "draft":first,"previous":published,"updatedAt":"2099-01-01T11:00:00.000Z"});
    job_queue::enqueue(&db, &legacy, None, published["updatedAt"].as_str(), 10).unwrap();
    let version: i64 = db.query_row("SELECT spec_version FROM planning_jobs WHERE id='legacy-job'", [], |row| row.get(0)).unwrap();
    assert_eq!(version, 1);
    let edited = serde_json::to_value(trip_projects::save_draft(&mut db, id, project["revision"].as_i64().unwrap(), &draft(3)).unwrap()).unwrap();
    job_queue::assert_dispatch_spec(&db, "legacy-job").unwrap();
    trip_projects::confirm(&mut db, id, edited["revision"].as_i64().unwrap()).unwrap();
    assert_eq!(job_queue::assert_dispatch_spec(&db, "legacy-job").unwrap_err(), trip_projects::SPEC_STALE);
    assert!(job_queue::claim(&db, 11).unwrap().is_none());
    assert_eq!(runtime_store::load_one(&db, "legacy-job").unwrap().unwrap(), legacy);
}

#[test]
fn an_expired_worker_can_acknowledge_its_own_commit_after_that_commit_advances_the_spec() {
    let mut db = database();
    let id = "approved-without-reply";
    let first = draft(2);
    let published = result(id, &first, 1);
    trip_store::save(&mut db, &published, None, None, None).unwrap();
    trip_projects::create(&mut db, id, &first).unwrap();
    let proposed = draft(3);
    let candidate = result(id, &proposed, 2);
    let mut run = staged("approved-job", &candidate, &first, 1, Some(&published["updatedAt"]), "approval-write");
    run["status"] = json!("running");
    run["previous"] = published.clone();
    run["adjustment"] = json!({"draft":proposed});
    run["submission"]["review"] = json!("approved");
    let now = crate::desktop_planning::now();
    let base = published["updatedAt"].as_str();
    job_queue::enqueue(&db, &run, None, base, now).unwrap();
    let worker = job_queue::claim(&db, now).unwrap().unwrap();
    let lease = crate::desktop_planning::Lease { run_id: "approved-job".into(), generation: worker.generation };
    let guard = guard("approved-job");
    trip_store::save_with_lease(&mut db, &candidate, base, Some("approval-write"), Some(&guard), Some(&lease)).unwrap();
    assert!(trip_store::planning_receipt(&db, "approved-job", "approval-write").unwrap());
    assert_eq!(job_queue::assert_dispatch_spec(&db, "approved-job").unwrap_err(), trip_projects::SPEC_STALE);
    let restarted = job_queue::claim(&db, now + 20_000).unwrap().unwrap();
    assert_eq!(restarted.run, run);
    assert_eq!(restarted.base_updated_at.as_deref(), candidate["updatedAt"].as_str());
    let restarted_lease = crate::desktop_planning::Lease { run_id: lease.run_id, generation: restarted.generation };
    assert_eq!(trip_store::save_with_lease(&mut db, &candidate, base, Some("approval-write"), Some(&guard), Some(&restarted_lease)).unwrap(), candidate);
    let project = serde_json::to_value(trip_projects::load(&db, id).unwrap().unwrap()).unwrap();
    assert_eq!(project["confirmedSpecVersion"], 2);
    assert_eq!(project["planRevision"], 2);
}
