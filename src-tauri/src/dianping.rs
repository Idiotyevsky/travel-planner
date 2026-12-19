use reqwest::Url;
use serde_json::{json, Value};
use tauri::{webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::{sync::Mutex, time::{sleep, Duration, Instant}};

pub struct Dianping(pub Mutex<()>);
const LABEL: &str = "dianping-restaurant";
const HOME: &str = "https://www.dianping.com/";

fn allowed(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && url.password().is_none()
        && (host == "dianping.com" || host.ends_with(".dianping.com") ||
            matches!(host, "passport.meituan.com" | "verify.meituan.com" | "verify.meituan.net" | "account.dianping.com"))
        && !["pay.", "payment.", "cashier.", "order."].iter().any(|s| host.starts_with(s))
        && !["/order/", "/orders/", "/pay/", "/checkout", "/booking/"].iter().any(|s|url.path().to_lowercase().contains(s))
}

fn show(app: &AppHandle, automatic: bool) -> Result<WebviewWindow,String> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let label = if automatic { format!("dianping-planning-{}",SEQ.fetch_add(1,std::sync::atomic::Ordering::Relaxed)) } else { LABEL.to_string() };
    if let Some(w) = app.get_webview_window(&label) {
        if automatic { return Ok(w); }
        let _ = w.unminimize();
        w.show().map_err(|_| "无法显示大众点评")?;
        let _ = w.set_focus();
        return Ok(w);
    }
    let profile = app.path().app_local_data_dir().map_err(|_| "无法打开本机目录")?.join("dianping-webview");
    if automatic && !profile.is_dir() { return Err("请先在设置中打开大众点评并登录".into()); }
    std::fs::create_dir_all(&profile).map_err(|_| "无法创建大众点评登录目录")?;
    let handle = app.clone();
    WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::External(Url::parse(HOME).unwrap()))
        .title("拾途 · 大众点评 ｜ 请在此窗口登录或验证，完成后回到拾途")
        .visible(!automatic).focused(!automatic).skip_taskbar(automatic)
        .data_directory(profile).inner_size(1160.,800.)
        .on_navigation(allowed)
        .on_new_window(move |url, _| {
            if allowed(&url) && (!automatic || (url.host_str()==Some("www.dianping.com") && url.path().starts_with("/search/keyword/"))) {
                if let Some(w) = handle.get_webview_window(&label) { let _ = w.navigate(url); }
            }
            NewWindowResponse::Deny
        })
        .build().map_err(|_|"无法启动大众点评窗口".into())
}

// Each automatic lookup starts in a clean document with the shared on-device profile.
// Closing this webview also stops delayed navigations after a timeout.
struct PlanningWindow(Option<WebviewWindow>, Option<AppHandle>);
impl Drop for PlanningWindow {
    fn drop(&mut self) {
        if let Some(window) = self.0.take() {
            if let Some(app) = self.1.take() { app.state::<crate::research_dock::Dock>().remove(window.label()); }
            let _ = window.destroy();
        }
    }
}

