use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::{ErrorKind, Read, Write}, path::{Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}, time::Duration};

pub const MAX_BYTES: usize = 5_000_000;
const SAVE: &str = "图片本机存档不可用。";
const READ: &str = "已保存的图片未通过完整性检查。";
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

pub fn initialize(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS reference_images(
        identity TEXT PRIMARY KEY, digest TEXT NOT NULL, mime TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS reference_images_digest ON reference_images(digest);")
        .map_err(|_| SAVE.into())
}

fn hash(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

pub fn identity(url: &str, source: &str, observed_at: Option<&str>) -> String {
    hash(json!([url, source, observed_at]).to_string().as_bytes())
}

fn is_hash(text: &str) -> bool { text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) }

pub fn raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) { Some("image/jpeg") }
    else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { Some("image/png") }
    else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") { Some("image/gif") }
    else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") { Some("image/webp") }
    else if bytes.get(4..8) == Some(b"ftyp") && bytes.get(8..).unwrap_or_default().chunks_exact(4).take(8).any(|brand| brand == b"avif" || brand == b"avis") { Some("image/avif") }
    else { None }
}

pub fn image_reply(bytes: &[u8], mime: &str, local: bool) -> Value {
    json!({"dataUrl":format!("data:{mime};base64,{}", STANDARD.encode(bytes)), "savedLocally":local})
}

fn blob(directory: &Path, digest: &str) -> PathBuf { directory.join(format!("{digest}.raster")) }

fn read_verified(file: &Path, digest: &str, mime: &str) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(file).map_err(|_| READ)?;
    if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 { return Err(READ.into()); }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(file).map_err(|_| READ)?.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| READ)?;
    if bytes.len() > MAX_BYTES || hash(&bytes) != digest || raster_mime(&bytes) != Some(mime) { return Err(READ.into()); }
    Ok(bytes)
}

pub fn load(db: &Connection, directory: &Path, identity: &str) -> Result<Option<Value>, String> {
    let record: Option<(String, String)> = db.query_row("SELECT digest,mime FROM reference_images WHERE identity=?1", [identity], |row| {
        Ok((row.get(0)?, row.get(1)?))
    }).optional().map_err(|_| READ)?;
    let Some((digest, mime)) = record else { return Ok(None); };
    if !is_hash(&digest) { return Err(READ.into()); }
    let bytes = read_verified(&blob(directory, &digest), &digest, &mime)?;
    Ok(Some(image_reply(&bytes, &mime, true)))
}

fn write_blob(directory: &Path, digest: &str, bytes: &[u8], mime: &str) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|_| SAVE)?;
    let file = blob(directory, digest);
    match fs::symlink_metadata(&file) {
        Ok(_) => { read_verified(&file, digest, mime)?; }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let temporary = directory.join(format!("{}-{}-{}.pending", digest, std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
            let mut handle = fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|_| SAVE)?;
            let written = (|| -> std::io::Result<()> {
                let flushed = handle.write_all(bytes).and_then(|()| handle.sync_all());
                drop(handle);
                flushed?;
                fs::rename(&temporary, &file)
            })();
            if written.is_err() { let _ = fs::remove_file(&temporary); return Err(SAVE.into()); }
            read_verified(&file, digest, mime)?;
        }
        Err(_) => return Err(SAVE.into()),
    }
    Ok(())
}

pub fn copy_legacy(db: &Connection, previous: &Path, current: &Path) -> Result<(), String> {
    let mut query = db.prepare("SELECT DISTINCT digest,mime FROM reference_images").map_err(|_| SAVE)?;
    let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|_| SAVE)?;
    for row in rows {
        let (digest, mime) = row.map_err(|_| SAVE)?;
        if !is_hash(&digest) { continue; }
        // Missing or damaged legacy cache entries keep their earlier unreadable status.
        if let Ok(bytes) = read_verified(&blob(previous, &digest), &digest, &mime) {
            write_blob(current, &digest, &bytes, &mime)?;
        }
    }
    Ok(())
}

pub fn save(db: &Connection, directory: &Path, identity: &str, bytes: &[u8], mime: &str) -> Result<Value, String> {
    if bytes.len() > MAX_BYTES || raster_mime(bytes) != Some(mime) { return Err("图片格式或大小无法保存。".into()); }
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(|_| SAVE)?;
    // Concurrent views of the same dated observation keep the first durable bytes.
    if let Some(present) = load(&tx, directory, identity)? { return Ok(present); }
    let digest = hash(bytes);
    write_blob(directory, &digest, bytes, mime)?;
    tx.execute("INSERT INTO reference_images(identity,digest,mime) VALUES(?1,?2,?3)", params![identity,digest,mime]).map_err(|_| SAVE)?;
    tx.commit().map_err(|_| SAVE)?;
    Ok(image_reply(bytes, mime, true))
}

pub fn sweep(db: &Connection, directory: &Path) -> Result<(), String> {
    let Ok(entries) = fs::read_dir(directory) else { return Ok(()); };
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(|_| SAVE)?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue; };
        if !entry.metadata().ok().and_then(|meta| meta.modified().ok()).and_then(|time| time.elapsed().ok()).is_some_and(|age| age >= Duration::from_secs(86400)) { continue; }
        let remove = if let Some(digest) = name.strip_suffix(".raster").filter(|value| is_hash(value)) {
            !tx.query_row("SELECT EXISTS(SELECT 1 FROM reference_images WHERE digest=?1)", [digest], |row| row.get::<_, bool>(0)).map_err(|_| SAVE)?
        } else {
            name.strip_suffix(".pending").and_then(|path| path.split_once('-')).is_some_and(|(digest, suffix)|
                is_hash(digest) && suffix.split_once('-').is_some_and(|(pid, sequence)| pid.parse::<u32>().is_ok() && sequence.parse::<u64>().is_ok()))
        };
        if remove { let _ = fs::remove_file(entry.path()); }
    }
    tx.commit().map_err(|_| SAVE.into())
}
