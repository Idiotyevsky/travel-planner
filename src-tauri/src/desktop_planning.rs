use crate::{job_queue, runtime_store, AppState};
use rusqlite::{Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

pub const WORKER: &str = "planning-worker";
const TRAY: &str = "shitu-activity";
pub struct WindowProfile(pub Option<PathBuf>);
pub struct InstanceLock(#[allow(dead_code)] pub Option<File>);

pub fn acquire_instance_lock(directory: &Path) -> Result<File, String> {
    fs::create_dir_all(directory).map_err(|_| "无法初始化应用数据目录")?;
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(directory.join("shitu-instance.lock")).map_err(|_| "无法检查运行中的拾途实例")?;
    file.try_lock().map_err(|_| "拾途已在运行中（可能在系统托盘后台执行任务），请从系统托盘打开已有窗口，避免重复启动。".to_string())?;
    Ok(file)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lease {
    pub run_id: String,
    pub generation: i64,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

pub fn check_caller(window: &WebviewWindow, lease: Option<&Lease>) -> Result<(), String> {
    if (window.label() == WORKER) != lease.is_some() {
        return Err("任务操作缺少有效的后台执行授权。".into());
    }
    Ok(())
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("请从拾途主窗口操作。".into()) }
}

pub fn enqueue(app: &AppHandle, run: &Value, expected_revision: Option<i64>, base: Option<&str>) -> Result<(), String> {
    let state = app.state::<AppState>();
    {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::enqueue(&database, run, expected_revision, base, now())?;
    }
    changed(app);
    Ok(())
}

pub fn save_checkpoint(state: &AppState, run: &Value, expected_revision: Option<i64>, lease: Option<&Lease>) -> Result<(), String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    if lease.is_some_and(|value| Some(value.run_id.as_str()) != run["id"].as_str()) { return Err("任务编号与执行授权不一致。".into()); }
    let tx = Transaction::new_unchecked(&database, TransactionBehavior::Immediate).map_err(|_| "任务检查点保存失败")?;
    job_queue::assert_checkpoint_write(&tx, run, lease.map(|value| value.generation), now())?;
    runtime_store::save_in_transaction(&tx, run, expected_revision)?;
    tx.commit().map_err(|_| "任务检查点保存失败".into())
}

#[tauri::command]
pub fn enqueue_planning_job(app: AppHandle, window: WebviewWindow, run: Value, expected_revision: Option<i64>, base_updated_at: Option<String>) -> Result<(), String> {
    main_only(&window)?;
    let _ = ensure_worker(&app);
    enqueue(&app, &run, expected_revision, base_updated_at.as_deref())
}

#[tauri::command]
pub fn claim_planning_job(app: AppHandle, window: WebviewWindow, state: State<AppState>) -> Result<Option<job_queue::Claimed>, String> {
    if window.label() != WORKER { return Err("只有后台执行器可以认领任务。".into()); }
    let claim = {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::claim(&database, now())?
    };
    if claim.is_some() { changed(&app); }
    Ok(claim)
}

#[tauri::command]
pub fn renew_planning_job(window: WebviewWindow, state: State<AppState>, lease: Lease) -> Result<(), String> {
    check_caller(&window, Some(&lease))?;
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    job_queue::renew(&database, &lease.run_id, lease.generation, now())
}

#[tauri::command]
pub fn finish_planning_job(app: AppHandle, window: WebviewWindow, state: State<AppState>, lease: Lease, status: String, error: Option<String>) -> Result<(), String> {
    check_caller(&window, Some(&lease))?;
    {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::finish(&database, &lease.run_id, &status, lease.generation, now(), error.as_deref())?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
pub fn stop_planning_job(app: AppHandle, window: WebviewWindow, state: State<AppState>, id: String) -> Result<(), String> {
    main_only(&window)?;
    {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::stop(&database, &id, now())?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
pub fn delete_planning_job(app: AppHandle, window: WebviewWindow, state: State<AppState>, id: String) -> Result<(), String> {
    main_only(&window)?;
    {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::remove(&database, &id)?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
pub fn publish_planning_progress(app: AppHandle, window: WebviewWindow, state: State<AppState>, lease: Lease, progress: Value) -> Result<(), String> {
    check_caller(&window, Some(&lease))?;
    {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::assert_write(&database, &lease.run_id, Some(lease.generation), now())?;
    }
    app.emit_to("main", "planning-job-progress", json!({"id":lease.run_id,"progress":progress})).map_err(|_| "无法刷新规划进度".into())
}

pub fn jobs(state: &AppState) -> Result<Vec<job_queue::JobStatus>, String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    job_queue::list(&database)
}

#[tauri::command]
pub async fn list_planning_jobs(app: AppHandle) -> Result<Vec<job_queue::JobStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || jobs(&app.state::<AppState>()))
        .await
        .map_err(|_| "后台任务列表读取失败".to_string())?
}

#[tauri::command]
pub fn report_worker_error(app: AppHandle, window: WebviewWindow, message: String) -> Result<(), String> {
    if window.label() != WORKER { return Err("只有后台执行器可上报执行异常。".into()); }
    let detail = message.trim().chars().take(300).collect::<String>();
    let _ = app.emit_to("main", "planning-worker-error", json!({ "error": if detail.is_empty() { "后台规划执行器异常，请重启应用后重试。".to_string() } else { detail } }));
    Ok(())
}

pub fn has_active_jobs(app: &AppHandle) -> bool {
    jobs(&app.state::<AppState>())
        .map(|all| all.iter().any(|job| matches!(job.status.as_str(), "queued" | "running")))
        .unwrap_or(false)
}

pub fn create_main(app: &AppHandle, visible: bool) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?.visible(visible).focused(visible);
    if let Some(path) = &app.state::<WindowProfile>().0 { builder = builder.data_directory(path.clone()); }
    let window = builder.build()?;
    if visible {
        let handle = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::CloseRequested { .. }) && !has_active_jobs(&handle) {
                handle.exit(0);
            }
        });
    }
    Ok(window)
}

pub fn open_main(app: &AppHandle) -> tauri::Result<()> {
    let window = match app.get_webview_window("main") {
        Some(window) => window,
        None => create_main(app, true)?,
    };
    window.show()?;
    window.unminimize()?;
    window.set_focus()
}

pub fn changed(app: &AppHandle) {
    let _ = app.emit_to("main", "planning-jobs-changed", ());
    let _ = app.emit_to(WORKER, "planning-jobs-changed", ());
    if let Some(tray) = app.tray_by_id(TRAY) {
        let count = jobs(&app.state::<AppState>()).map(|all| all.iter().filter(|job| matches!(job.status.as_str(), "queued" | "running")).count()).unwrap_or_default();
        let tooltip = if count == 0 { "拾途".into() } else { format!("拾途 · {count} 项后台任务") };
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

pub fn ensure_worker(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(WORKER).is_some() { return Ok(()); }
    let mut worker = WebviewWindowBuilder::new(app, WORKER, WebviewUrl::App("index.html".into()))
        .title("拾途后台规划").visible(false).skip_taskbar(true).focused(false);
    if let Some(path) = &app.state::<WindowProfile>().0 { worker = worker.data_directory(path.clone()); }
    match worker.build() {
        Ok(_) => { changed(app); Ok(()) }
        Err(_) if app.get_webview_window(WORKER).is_some() => Ok(()),
        Err(error) => Err(error),
    }
}

pub fn setup(app: &AppHandle, with_tray: bool) -> tauri::Result<()> {
    if with_tray {
        let open = MenuItem::with_id(app, "open", "打开拾途", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "退出拾途", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &quit])?;
        let mut tray = TrayIconBuilder::with_id(TRAY).tooltip("拾途").menu(&menu).show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id().as_ref() {
                "open" => { let _ = open_main(app); }
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                    let _ = open_main(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
        tray.build(app)?;
    }
    // In normal interactive launch without active queued jobs, defer spawning the hidden worker
    // WebView2 so its 1MB JS bundle never contends with the opening animation or first interaction.
    if with_tray && !has_active_jobs(app) {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(2400)).await;
            let _ = ensure_worker(&handle);
        });
    } else {
        ensure_worker(app)?;
    }
    Ok(())
}
