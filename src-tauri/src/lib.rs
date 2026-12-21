use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, future::{poll_fn, Future}, io::{BufRead, Write}, pin::pin, sync::Mutex, task::Poll, time::Duration};
use tauri::{Manager, State, WebviewWindow};
mod research;
mod ctrip;
mod assistant_browser;
mod dianping;
mod xiaohongshu;
mod research_dock;
mod media;
mod evidence_archive;
mod image_archive;
mod map_probe;
mod runtime_store;
mod trip_store;
mod hotel_party;
mod trip_recovery;
mod trip_projects;
mod trip_changes;
mod scoped_trip_store;
#[cfg(test)]
mod scoped_trip_store_tests;
#[cfg(test)]
mod trip_projects_integration_tests;
mod trip_versions;
mod store_startup;
mod job_queue;
mod planning_events;
mod desktop_planning;
mod provider_dispatch;
mod provider_rate_limit;
mod background_qa;
mod public_page_qa;

struct AmapPacer { last: Option<std::time::Instant>, interval: Duration }
struct AppState { database: Mutex<Connection>, client: reqwest::Client, image_directory: std::path::PathBuf, amap_requests: tokio::sync::Mutex<AmapPacer> }

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Settings {
    model: String,
    #[serde(default = "default_provider")]
    provider: String,
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    provider_models: Option<std::collections::HashMap<String, String>>,
    #[serde(default)]
    fast_enabled: bool,
    #[serde(default)]
    fast_provider: Option<String>,
    #[serde(default)]
    fast_base_url: Option<String>,
    #[serde(default)]
    fast_model: Option<String>,
    search_enabled: bool,
    #[serde(default = "default_search_provider")]
    search_provider: String,
    #[serde(default)]
    api_policy: ApiPolicy,
    #[serde(default)]
    editorial_style: EditorialStyle,
    #[serde(default)]
    editorial_style_note: Option<String>,
}
fn default_provider() -> String { "deepseek".into() }
fn default_search_provider() -> String { "auto".into() }
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "lowercase")]
enum ApiPolicy { Economy, #[default] Balanced, Thorough }
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "lowercase")]
enum EditorialStyle { #[default] Literary, Modern, Warm, Practical, Poetic }
impl Default for Settings {
    fn default() -> Self {
        Self {
            model: "deepseek-flash".into(),
            provider: "deepseek".into(),
            base_url: None,
            provider_models: None,
            fast_enabled: false,
            fast_provider: None,
            fast_base_url: None,
            fast_model: None,
            search_enabled: true,
            search_provider: "auto".into(),
            api_policy: ApiPolicy::Balanced,
            editorial_style: EditorialStyle::Literary,
            editorial_style_note: None,
        }
    }
}

const KNOWN_PROVIDERS: &[&str] = &["deepseek", "openai", "openrouter", "gemini", "qwen", "zhipu", "kimi", "siliconflow", "ollama", "custom"];

fn provider_default_base_url(provider: &str) -> &'static str {
    match provider {
        "openai" => "https://api.openai.com/v1",
        "openrouter" => "https://openrouter.ai/api/v1",
        "gemini" => "https://generativelanguage.googleapis.com/v1beta/openai",
        "qwen" => "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "zhipu" => "https://open.bigmodel.cn/api/paas/v4",
        "kimi" => "https://api.moonshot.cn/v1",
        "siliconflow" => "https://api.siliconflow.cn/v1",
        "ollama" => "http://127.0.0.1:11434/v1",
        "custom" => "",
        _ => "https://api.deepseek.com",
    }
}

fn provider_supports_thinking(provider: &str) -> bool {
    matches!(provider, "deepseek" | "zhipu")
}

fn provider_requires_key(provider: &str, base_url: &str) -> bool {
    if provider == "ollama" { return false; }
    if provider == "custom" {
        if let Ok(parsed) = reqwest::Url::parse(base_url) {
            if let Some(host) = parsed.host_str() {
                if host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]" { return false; }
            }
        }
    }
    true
}

fn normalize_base_url(raw: Option<&str>, fallback: &str) -> String {
    let candidate = raw.unwrap_or("").trim().trim_end_matches('/');
    let cleaned = candidate.strip_suffix("/chat/completions").unwrap_or(candidate).trim_end_matches('/');
    if cleaned.is_empty() { fallback.to_string() } else { cleaned.to_string() }
}

fn provider_secret_account(provider: &str, fast_separate: bool) -> String {
    if !fast_separate && provider == "deepseek" { return "deepseek".into(); }
    if fast_separate { format!("llm_fast_{provider}") } else { format!("llm_{provider}") }
}

fn fast_needs_separate_secret(settings: &Settings) -> bool {
    let primary_prov = if settings.provider.is_empty() { "deepseek" } else { settings.provider.as_str() };
    let fast_prov = settings.fast_provider.as_deref().unwrap_or(primary_prov);
    let primary_url = normalize_base_url(settings.base_url.as_deref(), provider_default_base_url(primary_prov));
    let fast_url = normalize_base_url(settings.fast_base_url.as_deref(), provider_default_base_url(fast_prov));
    fast_prov == primary_prov && fast_url != primary_url
}

