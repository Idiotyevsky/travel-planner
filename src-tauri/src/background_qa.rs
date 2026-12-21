use crate::{desktop_planning, job_queue, trip_store, trip_versions, AppState};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicUsize, Ordering}, mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

const MODE: &str = "--qa-native-background";
const PREFIX: &str = "shitu-native-background-";
const MARKER: &str = ".shitu-native-background-qa";
const MARKER_VALUE: &[u8] = b"isolated native background acceptance\n";
const WINDOW_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Default)]
struct TestState {
    response: Mutex<Option<SyntheticResponse>>,
    next_response: Mutex<Option<SyntheticResponse>>,
    reply_delivery: Mutex<Option<Arc<Notify>>>,
    admission_gate: Mutex<Option<Arc<Notify>>>,
    waiting_admission: AtomicUsize,
    requests: AtomicUsize,
    replies: AtomicUsize,
    cancelled_requests: AtomicUsize,
    blocked_operations: AtomicUsize,
}

struct SyntheticResponse {
    operation: String,
    result: Option<Result<Value, String>>,
    released: Arc<Notify>,
}

fn synthetic_response(payload: &Value) -> Result<SyntheticResponse, String> {
    let result = payload.get("response").filter(|result| result.is_object()).ok_or("缺少合成响应")?;
    let operation = payload["operation"].as_str().unwrap_or("chat");
    if !["chat", "amap_route_detail", "amap_poi", "amap_nearby", "amap_geocode", "amap_weather", "read_page"].contains(&operation) { return Err("不支持的合成操作".into()); }
    let result = if payload["responseStatus"] == 429 {
        let retry_after = result["retryAfter"].as_u64().unwrap_or(1000);
        Err(json!({"status":429,"error":"隔离验收服务限流","retryAfter":retry_after}).to_string())
    } else { Ok(result.clone()) };
    Ok(SyntheticResponse { operation: operation.into(), result: Some(result), released: Arc::new(Notify::new()) })
}

struct ResponseWait<'a> {
    cancelled_requests: &'a AtomicUsize,
    delivered: bool,
}

impl Drop for ResponseWait<'_> {
    fn drop(&mut self) {
        if !self.delivered {
            self.cancelled_requests.fetch_add(1, Ordering::SeqCst);
        }
    }
}

// Require a dedicated, explicitly named child of the temporary directory before
// the application resolves its database, profile or credentials.
pub fn config() -> Result<Option<PathBuf>, Box<dyn std::error::Error>> {
    isolated_directory(MODE, PREFIX, MARKER, MARKER_VALUE)
}

pub(crate) fn isolated_directory(mode: &str, prefix: &str, marker_name: &str, marker_value: &[u8]) -> Result<Option<PathBuf>, Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "验收需要独立的临时目录");
    if !args.next().is_some_and(|arg| arg == mode) {
        return if args.any(|arg| arg == mode) { Err(invalid().into()) } else { Ok(None) };
    }
    let requested = PathBuf::from(args.next().ok_or_else(invalid)?);
    if !requested.is_absolute() || args.next().is_some() {
        return Err(invalid().into());
    }
    let directory = requested.canonicalize()?;
    let temp_root = std::env::temp_dir().canonicalize()?;
    if directory.parent() != Some(temp_root.as_path())
        || !directory.file_name().and_then(|value| value.to_str()).is_some_and(|value| {
            value.strip_prefix(prefix).is_some_and(|suffix| {
                !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            })
        })
    {
        return Err(invalid().into());
    }
    let marker = directory.join(marker_name);
    if marker.is_file() {
        if marker.canonicalize()?.parent() != Some(directory.as_path()) || fs::read(&marker)? != marker_value {
            return Err(invalid().into());
        }
    } else {
        if fs::read_dir(&directory)?.next().is_some() {
            return Err(invalid().into());
        }
        OpenOptions::new().write(true).create_new(true).open(marker)?.write_all(marker_value)?;
    }
    use crate::store_startup::{ACTIVE_DATABASE, ACTIVE_IMAGES, LEGACY_DATABASE, LEGACY_IMAGES, PENDING_DATABASE, PENDING_JOURNAL, STARTUP_LOCK};
    for file in [LEGACY_DATABASE, "shitu.sqlite3-wal", "shitu.sqlite3-shm",
        ACTIVE_DATABASE, "shitu-v2.sqlite3-wal", "shitu-v2.sqlite3-shm", PENDING_DATABASE, PENDING_JOURNAL, STARTUP_LOCK,
        LEGACY_IMAGES, ACTIVE_IMAGES, "webview", "ctrip-browser", "shitu.before-trip-versions-v1.sqlite3", "shitu.before-trip-versions-v1.sqlite3.partial"] {
        let path = directory.join(file);
        if let Ok(actual) = path.canonicalize() {
            if actual.parent() != Some(directory.as_path()) {
                return Err(invalid().into());
            }
        }
    }
    Ok(Some(directory))
}

