use reqwest::Url;
use serde_json::{json, Value};
use std::{
    fs,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::{sync::Mutex, time::{sleep, Instant}};

const ASSISTANT_WINDOW: &str = "assistant-browser";

pub struct AssistantBrowserState {
    lock: Mutex<()>,
    human_takeover: AtomicBool,
    assistant_visible: AtomicBool,
}

impl AssistantBrowserState {
    pub fn new() -> Self {
        Self {
            lock: Mutex::new(()),
            human_takeover: AtomicBool::new(false),
            assistant_visible: AtomicBool::new(false),
        }
    }

}

/// Hard-block payment, checkout, order submission/cancellation, and account-modification URLs.
pub fn is_blocked_payment_or_order_url(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    let blocked_host = ["pay.", "cashier.", "payment.", "order.", "orders.", "my.", "myctrip.", "secure."].iter().any(|prefix| host.starts_with(prefix));
    let blocked_path = [
        "/pay", "/payment", "/cashier", "/checkout", "/submitorder", "/createorder",
        "/cancelorder", "/myorder", "/orderlist", "/orders/", "/order/", "/book/",
        "/booking/", "/account/delete", "/logout", "/signout",
    ]
    .iter()
    .any(|part| path.contains(part));
    blocked_host || blocked_path
}

/// Detect login or human-verification gates (allowed only during explicit human takeover).
pub fn is_login_or_verify_url(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    host.starts_with("passport.")
        || host.starts_with("accounts.")
        || ["/login", "/signin", "/verify", "/captcha", "/sec/", "/risk/"]
            .iter()
            .any(|part| path.contains(part))
}

fn is_allowed_navigation(url: &Url, takeover: bool) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if is_blocked_payment_or_order_url(url) {
        return false;
    }
    if !takeover && is_login_or_verify_url(url) {
        // Still allow redirect detection by letting open/snapshot observe it, or restrict?
        // Allowing landing on login URL lets snapshot immediately detect `needsTakeover = true`
        // and prompt the user to take over cleanly instead of silently failing.
        return true;
    }
    true
}

fn get_or_create_window(app: &AppHandle, target: Url, show: bool) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(ASSISTANT_WINDOW) {
        existing.navigate(target).map_err(|_| "调查助手无法打开目标网页")?;
        if show {
            let _ = existing.show();
            let _ = existing.set_focus();
        }
        return Ok(existing);
    }

    let profile = crate::ctrip::profile_directory(app)?;
    fs::create_dir_all(&profile).map_err(|_| "无法准备调查助手资料目录")?;

    let nav_app = app.clone();
    let popup_app = app.clone();
    let window = WebviewWindowBuilder::new(app, ASSISTANT_WINDOW, WebviewUrl::External(target))
        .title("拾途 · 调查助手")
        .data_directory(profile)
        .visible(show)
        .focused(show)
        .inner_size(1160., 800.)
        .min_inner_size(860., 600.)
        .on_navigation(move |url| {
            let takeover = nav_app
                .state::<AssistantBrowserState>()
                .human_takeover
                .load(Ordering::Relaxed);
            is_allowed_navigation(url, takeover)
        })
        .on_new_window(move |url, _| {
            let takeover = popup_app
                .state::<AssistantBrowserState>()
                .human_takeover
                .load(Ordering::Relaxed);
            if is_allowed_navigation(&url, takeover) {
                if let Some(win) = popup_app.get_webview_window(ASSISTANT_WINDOW) {
                    let _ = win.navigate(url);
                }
            }
            NewWindowResponse::Deny
        })
        .build()
        .map_err(|error| format!("无法启动调查助手窗口：{error}"))?;

    let retained = window.clone();
    let event_app = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = retained.hide();
            event_app.state::<crate::research_dock::Dock>().close_external(ASSISTANT_WINDOW);
            if let Some(main) = event_app.get_webview_window("main") {
                let _ = main.emit("assistant-browser-visibility", json!({ "visible": false }));
            }
        }
    });

    app.state::<crate::research_dock::Dock>().register(ASSISTANT_WINDOW, ASSISTANT_WINDOW, "携程".into());
    Ok(window)
}

fn require_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(ASSISTANT_WINDOW)
        .ok_or_else(|| "调查助手窗口尚未打开".to_string())
}

