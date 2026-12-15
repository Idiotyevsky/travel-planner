use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

const FORMAT: i64 = 1;
const BACKUP_NAME: &str = "shitu.before-trip-versions-v1.sqlite3";
const BACKUP_PENDING: &str = "shitu.before-trip-versions-v1.sqlite3.partial";
const MIGRATION: &str = "行程版本历史初始化失败，原存档已保留。";
const BACKUP: &str = "无法完成升级前的 SQLite 备份，原存档已保留。";
const HISTORY: &str = "行程版本历史读取失败。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionSummary {
    pub revision: i64,
    pub kind: String,
    pub updated_at: String,
    pub recorded_at: String,
    pub readable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec_version: Option<i64>,
}

struct VerifiedBackup {
    path: PathBuf,
    sha256: String,
}

fn checksum(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut sha = Sha256::new();
    let mut buffer = [0_u8; 65536];
    loop {
        let length = file.read(&mut buffer)?;
        if length == 0 { break; }
        sha.update(&buffer[..length]);
    }
    Ok(format!("{:x}", sha.finalize()))
}

fn remove_pending(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn backup(source: &Path, directory: &Path) -> Result<VerifiedBackup, String> {
    let failure = |stage| format!("{BACKUP}（{stage}）");
    let pending = directory.join(BACKUP_PENDING);
    let path = directory.join(BACKUP_NAME);
    let source_file = fs::canonicalize(source).map_err(|_| failure("定位原数据库"))?;
    if [&path, &pending].into_iter().any(|target| fs::canonicalize(target).is_ok_and(|name| name == source_file)) {
        return Err(failure("原数据库与备份路径重合"));
    }
    // The caller holds a write reservation on the source. A second connection
    // reads the committed database, including any live WAL pages.
    remove_pending(&pending).map_err(|_| failure("清理未写完的备份"))?;
    OpenOptions::new().write(true).create_new(true).open(&pending).map_err(|_| failure("创建备份文件"))?;
    let attempt = (|| -> Result<VerifiedBackup, String> {
        let reader = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| failure("打开只读数据库"))?;
        let pending_name = pending.to_str().ok_or_else(|| failure("识别备份文件名"))?;
        reader.execute("VACUUM INTO ?1", [pending_name]).map_err(|_| failure("复制 SQLite 一致性快照"))?;
        let restored = Connection::open_with_flags(&pending, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| failure("打开新备份"))?;
        let integrity: String = restored.query_row("PRAGMA quick_check(1)", [], |row| row.get(0)).map_err(|_| failure("备份完整性检查"))?;
        if integrity != "ok" { return Err(failure("备份完整性检查")); }
        drop(restored);
        OpenOptions::new().write(true).open(&pending).and_then(|file| file.sync_all()).map_err(|_| failure("持久化备份"))?;
        let sha256 = checksum(&pending).map_err(|_| failure("计算备份摘要"))?;
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => {
                if checksum(&path).map_err(|_| failure("核对先前备份摘要"))? == sha256 {
                    remove_pending(&pending).map_err(|_| failure("清理重复备份"))?;
                    return Ok(VerifiedBackup { path, sha256 });
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(failure("检查备份文件位置")),
        }
        fs::rename(&pending, &path).map_err(|_| failure("确认备份文件"))?;
        Ok(VerifiedBackup { path, sha256 })
    })();
    if attempt.is_err() { let _ = remove_pending(&pending); }
    attempt
}

fn has_table(database: &Connection, name: &str) -> Result<bool, String> {
    database.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
        [name], |row| row.get(0),
    ).map_err(|_| MIGRATION.into())
}

pub fn backup_record(database: &Connection) -> Result<Option<String>, String> {
    database.query_row("SELECT backup_sha256 FROM trip_version_migration WHERE id=1 AND backup_file=?1",
        [BACKUP_NAME], |row| row.get::<_, Option<String>>(0)).optional().map(Option::flatten).map_err(|_| MIGRATION.into())
}

