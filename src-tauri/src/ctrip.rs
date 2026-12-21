use reqwest::Url;
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::atomic::{AtomicU64, Ordering}, time::Duration};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::{sync::Mutex, time::{sleep, Instant}};

pub struct CtripSession(pub Mutex<()>, pub Mutex<()>);
const HOME: &str = "https://hotels.ctrip.com/";
const LOGIN_WINDOW: &str = "ctrip-login";
static NEXT_CHECK: AtomicU64 = AtomicU64::new(1);

pub fn is_ctrip(url: &Url) -> bool {
    url.host_str().is_some_and(|host| host == "ctrip.com" || host.ends_with(".ctrip.com"))
}

pub fn is_private_page(url: &Url) -> bool {
    if !is_ctrip(url) { return false; }
    let host = url.host_str().unwrap_or_default();
    let path = url.path().to_lowercase();
    let private_host = ["passport", "my", "myctrip", "accounts", "secure", "order", "orders"].iter().any(|prefix| host.starts_with(&format!("{prefix}.")));
    private_host || path.split('/').any(|part| ["login", "logout", "register", "account", "accounts", "member", "members", "order", "orders", "payment", "checkout", "booking", "book", "personal", "passport"].iter().any(|private| part == *private || part.starts_with(&format!("{private}."))))
}

pub fn transport_search(url: &Url) -> bool {
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() || is_private_page(url) { return false; }
    let path = url.path().to_ascii_lowercase();
    match url.host_str() {
        Some("trains.ctrip.com") => path == "/trainbooking/search.aspx",
        Some("flights.ctrip.com") => path.strip_prefix("/online/list/oneway-")
            .or_else(|| path.strip_prefix("/international/search/oneway-"))
            .is_some_and(|route| route.len() == 7 && route.as_bytes()[3] == b'-' && route.bytes().enumerate().all(|(i,c)| i == 3 || c.is_ascii_lowercase())),
        _ => false,
    }
}

pub fn uses_session(url: &Url) -> bool {
    session_hotel_url(url).is_some()
}

/// Public mobile property links must enter the same desktop hotel origin and
/// WebView profile used by the login window. Never copy cookies into requests.
pub fn session_hotel_url(url: &Url) -> Option<Url> {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || is_private_page(url) { return None; }
    let path = url.path().to_lowercase();
    if url.host_str() == Some("hotels.ctrip.com") && (path == "/" || path.starts_with("/hotels/") || path.starts_with("/hoteldetail/")) { return Some(url.clone()); }
    if ![Some("m.ctrip.com"), Some("wap.ctrip.com"), Some("mm.ctrip.com")].contains(&url.host_str()) { return None; }
    let tail = path.strip_prefix("/html5/hotel/hoteldetail/").or_else(|| path.strip_prefix("/webapp/hotel/hoteldetail/"))?;
    let id = tail.trim_end_matches('/').strip_suffix(".html").unwrap_or(tail.trim_end_matches('/'));
    if id.is_empty() || !id.chars().all(|value| value.is_ascii_digit()) { return None; }
    let mut target = Url::parse(&format!("https://hotels.ctrip.com/hotels/{id}.html")).ok()?;
    for (key, value) in url.query_pairs() {
        let key = key.to_ascii_lowercase();
        let normalized = match key.as_str() { "checkin" | "checkindate" | "indate" => "checkin", "checkout" | "checkoutdate" | "outdate" => "checkout", "adult" | "adults" | "children" | "crn" => key.as_str(), _ => continue };
        target.query_pairs_mut().append_pair(normalized, &value);
    }
    Some(target)
}

pub fn profile_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|_| "无法访问本机登录资料目录")?.join("ctrip-browser"))
}

fn status_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|_| "无法访问本机登录资料目录")?.join("ctrip-session.json"))
}

fn read_status(app: &AppHandle) -> Result<Value, String> {
    let saved = fs::read_to_string(status_file(app)?).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    Ok(cached_status(saved.as_ref(), profile_directory(app)?.exists(), &crate::research::chrono_time()))
}

