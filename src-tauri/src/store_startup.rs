use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use std::{
    fs::{self, OpenOptions},
    io::ErrorKind,
    path::Path,
    time::Duration,
};

pub const LEGACY_DATABASE: &str = "shitu.sqlite3";
pub const ACTIVE_DATABASE: &str = "shitu-v2.sqlite3";
pub const LEGACY_IMAGES: &str = "reference-images";
pub const ACTIVE_IMAGES: &str = "reference-images-v2";
pub const STARTUP_LOCK: &str = "shitu-v2-store.lock";
pub const PENDING_DATABASE: &str = "shitu-v2.sqlite3.partial";
pub const PENDING_JOURNAL: &str = "shitu-v2.sqlite3.partial-journal";

const OPEN: &str = "无法打开本机行程数据库。";
const UPGRADE: &str = "无法切换到新版行程存档，旧版数据库已保留。";

fn connection(path: &Path, flags: OpenFlags) -> Result<Connection, String> {
    let database = Connection::open_with_flags(path, flags).map_err(|_| OPEN)?;
    database.busy_timeout(Duration::from_secs(5)).map_err(|_| OPEN)?;
    Ok(database)
}

fn initialize(database: &Connection, directory: &Path) -> Result<(), String> {
    crate::trip_versions::migrate(database, directory, |database| {
        database.execute_batch(
            "CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY,value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS api_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);",
        ).map_err(|_| OPEN)?;
        crate::trip_store::initialize(database)?;
        crate::trip_projects::initialize(database)
    })?;
    crate::runtime_store::initialize(database)?;
    crate::provider_dispatch::initialize(database)?;
    crate::planning_events::initialize(database)?;
    crate::image_archive::initialize(database)
}

fn clear_pending(directory: &Path) -> Result<(), String> {
    for name in [PENDING_JOURNAL, PENDING_DATABASE] {
        match fs::remove_file(directory.join(name)) {
            Ok(()) => (),
            Err(error) if error.kind() == ErrorKind::NotFound => (),
            Err(_) => return Err(UPGRADE.into()),
        }
    }
    Ok(())
}