pub fn verify_upgrade_backup(database_path: &Path, digest: &str) -> Result<PathBuf, String> {
    let path = database_path.parent().ok_or(BACKUP)?.join(BACKUP_NAME);
    if !fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_file()) {
        return Err("升级前备份文件暂未找到。".into());
    }
    if checksum(&path).map_err(|_| BACKUP)? != digest { return Err("升级前备份与登记的摘要不一致，请先核对文件。".into()); }
    Ok(path)
}

/// Keep the pre-upgrade backup separate from the transaction that installs the
/// new storage. A failed schema change leaves the committed original untouched.
pub fn migrate(
    database: &Connection,
    app_data_dir: &Path,
    setup: impl FnOnce(&Connection) -> Result<(), String>,
) -> Result<Option<PathBuf>, String> {
    let transaction = Transaction::new_unchecked(database, TransactionBehavior::Immediate).map_err(|_| MIGRATION)?;
    if has_table(&transaction, "trip_version_migration")? {
        let version: i64 = transaction.query_row(
            "SELECT version FROM trip_version_migration WHERE id=1", [], |row| row.get(0),
        ).map_err(|_| MIGRATION)?;
        if version > FORMAT { return Err("本机行程格式来自更新版本，请使用对应的拾途版本。".into()); }
        if version != FORMAT || !has_table(&transaction, "trip_versions")? { return Err(MIGRATION.into()); }
        setup(&transaction)?;
        crate::evidence_archive::initialize(&transaction)?;
        transaction.commit().map_err(|_| MIGRATION)?;
        return Ok(None);
    }

    let user_version: i64 = transaction.pragma_query_value(None, "user_version", |row| row.get(0)).map_err(|_| MIGRATION)?;
    let existing: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN ('trips','planning_runs','settings','api_runs'))",
        [], |row| row.get(0),
    ).map_err(|_| MIGRATION)?;
    let previous = if existing {
        database.path().filter(|path| !path.is_empty()).map(|source| backup(Path::new(source), app_data_dir)).transpose()?
    } else { None };

    setup(&transaction)?;
    install_history(&transaction)?;
    crate::evidence_archive::initialize(&transaction)?;
    transaction.execute(
        "INSERT INTO trip_version_migration(id,version,previous_user_version,backup_file,backup_sha256)
        VALUES(1,?1,?2,?3,?4)",
        params![FORMAT, user_version, previous.as_ref().map(|_| BACKUP_NAME), previous.as_ref().map(|backup| &backup.sha256)],
    ).map_err(|_| MIGRATION)?;
    transaction.commit().map_err(|_| MIGRATION)?;
    Ok(previous.map(|backup| backup.path))
}