fn cached_status(saved: Option<&Value>, has_profile: bool, now: &str) -> Value {
    let prior = saved.and_then(|value| value["status"].as_str()).filter(|status| ["signed_in", "signed_out", "needs_verification", "unknown"].contains(status));
    let checked_at = saved.and_then(|value| value["checkedAt"].as_str()).filter(|value| value.parse::<u64>().is_ok());
    let fresh = checked_at.and_then(|value| value.parse::<u64>().ok()).zip(now.parse::<u64>().ok()).is_some_and(|(checked, current)| checked <= current && current - checked < 300);
    json!({
        "status": if !has_profile { "not_connected" } else { prior.unwrap_or("unchecked") },
        "checkedAt": if has_profile { checked_at } else { None },
        "persistent": true, "stale": !has_profile || !fresh,
    })
}

// Only the user interacts with this window. Remote content has no app capabilities.
#[tauri::command]
pub async fn open_ctrip_login(app: AppHandle) -> Result<(), String> {
    if crate::background_qa::settings(&app).is_some() { return Err("隔离验收停用携程窗口。".into()); }
    open_session_window(app, None).await
}

#[tauri::command]
pub async fn open_ctrip_hotel(app: AppHandle, url: String) -> Result<(), String> {
    if crate::background_qa::settings(&app).is_some() { return Err("隔离验收停用携程窗口。".into()); }
    if url.len() > 8192 { return Err("携程链接过长".into()); }
    let mut target = crate::research::public_url(&url)?;
    if !is_ctrip(&target) || is_private_page(&target) { return Err("请使用携程公开酒店详情页".into()); }
    target.set_scheme("https").map_err(|_| "携程链接无效")?;
    let target = session_hotel_url(&target).ok_or("请使用携程公开酒店详情页")?;
    open_session_window(app, Some(target)).await
}

// Apply the same stay to a planning reader and a manual refresh, including
// links that already contain different dates or the site's default occupancy.
pub(crate) fn attach_hotel_query(url: &mut Url, hotel_query: Option<&serde_json::Value>) {
    if !uses_session(url) { return; }
    let Some(query) = hotel_query else { return; };
    let (Some(start), Some(end)) = (query["checkIn"].as_str(), query["checkOut"].as_str()) else { return; };
    if start.is_empty() || end.is_empty() { return; }
    let adults = query["adults"].as_u64();
    let rooms = query["rooms"].as_u64();
    let preserved: Vec<_> = url.query_pairs().filter(|(k, _)| match k.to_ascii_lowercase().as_str() {
        "checkin" | "checkout" => false,
        "adult" | "adults" => adults.is_none(),
        "crn" => rooms.is_none(),
        _ => true,
    }).map(|(k,v)| (k.into_owned(),v.into_owned())).collect();
    let mut pairs = url.query_pairs_mut();
    pairs.clear().extend_pairs(preserved).append_pair("checkin", start).append_pair("checkout", end);
    if let Some(n) = adults { pairs.append_pair("adult", &n.to_string()); }
    if let Some(n) = rooms { pairs.append_pair("crn", &n.to_string()); }
}

async fn open_session_window(app: AppHandle, target: Option<Url>) -> Result<(), String> {
    let title = if target.is_some() { "携程 · 酒店与房型" } else { "携程 · 登录与账号" };
    let state = app.state::<CtripSession>();
    let _guard = state.0.lock().await;
    if let Some(window) = app.get_webview_window(LOGIN_WINDOW) {
        let _ = window.set_title(title);
        if let Some(url) = target { window.navigate(url).map_err(|_| "无法打开携程酒店详情")?; }
        window.show().map_err(|_| "无法显示携程窗口")?;
        window.set_focus().map_err(|_| "无法切换到携程窗口")?;
        return Ok(());
    }
    let directory = profile_directory(&app)?;
    fs::create_dir_all(&directory).map_err(|_| "无法保存携程登录资料")?;
    let popup_app = app.clone();
    let window = WebviewWindowBuilder::new(&app, LOGIN_WINDOW, WebviewUrl::External(target.unwrap_or_else(|| Url::parse(HOME).unwrap())))
        .title(title)
        .data_directory(directory).inner_size(1120., 800.).min_inner_size(850., 600.)
        .on_navigation(|url| url.scheme() == "https" && is_ctrip(url) && url.username().is_empty() && url.password().is_none())
        .on_new_window(move |url, _| {
            if url.scheme() == "https" && is_ctrip(&url) && url.username().is_empty() && url.password().is_none() {
                if let Some(window) = popup_app.get_webview_window(LOGIN_WINDOW) { let _ = window.navigate(url); }
            }
            NewWindowResponse::Deny
        })
        .build().map_err(|error| format!("无法打开携程登录窗口：{error}"))?;
    // Retain session cookies while the app is running; persistent cookies are managed by WebView2.
    let retained_window = window.clone();
    let event_app = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = retained_window.hide();
            if let Some(main) = event_app.get_webview_window("main") { let _ = main.emit("ctrip-login-closed", ()); }
        }
    });
    Ok(())
}

