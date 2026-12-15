use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const MIN_BODY_BYTES: usize = 1024;
const SAVE: &str = "证据归档失败，当前行程未更新。";
const READ: &str = "历史证据的原文缺失或无法通过完整性校验。";

pub fn exists(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='trip_evidence_bodies' AND type='table')", [], |row| row.get(0))
}

pub fn initialize(db: &Connection) -> Result<(), String> {
    if exists(db).map_err(|_| SAVE)? { return Ok(()); }
    db.execute_batch(
        "CREATE TABLE trip_evidence_bodies (digest TEXT PRIMARY KEY, content TEXT NOT NULL);
         CREATE TABLE trip_evidence_refs (trip_id TEXT NOT NULL, revision INTEGER NOT NULL, position INTEGER NOT NULL,
            digest TEXT NOT NULL, PRIMARY KEY(trip_id,revision,position));
         CREATE INDEX trip_evidence_refs_digest ON trip_evidence_refs(digest);
         CREATE TABLE trip_evidence_pending (trip_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, data TEXT NOT NULL);
         DROP TRIGGER trip_versions_insert;
         DROP TRIGGER trip_versions_update;
         CREATE TRIGGER trip_versions_insert AFTER INSERT ON trips BEGIN
            INSERT INTO trip_versions(trip_id,revision,kind,updated_at,readable,data)
            SELECT id,revision,CASE WHEN revision=0 THEN 'legacy_snapshot' ELSE 'initial' END,source.updated_at,
                CASE WHEN pending.data IS NULL THEN readable ELSE 0 END,COALESCE(pending.data,source.data)
            FROM trip_version_source source LEFT JOIN trip_evidence_pending pending
                ON source.id=pending.trip_id AND source.updated_at=pending.updated_at WHERE id=NEW.id;
            DELETE FROM trip_evidence_pending WHERE trip_id=NEW.id;
         END;
         CREATE TRIGGER trip_versions_update AFTER UPDATE ON trips BEGIN
            INSERT INTO trip_versions(trip_id,revision,kind,updated_at,readable,data)
            SELECT id,revision,'revision',source.updated_at,CASE WHEN pending.data IS NULL THEN readable ELSE 0 END,
                COALESCE(pending.data,source.data)
            FROM trip_version_source source LEFT JOIN trip_evidence_pending pending
                ON source.id=pending.trip_id AND source.updated_at=pending.updated_at WHERE id=NEW.id;
            DELETE FROM trip_evidence_pending WHERE trip_id=NEW.id;
         END;
         CREATE TRIGGER trip_evidence_release AFTER DELETE ON trip_versions BEGIN
            DELETE FROM trip_evidence_refs WHERE trip_id=OLD.trip_id AND revision=OLD.revision;
         END;
         CREATE TRIGGER trip_evidence_body_release AFTER DELETE ON trip_evidence_refs
         WHEN NOT EXISTS(SELECT 1 FROM trip_evidence_refs WHERE digest=OLD.digest) BEGIN
            DELETE FROM trip_evidence_bodies WHERE digest=OLD.digest;
         END;",
    ).map_err(|_| SAVE.into())
}

fn digest(body: &str) -> String { format!("{:x}", Sha256::digest(body.as_bytes())) }

/// Stage large immutable bodies and bind them to the next formal revision in the same transaction.
pub fn stage(tx: &Transaction<'_>, trip: &Value) -> Result<(), String> {
    let Some(sources) = trip["sources"].as_array() else { return Ok(()); };
    let bodies: Vec<_> = sources.iter().enumerate().filter_map(|(position, source)| {
        source["content"].as_str().filter(|body| body.len() >= MIN_BODY_BYTES).map(|body| (position, body))
    }).collect();
    if bodies.is_empty() || !exists(tx).map_err(|_| SAVE)? { return Ok(()); }
    let id = trip["id"].as_str().ok_or(SAVE)?;
    let updated = trip["updatedAt"].as_str().ok_or(SAVE)?;
    let revision: i64 = tx.query_row("SELECT COALESCE((SELECT revision+1 FROM trips WHERE id=?1),1)", [id], |row| row.get(0)).map_err(|_| SAVE)?;
    let mut compact = trip.clone();
    for (position, body) in bodies {
        let hash = digest(body);
        let inserted = tx.execute("INSERT INTO trip_evidence_bodies(digest,content) VALUES(?1,?2) ON CONFLICT(digest) DO NOTHING", params![hash, body]).map_err(|_| SAVE)?;
        if inserted == 0 && !tx.query_row("SELECT EXISTS(SELECT 1 FROM trip_evidence_bodies WHERE digest=?1 AND content=?2)", params![hash,body], |row| row.get::<_, bool>(0)).map_err(|_| SAVE)? {
            return Err(SAVE.into());
        }
        tx.execute("INSERT INTO trip_evidence_refs(trip_id,revision,position,digest) VALUES(?1,?2,?3,?4)", params![id,revision,position,hash]).map_err(|_| SAVE)?;
        compact["sources"][position].as_object_mut().ok_or(SAVE)?.remove("content");
    }
    let archive = json!({"snapshot": compact, "digest": digest(&trip.to_string())});
    tx.execute("INSERT INTO trip_evidence_pending(trip_id,updated_at,data) VALUES(?1,?2,?3)", params![id,updated,archive.to_string()]).map_err(|_| SAVE)?;
    Ok(())
}

pub fn restore(db: &Connection, id: &str, revision: i64, archive: Value) -> Result<Value, String> {
    let mut statement = db.prepare("SELECT ref.position,ref.digest,body.content FROM trip_evidence_refs ref
        LEFT JOIN trip_evidence_bodies body ON body.digest=ref.digest WHERE ref.trip_id=?1 AND ref.revision=?2 ORDER BY ref.position").map_err(|_| READ)?;
    let mut rows = statement.query(params![id,revision]).map_err(|_| READ)?;
    let mut archive = archive;
    let mut trip = archive["snapshot"].take();
    let sources = trip["sources"].as_array_mut().ok_or(READ)?;
    while let Some(row) = rows.next().map_err(|_| READ)? {
        let position: usize = row.get(0).map_err(|_| READ)?;
        let hash: String = row.get(1).map_err(|_| READ)?;
        let body: String = row.get::<_, Option<String>>(2).map_err(|_| READ)?.ok_or(READ)?;
        let source = sources.get_mut(position).and_then(Value::as_object_mut).ok_or(READ)?;
        if source.contains_key("content") || digest(&body) != hash { return Err(READ.into()); }
        source.insert("content".into(), body.into());
    }
    if archive["digest"].as_str() == Some(digest(&trip.to_string()).as_str()) { Ok(trip) } else { Err(READ.into()) }
}

pub fn has_refs(db: &Connection, id: &str, revision: i64) -> rusqlite::Result<bool> {
    Ok(db.query_row("SELECT 1 FROM trip_evidence_refs WHERE trip_id=?1 AND revision=?2 LIMIT 1", params![id,revision], |_| Ok(())).optional()?.is_some())
}