#[cfg(windows)]
fn get_secret(account: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new("com.shitu.travel", account).map_err(|_| "无法访问 Windows 凭据管理器")?;
    match entry.get_password() { Ok(value) => Ok(Some(value)), Err(keyring::Error::NoEntry) => Ok(None), Err(_) => Err("读取密钥失败，请检查 Windows 凭据管理器权限".into()) }
}
#[cfg(windows)]
fn save_secret(account: &str, value: &str, clear: bool) -> Result<(), String> {
    let entry = keyring::Entry::new("com.shitu.travel", account).map_err(|_| "无法访问 Windows 凭据管理器")?;
    if clear { match entry.delete_credential() { Ok(_) | Err(keyring::Error::NoEntry) => Ok(()), Err(_) => Err("删除密钥失败".into()) } }
    else if !value.trim().is_empty() { entry.set_password(value.trim()).map_err(|_| "保存密钥失败".into()) }
    else { Ok(()) }
}
#[cfg(not(windows))]
fn get_secret(_account: &str) -> Result<Option<String>, String> { Err("此版本的密钥存储仅支持 Windows".into()) }
#[cfg(not(windows))]
fn save_secret(_account: &str, _value: &str, _clear: bool) -> Result<(), String> { Err("此版本的密钥存储仅支持 Windows".into()) }

fn read_settings(state: &AppState) -> Result<Settings, String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    let stored = database.query_row("SELECT value FROM settings WHERE id=1", [], |row| row.get::<_, String>(0));
    match stored { Ok(value) => serde_json::from_str(&value).map_err(|_| "设置文件损坏".into()), Err(rusqlite::Error::QueryReturnedNoRows) => Ok(Settings::default()), Err(_) => Err("读取设置失败".into()) }
}
fn settings_response(settings: Settings) -> Result<Value, String> {
    let primary_prov = if settings.provider.is_empty() { "deepseek" } else { settings.provider.as_str() };
    let fast_prov = settings.fast_provider.as_deref().unwrap_or(primary_prov);
    let primary_account = provider_secret_account(primary_prov, false);
    let fast_separate = fast_needs_separate_secret(&settings);
    let fast_account = provider_secret_account(fast_prov, fast_separate);
    let mut saved_provider_keys: Vec<String> = Vec::new();
    for prov in KNOWN_PROVIDERS {
        let acc = provider_secret_account(prov, false);
        if get_secret(&acc)?.is_some() { saved_provider_keys.push((*prov).into()); }
    }
    let has_primary_key = if KNOWN_PROVIDERS.contains(&primary_prov) {
        saved_provider_keys.iter().any(|p| p == primary_prov)
    } else {
        get_secret(&primary_account)?.is_some()
    };
    let has_fast_base = if KNOWN_PROVIDERS.contains(&fast_prov) {
        saved_provider_keys.iter().any(|p| p == fast_prov)
    } else {
        get_secret(&provider_secret_account(fast_prov, false))?.is_some()
    };
    let has_fast_key = if fast_separate {
        get_secret(&fast_account)?.is_some() || has_fast_base
    } else {
        has_fast_base
    };
    Ok(json!({
        "model": settings.model,
        "provider": primary_prov,
        "baseUrl": settings.base_url,
        "providerModels": settings.provider_models,
        "fastEnabled": settings.fast_enabled,
        "fastProvider": settings.fast_provider,
        "fastBaseUrl": settings.fast_base_url,
        "fastModel": settings.fast_model,
        "searchEnabled": settings.search_enabled,
        "searchProvider": if settings.search_provider.is_empty() { "auto" } else { settings.search_provider.as_str() },
        "apiPolicy": settings.api_policy,
        "editorialStyle": settings.editorial_style,
        "editorialStyleNote": settings.editorial_style_note,
        "hasKey": has_primary_key,
        "savedProviderKeys": saved_provider_keys,
        "hasFastKey": has_fast_key,
        "hasBochaKey": get_secret("search_bocha")?.is_some(),
        "hasTavilyKey": get_secret("search_tavily")?.is_some(),
        "hasAmapKey": get_secret("amap")?.is_some(),
        "hasAmapJsKey": get_secret("amap_js")?.is_some(),
        "hasAmapJsSecurity": get_secret("amap_js_security")?.is_some()
    }))
}
fn get_settings_sync(app: &tauri::AppHandle, state: &AppState) -> Result<Value, String> {
    if let Some(settings) = background_qa::settings(app) { return Ok(settings); }
    settings_response(read_settings(state)?)
}
#[tauri::command]
async fn get_settings(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || get_settings_sync(&app, &app.state::<AppState>()))
        .await
        .map_err(|_| "读取设置失败".to_string())?
}

#[tauri::command]
fn save_settings(
    app: tauri::AppHandle,
    state: State<AppState>,
    mut settings: Settings,
    api_key: String,
    amap_key: String,
    clear_key: bool,
    clear_amap_key: bool,
    amap_js_key: Option<String>,
    amap_js_security: Option<String>,
    clear_amap_js: Option<bool>,
    fast_api_key: Option<String>,
    clear_fast_key: Option<bool>,
    bocha_key: Option<String>,
    clear_bocha_key: Option<bool>,
    tavily_key: Option<String>,
    clear_tavily_key: Option<bool>,
) -> Result<Value, String> {
    if let Some(settings) = background_qa::settings(&app) { return Ok(settings); }
    if settings.model.trim().is_empty() || settings.model.len() > 160 { return Err("模型名称无效".into()); }
    if !KNOWN_PROVIDERS.contains(&settings.provider.as_str()) { settings.provider = "deepseek".into(); }
    if let Some(ref mut raw) = settings.base_url {
        let cleaned = normalize_base_url(Some(raw.as_str()), "");
        if cleaned.is_empty() { settings.base_url = None; } else { *raw = cleaned; }
    }
    if let Some(ref mut raw) = settings.fast_base_url {
        let cleaned = normalize_base_url(Some(raw.as_str()), "");
        if cleaned.is_empty() { settings.fast_base_url = None; } else { *raw = cleaned; }
    }
    settings.editorial_style_note = settings.editorial_style_note
        .map(|s| s.trim().chars().take(100).collect::<String>())
        .filter(|s| !s.is_empty());
    let primary_account = provider_secret_account(&settings.provider, false);
    save_secret(&primary_account, &api_key, clear_key)?;
    let fast_prov = settings.fast_provider.as_deref().unwrap_or(&settings.provider);
    let fast_account = provider_secret_account(fast_prov, fast_needs_separate_secret(&settings));
    save_secret(&fast_account, fast_api_key.as_deref().unwrap_or(""), clear_fast_key.unwrap_or(false))?;
    save_secret("search_bocha", bocha_key.as_deref().unwrap_or(""), clear_bocha_key.unwrap_or(false))?;
    save_secret("search_tavily", tavily_key.as_deref().unwrap_or(""), clear_tavily_key.unwrap_or(false))?;
    save_secret("amap", &amap_key, clear_amap_key)?;
    save_secret("amap_js", amap_js_key.as_deref().unwrap_or(""), clear_amap_js.unwrap_or(false))?;
    save_secret("amap_js_security", amap_js_security.as_deref().unwrap_or(""), clear_amap_js.unwrap_or(false))?;
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    database.execute("INSERT INTO settings (id,value) VALUES (1,?1) ON CONFLICT(id) DO UPDATE SET value=excluded.value", [serde_json::to_string(&settings).map_err(|_| "设置格式无效")?]).map_err(|_| "保存设置失败")?;
    settings_response(settings)
}

