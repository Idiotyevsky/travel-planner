use std::{fs, path::PathBuf, sync::{Arc, atomic::{AtomicU8, Ordering}}};
use reqwest::Url;
use serde_json::{json, Value};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::{sync::Mutex, time::{sleep, Duration, Instant}};

pub struct Xiaohongshu(pub Mutex<()>);

const LABEL: &str = "xiaohongshu-account";
const HOME: &str = "https://www.xiaohongshu.com/explore";

fn profile_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|_| "无法打开本机目录")?.join("xhs-webview"))
}

fn status_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|_| "无法打开本机目录")?.join("xhs-session.json"))
}

fn read_cached_status(app: &AppHandle) -> Result<Value, String> {
    let has_profile = profile_dir(app)?.is_dir();
    let saved = fs::read_to_string(status_file(app)?).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let now = crate::research::chrono_time();
    let prior = saved.as_ref().and_then(|v| v["status"].as_str()).filter(|s| ["signed_in", "signed_out", "takeover", "blocked", "unknown"].contains(s));
    let checked_at = saved.as_ref().and_then(|v| v["checkedAt"].as_str()).filter(|v| v.parse::<u64>().is_ok());
    let fresh = checked_at.and_then(|v| v.parse::<u64>().ok()).zip(now.parse::<u64>().ok()).is_some_and(|(c, n)| c <= n && n - c < 300);
    Ok(json!({
        "status": if !has_profile { "not_connected" } else { prior.unwrap_or("unchecked") },
        "checkedAt": if has_profile { checked_at } else { None },
        "stale": !has_profile || !fresh,
    }))
}

fn save_cached_status(app: &AppHandle, status: &str) -> Result<Value, String> {
    let response = json!({
        "status": status,
        "checkedAt": crate::research::chrono_time(),
        "stale": false,
    });
    if let Ok(path) = status_file(app) {
        if let Ok(bytes) = serde_json::to_vec(&response) {
            let _ = fs::write(path, bytes);
        }
    }
    Ok(response)
}

fn allowed(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match host.as_str() {
            "passport.xiaohongshu.com" | "captcha.xiaohongshu.com" => true,
            "www.xiaohongshu.com" | "xiaohongshu.com" | "so.xiaohongshu.com" =>
                matches!(path.as_str(), "/" | "/explore" | "/search_result" | "/login" | "/verify" | "/captcha")
                || ["/explore/", "/search_result/", "/login/", "/verify/", "/captcha/", "/discovery/item/"].iter().any(|p| path.starts_with(p)),
            _ => false,
        }
}

// Verification pages are only for manual interaction. No extraction runs on them.
fn verification_url(url: &Url) -> bool {
    let path = url.path().to_ascii_lowercase();
    url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && url.password().is_none()
        && matches!(url.host_str(), Some("www.xiaohongshu.com" | "xiaohongshu.com"))
        && (path.starts_with("/sec/") || path.starts_with("/security/verify") || path.starts_with("/security/captcha"))
}

fn handoff_label(value: &str) -> bool {
    value.strip_prefix("xhs-discover-").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn search_url(keyword: &str) -> Result<Url, String> {
    let mut url = Url::parse("https://www.xiaohongshu.com/search_result/").map_err(|_| "搜索地址无效")?;
    url.query_pairs_mut()
        .append_pair("keyword", keyword.trim())
        .append_pair("source", "web_search_result_notes")
        .append_pair("type", "51");
    Ok(url)
}

fn note_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "无效的笔记地址")?;
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    if value.len() > 2048 || !allowed(&url) || url.host_str() != Some("www.xiaohongshu.com")
        || parts.len()!=2 || !matches!(parts[0], "explore" | "search_result")
        || !(12..=40).contains(&parts[1].len()) || !parts[1].bytes().all(|b| b.is_ascii_alphanumeric())
        || url.query_pairs().any(|(k,_)| !matches!(k.as_ref(),"xsec_token" | "xsec_source")) {
        return Err("仅支持本站搜索结果中的笔记".into());
    }
    let mut destination = url.clone();
    destination.set_path(&format!("/{}/{}/",parts[0],parts[1]));
    Ok(destination)
}