// Collect the same visible date/occupancy controls as the normal research reader,
// in the same document as the offer. WebView serializes the object once for us.
async fn assistant_snapshot(window: &WebviewWindow) -> Result<Value, String> {
    let script = format!(
        "(() => {{ const readHotel = () => {{ const collectPageImages = () => []; return {}; }}; return {} }})()",
        include_str!("browser/snapshot.js"),
        include_str!("browser/assistant-snapshot.js")
    );
    let result = crate::research::evaluate(window, &script).await?;
    if !result.is_object() || result["readyState"] == "error" {
        return Err("无法读取调查页面，请重试".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn assistant_browser_open(
    app: AppHandle,
    url: String,
    show: Option<bool>,
    hotel_query: Option<Value>,
) -> Result<Value, String> {
    if crate::background_qa::settings(&app).is_some() {
        return Err("隔离验收环境停用调查助手窗口。".into());
    }
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;

    let original = crate::research::public_url(&url)?;
    let mut target = if let Some(mapped) = crate::ctrip::session_hotel_url(&original) {
        mapped
    } else {
        original
    };
    if is_blocked_payment_or_order_url(&target) {
        return Err("出于安全边界，调查助手禁止访问订单、支付或账号敏感页面。".into());
    }
    crate::ctrip::attach_hotel_query(&mut target, hotel_query.as_ref());

    let should_show = show.unwrap_or(false);
    let window = get_or_create_window(&app, target, should_show)?;

    // Wait briefly for dynamic hydration (e.g. Ctrip room cards)
    let started = Instant::now();
    let mut snap = json!({});
    while started.elapsed() < Duration::from_secs(12) {
        sleep(Duration::from_millis(650)).await;
        if let Ok(val) = assistant_snapshot(&window).await {
            let is_complete = val["readyState"].as_str() == Some("complete");
            let text_len = val["text"].as_str().map(|s| s.len()).unwrap_or(0);
            let needs_takeover = val["needsTakeover"].as_bool().unwrap_or(false);
            snap = val;
            if needs_takeover || (is_complete && text_len > 120 && started.elapsed() >= Duration::from_millis(1800)) {
                break;
            }
        }
    }

    if snap["url"].as_str().unwrap_or("").is_empty() { return Err("未读到调查页面".into()); }
    let visible = window.is_visible().unwrap_or(should_show);
    Ok(json!({
        "url": snap["url"].as_str().unwrap_or(""),
        "title": snap["title"].as_str().unwrap_or(""),
        "visible": visible,
        "needsTakeover": snap["needsTakeover"].as_bool().unwrap_or(false),
        "takeoverReason": snap["takeoverReason"].as_str().unwrap_or(""),
        "snapshot": snap,
    }))
}

#[tauri::command]
pub async fn assistant_browser_snapshot(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;
    let window = require_window(&app)?;
    assistant_snapshot(&window).await
}

#[tauri::command]
pub async fn assistant_browser_click(app: AppHandle, ref_id: u32) -> Result<Value, String> {
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;
    let window = require_window(&app)?;
    let script = format!(
        r#"(() => {{
            const el = document.querySelector('[data-shitu-ref="{ref_id}"]');
            if (!el) return ({{ ok: false, error: '未找到编号为 {ref_id} 的页面元素，请先刷新快照。' }});
            const label = String(el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
            if (/(?:支付|付款|下单|提交订单|确认支付|立即支付|去付款|微信支付|支付宝|取消订单|退订|删除订单|修改密码|注销账号|退出登录|place order|checkout|pay now)/i.test(label)) {{
                return ({{ ok: false, blocked: true, error: '操作被安全边界拦截：禁止自动点击下单、支付或账号敏感按钮（' + label.slice(0, 24) + '）。' }});
            }}
            el.scrollIntoView({{ block: 'center', behavior: 'instant' }});
            el.click();
            return ({{ ok: true, clickedText: label.slice(0, 60), url: location.href }});
        }})()"#
    );
    let res = crate::research::evaluate(&window, &script).await?;
    if res["ok"].as_bool().unwrap_or(false) {
        sleep(Duration::from_millis(650)).await;
    }
    Ok(res)
}

#[tauri::command]
pub async fn assistant_browser_type(
    app: AppHandle,
    ref_id: u32,
    text: String,
    press_enter: Option<bool>,
) -> Result<Value, String> {
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;
    let window = require_window(&app)?;
    let text_json = serde_json::to_string(&text).map_err(|_| "输入内容编码失败")?;
    let enter_flag = if press_enter.unwrap_or(false) { "true" } else { "false" };
    let script = format!(
        r#"(() => {{
            const el = document.querySelector('[data-shitu-ref="{ref_id}"]');
            if (!el) return ({{ ok: false, error: '未找到编号为 {ref_id} 的输入框，请先刷新快照。' }});
            const inputType = (el.getAttribute('type') || '').toLowerCase();
            const label = String(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || '').trim();
            if (inputType === 'password' || /(?:密码|验证码|银行卡|身份证|cvv)/i.test(label)) {{
                return ({{ ok: false, blocked: true, error: '操作被安全边界拦截：禁止自动向密码或敏感证件框输入内容。' }});
            }}
            el.scrollIntoView({{ block: 'center', behavior: 'instant' }});
            el.focus();
            const value = {text_json};
            const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, value); else el.value = value;
            el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            el.dispatchEvent(new Event('change', {{ bubbles: true }}));
            if ({enter_flag}) {{
                el.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }}));
                el.dispatchEvent(new KeyboardEvent('keyup', {{ key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }}));
            }}
            return ({{ ok: true, url: location.href }});
        }})()"#
    );
    let res = crate::research::evaluate(&window, &script).await?;
    if res["ok"].as_bool().unwrap_or(false) {
        sleep(Duration::from_millis(500)).await;
    }
    Ok(res)
}