// Only the application renderer requests these credentials. They are never returned by the tool bridge.
#[tauri::command]
async fn get_map_config(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if background_qa::settings(&app).is_some() { return Ok(json!({"key":null,"securityJsCode":null})); }
        Ok(json!({"key": get_secret("amap_js")?, "securityJsCode": get_secret("amap_js_security")?}))
    })
    .await
    .map_err(|_| "地图配置读取失败".to_string())?
}

#[tauri::command]
async fn load_trips(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        trip_recovery::readable_trips(&database)
    })
    .await
    .map_err(|_| "本机行程读取失败".to_string())?
}
#[tauri::command]
async fn load_trip(app: tauri::AppHandle, id: String) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        trip_recovery::load_trip(&database, &id)
    })
    .await
    .map_err(|_| "本机行程读取失败".to_string())?
}

#[tauri::command]
async fn load_trip_catalog(app: tauri::AppHandle) -> Result<trip_recovery::Catalog, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        trip_recovery::catalog(&database)
    })
    .await
    .map_err(|_| "本机行程目录读取失败".to_string())?
}

#[tauri::command]
fn has_planning_commit_receipt(state: State<AppState>, run_id: String, command_id: String) -> Result<bool, String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    trip_store::planning_receipt(&database, &run_id, &command_id)
}

#[tauri::command]
fn load_raw_trip_record(window: WebviewWindow, state: State<AppState>, locator: String) -> Result<Value, String> {
    if window.label() != "main" { return Err("请在拾途主窗口导出原始记录。".into()); }
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    trip_recovery::raw_record(&database, &locator)
}

#[tauri::command]
async fn reveal_trip_upgrade_backup(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    if window.label() != "main" { return Err("请在拾途主窗口查看升级前备份。".into()); }
    let (database_path, digest) = {
        let db = state.database.lock().map_err(|_| "本地数据库不可用")?;
        let path = db.path().map(std::path::PathBuf::from).ok_or("当前存档没有可查看的备份位置。")?;
        let digest = trip_versions::backup_record(&db)?.ok_or("当前存档没有登记升级前备份。")?;
        (path, digest)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let path = trip_versions::verify_upgrade_backup(&database_path, &digest)?;
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(|_| "无法在文件管理器中显示升级前备份。".into())
    }).await.map_err(|_| "升级前备份暂时无法读取。")?
}

#[tauri::command]
fn list_trip_versions(state: State<AppState>, id: String) -> Result<Vec<trip_versions::VersionSummary>, String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    trip_versions::list(&database, &id)
}

#[tauri::command]
fn load_trip_version(state: State<AppState>, id: String, revision: i64) -> Result<Option<Value>, String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    trip_versions::load(&database, &id, revision)
}

#[tauri::command]
fn load_cached_reference_image(state: State<AppState>, payload: Value) -> Result<Value, String> {
    let (_, _, key) = media::reference_identity(&payload)?;
    let database = state.database.lock().map_err(|_| "图片本机存档不可用")?;
    Ok(image_archive::load(&database, &state.image_directory, &key)?.unwrap_or_else(|| json!({"dataUrl":null})))
}

fn project_store_error() -> Value {
    json!({"code":"trip_project_storage","error":"本地数据库不可用，请重试。","retryable":true})
}

fn write_project<T>(app: &tauri::AppHandle, window: &WebviewWindow, state: &AppState,
    write: impl FnOnce(&mut Connection) -> Result<T, trip_projects::Failure>,
) -> Result<T, Value> {
    if window.label() != "main" {
        return Err(json!({"code":"trip_project_invalid","error":"请在拾途主窗口编辑旅行项目。","retryable":false}));
    }
    let value = {
        let mut database = state.database.lock().map_err(|_| project_store_error())?;
        write(&mut database).map_err(|error| json!(error))?
    };
    desktop_planning::changed(app);
    Ok(value)
}

#[tauri::command]
fn create_trip_project(app: tauri::AppHandle, window: WebviewWindow, state: State<AppState>,
    id: String, draft: Value,
) -> Result<trip_projects::Project, Value> {
    write_project(&app, &window, &state, |database| trip_projects::create(database, &id, &draft))
}