fn stage(directory: &Path, active: &Path) -> Result<(), String> {
    clear_pending(directory)?;
    let pending = directory.join(PENDING_DATABASE);
    let legacy = directory.join(LEGACY_DATABASE);
    let imported = legacy.try_exists().map_err(|_| UPGRADE)?;
    if imported {
        let source = connection(&legacy, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        // SQLite copies the committed state, including transactions in the legacy WAL.
        source.execute("VACUUM INTO ?1", [pending.to_str().ok_or(UPGRADE)?]).map_err(|_| UPGRADE)?;
    } else {
        OpenOptions::new().write(true).create_new(true).open(&pending).map_err(|_| UPGRADE)?;
    }
    let database = connection(&pending, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    database.execute_batch("PRAGMA journal_mode=DELETE;").map_err(|_| UPGRADE)?;
    initialize(&database, directory)?;
    if imported {
        // The old app may still finish a request in its own copy after we read it.
        // Only a new execution in this copy can prove an absent admission.
        let transaction = Transaction::new_unchecked(&database, TransactionBehavior::Immediate).map_err(|_| UPGRADE)?;
        crate::provider_dispatch::record_imported_generations(&transaction)?;
        crate::job_queue::pause_imported_jobs(&transaction, crate::desktop_planning::now())?;
        transaction.commit().map_err(|_| UPGRADE)?;
    }
    let integrity: String = database.query_row("PRAGMA quick_check(1)", [], |row| row.get(0)).map_err(|_| UPGRADE)?;
    if integrity != "ok" {
        return Err(UPGRADE.into());
    }
    crate::image_archive::copy_legacy(
        &database, &directory.join(LEGACY_IMAGES), &directory.join(ACTIVE_IMAGES),
    )?;
    database.close().map_err(|_| UPGRADE)?;
    OpenOptions::new().write(true).open(&pending).and_then(|file| file.sync_all()).map_err(|_| UPGRADE)?;
    fs::rename(&pending, active).map_err(|_| UPGRADE.into())
}

pub fn open(directory: &Path) -> Result<Connection, String> {
    fs::create_dir_all(directory).map_err(|_| OPEN)?;
    // Serialize the switch and the first WAL configuration across app instances.
    let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(directory.join(STARTUP_LOCK)).map_err(|_| UPGRADE)?;
    lock.lock().map_err(|_| UPGRADE)?;
    let active = directory.join(ACTIVE_DATABASE);
    let existing = active.try_exists().map_err(|_| OPEN)?;
    if !existing {
        stage(directory, &active)?;
    }
    let database = connection(&active, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let published: bool = database.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='trip_version_migration')",
        [], |row| row.get(0),
    ).map_err(|_| OPEN)?;
    if !published {
        return Err("新版数据库的存档标识缺失，原文件已保留。".into());
    }
    let journal: String = database.pragma_query_value(None, "journal_mode", |row| row.get(0)).map_err(|_| OPEN)?;
    if !journal.eq_ignore_ascii_case("wal") {
        database.execute_batch("PRAGMA journal_mode=WAL;").map_err(|_| "无法启用新版存档的写入日志。")?;
    }
    if existing {
        initialize(&database, directory)?;
    }
    Ok(database)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::OptionalExtension;
    use std::{path::PathBuf, sync::{Arc, Barrier, atomic::{AtomicUsize, Ordering}}};

    const LEGACY_TRIPS: &str =
        "CREATE TABLE trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);";
    const LEGACY_TRIP: &str = r#"{"id":"old","updatedAt":"v1","bookedIds":["ticket"]}"#;
    static NEXT_TEST: AtomicUsize = AtomicUsize::new(0);

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").canonicalize().unwrap();
            let path = target.join(format!("shitu-cutover-{}-{}", std::process::id(), NEXT_TEST.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &Path { &self.0 }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            if self.0.canonicalize().is_ok_and(|path| path == self.0) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
    }

    fn stored_trip(database: &Connection) -> Option<String> {
        database.query_row("SELECT data FROM trips WHERE id='old'", [], |row| row.get(0)).optional().unwrap()
    }

    #[test]
    fn concurrent_cutover_copies_committed_wal_and_legacy_writes_cannot_change_the_new_store() {
        let temporary = TestDirectory::new();
        let directory = temporary.path();
        let legacy = Connection::open(directory.join(LEGACY_DATABASE)).unwrap();
        legacy.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;").unwrap();
        legacy.execute_batch(LEGACY_TRIPS).unwrap();
        legacy.execute("INSERT INTO trips VALUES('old',?1,'v1')", [LEGACY_TRIP]).unwrap();
        assert!(fs::metadata(directory.join("shitu.sqlite3-wal")).unwrap().len() > 32);
        crate::image_archive::initialize(&legacy).unwrap();
        let picture = b"GIF89a-test";
        crate::image_archive::save(&legacy, &directory.join(LEGACY_IMAGES), "image", picture, "image/gif").unwrap();

        let barrier = Arc::new(Barrier::new(2));
        std::thread::scope(|threads| {
            let handles: Vec<_> = (0..2).map(|_| {
                let barrier = barrier.clone();
                threads.spawn(move || {
                    barrier.wait();
                    let active = open(directory).unwrap();
                    assert_eq!(stored_trip(&active).as_deref(), Some(LEGACY_TRIP));
                })
            }).collect();
            for handle in handles { handle.join().unwrap(); }
        });

        let active = open(directory).unwrap();
        let snapshot = directory.join("shitu.before-trip-versions-v1.sqlite3");
        let backup = connection(&snapshot, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(stored_trip(&backup).as_deref(), Some(LEGACY_TRIP));
        assert_eq!(crate::image_archive::load(&active, &directory.join(ACTIVE_IMAGES), "image").unwrap(),
            crate::image_archive::load(&legacy, &directory.join(LEGACY_IMAGES), "image").unwrap());
        active.execute("UPDATE trips SET data=?1,updated_at='v2',revision=revision+1 WHERE id='old'",
            [r#"{"id":"old","updatedAt":"v2","packedItems":["水杯"]}"#]).unwrap();
        assert_eq!(stored_trip(&legacy).as_deref(), Some(LEGACY_TRIP));
        legacy.execute("DELETE FROM trips WHERE id='old'", []).unwrap();
        assert_eq!(stored_trip(&legacy), None);
        assert_eq!(stored_trip(&backup).as_deref(), Some(LEGACY_TRIP));
        drop(active);
        let reopened = open(directory).unwrap();
        assert!(stored_trip(&reopened).unwrap().contains("水杯"));
        assert_eq!(crate::trip_versions::list(&reopened, "old").unwrap().len(), 2);
        assert!(!directory.join(PENDING_DATABASE).exists());
    }

    #[test]
    fn failed_cutover_retains_the_legacy_database_and_retries_from_its_latest_commit() {
        let temporary = TestDirectory::new();
        let directory = temporary.path();
        let legacy = Connection::open(directory.join(LEGACY_DATABASE)).unwrap();
        legacy.execute_batch("CREATE TABLE trips(id TEXT); INSERT INTO trips VALUES('old');").unwrap();
        assert!(open(directory).is_err());
        assert!(!directory.join(ACTIVE_DATABASE).exists());
        assert_eq!(legacy.query_row("SELECT id FROM trips", [], |row| row.get::<_, String>(0)).unwrap(), "old");
        legacy.execute_batch("ALTER TABLE trips RENAME TO incomplete;").unwrap();
        legacy.execute_batch(LEGACY_TRIPS).unwrap();
        legacy.execute("INSERT INTO trips VALUES('old',?1,'v1')", [LEGACY_TRIP]).unwrap();
        let active = open(directory).unwrap();
        assert_eq!(stored_trip(&active).as_deref(), Some(LEGACY_TRIP));
        let backup = connection(&directory.join("shitu.before-trip-versions-v1.sqlite3"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(stored_trip(&backup).as_deref(), Some(LEGACY_TRIP));
    }

    #[test]
    fn a_damaged_active_file_is_preserved_without_falling_back_or_initializing_it() {
        let temporary = TestDirectory::new();
        let directory = temporary.path();
        let active = directory.join(ACTIVE_DATABASE);
        fs::write(&active, []).unwrap();
        let legacy = Connection::open(directory.join(LEGACY_DATABASE)).unwrap();
        legacy.execute_batch(LEGACY_TRIPS).unwrap();
        legacy.execute("INSERT INTO trips VALUES('old',?1,'v1')", [LEGACY_TRIP]).unwrap();
        assert!(open(directory).is_err());
        assert_eq!(fs::read(&active).unwrap(), b"");
        assert_eq!(stored_trip(&legacy).as_deref(), Some(LEGACY_TRIP));
    }

    #[test]
    fn inherited_tasks_are_paused_and_only_a_new_execution_can_prove_a_send_was_never_admitted() {
        use crate::{desktop_planning::Lease, job_queue, provider_dispatch};
        use serde_json::json;

        let temporary = TestDirectory::new();
        let directory = temporary.path();
        let legacy = Connection::open(directory.join(LEGACY_DATABASE)).unwrap();
        initialize(&legacy, directory).unwrap();
        let intent = |id, generation| json!({"id":id,"operation":"chat","stage":"planning",
            "requestDigest":"a".repeat(64),"status":"running","dispatched":true,
            "hostAdmission":{"kind":"desktop","generation":generation}});
        let mut run = json!({"version":1,"id":"run","tripId":"future","revision":1,"status":"running",
            "updatedAt":"2026-12-03T00:00:00Z","apiRun":{"id":"usage","tripId":"future",
            "updatedAt":"2026-12-03T00:00:00Z","policy":"economy","calls":[intent("old-intent", 1)]}});
        let now = crate::desktop_planning::now();
        job_queue::enqueue(&legacy, &run, None, None, now).unwrap();
        assert_eq!(job_queue::claim(&legacy, now + 1).unwrap().unwrap().generation, 1);

        let active = open(directory).unwrap();
        assert_eq!(job_queue::list(&legacy).unwrap()[0].status, "running");
        assert_eq!(job_queue::list(&active).unwrap()[0].status, "stopped");
        assert!(job_queue::claim(&active, now + 2).unwrap().is_none());
        run["revision"] = json!(2);
        job_queue::enqueue(&active, &run, Some(1), None, now + 3).unwrap();
        let new_lease = Lease { run_id: "run".into(), generation: job_queue::claim(&active, now + 4).unwrap().unwrap().generation };
        assert_eq!(new_lease.generation, 2);
        assert!(provider_dispatch::recover(&active, &new_lease, now + 5).unwrap().is_empty());

        job_queue::stop(&active, "run", now + 6).unwrap();
        run["revision"] = json!(3);
        run["apiRun"]["calls"].as_array_mut().unwrap().push(intent("new-intent", 2));
        job_queue::enqueue(&active, &run, Some(2), None, now + 7).unwrap();
        let next = Lease { run_id: "run".into(), generation: job_queue::claim(&active, now + 8).unwrap().unwrap().generation };
        let replies = provider_dispatch::recover(&active, &next, now + 9).unwrap();
        assert_eq!(replies.len(), 1);
        assert_eq!(replies[0]["kind"], "not_admitted");
        assert_eq!(replies[0]["id"], "new-intent");
    }
}
