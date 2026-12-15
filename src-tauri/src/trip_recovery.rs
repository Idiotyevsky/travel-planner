use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{types::ValueRef, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const READ_FAILED: &str = "本机行程目录读取失败。";
const RECOVERY_CHANGED: &str = "原始记录已变更或已移除，请刷新旅行目录后重试。";
const COLUMNS: &str = "rowid,id,updated_at,revision,data";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    locator: String,
    id: Option<String>,
    updated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog { entries: Vec<CatalogEntry>, has_upgrade_backup: bool }

struct StoredRow<'a> { row_id: i64, id: ValueRef<'a>, updated: ValueRef<'a>, revision: ValueRef<'a>, data: ValueRef<'a> }

fn read_row<'a>(row: &'a Row<'_>) -> rusqlite::Result<StoredRow<'a>> {
    Ok(StoredRow { row_id: row.get(0)?, id: row.get_ref(1)?, updated: row.get_ref(2)?, revision: row.get_ref(3)?, data: row.get_ref(4)? })
}

fn as_text(value: ValueRef<'_>) -> Option<&str> {
    match value { ValueRef::Text(bytes) => std::str::from_utf8(bytes).ok(), _ => None }
}

fn raw_column(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => json!({"storage":"null"}),
        ValueRef::Integer(value) => json!({"storage":"integer","value":value.to_string()}),
        ValueRef::Real(value) => json!({"storage":"real","ieee754Hex":format!("{:016x}", value.to_bits())}),
        ValueRef::Text(bytes) => json!({"storage":"text","base64":STANDARD.encode(bytes)}),
        ValueRef::Blob(bytes) => json!({"storage":"blob","base64":STANDARD.encode(bytes)}),
    }
}

impl StoredRow<'_> {
    fn locator(&self) -> String {
        let mut hash = Sha256::new();
        for value in [self.id, self.updated, self.revision] { hash.update(raw_column(value).to_string()); }
        match self.data {
            ValueRef::Text(data) | ValueRef::Blob(data) => {
                hash.update(if matches!(self.data, ValueRef::Text(_)) { b"text" } else { b"blob" });
                hash.update(data);
            }
            other => hash.update(raw_column(other).to_string()),
        }
        format!("{}:{:x}", self.row_id, hash.finalize())
    }

    fn trip(&self) -> Result<Value, &'static str> {
        let id = as_text(self.id).filter(|id| !id.is_empty()).ok_or("missing_id")?;
        let raw = as_text(self.data).ok_or("invalid_storage")?;
        let value = serde_json::from_str::<Value>(raw).map_err(|_| "invalid_json")?;
        if value["id"].as_str() != Some(id) { return Err("id_mismatch"); }
        let updated = as_text(self.updated).filter(|time| !time.is_empty()).ok_or("timestamp_mismatch")?;
        if value["updatedAt"].as_str() != Some(updated) { return Err("timestamp_mismatch"); }
        if !matches!(self.revision, ValueRef::Integer(revision) if revision >= 0) { return Err("invalid_revision"); }
        Ok(value)
    }

    fn catalog(&self) -> CatalogEntry {
        let (value, problem) = match self.trip() { Ok(value) => (Some(value), None), Err(problem) => (None, Some(problem)) };
        CatalogEntry { locator: self.locator(), id: as_text(self.id).filter(|id| !id.is_empty()).map(str::to_owned),
            updated_at: as_text(self.updated).map(str::to_owned), problem, value }
    }
}

pub fn catalog(database: &Connection) -> Result<Catalog, String> {
    let has_upgrade_backup = crate::trip_versions::backup_record(database)?.is_some();
    let mut statement = database.prepare(&format!("SELECT {COLUMNS} FROM trips ORDER BY updated_at DESC,rowid")).map_err(|_| READ_FAILED)?;
    let entries = statement.query_map([], |row| Ok(read_row(row)?.catalog())).map_err(|_| READ_FAILED)?;
    Ok(Catalog { entries: entries.collect::<rusqlite::Result<_>>().map_err(|_| READ_FAILED)?, has_upgrade_backup })
}

pub fn readable_trips(database: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = database.prepare(&format!("SELECT {COLUMNS} FROM trips ORDER BY updated_at DESC,rowid")).map_err(|_| READ_FAILED)?;
    let rows = statement.query_map([], |row| Ok(read_row(row)?.trip().ok())).map_err(|_| READ_FAILED)?;
    rows.filter_map(|row| row.transpose()).collect::<rusqlite::Result<_>>().map_err(|_| READ_FAILED.into())
}

pub fn load_trip(database: &Connection, id: &str) -> Result<Option<Value>, String> {
    database.query_row(&format!("SELECT {COLUMNS} FROM trips WHERE id=?1"), [id], |row| Ok(read_row(row)?.trip())).optional()
        .map_err(|_| READ_FAILED)?.map(|trip| trip.map_err(|_| "这条记录需要核对，可在「我的旅行」导出原始数据。".into())).transpose()
}

pub fn raw_record(database: &Connection, locator: &str) -> Result<Value, String> {
    let (row_id, digest) = locator.split_once(':').ok_or(RECOVERY_CHANGED)?;
    let row_id = row_id.parse::<i64>().map_err(|_| RECOVERY_CHANGED)?;
    if digest.len() != 64 || !digest.bytes().all(|byte| byte.is_ascii_hexdigit()) { return Err(RECOVERY_CHANGED.into()); }
    database.query_row(&format!("SELECT {COLUMNS} FROM trips WHERE rowid=?1"), [row_id], |row| {
        let stored = read_row(row)?;
        if stored.locator() != locator { return Ok(None); }
        Ok(Some(json!({"format":"shitu-trip-recovery","version":1,"origin":"sqlite",
            "columns":{"id":raw_column(stored.id),"updatedAt":raw_column(stored.updated),"revision":raw_column(stored.revision),"data":raw_column(stored.data)}})))
    }).optional().map_err(|_| READ_FAILED)?.flatten().ok_or_else(|| RECOVERY_CHANGED.into())
}