pub fn settings(app: &AppHandle) -> Option<Value> {
    let state = app.try_state::<TestState>()?;
    let has_map = state.response.lock().ok().is_some_and(|response| response.as_ref().is_some_and(|fixture| fixture.operation.starts_with("amap_")));
    Some(json!({
        "model": "deepseek-flash", "searchEnabled": true, "apiPolicy": "balanced",
        "hasKey": true, "hasAmapKey": has_map, "hasAmapJsKey": false, "hasAmapJsSecurity": false
    }))
}

pub async fn request(app: &AppHandle, operation: &str) -> Option<Result<Value, String>> {
    let state = app.try_state::<TestState>()?;
    let payload = {
        let mut response = match state.response.lock() {
            Ok(response) => response,
            Err(_) => return Some(Err("合成响应状态不可用".into())),
        };
        response.as_mut().filter(|fixture| fixture.operation == operation)
            .and_then(|fixture| fixture.result.take().map(|result| (result, fixture.released.clone())))
    };
    let Some((result, released)) = payload else {
        state.blocked_operations.fetch_add(1, Ordering::SeqCst);
        return Some(Err("隔离验收仅允许一次预置合成响应".into()));
    };
    state.requests.fetch_add(1, Ordering::SeqCst);
    let mut pending = ResponseWait { cancelled_requests: &state.cancelled_requests, delivered: false };
    released.notified().await;
    pending.delivered = true;
    if let Some(next) = state.next_response.lock().ok().and_then(|mut slot| slot.take()) {
        if let Ok(mut slot) = state.response.lock() { *slot = Some(next); }
    }
    state.replies.fetch_add(1, Ordering::SeqCst);
    Some(result)
}

pub async fn wait_before_reply_delivery(app: &AppHandle) {
    let gate = app.try_state::<TestState>().and_then(|state| state.reply_delivery.lock().ok()?.clone());
    if let Some(gate) = gate { gate.notified().await; }
}

pub async fn wait_before_admission(app: &AppHandle) {
    let Some(state) = app.try_state::<TestState>() else { return; };
    let gate = state.admission_gate.lock().ok().and_then(|gate| gate.clone());
    if let Some(gate) = gate {
        state.waiting_admission.fetch_add(1, Ordering::SeqCst);
        gate.notified().await;
    }
}

fn change_main_window(app: &AppHandle, create: bool) -> Result<Value, String> {
    let (send, receive) = mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = if create {
            desktop_planning::open_main(&handle)
        } else if let Some(window) = handle.get_webview_window("main") {
            window.destroy()
        } else {
            Ok(())
        };
        let _ = send.send(result);
    }).map_err(|error| error.to_string())?;
    receive.recv_timeout(WINDOW_TIMEOUT).map_err(|_| "主窗口操作超时")?.map_err(|error| error.to_string())?;
    let start = Instant::now();
    while app.get_webview_window("main").is_some() != create {
        if start.elapsed() >= WINDOW_TIMEOUT {
            return Err("主窗口状态未改变".into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    Ok(Value::Null)
}

fn read_runs(app: &AppHandle) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    let mut statement = database.prepare("SELECT data FROM planning_runs ORDER BY updated_at DESC").map_err(|_| "任务检查点读取失败")?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|_| "任务检查点读取失败")?;
    let runs = rows.map(|row| {
        serde_json::from_str::<Value>(&row.map_err(|_| "任务检查点读取失败")?).map_err(|_| "任务检查点格式无效")
    }).collect::<Result<Vec<_>, _>>()?;
    Ok(json!(runs))
}