fn open_window(app: &AppHandle, automatic: bool, initial_url: Url, blocked: Arc<AtomicU8>) -> Result<WebviewWindow, String> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let label = if automatic {
        format!("xhs-discover-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
    } else {
        LABEL.to_string()
    };
    if let Some(window) = app.get_webview_window(&label) {
        if !automatic {
            let _ = window.unminimize();
            window.show().map_err(|_| "无法显示小红书窗口")?;
            let _ = window.set_focus();
            if initial_url.as_str() != HOME {
                let _ = window.navigate(initial_url);
            }
        }
        return Ok(window);
    }
    let profile = profile_dir(app)?;
    fs::create_dir_all(&profile).map_err(|_| "无法创建小红书浏览目录")?;
    let handle = app.clone();
    let target_label = label.clone();
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::External(initial_url))
        .title("拾途 · 小红书 ｜ 如需登录请在此完成，完成后回到拾途")
        .visible(!automatic)
        .focused(!automatic)
        .skip_taskbar(automatic)
        .data_directory(profile)
        .inner_size(1160.0, 800.0)
        .on_navigation(move |url| {
            let accepted = allowed(url) || verification_url(url);
            if automatic && !accepted && url.as_str() != "about:blank" {
                let reason = match (url.host_str(), url.path()) {
                    (Some("www.xiaohongshu.com" | "xiaohongshu.com"), path)
                        if path.starts_with("/sec/") || path.starts_with("/security/") => 2,
                    _ => 1,
                };
                blocked.store(reason, Ordering::Relaxed);
            }
            accepted
        })
        .on_new_window(move |url, _| {
            if !automatic && allowed(&url) {
                if let Some(window) = handle.get_webview_window(&target_label) {
                    let _ = window.navigate(url);
                }
            }
            NewWindowResponse::Deny
        })
        .build()
        .map_err(|_| "无法启动小红书窗口".to_string())?;
    if !automatic {
        let emit_app = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                if let Some(main) = emit_app.get_webview_window("main") {
                    let _ = main.emit("xhs-login-closed", ());
                }
            }
        });
    }
    Ok(window)
}

struct DiscoverWindow(Option<WebviewWindow>);
impl Drop for DiscoverWindow {
    fn drop(&mut self) {
        if let Some(window) = self.0.take() {
            let _ = window.destroy();
        }
    }
}

impl DiscoverWindow {
    fn challenge(&mut self, assisted: bool) -> Value {
        if assisted {
            if let Some(window) = self.0.take() {
                let label = window.label().to_string();
                // A renderer crash or a cancelled invoke must not strand a hidden view.
                let app = window.app_handle().clone();
                let orphan = label.clone();
                tauri::async_runtime::spawn(async move {
                    sleep(Duration::from_secs(660)).await;
                    if let Some(view) = app.get_webview_window(&orphan) {
                        let _ = view.destroy();
                    }
                });
                return json!({"status":"takeover", "handoff":label});
            }
        }
        json!({"status":"takeover","items":[]})
    }
}