#[tauri::command]
fn save_trip_project_draft(app: tauri::AppHandle, window: WebviewWindow, state: State<AppState>,
    id: String, expected_revision: i64, draft: Value,
) -> Result<trip_projects::Project, Value> {
    write_project(&app, &window, &state, |database| trip_projects::save_draft(database, &id, expected_revision, &draft))
}

#[tauri::command]
fn confirm_trip_project(app: tauri::AppHandle, window: WebviewWindow, state: State<AppState>,
    id: String, expected_revision: i64,
) -> Result<trip_projects::Project, Value> {
    write_project(&app, &window, &state, |database| trip_projects::confirm(database, &id, expected_revision))
}

#[tauri::command]
async fn load_trip_project(app: tauri::AppHandle, id: String) -> Result<Option<trip_projects::Project>, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| project_store_error())?;
        trip_projects::load(&database, &id).map_err(|error| json!(error))
    })
    .await
    .map_err(|_| project_store_error())?
}

#[tauri::command]
async fn list_trip_projects(app: tauri::AppHandle) -> Result<Vec<trip_projects::Project>, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| project_store_error())?;
        trip_projects::list(&database).map_err(|error| json!(error))
    })
    .await
    .map_err(|_| project_store_error())?
}

#[tauri::command]
fn load_trip_spec_version(state: State<AppState>, id: String, version: i64) -> Result<Option<trip_projects::SpecVersion>, Value> {
    let database = state.database.lock().map_err(|_| project_store_error())?;
    trip_projects::load_spec(&database, &id, version).map_err(|error| json!(error))
}

#[tauri::command]
fn list_trip_spec_versions(state: State<AppState>, id: String) -> Result<Vec<trip_projects::SpecVersion>, Value> {
    let database = state.database.lock().map_err(|_| project_store_error())?;
    trip_projects::list_specs(&database, &id).map_err(|error| json!(error))
}

#[tauri::command]
fn delete_trip_project(app: tauri::AppHandle, window: WebviewWindow, state: State<AppState>,
    id: String, expected_revision: i64,
) -> Result<(), Value> {
    write_project(&app, &window, &state, |database| trip_projects::delete(database, &id, expected_revision))
}

#[tauri::command]
fn save_trip(window: WebviewWindow, state: State<AppState>, trip: Value, expected_updated_at: Option<String>, command_id: Option<String>, planning: Option<trip_store::PlanningCommitGuard>, lease: Option<desktop_planning::Lease>) -> Result<Value, String> {
    desktop_planning::check_caller(&window, lease.as_ref())?;
    let mut database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    trip_store::save_with_lease(&mut database, &trip, expected_updated_at.as_deref(), command_id.as_deref(), planning.as_ref(), lease.as_ref())
}
#[tauri::command]
fn apply_trip_object_change(app: tauri::AppHandle, window: WebviewWindow, state: State<AppState>, change: trip_changes::Change) -> Result<trip_changes::Receipt, Value> {
    if window.label() != "main" { return Err(json!({"code":"invalid_trip_change","error":"请在拾途主窗口编辑行程。","retryable":false})); }
    let result = {
        let mut database = state.database.lock().map_err(|_| json!({"code":"trip_change_storage","error":"本地数据库不可用。","retryable":true}))?;
        trip_changes::apply(&mut database, &change).map_err(|error| json!(error))
    };
    if result.is_ok() { desktop_planning::changed(&app); }
    result
}
#[tauri::command]
fn commit_scoped_trip_change(app: tauri::AppHandle, window: WebviewWindow, state: State<AppState>,
    change: scoped_trip_store::Change, lease: Option<desktop_planning::Lease>, checkpoint_revision: Option<i64>,
) -> Result<scoped_trip_store::Receipt, Value> {
    let worker = match (window.label(), lease.as_ref(), checkpoint_revision) {
        ("main", None, None) => None,
        (desktop_planning::WORKER, Some(lease), Some(revision)) if revision > 0 => Some((lease, revision)),
        _ => return Err(json!({"code":"trip_scope_unauthorized","error":"局部变更缺少有效的窗口和后台执行授权。","retryable":false})),
    };
    let result = {
        let mut database = state.database.lock().map_err(|_| json!({"code":"trip_scope_storage","error":"本地数据库不可用。","retryable":true}))?;
        match worker {
            None => scoped_trip_store::apply(&mut database, &change),
            Some(worker) => scoped_trip_store::apply_with_lease(&mut database, &change, Some(worker), desktop_planning::now()),
        }.map_err(|error| json!(error))
    };
    if result.is_ok() { desktop_planning::changed(&app); }
    result
}
#[tauri::command]
fn delete_trip(state: State<AppState>, id: String, expected_updated_at: String) -> Result<(), String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    trip_store::delete(&database, &id, &expected_updated_at)
}
#[tauri::command]
fn save_api_run(state: State<AppState>, run: Value) -> Result<(), String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    runtime_store::save_usage(&database, &run)
}
fn load_api_runs_sync(state: &AppState) -> Result<Vec<Value>, String> {
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    let mut statement = database.prepare("SELECT data FROM api_runs ORDER BY updated_at DESC LIMIT 200").map_err(|_| "用量记录读取失败")?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|_| "用量记录读取失败")?;
    rows.map(|row| serde_json::from_str(&row.map_err(|_| "用量记录读取失败")?).map_err(|_| "用量记录格式异常".into())).collect()
}
#[tauri::command]
async fn load_api_runs(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || load_api_runs_sync(&app.state::<AppState>()))
        .await
        .map_err(|_| "用量记录读取失败".to_string())?
}
#[tauri::command]
fn save_planning_run(window: WebviewWindow, state: State<AppState>, run: Value, expected_revision: Option<i64>, lease: Option<desktop_planning::Lease>) -> Result<(), String> {
    desktop_planning::check_caller(&window, lease.as_ref())?;
    desktop_planning::save_checkpoint(&state, &run, expected_revision, lease.as_ref())
}
#[tauri::command]
async fn load_planning_runs(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        runtime_store::load(&database)
    })
    .await
    .map_err(|_| "任务记录读取失败".to_string())?
}