fn command(app: &AppHandle, command: &str, payload: &Value, directory: &Path) -> Result<Value, String> {
    let state = app.state::<TestState>();
    match command {
        "qa_status" => Ok(json!({
            "isolated": directory.join(MARKER).is_file(),
            "mainWindow": app.get_webview_window("main").is_some(),
            "workerWindow": app.get_webview_window(desktop_planning::WORKER).is_some(),
            "recordedExternalCalls": 0,
            "syntheticRequests": state.requests.load(Ordering::SeqCst),
            "syntheticReplies": state.replies.load(Ordering::SeqCst),
            "cancelledSyntheticRequests": state.cancelled_requests.load(Ordering::SeqCst),
            "blockedOperations": state.blocked_operations.load(Ordering::SeqCst),
            "waitingAdmission": state.waiting_admission.load(Ordering::SeqCst),
        })),
        "qa_seed_trip" => {
            let state = app.state::<AppState>();
            let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            trip_store::save(&mut database, &payload["trip"], None, payload["commandId"].as_str(), None)
        }
        "qa_manage_trip" => {
            let id = payload["id"].as_str().ok_or("缺少旅行项目ID")?;
            let state = app.state::<AppState>();
            let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::trip_projects::create(&mut database, id, &payload["draft"]).map(|project| json!(project)).map_err(|error| error.error)
        }
        "qa_confirm_draft" => {
            let id = payload["id"].as_str().ok_or("缺少旅行项目ID")?;
            let revision = payload["revision"].as_i64().ok_or("缺少旅行项目版本")?;
            let state = app.state::<AppState>();
            let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            let saved = crate::trip_projects::save_draft(&mut database, id, revision, &payload["draft"]).map_err(|error| error.error)?;
            let saved_revision = json!(saved)["revision"].as_i64().ok_or("存档没有项目版本")?;
            crate::trip_projects::confirm(&mut database, id, saved_revision).map(|project| json!(project)).map_err(|error| error.error)
        }
        "qa_start" => {
            let fixture = synthetic_response(payload)?;
            {
                let mut response = state.response.lock().map_err(|_| "合成响应状态不可用")?;
                if response.is_some() {
                    return Err("此进程已经设置合成模型响应".into());
                }
                *response = Some(fixture);
            }
            let enqueued = desktop_planning::enqueue(app, &payload["run"], payload["expectedRevision"].as_i64(), payload["baseUpdatedAt"].as_str());
            if enqueued.is_err() {
                *state.response.lock().map_err(|_| "合成响应状态不可用")? = None;
            }
            enqueued.map(|()| Value::Null)
        }
        "qa_queue_response" => {
            let mut next = state.next_response.lock().map_err(|_| "合成响应状态不可用")?;
            if next.is_some() { return Err("已有下一条合成响应".into()); }
            *next = Some(synthetic_response(payload)?);
            Ok(Value::Null)
        }
        "qa_resume" => desktop_planning::enqueue(app, &payload["run"], payload["expectedRevision"].as_i64(), payload["baseUpdatedAt"].as_str()).map(|()| Value::Null),
        "qa_fail_trip_writes" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            database.execute_batch("CREATE TEMP TRIGGER qa_reject_trip_update BEFORE UPDATE ON main.trips BEGIN SELECT RAISE(ABORT, 'isolated write failure'); END;")
                .map(|()| Value::Null).map_err(|error| error.to_string())
        }
        "qa_freeze_after_provider_reply" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            database.execute_batch(
                "CREATE TEMP TRIGGER qa_preserve_provider_reply BEFORE UPDATE ON main.planning_runs
                 WHEN json_type(OLD.data, '$.providerResponses') = 'object'
                 BEGIN SELECT RAISE(ABORT, 'isolated interruption after provider reply'); END;"
            ).map(|()| Value::Null).map_err(|error| error.to_string())
        }
        "qa_hold_reply_delivery" => {
            *state.reply_delivery.lock().map_err(|_| "合成回复状态不可用")? = Some(Arc::new(Notify::new()));
            Ok(Value::Null)
        }
        "qa_hold_admission" => {
            *state.admission_gate.lock().map_err(|_| "合成派发状态不可用")? = Some(Arc::new(Notify::new()));
            Ok(Value::Null)
        }
        "qa_provider_replies" => {
            let id = payload["id"].as_str().ok_or("缺少任务ID")?;
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::provider_dispatch::recoverable_replies(&database, id).map(Value::Array)
        }
        "qa_release_response" => {
            let response = state.response.lock().map_err(|_| "合成响应状态不可用")?;
            let fixture = response.as_ref().filter(|fixture| fixture.result.is_none()).ok_or("合成模型请求尚未派发")?;
            fixture.released.notify_one();
            Ok(Value::Null)
        }
        "qa_stop" => {
            let id = payload["id"].as_str().ok_or("缺少任务ID")?;
            {
                let state = app.state::<AppState>();
                let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
                job_queue::stop(&database, id, desktop_planning::now())?;
            }
            desktop_planning::changed(app);
            Ok(Value::Null)
        }
        "qa_destroy_main" => change_main_window(app, false),
        "qa_show_main" => change_main_window(app, true),
        "qa_runs" => read_runs(app),
        "qa_run_summaries" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::runtime_store::load_summaries(&database).map(|runs| json!(runs))
        }
        "qa_read_checkpoint" => {
            let id = payload["id"].as_str().ok_or("缺少任务ID")?;
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::runtime_store::load_one(&database, id).map(|run| json!(run))
        }
        "qa_dispatches" => {
            let id = payload["id"].as_str().ok_or("缺少任务ID")?;
            let include_time = payload["includeTime"].as_bool().unwrap_or(false);
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            let mut query = database.prepare("SELECT call_id,generation,operation,stage,digest,receipt,admitted_at FROM planning_dispatches WHERE run_id=?1 ORDER BY admitted_at,call_id")
                .map_err(|error| error.to_string())?;
            let rows = query.query_map([id], |row| {
                let mut record = json!({"id":row.get::<_,String>(0)?,"generation":row.get::<_,i64>(1)?,
                    "operation":row.get::<_,String>(2)?,"stage":row.get::<_,String>(3)?,"digest":row.get::<_,String>(4)?,"receipt":row.get::<_,Option<String>>(5)?});
                if include_time {
                    record["admittedAt"] = json!(row.get::<_,i64>(6)?);
                }
                Ok(record)
            }).map_err(|error| error.to_string())?;
            rows.collect::<Result<Vec<_>,_>>().map(Value::Array).map_err(|error| error.to_string())
        }
        "qa_save_checkpoint" => desktop_planning::save_checkpoint(&app.state::<AppState>(), &payload["run"], payload["expectedRevision"].as_i64(), None).map(|()| Value::Null),
        "qa_planning_receipt" => crate::has_planning_commit_receipt(app.state::<AppState>(), payload["runId"].as_str().ok_or("缺少任务ID")?.into(), payload["commandId"].as_str().ok_or("缺少保存命令")?.into()).map(Value::Bool),
        "qa_plan_commit" => {
            let guard = serde_json::from_value(payload["planning"].clone()).map_err(|_| "缺少保存检查点")?;
            let state = app.state::<AppState>();
            let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            trip_store::save(&mut database, &payload["trip"], payload["expectedUpdatedAt"].as_str(), payload["commandId"].as_str(), Some(&guard))
        }
        "qa_project" => {
            let id = payload["id"].as_str().ok_or("缺少旅行项目ID")?;
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::trip_projects::load(&database, id).map(|project| json!(project)).map_err(|error| error.error)
        }
        "qa_trips" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::trip_recovery::readable_trips(&database).map(|trips| json!(trips))
        }
        "qa_trip_catalog" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::trip_recovery::catalog(&database).map(|catalog| json!(catalog))
        }
        "qa_raw_trip_record" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::trip_recovery::raw_record(&database, payload["locator"].as_str().ok_or("缺少原始记录编号")?)
        }
        "qa_trip_version" => crate::load_trip_version(app.state::<AppState>(), payload["id"].as_str().ok_or("缺少行程ID")?.into(), payload["revision"].as_i64().ok_or("缺少版本")?).map(|value| json!(value)),
        "qa_cached_image" => crate::load_cached_reference_image(app.state::<AppState>(), payload.clone()),
        "qa_seed_image" => {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let (_, _, key) = crate::media::reference_identity(payload)?;
            let bytes = STANDARD.decode(payload["base64"].as_str().filter(|text| text.len() < 7_000_000).ok_or("缺少合成图片")?).map_err(|_| "无法解码合成图片")?;
            let mime = crate::image_archive::raster_mime(&bytes).ok_or("合成图片格式无效")?;
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::image_archive::save(&database, &state.image_directory, &key, &bytes, mime)
        }
        "qa_events" => {
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::planning_events::read(&database, payload["afterSeq"].as_i64(), payload["limit"].as_i64()).map(|page| json!(page))
        }
        "qa_object_change" => {
            let change = serde_json::from_value(payload["change"].clone()).map_err(|_| "隔离验收项目变更格式无效")?;
            let state = app.state::<AppState>();
            let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::trip_changes::apply(&mut database, &change).map(|receipt| json!(receipt)).map_err(|error| error.code.into())
        }
        "qa_scoped_change" => {
            let change = serde_json::from_value(payload["change"].clone()).map_err(|_| "隔离验收局部变更格式无效")?;
            let state = app.state::<AppState>();
            let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            crate::scoped_trip_store::apply(&mut database, &change).map(|receipt| json!(receipt)).map_err(|error| error.code.into())
        }
        "qa_versions" => {
            let id = payload["id"].as_str().ok_or("缺少行程ID")?;
            let state = app.state::<AppState>();
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            trip_versions::list(&database, id).map(|versions| json!(versions))
        }
        "qa_jobs" => desktop_planning::jobs(&app.state::<AppState>()).map(|jobs| json!(jobs)),
        _ => Err("不支持的隔离验收指令".into()),
    }
}

pub fn install(app: &AppHandle, directory: &Path) -> tauri::Result<()> {
    app.manage(TestState::default());
    let handle = app.clone();
    let directory = directory.to_owned();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            let Ok(input) = serde_json::from_str::<Value>(&line) else { continue; };
            let result = command(&handle, input["command"].as_str().unwrap_or_default(), &input["payload"], &directory);
            let reply = match result {
                Ok(data) => json!({ "id": input["id"], "data": data }),
                Err(error) => json!({ "id": input["id"], "error": error }),
            };
            let mut output = io::stdout().lock();
            let _ = writeln!(output, "{reply}").and_then(|_| output.flush());
        }
        handle.exit(0);
    });
    Ok(())
}