fn install_history(database: &Connection) -> Result<(), String> {
    database.execute_batch(
        "CREATE TABLE trip_version_migration (
            id INTEGER PRIMARY KEY CHECK(id=1),
            version INTEGER NOT NULL,
            previous_user_version INTEGER NOT NULL,
            backup_file TEXT,
            backup_sha256 TEXT,
            applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        );
        CREATE TABLE trip_versions (
            trip_id TEXT,
            revision INTEGER NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('legacy_snapshot','initial','revision')),
            updated_at NOT NULL,
            recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            readable INTEGER NOT NULL,
            data NOT NULL,
            PRIMARY KEY(trip_id, revision)
        );
        CREATE VIEW trip_version_source AS
            SELECT id,revision,updated_at,data,
                CASE WHEN typeof(id)='text' AND id<>'' AND typeof(data)='text'
                          AND typeof(revision)='integer' AND revision>=0 AND json_valid(data)
                     THEN json_extract(data,'$.id') IS id ELSE 0 END AS readable
            FROM trips;
        INSERT INTO trip_versions(trip_id,revision,kind,updated_at,readable,data)
            SELECT id,revision,'legacy_snapshot',updated_at,readable,data FROM trip_version_source;

        CREATE TRIGGER trip_versions_no_replace BEFORE INSERT ON trips
            WHEN EXISTS(SELECT 1 FROM trips WHERE id=NEW.id)
            BEGIN SELECT RAISE(IGNORE); END;
        CREATE TRIGGER trip_versions_advances BEFORE UPDATE ON trips
            WHEN NEW.id IS NOT OLD.id OR typeof(NEW.revision)<>'integer' OR NEW.revision IS NOT OLD.revision+1
            BEGIN SELECT RAISE(ABORT,'non-sequential trip revision'); END;
        CREATE TRIGGER trip_versions_insert AFTER INSERT ON trips BEGIN
            INSERT INTO trip_versions(trip_id,revision,kind,updated_at,readable,data)
            SELECT id,revision,CASE WHEN revision=0 THEN 'legacy_snapshot' ELSE 'initial' END,updated_at,readable,data
            FROM trip_version_source WHERE id=NEW.id;
        END;
        CREATE TRIGGER trip_versions_update AFTER UPDATE ON trips BEGIN
            INSERT INTO trip_versions(trip_id,revision,kind,updated_at,readable,data)
            SELECT id,revision,'revision',updated_at,readable,data FROM trip_version_source WHERE id=NEW.id;
        END;
        CREATE TRIGGER trip_versions_delete AFTER DELETE ON trips BEGIN
            DELETE FROM trip_versions WHERE trip_id=OLD.id;
        END;
        CREATE TRIGGER trip_versions_immutable BEFORE UPDATE ON trip_versions
            BEGIN SELECT RAISE(ABORT,'immutable trip revision'); END;
        CREATE TRIGGER trip_versions_no_revision_replace BEFORE INSERT ON trip_versions
            WHEN EXISTS(SELECT 1 FROM trip_versions WHERE trip_id=NEW.trip_id AND revision=NEW.revision)
            BEGIN SELECT RAISE(ABORT,'immutable trip revision'); END;
        CREATE TRIGGER trip_versions_keep BEFORE DELETE ON trip_versions
            WHEN EXISTS(SELECT 1 FROM trips WHERE id=OLD.trip_id)
            BEGIN SELECT RAISE(ABORT,'trip still exists'); END;",
    ).map_err(|_| MIGRATION.into())
}