#[tauri::command]
pub async fn xiaohongshu_page(
    app: AppHandle,
    action: String,
    keyword: Option<String>,
    limit: Option<usize>,
    handoff: Option<String>,
) -> Result<Value, String> {
    if crate::background_qa::settings(&app).is_some() {
        return Err("隔离验收停用小红书窗口".into());
    }
    let resume = handoff.as_deref().filter(|s| handoff_label(s));
    if matches!(action.as_str(), "reveal" | "dismiss") {
        let label = resume.ok_or("验证窗口无效")?;
        if let Some(window) = app.get_webview_window(label) {
            if action == "dismiss" {
                let _ = window.destroy();
            } else {
                let _ = window.set_skip_taskbar(false);
                let _ = window.unminimize();
                window.show().map_err(|_| "无法显示验证窗口")?;
                let _ = window.set_focus();
            }
            return Ok(json!({"status":"opened"}));
        }
        return Ok(json!({"status":"unknown"}));
    }
    if action == "status" {
        return read_cached_status(&app);
    }
    let state = app.state::<Xiaohongshu>();
    let _guard = state.0.try_lock().map_err(|_| "正在查阅小红书，请稍后重试")?;

    if action == "check" {
        let blocked = Arc::new(AtomicU8::new(0));
        if let Some(existing) = app.get_webview_window(LABEL) {
            return check_session_on(&app, existing, false, blocked).await;
        }
        if !profile_dir(&app)?.is_dir() {
            return read_cached_status(&app);
        }
        let temp = open_window(&app, true, Url::parse(HOME).unwrap(), blocked.clone())?;
        return check_session_on(&app, temp, true, blocked).await;
    }

    let automatic = matches!(action.as_str(), "discover" | "read");
    let keyword_clean = keyword.unwrap_or_default().trim().to_string();
    if matches!(action.as_str(), "search" | "discover")
        && (keyword_clean.chars().count() < 2
            || keyword_clean.len() > 160
            || keyword_clean.chars().any(char::is_control))
    {
        return Err("请输入有效的搜索关键词".into());
    }

    let initial_url = match action.as_str() {
        "read" | "view" => note_url(&keyword_clean)?,
        "open" => Url::parse(HOME).unwrap(),
        "search" | "discover" => search_url(&keyword_clean)?,
        _ => return Err("未知操作".into()),
    };

    let blocked = Arc::new(AtomicU8::new(0));
    let assisted = automatic && (handoff.as_deref() == Some("interactive") || resume.is_some());
    let existing = resume.filter(|_| automatic).and_then(|label| app.get_webview_window(label));
    let mut resumed = existing.is_some();
    let window = match action.as_str() {
        "discover" | "read" if existing.is_some() => existing.unwrap(),
        "open" | "search" | "discover" | "read" | "view" => open_window(&app, automatic, initial_url.clone(), blocked.clone())?,
        _ => return Err("未知操作".into()),
    };

    if action == "open" || action == "view" {
        return Ok(json!({ "status": "opened" }));
    }

    let mut cleanup = DiscoverWindow(automatic.then(|| window.clone()));
    let phase = if action == "check" { "check" } else if action == "read" { "note" } else { "results" };
    let max_items = limit.unwrap_or(10).clamp(1, 14);
    let budget = if action == "check" { 3200 } else if action == "read" { 7000 } else if automatic { 4400 } else { 10500 };
    let deadline = tokio::time::Instant::now() + Duration::from_millis(budget);
    let mut note_samples = 0;
    let mut last = json!({ "status": "timeout", "items": [], "reason": "unreadable" });
    loop {
        if tokio::time::timeout_at(deadline, sleep(Duration::from_millis(350))).await.is_err() {
            break;
        }
        match blocked.load(Ordering::Relaxed) {
            2 => return Ok(cleanup.challenge(assisted)),
            1 => return Ok(json!({"status":"blocked","items":[]})),
            _ => (),
        }
        if let Ok(url) = window.url() {
            if verification_url(&url) || matches!(url.host_str(), Some("captcha.xiaohongshu.com" | "passport.xiaohongshu.com")) {
                return Ok(cleanup.challenge(assisted));
            }
            // A login may finish on the homepage. Return to the same validated target once.
            if resumed && matches!(url.path(), "/" | "/explore" | "/explore/") && allowed(&url) {
                resumed = false;
                window.navigate(initial_url.clone()).map_err(|_| "无法返回原来的小红书页面")?;
                continue;
            }
        }
        let args = json!({ "phase": phase, "limit": max_items, "keyword": keyword_clean });
        let script = format!("({})({})", include_str!("browser/xiaohongshu.js"), args);
        let result = match tokio::time::timeout_at(deadline, crate::research::evaluate(&window, &script)).await {
            Ok(Ok(value)) => value,
            Ok(Err(_)) => continue,
            Err(_) => break,
        };
        match result["status"].as_str().unwrap_or("") {
            "read" => {
                // Comments and the carousel often mount just after the article.
                note_samples += 1;
                if note_samples >= 4 || (result["comments"][0].is_string() && result["images"][0].is_string()) {
                    return Ok(result);
                }
                last = result;
            }
            "takeover" => return Ok(cleanup.challenge(assisted)),
            "blocked" | "discovered" | "empty" | "signed_in" | "signed_out" => return Ok(result),
            "loading" => last["reason"] = result["reason"].clone(),
            "unknown" => last = result,
            _ => (),
        }
    }
    Ok(last)
}