#[tauri::command]
pub async fn dianping_page(app: AppHandle, action: String, city: Option<String>, name: Option<String>, run_id: Option<String>) -> Result<Value,String> {
    if crate::background_qa::settings(&app).is_some() { return Err("隔离验收停用大众点评窗口".into()); }
    let state = app.state::<Dianping>();
    let _guard = state.0.try_lock().map_err(|_| "正在核对另一家门店，请稍后重试")?;
    let automatic = action == "plan" || action == "discover";
    let window = match action.as_str() {
        "open" | "search" | "plan" | "discover" => show(&app, automatic)?,
        "check" | "continue" => app.get_webview_window(LABEL).ok_or("请先打开大众点评窗口")?,
        _ => return Err("未知操作".into()),
    };
    if action == "open" { return Ok(json!({"status":"opened"})); }
    let city = city.unwrap_or_default();
    let name = name.unwrap_or_default();
    if action != "check" && (name.trim().chars().count()<2 || name.len()>360 || city.len()>150 || name.chars().chain(city.chars()).any(char::is_control)) {
        return Err("请选择具体门店".into());
    }
    // Planning lookups join the shared research stage so verification can be handled in place.
    let gate = if automatic {
        run_id.as_deref().filter(|run| !run.is_empty()).map(|run| {
            let gate = app.state::<crate::research_dock::Dock>().register(run, window.label(), "大众点评".into());
            let close_app = app.clone();
            let close_label = window.label().to_string();
            let close_window = window.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    close_app.state::<crate::research_dock::Dock>().close_external(&close_label);
                    let _ = close_window.hide();
                }
            });
            gate
        })
    } else { None };
    let _cleanup = PlanningWindow(automatic.then(||window.clone()), automatic.then(||app.clone()));
    let mut phase = if action == "plan" { "search" } else { action.as_str() };
    let is_discover = action == "discover";
    let mut expected_path = Value::Null;
    let mut last = json!({"status":"loading"});
    let mut takeover_seen: Option<Value> = None;
    let mut attempt = 0usize;
    let mut limit = 22usize;
    while attempt < limit {
        sleep(Duration::from_millis(550)).await;
        let attempt_now = attempt;
        attempt += 1;
        if let Some(gate) = &gate {
            let waited = Instant::now();
            while gate.paused() {
                if waited.elapsed() > Duration::from_secs(120) { return Ok(json!({"status":"takeover"})); }
                sleep(Duration::from_millis(150)).await;
            }
            if gate.reset() {
                // The user finished a login or verification: start the lookup over on the current page.
                phase = if is_discover { "discover" } else { "search" };
                takeover_seen = None;
                last = json!({"status":"loading"});
                limit = attempt + 16;
                continue;
            }
        }
        let query_name = if phase=="detail" {last["label"].as_str().unwrap_or(&name)} else {&name};
        let args = json!({"phase":phase,"city":city,"name":query_name,"expectedPath":expected_path,"expectedReviews":last["reviews"],"discover":is_discover});
        let script = format!("({})({})", include_str!("browser/dianping.js"),args);
        let Ok(mut result) = crate::research::evaluate(&window,&script).await else { continue; };
        if !result.is_object() { continue; }
        match result["status"].as_str().unwrap_or("") {
            "switching" => phase="switching",
            "citySelected" => phase = if is_discover { "discover" } else { "citySelected" },
            "submitted" => phase="results",
            "discoverSubmitted" => phase="discoverResults",
            "discovered" => return Ok(result),
            "navigating" => {
                phase="detail";
                expected_path=result["expectedPath"].take();
                result["status"]=json!("listed");
                last=result;
            }
            "manual" | "partial" if phase=="detail" => (),
            "matched" if phase=="detail" => {
                if result["reviews"].is_null() { result["reviews"]=last["reviews"].clone(); }
                result["label"]=last["label"].clone();
                result["lookupName"]=json!(name);
                result["shopPath"]=expected_path;
                if result["price"].is_null() { result["price"]=last["price"].clone(); }
                return Ok(result);
            }
            "loading" => (),
            "takeover" if gate.is_some() => {
                if let Some(gate) = &gate { gate.flag_attention(true); }
                takeover_seen = Some(result);
            }
            "manual" if automatic && phase=="results" && attempt_now>=8 => return Ok(result),
            "manual" | "unknown" | "partial" => last=result,
            _ => return Ok(result),
        }
    }
    if let Some(seen) = takeover_seen { return Ok(seen); }
    Ok(last)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_restaurant_window() {
        for s in ["https://www.dianping.com/shop/test","https://passport.meituan.com/login","https://www.dianping.com/logout"] {
            assert!(allowed(&Url::parse(s).unwrap()));
        }
        for s in ["http://www.dianping.com","https://www.dianping.com.fake.org","https://abc@www.dianping.com","https://pay.dianping.com","https://www.dianping.com/order/test"] {
            assert!(!allowed(&Url::parse(s).unwrap()));
        }
    }
}
