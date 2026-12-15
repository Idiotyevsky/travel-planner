use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::trip_store;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind { Packing, Booking }

impl Kind {
    fn key(self) -> &'static str { match self { Self::Packing => "packing", Self::Booking => "booking" } }
    fn field(self) -> &'static str { match self { Self::Packing => "packedItems", Self::Booking => "bookedIds" } }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    trip_id: String,
    command_id: String,
    base_updated_at: String,
    kind: Kind,
    object_id: String,
    checked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFailure {
    pub code: &'static str,
    error: String,
    retryable: bool,
    scope: Value,
}

#[derive(Debug, Serialize)]
pub struct Receipt { trip: Value, revision: i64 }

impl Change {
    fn failure(&self, code: &'static str, error: impl Into<String>, retryable: bool) -> ChangeFailure {
        ChangeFailure { code, error: error.into(), retryable, scope: json!({"kind":self.kind,"objectId":self.object_id}) }
    }
    fn conflict(&self) -> ChangeFailure {
        self.failure("trip_object_conflict", "这项准备或预订已在其他窗口变更，请重新核对后再保存。", false)
    }
    fn storage(&self) -> ChangeFailure { self.failure("trip_change_storage", "项目变更暂未保存，可重试。", true) }
}

pub fn initialize(db: &Connection) -> Result<(), String> {
    let failed = |_| "行程对象版本初始化失败".to_string();
    let existed: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='trip_object_revisions')", [], |row| row.get(0)).map_err(failed)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS trip_object_revisions (
        trip_id TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL,
        state TEXT, revision INTEGER NOT NULL, PRIMARY KEY(trip_id, kind, object_id)
    );
    CREATE VIEW IF NOT EXISTS trip_change_documents AS
        SELECT id AS trip_id, revision, CASE WHEN json_valid(data) THEN data ELSE '{}' END AS data FROM trips WHERE typeof(id)='text';
    CREATE VIEW IF NOT EXISTS trip_change_bookings AS
        SELECT doc.trip_id,doc.revision,doc.data, CASE WHEN b.type='object' THEN b.value ELSE '{}' END AS booking
        FROM trip_change_documents doc JOIN json_each(doc.data,'$.plan.bookings') b;
    CREATE VIEW IF NOT EXISTS trip_change_activities AS
        SELECT doc.trip_id,json_extract(CASE WHEN d.type='object' THEN d.value ELSE '{}' END,'$.date') AS date,
            CASE WHEN a.type='object' THEN a.value ELSE '{}' END AS activity
        FROM trip_change_documents doc JOIN json_each(doc.data,'$.plan.days') d
        JOIN json_each(CASE WHEN d.type='object' THEN d.value ELSE '{}' END,'$.items') a;
    CREATE VIEW IF NOT EXISTS trip_change_targets AS
        SELECT doc.trip_id,'packing' AS kind,p.value AS object_id,
            json_array(EXISTS(SELECT 1 FROM json_each(doc.data,'$.packedItems') WHERE type='text' AND value=p.value)) AS state,doc.revision
        FROM trip_change_documents doc JOIN json_each(doc.data,'$.plan.packing') p WHERE p.type='text'
        UNION ALL
        SELECT doc.trip_id,'booking',json_extract(doc.booking,'$.id'),
            json_array(EXISTS(SELECT 1 FROM json_each(doc.data,'$.bookedIds') WHERE type='text' AND value=json_extract(doc.booking,'$.id')),
                json_extract(doc.booking,'$.title'),json_extract(doc.booking,'$.category'),json_extract(doc.booking,'$.city'),json_extract(doc.booking,'$.url'),
                json_extract(doc.data,'$.draft.startDate'),json_extract(doc.data,'$.draft.endDate'),json_extract(doc.data,'$.draft.travelers'),json_extract(doc.data,'$.draft.roomCount'),
                (SELECT json_group_array(json_array(key,json_extract(value,'$.name'),json_extract(value,'$.url')))
                    FROM json_each(doc.booking,'$.options') WHERE CASE WHEN type='object' THEN json_extract(value,'$.selected')=1 ELSE 0 END),
                (SELECT json_group_array(json_array(json_extract(value,'$.checkIn'),json_extract(value,'$.checkOut'),json_extract(value,'$.city'),json_extract(value,'$.optionIndex')))
                    FROM json_each(doc.data,'$.plan.stay.segments') WHERE CASE WHEN type='object' THEN json_extract(value,'$.bookingId')=json_extract(doc.booking,'$.id') ELSE 0 END),
                (SELECT json_group_array(json_array(date,json_extract(activity,'$.start'),json_extract(activity,'$.end'),json_extract(activity,'$.location'),json_extract(activity,'$.optionIndex')))
                    FROM trip_change_activities a WHERE a.trip_id=doc.trip_id AND json_extract(activity,'$.bookingId')=json_extract(doc.booking,'$.id'))),
            doc.revision
        FROM trip_change_bookings doc WHERE json_type(doc.booking,'$.id')='text';
    CREATE TRIGGER IF NOT EXISTS trip_objects_on_insert AFTER INSERT ON trips BEGIN
        INSERT INTO trip_object_revisions(trip_id,kind,object_id,state,revision)
        SELECT trip_id,kind,object_id,state,revision FROM trip_change_targets WHERE trip_id=NEW.id
        ON CONFLICT(trip_id,kind,object_id) DO UPDATE SET state=excluded.state,revision=excluded.revision;
    END;
    CREATE TRIGGER IF NOT EXISTS trip_objects_on_update AFTER UPDATE OF revision ON trips BEGIN
        INSERT INTO trip_object_revisions(trip_id,kind,object_id,state,revision)
        SELECT trip_id,kind,object_id,state,revision FROM trip_change_targets WHERE trip_id=NEW.id
        ON CONFLICT(trip_id,kind,object_id) DO UPDATE SET state=excluded.state,revision=excluded.revision WHERE trip_object_revisions.state IS NOT excluded.state;
        UPDATE trip_object_revisions SET state=NULL,revision=NEW.revision
        WHERE trip_object_revisions.trip_id=NEW.id AND trip_object_revisions.state IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM trip_change_targets active WHERE active.trip_id=NEW.id AND active.kind=trip_object_revisions.kind AND active.object_id=trip_object_revisions.object_id
        );
    END;
    CREATE TRIGGER IF NOT EXISTS trip_objects_on_delete AFTER DELETE ON trips BEGIN
        DELETE FROM trip_object_revisions WHERE trip_id=OLD.id;
    END;").map_err(failed)?;
    if !existed {
        db.execute("INSERT OR REPLACE INTO trip_object_revisions(trip_id,kind,object_id,state,revision)
            SELECT trip_id,kind,object_id,state,revision FROM trip_change_targets", []).map_err(failed)?;
    }
    Ok(())
}