#[tauri::command]
async fn load_planning_run_summaries(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        runtime_store::load_summaries(&database)
    })
    .await
    .map_err(|_| "任务摘要读取失败".to_string())?
}

#[tauri::command]
async fn load_planning_run(app: tauri::AppHandle, id: String) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        runtime_store::load_one(&database, &id)
    })
    .await
    .map_err(|_| "任务详情读取失败".to_string())?
}

#[tauri::command]
async fn list_planning_events(app: tauri::AppHandle, after_seq: Option<i64>, limit: Option<i64>) -> Result<planning_events::EventPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        planning_events::read(&database, after_seq, limit)
    })
    .await
    .map_err(|_| "规划事件读取失败".to_string())?
}

#[tauri::command]
fn load_planning_provider_receipts(window: WebviewWindow, state: State<AppState>, lease: desktop_planning::Lease) -> Result<Vec<Value>, String> {
    desktop_planning::check_caller(&window, Some(&lease))?;
    let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
    provider_dispatch::recover(&database, &lease, desktop_planning::now())
}

#[tauri::command]
async fn api_request(app: tauri::AppHandle, window: WebviewWindow, state: State<'_, AppState>, operation: String, payload: Value, lease: Option<desktop_planning::Lease>, permit: Option<provider_dispatch::Permit>, chat_events: Option<tauri::ipc::JavaScriptChannelId>) -> Result<Value, String> {
    desktop_planning::check_caller(&window, lease.as_ref())?;
    if let Some(lease) = &lease {
        let permit = permit.as_ref().ok_or_else(|| provider_dispatch::rejected("后台请求缺少已保存的调用意图。", "invalid_input"))?;
        background_qa::wait_before_admission(&app).await;
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        provider_dispatch::admit(&database, lease, desktop_planning::now(), &operation, &payload, permit)?;
    } else if permit.is_some() {
        return Err(provider_dispatch::rejected("调用许可缺少对应的后台任务。", "invalid_input"));
    }
    let chat_events = chat_events.map(|id| id.channel_on(AsRef::<tauri::Webview>::as_ref(&window).clone()));
    let call = async {
        if let Some(response) = background_qa::request(&app, &operation).await { return response; }
        perform_request(app.clone(), &state, operation, payload, lease.as_ref(), chat_events).await
    };
    if lease.is_none() { return call.await; }
    let mut watchdog = tokio::time::interval(Duration::from_millis(350));
    watchdog.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut call = pin!(call);
    let response = poll_fn(|context| {
        while watchdog.poll_tick(context).is_ready() {
            if let Err(error) = check_dispatch(&state, lease.as_ref()) { return Poll::Ready(Err(error)); }
        }
        call.as_mut().poll(context)
    }).await;
    if let (Some(lease), Some(permit)) = (&lease, &permit) {
        {
            let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
            provider_dispatch::record_receipt(&database, lease, permit, desktop_planning::now(), &response)?;
        }
        background_qa::wait_before_reply_delivery(&app).await;
    }
    response
}

fn check_dispatch(state: &AppState, lease: Option<&desktop_planning::Lease>) -> Result<(), String> {
    if let Some(lease) = lease {
        let database = state.database.lock().map_err(|_| "本地数据库不可用")?;
        job_queue::assert_write(&database, &lease.run_id, Some(lease.generation), desktop_planning::now())?;
        job_queue::assert_dispatch_spec(&database, &lease.run_id)?;
    }
    Ok(())
}