/// Boolean-only check against WebView2's native cookie store (includes HttpOnly `cticket`).
/// Never logs, stores, or returns cookie values.
async fn has_ctrip_auth_cookie(window: &tauri::WebviewWindow) -> bool {
    let w = window.clone();
    tokio::task::spawn_blocking(move || {
        let Ok(url) = Url::parse(HOME) else { return false; };
        let Ok(cookies) = w.cookies_for_url(url) else { return false; };
        cookies.iter().any(|c| match c.name() {
            "cticket" => c.value().trim().len() >= 12,
            "login_uid" => c.value().trim().len() >= 4,
            "AHeadUserInfo" => c.value().split('&').any(|part| {
                part.strip_prefix("UserName=").is_some_and(|v| !v.trim().is_empty())
            }),
            _ => false,
        })
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub async fn get_ctrip_session(app: AppHandle, check: bool) -> Result<Value, String> {
    if crate::background_qa::settings(&app).is_some() { return Ok(cached_status(None, false, "0")); }
    if !check { return read_status(&app); }
    if !profile_directory(&app)?.exists() { return read_status(&app); }
    let state = app.state::<CtripSession>();
    let _guard = state.1.lock().await;
    let label = format!("ctrip-check-{}", NEXT_CHECK.fetch_add(1, Ordering::Relaxed));
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(Url::parse(HOME).unwrap()))
        .title("拾途 · 检查携程登录状态").data_directory(profile_directory(&app)?)
        .visible(false).focused(false).skip_taskbar(true).inner_size(1280., 850.)
        .on_navigation(|url| url.scheme() == "https" && is_ctrip(url))
        .build().map_err(|_| "无法检查携程登录状态，请重新打开携程窗口")?;
    let started = Instant::now();
    let mut status = "unknown".to_string();
    let mut stable = 0;
    while started.elapsed() < Duration::from_secs(20) {
        sleep(Duration::from_millis(750)).await;
        // This script returns fixed status labels only: no account text, form values or cookies.
        if let Ok(value) = crate::research::evaluate(&window, include_str!("browser/ctrip-status.js")).await {
            if let Some(current) = value["status"].as_str().filter(|value| ["signed_in", "signed_out", "needs_verification", "unknown"].contains(value)) {
                if current == status { stable += 1; } else { stable = 0; }
                status = current.to_string();
                // The server HTML initially says "login" even for signed-in users;
                // wait for Ctrip's account widget to finish its own session check.
                let minimum_wait = if status == "signed_out" { 8 } else { 2 };
                if status != "unknown" && stable >= 1 && value["ready"] == "complete" && started.elapsed() >= Duration::from_secs(minimum_wait) { break; }
                if status == "unknown" && stable >= 2 && value["ready"] == "complete" && started.elapsed() >= Duration::from_secs(3)
                    && has_ctrip_auth_cookie(&window).await
                {
                    status = "signed_in".to_string();
                    break;
                }
            }
        }
    }
    let _ = window.close();
    let response = json!({ "status": status, "checkedAt": crate::research::chrono_time(), "persistent": true, "stale": false });
    fs::write(status_file(&app)?, serde_json::to_vec(&response).map_err(|_| "登录状态格式无效")?).map_err(|_| "无法保存登录检查结果")?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    #[test]
    fn transport_profile_only_for_public_search() {
        for route in ["https://trains.ctrip.com/TrainBooking/Search.aspx?day=2026-12-22", "https://flights.ctrip.com/online/list/oneway-nkg-ckg"] {
            assert!(transport_search(&Url::parse(route).unwrap()));
        }
        for route in ["https://trains.ctrip.com/order", "https://flights.ctrip.com/online/list/oneway-nkg-ckg/checkout", "https://trains.ctrip.com.evil.example/TrainBooking/Search.aspx", "http://trains.ctrip.com/TrainBooking/Search.aspx"] {
            assert!(!transport_search(&Url::parse(route).unwrap()));
        }
    }
    use super::*;
    #[test]
    fn query_replaces_stale_dates_and_occupancy_together() {
        let mut url = Url::parse("https://hotels.ctrip.com/hotels/123.html?checkin=2026-12-20&checkout=2026-12-21&adults=2&crn=3").unwrap();
        let query = serde_json::json!({"checkIn":"2026-12-22","checkOut":"2026-12-24","adults":1,"rooms":1});
        attach_hotel_query(&mut url, Some(&query));
        assert_eq!(url.query(), Some("checkin=2026-12-22&checkout=2026-12-24&adult=1&crn=1"));
    }
    #[test]
    fn session_is_only_used_for_public_https_hotel_pages() {
        for url in ["https://hotels.ctrip.com/", "https://hotels.ctrip.com/hotels/123.html?checkin=2026-11-06"] { assert!(uses_session(&Url::parse(url).unwrap()), "{url}"); }
        for url in ["http://hotels.ctrip.com/", "https://hotels.ctrip.com.evil.example/", "https://passport.ctrip.com/user/login", "https://my.ctrip.com/", "https://hotels.ctrip.com/order/123", "https://hotels.ctrip.com/payment/123", "https://you.ctrip.com/"] { assert!(!uses_session(&Url::parse(url).unwrap()), "{url}"); }
        assert!(is_private_page(&Url::parse("https://passport.ctrip.com/user/login").unwrap()));
    }
    #[test]
    fn mobile_property_links_share_desktop_login_profile_without_private_redirects() {
        for (host, id) in [("wap.ctrip.com", "118338405"), ("m.ctrip.com", "106550061"), ("mm.ctrip.com", "968377")] {
            let input = Url::parse(&format!("https://{host}/html5/hotel/hoteldetail/{id}.html?checkInDate=2026-11-10&checkOutDate=2026-11-13&adults=1&redirect=https://passport.ctrip.com#private")).unwrap();
            assert!(uses_session(&input));
            assert_eq!(session_hotel_url(&input).unwrap().as_str(), format!("https://hotels.ctrip.com/hotels/{id}.html?checkin=2026-11-10&checkout=2026-11-13&adults=1"));
        }
        for value in ["https://m.ctrip.com/html5/hotel/hoteldetail/123.html/booking", "https://m.ctrip.com/html5/hotel/hoteldetail/123.html.evil", "https://m.ctrip.com/orders/123", "https://m.ctrip.com/login", "https://m.ctrip.com/html5/hotel/hoteldetail/123.html?x=1@evil", "https://m.ctrip.com.evil.example/html5/hotel/hoteldetail/123.html", "https://user:secret@m.ctrip.com/html5/hotel/hoteldetail/123.html"] {
            let url = Url::parse(value).unwrap();
            if value.contains("?x=") { assert_eq!(session_hotel_url(&url).unwrap().query(), None); }
            else { assert!(!uses_session(&url), "{value}"); }
        }
    }
    #[test]
    fn cached_checks_are_retained_instead_of_reset_to_unchecked() {
        for status in ["signed_in", "signed_out", "needs_verification", "unknown"] {
            let saved = json!({"status": status, "checkedAt": "1000"});
            let value = cached_status(Some(&saved), true, "1010");
            assert_eq!(value["status"], status);
            assert_eq!(value["checkedAt"], "1000");
            assert_eq!(value["stale"], false);
            assert_eq!(cached_status(Some(&saved), true, "1400")["stale"], true);
        }
        assert_eq!(cached_status(None, true, "1000")["status"], "unchecked");
        let saved = json!({"status": "signed_in", "checkedAt": "1000"});
        assert_eq!(cached_status(Some(&saved), false, "1010")["status"], "not_connected");
    }
}