pub fn apply(db: &mut Connection, change: &Change) -> Result<Receipt, ChangeFailure> {
    if change.trip_id.trim().is_empty() || change.trip_id.encode_utf16().count() > 1000 || change.object_id.is_empty()
        || change.object_id.encode_utf16().count() > 1000 || !change.base_updated_at.ends_with('Z') || change.base_updated_at.len() > 40
        || change.command_id.is_empty() || change.command_id.len() > 100 || !change.command_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    { return Err(change.failure("invalid_trip_change", "项目变更格式无效。", false)); }
    let hash = trip_store::request_fingerprint(&json!({"tripObjectChange":change}), None);
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| change.storage())?;
    let replay = trip_store::receipt_matches(&tx, &change.command_id, &change.trip_id, &hash)
        .map_err(|error| change.failure("trip_change_receipt", error, false))?;
    let (raw, updated, mut revision): (String, String, i64) = tx.query_row("SELECT data,updated_at,revision FROM trips WHERE id=?1", [&change.trip_id],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional().map_err(|_| change.storage())?
        .ok_or_else(|| change.failure("trip_removed", "这份行程已删除或不存在，当前变更未保存。", false))?;
    let mut trip: Value = serde_json::from_str(&raw).map_err(|_| change.failure("invalid_trip_change", "行程格式异常，现有记录已保留。", false))?;
    if replay { return Ok(Receipt { trip, revision }); }
    let base_revision = if updated == change.base_updated_at { Some(revision) } else {
        tx.query_row("SELECT revision FROM trip_versions WHERE trip_id=?1 AND updated_at=?2 AND readable=1 ORDER BY revision DESC LIMIT 1",
            params![change.trip_id,change.base_updated_at], |row| row.get(0)).optional().map_err(|_| change.storage())?
    }.ok_or_else(|| change.conflict())?;
    let target: Option<i64> = tx.query_row("SELECT revision FROM trip_object_revisions WHERE trip_id=?1 AND kind=?2 AND object_id=?3 AND state IS NOT NULL",
        params![change.trip_id,change.kind.key(),change.object_id], |row| row.get(0)).optional().map_err(|_| change.storage())?;
    if !target.is_some_and(|modified| modified<=base_revision) { return Err(change.conflict()); }
    if trip["schemaVersion"].as_u64().unwrap_or(1) > trip_store::TRIP_SCHEMA_VERSION { return Err(change.failure("invalid_trip_change", "此行程需要新版应用，现有记录已保留。", false)); }

    let field = change.kind.field();
    let mut values = match trip.get(field) {
        Some(Value::Array(values)) => values.clone(),
        None if matches!(change.kind, Kind::Packing) => Vec::new(),
        _ => return Err(change.failure("invalid_trip_change", "行程项目状态格式异常，现有记录已保留。", false)),
    };
    let checked = values.iter().any(|value| value.as_str() == Some(&change.object_id));
    if checked != change.checked {
        if change.checked { values.push(json!(change.object_id)); }
        else { values.retain(|value| value.as_str() != Some(&change.object_id)); }
        trip[field] = Value::Array(values);
        let now = trip_store::next_trip_timestamp(&tx, &updated).map_err(|_| change.storage())?;
        trip["updatedAt"] = json!(now);
        let data = trip.to_string();
        if data.len() > trip_store::TRIP_STORAGE_BYTES { return Err(change.failure("invalid_trip_change", "行程资料超过 32 MB，请精简后保存。", false)); }
        crate::evidence_archive::stage(&tx, &trip).map_err(|_| change.storage())?;
        let written = tx.execute("UPDATE trips SET data=?2,updated_at=?3,revision=revision+1 WHERE id=?1 AND revision=?4",
            params![change.trip_id,data,now,revision]).map_err(|_| change.storage())?;
        if written != 1 { return Err(change.conflict()); }
        revision += 1;
    }
    trip_store::record_receipt(&tx, &change.command_id, &change.trip_id, &hash).map_err(|_| change.storage())?;
    tx.commit().map_err(|_| change.storage())?;
    Ok(Receipt { trip, revision })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn initialized() -> (Connection, Value) {
        let mut db = Connection::open_in_memory().unwrap();
        crate::trip_versions::migrate(&db, std::path::Path::new("."), |tx| {
            tx.execute_batch("CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
                CREATE TABLE planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);").unwrap();
            trip_store::initialize(tx)
        }).unwrap();
        crate::planning_events::initialize(&db).unwrap();
        let trip = json!({"id":"trip","updatedAt":"2099-01-01T00:00:00.000Z","schemaVersion":2,
            "plan":{"title":"原行程","packing":["护照","水杯"],"bookings":[{"id":"ticket","title":"门票","category":"ticket","options":[{"name":"成人票","selected":true},{"name":"学生票","selected":false}]}],
                "days":[{"date":"2099-02-01","items":[{"start":"09:00","end":"10:00","bookingId":"ticket"}]}]},
            "bookedIds":[],"packedItems":[],"sources":[{"id":"evidence"}]});
        trip_store::save(&mut db, &trip, None, None, None).unwrap();
        (db, trip)
    }

    fn input(trip: &Value, command: &str, kind: Kind, target: &str, checked: bool) -> Change {
        Change { trip_id: "trip".into(), command_id: command.into(), base_updated_at: trip["updatedAt"].as_str().unwrap().into(), kind, object_id: target.into(), checked }
    }

    #[test]
    fn concurrent_objects_merge_and_command_replay_returns_the_head() {
        let (mut db, original) = initialized();
        let first = input(&original, "pack", Kind::Packing, "护照", true);
        let a = apply(&mut db, &first).unwrap();
        assert_eq!(a.revision, 2);
        let b = apply(&mut db, &input(&original, "book", Kind::Booking, "ticket", true)).unwrap();
        assert_eq!(b.revision, 3);
        assert_eq!(b.trip["packedItems"], json!(["护照"]));
        assert_eq!(b.trip["bookedIds"], json!(["ticket"]));
        assert_eq!(b.trip["plan"], original["plan"]);
        assert_eq!(b.trip["sources"], original["sources"]);
        assert_eq!(apply(&mut db, &first).unwrap().trip, b.trip);
        let unchanged = apply(&mut db, &input(&b.trip, "same", Kind::Packing, "护照", true)).unwrap();
        assert_eq!(unchanged.revision, 3);
        assert_eq!(crate::trip_versions::list(&db, "trip").unwrap().len(), 3);
        let page = crate::planning_events::read(&db, Some(0), None).unwrap();
        assert_eq!(page.events.iter().filter(|e| e.kind == "trip_committed").count(), 3);
        assert_eq!(apply(&mut db, &input(&original, "pack", Kind::Packing, "水杯", true)).unwrap_err().code, "trip_change_receipt");
    }

    #[test]
    fn an_object_that_changed_twice_or_was_removed_conflicts_with_the_observed_revision() {
        let (mut db, original) = initialized();
        let a = apply(&mut db, &input(&original, "a", Kind::Packing, "护照", true)).unwrap();
        let b = apply(&mut db, &input(&a.trip, "b", Kind::Packing, "护照", false)).unwrap();
        assert_eq!(apply(&mut db, &input(&original, "old", Kind::Packing, "护照", true)).unwrap_err().code, "trip_object_conflict");
        let mut edited = b.trip.clone();
        edited["updatedAt"] = json!("2099-01-01T00:00:01.000Z");
        edited["plan"]["bookings"][0]["options"][0]["selected"] = json!(false);
        edited["plan"]["bookings"][0]["options"][1]["selected"] = json!(true);
        edited["plan"]["packing"] = json!(["护照"]);
        trip_store::save(&mut db, &edited, b.trip["updatedAt"].as_str(), None, None).unwrap();
        assert_eq!(apply(&mut db, &input(&b.trip, "old-ticket", Kind::Booking, "ticket", true)).unwrap_err().code, "trip_object_conflict");
        assert_eq!(apply(&mut db, &input(&b.trip, "removed-cup", Kind::Packing, "水杯", true)).unwrap_err().code, "trip_object_conflict");
        trip_store::delete(&db, "trip", edited["updatedAt"].as_str().unwrap()).unwrap();
        assert_eq!(apply(&mut db, &input(&edited, "removed-trip", Kind::Packing, "护照", true)).unwrap_err().code, "trip_removed");
    }

    #[test]
    fn receipt_failure_rolls_back_object_version_and_formal_version() {
        let (mut db, original) = initialized();
        db.execute_batch("CREATE TRIGGER deny_receipts BEFORE INSERT ON trip_commit_receipts BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        let change = input(&original, "command", Kind::Packing, "护照", true);
        assert_eq!(apply(&mut db, &change).unwrap_err().code, "trip_change_storage");
        assert_eq!(crate::trip_versions::list(&db, "trip").unwrap().len(), 1);
        db.execute_batch("DROP TRIGGER deny_receipts").unwrap();
        assert_eq!(apply(&mut db, &change).unwrap().revision, 2);
    }

    #[test]
    fn rules_and_sources_can_refresh_but_a_changed_booking_slot_requires_review() {
        let (mut db, original) = initialized();
        let mut researched = original.clone();
        researched["updatedAt"] = json!("2099-01-01T00:00:00.001Z");
        researched["plan"]["bookings"][0]["strategy"] = json!("刷新预约规则");
        researched["sources"] = json!([{"id":"evidence"},{"id":"new-page"}]);
        trip_store::save(&mut db, &researched, original["updatedAt"].as_str(), None, None).unwrap();
        assert_eq!(apply(&mut db, &input(&original, "same-slot", Kind::Booking, "ticket", false)).unwrap().revision, 2);
        let mut moved = researched.clone();
        moved["updatedAt"] = json!("2099-01-01T00:00:00.002Z");
        moved["plan"]["days"][0]["items"][0]["start"] = json!("08:30");
        trip_store::save(&mut db, &moved, researched["updatedAt"].as_str(), None, None).unwrap();
        assert_eq!(apply(&mut db, &input(&researched, "old-slot", Kind::Booking, "ticket", true)).unwrap_err().code, "trip_object_conflict");
    }
}