async fn check_session_on(app: &AppHandle, window: WebviewWindow, destroy_after: bool, blocked: Arc<AtomicU8>) -> Result<Value, String> {
    let _cleanup = DiscoverWindow(destroy_after.then(|| window.clone()));
    let started = Instant::now();
    let mut status = "unknown".to_string();
    let mut stable = 0u8;
    let args = json!({ "phase": "check", "limit": 1, "keyword": "" });
    let script = format!("({})({})", include_str!("browser/xiaohongshu.js"), args);
    while started.elapsed() < Duration::from_secs(14) {
        sleep(Duration::from_millis(600)).await;
        match blocked.load(Ordering::Relaxed) {
            2 => return save_cached_status(app, "takeover"),
            1 => return save_cached_status(app, "blocked"),
            _ => (),
        }
        if let Ok(url) = window.url() {
            if verification_url(&url) || matches!(url.host_str(), Some("captcha.xiaohongshu.com" | "passport.xiaohongshu.com")) {
                return save_cached_status(app, "takeover");
            }
        }
        let Ok(value) = crate::research::evaluate(&window, &script).await else { continue; };
        let Some(current) = value["status"].as_str() else { continue; };
        if matches!(current, "takeover" | "blocked") {
            return save_cached_status(app, current);
        }
        if matches!(current, "signed_in" | "signed_out" | "unknown") {
            if current == status { stable = stable.saturating_add(1); } else { stable = 0; }
            status = current.to_string();
            let ready = value["ready"] == "complete";
            // Xiaohongshu SPA renders a login button briefly before /user/me settles.
            let min_wait = if status == "signed_out" { 5 } else { 2 };
            if status != "unknown" && stable >= 1 && ready && started.elapsed() >= Duration::from_secs(min_wait) {
                break;
            }
        }
    }
    save_cached_status(app, &status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restrict_manual_handoff() {
        assert!(handoff_label("xhs-discover-81"));
        for value in ["main","xiaohongshu-account","xhs-discover-","xhs-discover-1/main"] {
            assert!(!handoff_label(value));
        }
        assert!(verification_url(&Url::parse("https://www.xiaohongshu.com/sec/verify").unwrap()));
        for bad in ["https://www.xiaohongshu.com/security/settings","https://example.org/sec/verify",
                    "http://www.xiaohongshu.com/sec/verify","https://www.xiaohongshu.com:8081/sec/login"] {
            assert!(!verification_url(&Url::parse(bad).unwrap()));
        }
    }

    #[test]
    fn constrain_note_navigation() {
        assert_eq!(search_url("泉州 西街").unwrap().path(), "/search_result/");
        let u=note_url("https://www.xiaohongshu.com/search_result/0123456789abcdef?xsec_source=pc_search").unwrap();
        assert_eq!(u.path(),"/search_result/0123456789abcdef/");
        for bad in ["https://www.xiaohongshu.com/explore/0123456789abcdef/settings",
            "https://www.xiaohongshu.com/explore/0123456789abcdef?next=test",
            "https://www.xiaohongshu.com/user/0123456789abcdef",
            "http://www.xiaohongshu.com/explore/0123456789abcdef"] {
            assert!(note_url(bad).is_err());
        }
    }

    #[test]
    fn restrict_xiaohongshu_window() {
        for ok in [
            "https://www.xiaohongshu.com/explore",
            "https://www.xiaohongshu.com/search_result?keyword=quanzhou",
            "https://passport.xiaohongshu.com/login",
            "https://captcha.xiaohongshu.com/challenge",
        ] {
            assert!(allowed(&Url::parse(ok).unwrap()), "should allow {ok}");
        }
        for bad in [
            "http://www.xiaohongshu.com/explore",
            "https://www.xiaohongshu.com.evil.org/explore",
            "https://user@www.xiaohongshu.com/explore",
            "https://www.xiaohongshu.com/order/123",
            "https://www.xiaohongshu.com/publish/note",
            "https://www.xiaohongshu.com/creator/home",
            "https://www.xiaohongshu.com/pay/checkout",
        ] {
            assert!(!allowed(&Url::parse(bad).unwrap()), "should block {bad}");
        }
    }
}