#[tauri::command]
pub async fn assistant_browser_scroll(
    app: AppHandle,
    direction: String,
    amount: Option<i32>,
) -> Result<Value, String> {
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;
    let window = require_window(&app)?;
    let delta = amount.unwrap_or(620).clamp(100, 2400);
    let dir = direction.to_ascii_lowercase();
    let scroll_js = match dir.as_str() {
        "top" => "window.scrollTo({ top: 0, behavior: 'smooth' });".to_string(),
        "bottom" => "window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });".to_string(),
        "up" => format!("window.scrollBy({{ top: -{delta}, behavior: 'smooth' }});"),
        _ => format!("window.scrollBy({{ top: {delta}, behavior: 'smooth' }});"),
    };
    let script = format!(
        r#"(() => {{
            {scroll_js}
            return ({{
                ok: true,
                scrollY: Math.round(window.scrollY || 0),
                scrollHeight: Math.round(document.documentElement.scrollHeight || 0),
                viewportHeight: Math.round(window.innerHeight || 0)
            }});
        }})()"#
    );
    let res = crate::research::evaluate(&window, &script).await?;
    sleep(Duration::from_millis(550)).await;
    Ok(res)
}

#[tauri::command]
pub async fn assistant_browser_screenshot(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;
    let window = require_window(&app)?;
    if let Ok(url) = window.url() {
        if is_blocked_payment_or_order_url(&url) || is_login_or_verify_url(&url) {
            return Err("当前页面属于登录或敏感页面，已禁止截屏。".into());
        }
    }
    // Native WebView2 CapturePreview integration will be activated when optional Vision model config is enabled.
    Ok(json!({
        "supported": false,
        "reason": "当前版本优先使用轻量 DOM 文本快照读取；视觉截屏能力将在接入视觉模型配置后启用。"
    }))
}

#[tauri::command]
pub async fn assistant_browser_set_mode(
    app: AppHandle,
    mode: String,
    title: Option<String>,
) -> Result<Value, String> {
    let state = app.state::<AssistantBrowserState>();
    let _guard = state.lock.lock().await;

    match mode.as_str() {
        "observe" => {
            state.human_takeover.store(false, Ordering::Relaxed);
            state.assistant_visible.store(true, Ordering::Relaxed);
            if let Some(window) = app.get_webview_window(ASSISTANT_WINDOW) {
                let _ = window.set_title(title.as_deref().unwrap_or("拾途 · 调查助手（实时观察）"));
                // Visibility and focus follow the shared research dock.
            }
        }
        "takeover" => {
            state.human_takeover.store(true, Ordering::Relaxed);
            state.assistant_visible.store(true, Ordering::Relaxed);
            if let Some(window) = app.get_webview_window(ASSISTANT_WINDOW) {
                let _ = window.set_title(
                    title
                        .as_deref()
                        .unwrap_or("拾途 · 调查助手（请手动登录或完成验证，完成后返回主窗口点「继续调查」）"),
                );
                // Visibility and focus follow the shared research dock.
            }
        }
        "close" | "background" | _ => {
            state.human_takeover.store(false, Ordering::Relaxed);
            state.assistant_visible.store(false, Ordering::Relaxed);
            if let Some(window) = app.get_webview_window(ASSISTANT_WINDOW) {
                let _ = window.hide();
            }
        }
    }

    let visible = state.assistant_visible.load(Ordering::Relaxed);
    Ok(json!({
        "open": app.get_webview_window(ASSISTANT_WINDOW).is_some(),
        "visible": visible,
        "mode": mode,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_payment_order_and_account_urls_even_in_takeover() {
        for blocked in [
            "https://pay.ctrip.com/checkout",
            "https://my.ctrip.com/home/myinfo.aspx",
            "https://hotels.ctrip.com/order/12345",
            "https://hotels.ctrip.com/booking/confirm",
            "https://kyfw.12306.cn/otn/pay/submitOrder",
        ] {
            let url = Url::parse(blocked).unwrap();
            assert!(is_blocked_payment_or_order_url(&url), "should block {blocked}");
            assert!(!is_allowed_navigation(&url, false));
            assert!(!is_allowed_navigation(&url, true));
        }
    }

    #[test]
    fn allows_public_hotel_and_rail_query_pages() {
        for ok in [
            "https://hotels.ctrip.com/hotels/123456.html?checkin=2026-12-20&checkout=2026-12-24",
            "https://kyfw.12306.cn/otn/leftTicket/init",
            "https://www.dianping.com/shop/12345",
        ] {
            let url = Url::parse(ok).unwrap();
            assert!(!is_blocked_payment_or_order_url(&url), "should allow {ok}");
            assert!(is_allowed_navigation(&url, false));
        }
    }
}