async fn perform_request(app: tauri::AppHandle, state: &AppState, operation: String, payload: Value, lease: Option<&desktop_planning::Lease>, chat_events: Option<tauri::ipc::Channel<Value>>) -> Result<Value, String> {
    if operation == "read_page" { return research::read_for_run(&app, lease.map(|l| l.run_id.as_str()), payload["url"].as_str().ok_or("请提供网页地址")?, payload.get("hotelQuery")).await; }
    if operation == "load_image" { return media::load_image(state, &payload).await; }
    if operation == "map_tile" { return media::map_tile(&app, &state.client, &payload).await; }
    if operation == "search" {
        let settings = read_settings(state)?;
        let deepseek_key = if settings.provider == "deepseek" { get_secret("deepseek")? } else { None };
        return research::search(
            &app,
            &state.client,
            &settings.search_provider,
            get_secret("search_bocha")?,
            get_secret("search_tavily")?,
            deepseek_key,
            lease.map(|l| l.run_id.as_str()),
            &payload,
        ).await;
    }
    // Pace Amap calls without holding the mutex across the network round-trip.
    // Default 350ms pacing (~3 req/s) backs off automatically if Amap reports QPS throttling.
    if operation.starts_with("amap_") {
        let mut pacer = state.amap_requests.lock().await;
        if let Some(previous) = pacer.last {
            let elapsed = previous.elapsed();
            if elapsed < pacer.interval { tokio::time::sleep(pacer.interval - elapsed).await; }
        }
        pacer.last = Some(std::time::Instant::now());
    }
    check_dispatch(state, lease)?;
    let request = if operation == "open_meteo" {
        let lat = payload["latitude"].as_f64().filter(|v| (-90.0..=90.0).contains(v)).ok_or("天气纬度无效")?;
        let lon = payload["longitude"].as_f64().filter(|v| (-180.0..=180.0).contains(v)).ok_or("天气经度无效")?;
        state.client.get("https://api.open-meteo.com/v1/forecast")
            .query(&[("latitude", lat), ("longitude", lon)])
            .query(&[("timezone", "Asia/Shanghai"), ("forecast_days", "16"),
                ("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max")])
            .timeout(Duration::from_secs(10))
    } else if operation == "chat" || operation == "models" {
        let settings = read_settings(state)?;
        let use_fast = payload.get("__slot").and_then(|v| v.as_str()) == Some("fast") && settings.fast_enabled;
        let override_provider = if operation == "models" {
            payload.get("__provider").and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty())
        } else {
            None
        };
        let override_base = if operation == "models" {
            payload.get("__baseUrl").and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty())
        } else {
            None
        };
        let override_key = if operation == "models" {
            payload.get("__apiKey").and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
        } else {
            None
        };
        let provider = override_provider.unwrap_or_else(|| {
            if use_fast {
                settings.fast_provider.as_deref().unwrap_or(&settings.provider)
            } else {
                settings.provider.as_str()
            }
        });
        let raw_base = override_base.or_else(|| if use_fast { settings.fast_base_url.as_deref() } else { settings.base_url.as_deref() });
        let base_url = normalize_base_url(raw_base, provider_default_base_url(provider));
        if !(base_url.starts_with("https://") || base_url.starts_with("http://")) {
            return Err("请先配置有效的模型接口地址（Base URL）".into());
        }
        let account = if use_fast && override_provider.is_none() {
            provider_secret_account(provider, fast_needs_separate_secret(&settings))
        } else {
            provider_secret_account(provider, false)
        };
        let key = override_key.or(get_secret(&account)?).or(get_secret(&provider_secret_account(provider, false))?);
        let public_models = operation == "models" && matches!(provider, "openrouter" | "ollama");
        if !public_models && provider_requires_key(provider, &base_url) && key.is_none() {
            return Err(format!("请先在「设置」中配置 {provider} 的 API Key"));
        }
        let mut clean_payload = payload.clone();
        if let Some(obj) = clean_payload.as_object_mut() {
            obj.remove("__slot");
            obj.remove("__provider");
            obj.remove("__baseUrl");
            obj.remove("__apiKey");
            if operation == "chat" {
                if provider == "qwen" {
                    let disable_thinking = obj
                        .get("thinking")
                        .and_then(|v| v.get("type"))
                        .and_then(|v| v.as_str())
                        == Some("disabled");
                    obj.remove("thinking");
                    if disable_thinking {
                        obj.insert("enable_thinking".into(), Value::Bool(false));
                    }
                } else if !provider_supports_thinking(provider) {
                    obj.remove("thinking");
                }
            }
        }
        let endpoint = format!("{base_url}/{}", if operation == "models" { "models" } else { "chat/completions" });
        let mut builder = if operation == "models" {
            state.client.get(endpoint).timeout(Duration::from_secs(15))
        } else {
            state.client.post(endpoint).json(&clean_payload)
        };
        if let Some(token) = key { builder = builder.bearer_auth(token); }
        if provider == "openrouter" {
            builder = builder.header("HTTP-Referer", "https://shitu.local").header("X-Title", "Shitu Travel Assistant");
        }
        builder
    } else {
        let key = get_secret("amap")?.ok_or("请先配置高德 Web 服务 Key")?;
        let (path, fields): (&str, Vec<(&str, &str)>) = match operation.as_str() {
            "amap_poi" => ("v3/place/text", vec![("keywords", ""), ("city", ""), ("citylimit", if payload["city"] == "全国" { "false" } else { "true" }), ("extensions", if payload["extensions"] == "all" { "all" } else { "base" })]),
            "amap_nearby" if payload["extensions"] == "all" =>
                ("v3/place/around", vec![("location", ""), ("keywords", ""), ("radius", "1500"), ("sortrule", "weight"), ("offset", "25"), ("extensions", "all")]),
            "amap_nearby" => ("v3/place/around", vec![("location", ""), ("keywords", ""), ("radius", "1000"), ("sortrule", "distance"), ("offset", "5"), ("extensions", "base")]),
            "amap_geocode" => ("v3/geocode/geo", vec![("address", ""), ("city", "")]),
            "amap_weather" => ("v3/weather/weatherInfo", vec![("city", ""), ("extensions", "all")]),
            "amap_route" => ("v3/direction/driving", vec![("origin", ""), ("destination", ""), ("extensions", "base")]),
            "amap_route_detail" => match payload["mode"].as_str() {
                Some("driving") => ("v3/direction/driving", vec![("origin", ""), ("destination", ""), ("extensions", "all"), ("strategy", "0")]),
                Some("walking") => ("v3/direction/walking", vec![("origin", ""), ("destination", "")]),
                Some("transit") => ("v3/direction/transit/integrated", vec![("origin", ""), ("destination", ""), ("city", ""), ("cityd", ""), ("extensions", "all"), ("strategy", "0")]),
                _ => return Err("请选择步行、驾车或公交路线".into()),
            },
            _ => return Err("不支持的查询操作".into())
        };
        let mut params: Vec<(String, String)> = vec![("key".into(), key), ("output".into(), "JSON".into())];
        for (name, fixed) in fields {
            if operation == "amap_nearby" && name == "keywords" {
                // Generic service words are POI categories, not literal shop names.
                let category = match payload["keywords"].as_str().unwrap_or("") { "餐饮" | "美食" | "餐厅" | "吃饭" => Some("050000"), "酒店" | "住宿" => Some("100000"), "停车场" => Some("150900"), _ => None };
                if let Some(category) = category { params.push(("types".into(), category.into())); continue; }
            }
            let value = if fixed.is_empty() { payload[name].as_str().filter(|value| !value.is_empty() && value.len() <= 300).ok_or("查询参数无效")? } else { fixed };
            params.push((name.into(), value.into()));
        }
        if operation == "amap_poi" {
            let offset = payload["offset"].as_u64().map(|n| n.clamp(1, 25)).unwrap_or(5);
            params.push(("offset".into(), offset.to_string()));
            if let Some(types) = payload["types"].as_str().filter(|s| !s.is_empty() && s.len() <= 60 && s.chars().all(|c| c.is_ascii_digit() || c == '|')) {
                params.push(("types".into(), types.into()));
            }
        }
        state.client.get(format!("https://restapi.amap.com/{path}")).query(&params)
    };
    let response = request.send().await.map_err(|_| "网络请求失败或超时，请检查网络后重试")?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let observed_at = desktop_planning::now();
        let retry_after = provider_rate_limit::retry_delay(response.headers().get("retry-after").and_then(|value| value.to_str().ok()), observed_at);
        let message = match status {
            401 => "API 密钥无效，请检查当前服务商设置".into(),
            402 => "账户余额不足或配额已用尽".into(),
            404 => "接口地址或模型 ID 不存在，请核对 Base URL 与模型名称".into(),
            429 => "请求过于频繁，请稍后重试".into(),
            _ => format!("数据服务暂不可用（{status}）"),
        };
        let mut failure = json!({"status": status, "error": message, "retryAfter": retry_after});
        if let Some(receipt) = provider_rate_limit::receipt(&failure, observed_at) { failure["retryAtMs"] = receipt["retryAtMs"].clone(); }
        return Err(failure.to_string());
    }
    if operation == "chat" && lease.is_none() && response.headers().get("content-type")
        .and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("text/event-stream")) {
        if let Some(channel) = chat_events {
            let mut body = response;
            let mut pending = Vec::<u8>::new();
            let mut size = 0usize;
            while let Some(chunk) = body.chunk().await.map_err(|_| "回复中断")? {
                size += chunk.len();
                if size > 8 * 1024 * 1024 { return Err("回复数据过大".into()); }
                pending.extend_from_slice(&chunk);
                let mut start = 0;
                for (i, byte) in pending.iter().enumerate() {
                    if *byte != b'\n' { continue; }
                    let line = std::str::from_utf8(&pending[start..i]).map_err(|_| "回复编码异常")?;
                    start = i+1;
                    let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue; };
                    if data == "[DONE]" { return Ok(json!({"streamed":true})); }
                    if data.is_empty() { continue; }
                    let event: Value = serde_json::from_str(data).map_err(|_| "回复格式异常")?;
                    channel.send(event).map_err(|_| "对话已关闭")?;
                }
                pending.drain(..start);
            }
            return Ok(json!({"streamed":true}));
        }
    }
    let mut data: Value = response.json().await.map_err(|_| "数据服务返回了无法识别的内容")?;
    if operation.starts_with("amap_") && data["status"] != "1" {
        let code = data["infocode"].as_str().unwrap_or("");
        if matches!(code, "10014" | "10015" | "10019" | "10020" | "10021") {
            let mut pacer = state.amap_requests.lock().await;
            pacer.interval = Duration::from_millis(1200);
        }
        return Err(amap_error(code));
    }
    if operation == "amap_route" {
        let paths: Vec<Value> = data["route"]["paths"].as_array().into_iter().flatten().take(2).map(|path| json!({"distance": path["distance"], "duration": path["duration"], "tolls": path["tolls"]})).collect();
        return Ok(json!({"route": {"paths": paths}}));
    }
    if operation == "amap_route_detail" {
        let field = if payload["mode"] == "transit" { "transits" } else { "paths" };
        if let Some(paths) = data["route"][field].as_array_mut() { paths.truncate(1); }
    }
    Ok(data)
}
fn amap_error(code: &str) -> String {
    match code {
        "10001" | "10013" => "高德 Web 服务 Key 无效或已删除，请核对该项配置".into(),
        "10009" => "高德 Key 类型不匹配，地点查询需要 Web 服务类型 Key".into(),
        "10003" | "10004" => "高德当日查询额度已用完，请检查账户配额或次日重试".into(),
        "10014" | "10015" | "10019" | "10020" | "10021" => "高德请求过于频繁，请稍后重试；这不代表地点不存在".into(),
        "10005" | "10006" | "10007" => "高德访问限制未通过，请检查 Key 的 IP、域名或签名设置".into(),
        "10002" | "10012" => "当前高德 Key 未开通所需服务，请检查服务权限".into(),
        "10008" => "高德请求未通过安全验证，请检查 Key 的安全设置".into(),
        _ => format!("高德查询未完成{}，请稍后重试", if code.chars().all(|c| c.is_ascii_digit()) && !code.is_empty() { format!("（{code}）") } else { String::new() }),
    }
}
#[tauri::command]
fn export_file(path: String, content: String) -> Result<(), String> {
    let extension = std::path::Path::new(&path).extension().and_then(|extension| extension.to_str()).unwrap_or("");
    if !["md", "json", "html"].contains(&extension.to_ascii_lowercase().as_str()) { return Err("请选择 .md、.html 或 .json 文件".into()); }
    fs::write(path, content).map_err(|_| "导出失败，请检查文件夹权限".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(research_dock::Dock::default());
            if let Some(path) = public_page_qa::config()? {
                public_page_qa::start(app.handle(), path);
                return Ok(());
            }
            let qa_directory = background_qa::config()?;
            let tool_bridge = std::env::args().any(|argument| argument == "--tool-bridge");
            let directory = match &qa_directory { Some(path) => path.clone(), None => app.path().app_data_dir()? };
            let instance_lock = if !tool_bridge && qa_directory.is_none() {
                Some(desktop_planning::acquire_instance_lock(&directory)?)
            } else { None };
            app.manage(desktop_planning::InstanceLock(instance_lock));
            let database = store_startup::open(&directory)?;
            let image_directory = directory.join(store_startup::ACTIVE_IMAGES);
            let _ = image_archive::sweep(&database, &image_directory);
            let client = reqwest::Client::builder().timeout(Duration::from_secs(180)).redirect(reqwest::redirect::Policy::none()).build()?;
            app.manage(AppState { database: Mutex::new(database), client, image_directory, amap_requests: tokio::sync::Mutex::new(AmapPacer { last: None, interval: Duration::from_millis(350) }) });
            app.manage(research::ResearchBrowser::new(qa_directory.as_ref().map(|path| path.join("webview"))));
            app.manage(ctrip::CtripSession(tokio::sync::Mutex::new(()), tokio::sync::Mutex::new(())));
            app.manage(assistant_browser::AssistantBrowserState::new());
            app.manage(dianping::Dianping(tokio::sync::Mutex::new(())));
            app.manage(xiaohongshu::Xiaohongshu(tokio::sync::Mutex::new(())));
            let profile = qa_directory.as_ref().map(|path| path.join("webview"));
            app.manage(desktop_planning::WindowProfile(profile));
            if let Some(path) = qa_directory.as_deref() { background_qa::install(app.handle(), path)?; }
            desktop_planning::create_main(app.handle(), !tool_bridge && qa_directory.is_none())?;
            if !tool_bridge { desktop_planning::setup(app.handle(), qa_directory.is_none())?; }
            // Private stdin/stdout bridge for end-to-end validation. It never exposes a port or returns credentials.
            if tool_bridge {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                        let input = match serde_json::from_str::<Value>(&line) { Ok(input) => input, Err(_) => continue };
                        let result = match input["command"].as_str().unwrap_or("") {
                            "get_settings" => get_settings_sync(&handle, &handle.state::<AppState>()),
                            "load_api_runs" => load_api_runs_sync(&handle.state::<AppState>()).map(|runs| json!(runs)),
                            #[cfg(debug_assertions)]
                            "probe_xhs_read" => tauri::async_runtime::block_on(xiaohongshu::xiaohongshu_page(handle.clone(), "read".into(), input["keyword"].as_str().map(str::to_owned), Some(5), None)),
                            "probe_xhs" => tauri::async_runtime::block_on(xiaohongshu::xiaohongshu_page(handle.clone(), "discover".into(), input["keyword"].as_str().map(str::to_owned), Some(8), None)),
                            "probe_dianping" => tauri::async_runtime::block_on(dianping::dianping_page(handle.clone(), "plan".into(), input["city"].as_str().map(str::to_owned), input["name"].as_str().map(str::to_owned), input["runId"].as_str().map(str::to_owned))),
                            "probe_map" => tauri::async_runtime::block_on(map_probe::check(handle.clone(), input["payload"].clone())),
                            "get_ctrip_session" => tauri::async_runtime::block_on(ctrip::get_ctrip_session(handle.clone(), input["check"].as_bool().unwrap_or(false))),
                            "api_request" => tauri::async_runtime::block_on(perform_request(handle.clone(), &handle.state::<AppState>(), input["operation"].as_str().unwrap_or("").into(), input["payload"].clone(), None, None)),
                            _ => Err("验证桥接仅支持只读查询".into()),
                        };
                        let response = match result { Ok(data) => json!({"id": input["id"], "data": data}), Err(error) => json!({"id": input["id"], "error": error}) };
                        let _ = writeln!(std::io::stdout().lock(), "{response}");
                        let _ = std::io::stdout().flush();
                    }
                    handle.exit(0);
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_settings, save_settings, get_map_config, load_trips, load_trip, load_trip_catalog, load_raw_trip_record, reveal_trip_upgrade_backup, list_trip_versions, load_trip_version, load_cached_reference_image, create_trip_project, save_trip_project_draft, confirm_trip_project, load_trip_project, list_trip_projects, load_trip_spec_version, list_trip_spec_versions, delete_trip_project, save_trip, apply_trip_object_change, commit_scoped_trip_change, delete_trip, save_api_run, load_api_runs, save_planning_run, load_planning_runs, load_planning_run_summaries, load_planning_run, load_planning_provider_receipts, has_planning_commit_receipt, list_planning_events, api_request, export_file, dianping::dianping_page, xiaohongshu::xiaohongshu_page, ctrip::open_ctrip_login, ctrip::open_ctrip_hotel, ctrip::get_ctrip_session, research_dock::research_dock, assistant_browser::assistant_browser_open, assistant_browser::assistant_browser_snapshot, assistant_browser::assistant_browser_click, assistant_browser::assistant_browser_type, assistant_browser::assistant_browser_scroll, assistant_browser::assistant_browser_screenshot, assistant_browser::assistant_browser_set_mode, desktop_planning::enqueue_planning_job, desktop_planning::claim_planning_job, desktop_planning::renew_planning_job, desktop_planning::finish_planning_job, desktop_planning::stop_planning_job, desktop_planning::delete_planning_job, desktop_planning::list_planning_jobs, desktop_planning::publish_planning_progress, desktop_planning::report_worker_error])
        .build(tauri::generate_context!())
        .expect("无法启动拾途旅行助手")
        .run(|_, event| {
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = event { api.prevent_exit(); }
        });
}