pub fn list(database: &Connection, trip_id: &str) -> Result<Vec<VersionSummary>, String> {
    let readable = if crate::evidence_archive::exists(database).map_err(|_| HISTORY)? {
        "history.readable OR EXISTS(SELECT 1 FROM trip_evidence_refs ref WHERE ref.trip_id=history.trip_id AND ref.revision=history.revision)"
    } else { "history.readable" };
    let (spec, join) = if has_table(database, "trip_plan_spec_versions").map_err(|_| HISTORY)? {
        ("binding.spec_version", "LEFT JOIN trip_plan_spec_versions binding
            ON binding.trip_id=history.trip_id AND binding.trip_revision=history.revision")
    } else {
        ("NULL", "")
    };
    let mut statement = database.prepare(&format!(
        "SELECT CASE WHEN typeof(history.revision)='integer' THEN history.revision ELSE -1 END,history.kind,
            CASE WHEN typeof(history.updated_at)='text' THEN history.updated_at ELSE history.recorded_at END,
            history.recorded_at,{readable},{spec}
         FROM trip_versions history {join} WHERE history.trip_id=?1 ORDER BY history.revision DESC",
    )).map_err(|_| HISTORY)?;
    let rows = statement.query_map([trip_id], |row| {
        let recorded_at: String = row.get(3)?;
        Ok(VersionSummary {
            revision: row.get(0)?, kind: row.get(1)?, updated_at: row.get(2).unwrap_or_else(|_| recorded_at.clone()),
            recorded_at, readable: row.get(4)?, spec_version: row.get(5)?,
        })
    }).map_err(|_| HISTORY)?;
    rows.map(|row| row.map_err(|_| HISTORY.into())).collect()
}

pub fn load(database: &Connection, trip_id: &str, revision: i64) -> Result<Option<Value>, String> {
    let compact = crate::evidence_archive::exists(database).map_err(|_| HISTORY)? && crate::evidence_archive::has_refs(database, trip_id, revision).map_err(|_| HISTORY)?;
    let data: Option<Option<String>> = database.query_row(
        "SELECT CASE WHEN readable=1 OR ?3 THEN data END FROM trip_versions WHERE trip_id=?1 AND revision=?2",
        params![trip_id, revision, compact], |row| row.get(0),
    ).optional().map_err(|_| HISTORY)?;
    let Some(data) = data else { return Ok(None); };
    let raw = data.ok_or("该历史记录含旧版异常内容，或来自带独立原文归档的版本。")?;
    let trip: Value = serde_json::from_str(&raw).map_err(|_| HISTORY)?;
    if compact { return crate::evidence_archive::restore(database, trip_id, revision, trip).map(Some); }
    Ok(Some(trip))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            // The Windows workspace sandbox can create system-temp files but
            // restricts atomic renames there. Use an isolated build directory.
            let scratch = Path::new(env!("CARGO_MANIFEST_DIR")).join("target");
            fs::create_dir_all(&scratch).unwrap();
            let path = scratch.join(format!("shitu-versions-{}-{now}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn open(&self) -> Connection {
            Connection::open(self.0.join("shitu.sqlite3")).unwrap()
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            for name in [BACKUP_PENDING, BACKUP_NAME, "shitu.sqlite3-wal", "shitu.sqlite3-shm", "shitu.sqlite3"] {
                let _ = fs::remove_file(self.0.join(name));
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn legacy(database: &Connection) {
        database.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA wal_autocheckpoint=0;
             PRAGMA user_version=8;
             CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);",
        ).unwrap();
    }

    fn setup(database: &Connection) -> Result<(), String> {
        database.execute_batch(
            "CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0);",
        ).map_err(|error| error.to_string())?;
        let version: bool = database.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('trips') WHERE name='revision')",
            [], |row| row.get(0),
        ).map_err(|error| error.to_string())?;
        if !version {
            database.execute("ALTER TABLE trips ADD COLUMN revision INTEGER NOT NULL DEFAULT 0", []).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    #[test]
    fn backup_includes_wal_and_migration_preserves_old_rows_without_inventing_revisions() {
        let directory = TestDirectory::new();
        let database = directory.open();
        legacy(&database);
        let trip = json!({"id":"real","updatedAt":"v8","amount":19.25});
        database.execute("INSERT INTO trips VALUES('real',?1,'v8')", [trip.to_string()]).unwrap();
        database.execute(r#"INSERT INTO trips VALUES('blob',x'ff0012',x'01'),('bad','malformed','v7'),('swapped','{"id":"another"}','v7'),(NULL,x'05','v7')"#, []).unwrap();
        setup(&database).unwrap();
        database.execute("UPDATE trips SET revision=8 WHERE id='real'", []).unwrap();
        assert!(fs::metadata(directory.0.join("shitu.sqlite3-wal")).unwrap().len() > 32);
        let path = migrate(&database, &directory.0, setup).unwrap().unwrap();
        assert_eq!(path, directory.0.join(BACKUP_NAME));
        let restored = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert!(!has_table(&restored, "trip_versions").unwrap());
        let old_rows: i64 = restored.query_row("SELECT count(*) FROM trips", [], |row| row.get(0)).unwrap();
        assert_eq!(old_rows, 5);
        let (version, hash): (i64, String) = database.query_row(
            "SELECT previous_user_version,backup_sha256 FROM trip_version_migration", [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!(version, 8);
        assert_eq!(hash, checksum(&path).unwrap());
        assert!(migrate(&database, &directory.0, setup).unwrap().is_none());
        assert_eq!(hash, checksum(&path).unwrap());
        let history = list(&database, "real").unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!((&*history[0].kind, history[0].revision), ("legacy_snapshot", 8));
        assert_eq!(load(&database, "real", 8).unwrap(), Some(trip.clone()));
        assert_eq!(crate::trip_recovery::readable_trips(&database).unwrap(), vec![trip]);
        let catalog = serde_json::to_value(crate::trip_recovery::catalog(&database).unwrap()).unwrap();
        assert_eq!(catalog["hasUpgradeBackup"], true);
        assert_eq!(verify_upgrade_backup(&directory.0.join("shitu.sqlite3"), &hash).unwrap(), path);
        assert!(verify_upgrade_backup(&directory.0.join("shitu.sqlite3"), "different-digest").is_err());
        let entries = catalog["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 5);
        let entry = |id| entries.iter().find(|entry| entry["id"].as_str() == id).unwrap();
        assert_eq!(entry(Some("swapped"))["problem"], "id_mismatch");
        assert!(crate::trip_recovery::load_trip(&database, "swapped").is_err());
        let blob = entry(Some("blob"));
        assert_eq!(blob["problem"], "invalid_storage");
        let raw = crate::trip_recovery::raw_record(&database, blob["locator"].as_str().unwrap()).unwrap();
        assert_eq!(raw["columns"]["data"], json!({"storage":"blob","base64":"/wAS"}));
        assert_eq!(raw["columns"]["updatedAt"], json!({"storage":"blob","base64":"AQ=="}));
        let unassigned = crate::trip_recovery::raw_record(&database, entry(None)["locator"].as_str().unwrap()).unwrap();
        assert_eq!(unassigned["columns"]["id"]["storage"], "null");
        assert_eq!(unassigned["columns"]["data"]["base64"], "BQ==");
        let bad = entry(Some("bad"));
        assert_eq!(bad["problem"], "invalid_json");
        let locator = bad["locator"].as_str().unwrap();
        assert!(crate::trip_recovery::raw_record(&database, &format!("{}0", locator)).is_err());
        assert_eq!(crate::trip_recovery::raw_record(&database, locator).unwrap()["columns"]["data"]["base64"], "bWFsZm9ybWVk");
        for id in ["blob", "bad", "swapped"] {
            assert!(!list(&database, id).unwrap()[0].readable);
            assert!(load(&database, id, 0).is_err());
        }
        let preserved: String = database.query_row("SELECT hex(data) FROM trip_versions WHERE trip_id='blob'", [], |row| row.get(0)).unwrap();
        assert_eq!(preserved, "FF0012");
        let unidentified: String = database.query_row("SELECT hex(data) FROM trip_versions WHERE trip_id IS NULL AND readable=0", [], |row| row.get(0)).unwrap();
        assert_eq!(unidentified, "05");
    }

    #[test]
    fn a_failed_upgrade_rolls_back_and_retry_refreshes_the_single_backup_if_legacy_data_changed() {
        let directory = TestDirectory::new();
        let database = directory.open();
        legacy(&database);
        database.execute(r#"INSERT INTO trips VALUES('trip','{"id":"trip","n":1}','v1')"#, []).unwrap();
        assert!(migrate(&database, &directory.0, |transaction| {
            setup(transaction)?;
            transaction.execute("UPDATE trips SET data='miswritten'", []).unwrap();
            Err("simulated interruption".into())
        }).is_err());
        assert!(!has_table(&database, "trip_versions").unwrap());
        assert_eq!(database.query_row("SELECT json_extract(data,'$.n') FROM trips", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
        let previous_hash = checksum(&directory.0.join(BACKUP_NAME)).unwrap();
        database.execute(r#"UPDATE trips SET data='{ "id":"trip", "n":2 }',updated_at='v2'"#, []).unwrap();
        File::create(directory.0.join(BACKUP_PENDING)).unwrap();
        let backup = migrate(&database, &directory.0, setup).unwrap().unwrap();
        assert!(!directory.0.join(BACKUP_PENDING).exists());
        assert_ne!(previous_hash, checksum(&backup).unwrap());
        let restored = Connection::open_with_flags(backup, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(restored.query_row("SELECT json_extract(data,'$.n') FROM trips", [], |row| row.get::<_, i64>(0)).unwrap(), 2);
        assert!(migrate(&database, &directory.0, setup).unwrap().is_none());
    }

    #[test]
    fn formal_revisions_share_the_current_write_and_only_explicit_trip_deletion_cascades() {
        let directory = TestDirectory::new();
        let database = directory.open();
        assert!(migrate(&database, &directory.0, setup).unwrap().is_none());
        assert!(!directory.0.join(BACKUP_NAME).exists());
        database.execute(r#"INSERT INTO trips VALUES('trip','{"id":"trip","n":1}','v1',1),('other','{"id":"other"}','v1',1)"#, []).unwrap();
        database.execute(r#"UPDATE trips SET data='{ "id":"trip", "n":2 }',updated_at='v2',revision=2 WHERE id='trip'"#, []).unwrap();
        let summary = list(&database, "trip").unwrap();
        assert_eq!(summary.iter().map(|row| (row.revision, row.kind.as_str())).collect::<Vec<_>>(), vec![(2, "revision"), (1, "initial")]);
        assert_eq!(load(&database, "trip", 1).unwrap(), Some(json!({"id":"trip","n":1})));
        assert_eq!(load(&database, "trip", 2).unwrap(), Some(json!({"id":"trip","n":2})));
        assert_eq!(database.execute("INSERT OR REPLACE INTO trips VALUES('trip','would lose current plan','later',1)", []).unwrap(), 0);
        assert!(database.execute("INSERT OR REPLACE INTO trip_versions(trip_id,revision,kind,updated_at,readable,data) VALUES('trip',1,'initial','v1',0,'would lose original')", []).is_err());
        assert!(database.execute("UPDATE trips SET updated_at='v3' WHERE id='trip'", []).is_err());
        assert!(database.execute("UPDATE trip_versions SET data='rewritten' WHERE trip_id='trip'", []).is_err());
        assert!(database.execute("DELETE FROM trip_versions WHERE trip_id='trip'", []).is_err());
        database.execute_batch("CREATE TRIGGER reject_v3 BEFORE INSERT ON trip_versions WHEN NEW.revision=3 BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        assert!(database.execute("UPDATE trips SET updated_at='v3',revision=3 WHERE id='trip'", []).is_err());
        assert_eq!(database.query_row("SELECT revision FROM trips WHERE id='trip'", [], |row| row.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(list(&database, "trip").unwrap().len(), 2);
        database.execute("DELETE FROM trips WHERE id='trip'", []).unwrap();
        assert!(list(&database, "trip").unwrap().is_empty());
        assert_eq!(list(&database, "other").unwrap().len(), 1);
    }

    #[test]
    fn new_versions_share_evidence_bodies_and_restore_full_dated_observations() {
        let database = Connection::open_in_memory().unwrap();
        migrate(&database, Path::new("."), setup).unwrap();
        let large = "证据原文及价格。".repeat(1500);
        let first = json!({"id":"trip","updatedAt":"v1","sources":[
            {"id":"S1","content":large,"queriedAt":"first"}, {"id":"S2","content":large,"queriedAt":"second"},
            {"id":"S3","content":"短文"} ]});
        let second = json!({"id":"trip","updatedAt":"v2","sources":first["sources"],"packedItems":["水杯"]});
        for (version, trip) in [(&first, 1), (&second, 2)] {
            let tx = Transaction::new_unchecked(&database, TransactionBehavior::Immediate).unwrap();
            crate::evidence_archive::stage(&tx, version).unwrap();
            if trip == 1 { tx.execute("INSERT INTO trips(id,data,updated_at,revision) VALUES('trip',?1,'v1',1)", [version.to_string()]).unwrap(); }
            else { tx.execute("UPDATE trips SET data=?1,updated_at='v2',revision=2 WHERE id='trip'", [version.to_string()]).unwrap(); }
            tx.commit().unwrap();
        }
        let (bodies, links, compact_size): (i64,i64,usize) = database.query_row("SELECT (SELECT count(*) FROM trip_evidence_bodies),
            (SELECT count(*) FROM trip_evidence_refs),(SELECT sum(length(data)) FROM trip_versions)", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
        assert_eq!((bodies, links), (1, 4));
        assert!(compact_size < 1000);
        assert_eq!(load(&database, "trip", 1).unwrap(), Some(first));
        assert_eq!(load(&database, "trip", 2).unwrap(), Some(second));
        assert!(list(&database, "trip").unwrap().iter().all(|row| row.readable));
        database.execute("DELETE FROM trip_evidence_refs WHERE trip_id='trip' AND revision=1 AND position=0", []).unwrap();
        assert!(load(&database, "trip", 1).is_err());
        assert!(load(&database, "trip", 2).is_ok());
        database.execute("DELETE FROM trips WHERE id='trip'", []).unwrap();
        assert_eq!(database.query_row("SELECT count(*) FROM trip_evidence_bodies", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    }
}
