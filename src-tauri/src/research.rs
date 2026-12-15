use reqwest::Url;
use serde_json::{json, Value};
use std::{collections::HashSet, net::IpAddr, path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}}, time::Duration};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::{sync::{Mutex as AsyncMutex, Semaphore, oneshot}, time::{sleep, timeout, Instant}};

pub struct ResearchBrowser {
    ctrip_requests: AsyncMutex<()>,
    public_permits: Arc<Semaphore>,
    isolated_profile: Option<PathBuf>,
}

impl ResearchBrowser {
    pub fn new(isolated_profile: Option<PathBuf>) -> Self {
        Self { ctrip_requests: AsyncMutex::new(()), public_permits: Arc::new(Semaphore::new(3)), isolated_profile }
    }
}
static NEXT_PAGE: AtomicU64 = AtomicU64::new(1);

pub fn public_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "网页地址格式不正确")?;
    if !["http", "https"].contains(&url.scheme()) || !url.username().is_empty() || url.password().is_some() { return Err("只支持不含账号密码的公开 HTTP/HTTPS 网页".into()); }
    let host = url.host_str().ok_or("网页缺少域名")?.to_lowercase();
    let host = host.trim_matches(['[', ']']).trim_end_matches('.');
    if host == "localhost" || host.ends_with(".local") || host.ends_with(".internal") || !host.contains('.') && !host.contains(':') { return Err("网页工具仅访问公开互联网地址".into()); }
    if let Ok(ip) = host.parse::<IpAddr>() {
        let private = match ip {
            IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast() || ip.is_multicast() || ip.octets()[0] == 0 || ip.octets()[0] >= 224,
            IpAddr::V6(ip) => ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || ip.segments()[0] & 0xfe00 == 0xfc00 || ip.segments()[0] & 0xffc0 == 0xfe80 || ip.to_ipv4_mapped().is_some(),
        };
        if private { return Err("网页工具不访问本机或私有网络".into()); }
    }
    Ok(url)
}

pub(crate) async fn validated_public_url(value: &str) -> Result<Url, String> {
    let url = public_url(value)?;
    let host = url.host_str().ok_or("网页缺少域名")?.trim_matches(['[', ']']);
    let addresses = timeout(Duration::from_secs(5), tokio::net::lookup_host((host, url.port_or_known_default().unwrap_or(443)))).await
        .map_err(|_| "网页域名解析超时")?.map_err(|_| "网页域名暂时无法访问")?.collect::<Vec<_>>();
    if addresses.is_empty() || addresses.iter().any(|address| {
        let value = match address.ip() { IpAddr::V4(ip) => format!("http://{ip}/"), IpAddr::V6(ip) => format!("http://[{ip}]/") };
        public_url(&value).is_err()
    }) { return Err("网页工具不访问解析到本机或私有网络的域名".into()); }
    Ok(url)
}

const SNAPSHOT: &str = include_str!("browser/snapshot.js");
const IMAGE_EXTRACTOR: &str = include_str!("browser/images.js");

pub(crate) async fn evaluate(window: &WebviewWindow, script: &str) -> Result<Value, String> {
    let (sender, receiver) = oneshot::channel();
    let sender = Arc::new(Mutex::new(Some(sender)));
    window.eval_with_callback(script, move |result| {
        if let Ok(mut sender) = sender.lock() { if let Some(sender) = sender.take() { let _ = sender.send(result); } }
    }).map_err(|_| "无法读取浏览器中的网页")?;
    let raw = timeout(Duration::from_secs(4), receiver).await.map_err(|_| "网页正文读取超时")?.map_err(|_| "网页读取中断")?;
    serde_json::from_str(&raw).map_err(|_| "浏览器没有返回可读取的网页正文".into())
}

struct CloseResearchWindow(WebviewWindow);
impl Drop for CloseResearchWindow {
    fn drop(&mut self) { let _ = self.0.close(); }
}

pub async fn read_page(app: &AppHandle, value: &str, hotel_query: Option<&Value>) -> Result<Value, String> {
    let original = validated_public_url(value).await?;
    let mut url = if let Some(mapped) = crate::ctrip::session_hotel_url(&original) {
        if mapped.host_str() != original.host_str() { validated_public_url(mapped.as_str()).await? } else { mapped }
    } else { original };
    if crate::ctrip::uses_session(&url) {
        if let Some(hq) = hotel_query.and_then(|v| v.as_object()) {
            let has_checkin = url.query_pairs().any(|(k, _)| k.eq_ignore_ascii_case("checkin"));
            let has_checkout = url.query_pairs().any(|(k, _)| k.eq_ignore_ascii_case("checkout"));
            if !has_checkin || !has_checkout {
                if let (Some(ci), Some(co)) = (hq.get("checkIn").and_then(|v| v.as_str()), hq.get("checkOut").and_then(|v| v.as_str())) {
                    if !ci.is_empty() && !co.is_empty() {
                        let mut qp = url.query_pairs_mut();
                        if !has_checkin { qp.append_pair("checkin", ci); }
                        if !has_checkout { qp.append_pair("checkout", co); }
                        if let Some(adults) = hq.get("adults").and_then(|v| v.as_u64()) {
                            qp.append_pair("adult", &adults.to_string());
                        }
                        if let Some(rooms) = hq.get("rooms").and_then(|v| v.as_u64()) {
                            qp.append_pair("crn", &rooms.to_string());
                        }
                    }
                }
            }
        }
    }
    if crate::ctrip::is_private_page(&url) { return Err("网页工具只读取酒店公开资料，不读取携程登录表单、账号、订单或付款页面。请在设置中手动完成携程登录。".into()); }
    let uses_ctrip_session = crate::ctrip::uses_session(&url);
    let state = app.state::<ResearchBrowser>();
    let _ctrip_guard = if uses_ctrip_session { Some(state.ctrip_requests.lock().await) } else { None };
    let _public_permit = if !uses_ctrip_session {
        Some(state.public_permits.clone().acquire_owned().await.map_err(|_| "网页读取通道暂不可用")?)
    } else { None };
    let label = format!("research-{}", NEXT_PAGE.fetch_add(1, Ordering::Relaxed));
    let allowed = Arc::new(Mutex::new(HashSet::from([url.origin().ascii_serialization()])));
    let redirect = Arc::new(Mutex::new(None::<Url>));
    let navigation_allowed = allowed.clone(); let pending_redirect = redirect.clone();
    // Remote pages have no app capabilities or access to stored credentials.
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title("拾途 · 网页资料读取")
        .visible(false).focused(false).skip_taskbar(true).inner_size(1280., 850.)
        .on_navigation(move |url| {
            if public_url(url.as_str()).is_err() || crate::ctrip::is_private_page(url) || uses_ctrip_session && !crate::ctrip::uses_session(url) { return false; }
            if navigation_allowed.lock().is_ok_and(|origins| origins.contains(&url.origin().ascii_serialization())) { return true; }
            // The navigation callback cannot await DNS. Pause the redirect and
            // validate it in the existing reader task before allowing navigation.
            if let Ok(mut pending) = pending_redirect.lock() { *pending = Some(url.clone()); }
            false
        });
    if let Some(profile) = &state.isolated_profile {
        builder = builder.data_directory(profile.clone());
    } else if uses_ctrip_session {
        builder = builder.data_directory(crate::ctrip::profile_directory(app)?);
    }
    let reader = CloseResearchWindow(builder.build().map_err(|error| format!("无法启动网页浏览器：{error}"))?);
    let window = &reader.0;
    let started = Instant::now();
    let deadline = started + Duration::from_secs(if uses_ctrip_session { 15 } else { 14 });
    let mut last_length = 0;
    let mut stable = 0;
    let mut best = None;
    let mut redirects = 0; let mut navigation_error = None;
    let mut inspected_calendar = false;
    let snapshot = format!("(() => {{ {}; return {}; }})()", IMAGE_EXTRACTOR.replace("export function", "function"), SNAPSHOT);
    while Instant::now() < deadline {
        sleep(Duration::from_millis(400)).await;
        let requested = redirect.lock().ok().and_then(|mut pending| pending.take());
        if let Some(target) = requested {
            redirects += 1;
            if redirects > 5 { navigation_error = Some("网页跳转次数过多".to_string()); break; }
            match validated_public_url(target.as_str()).await {
                Ok(target) => {
                    if let Ok(mut origins) = allowed.lock() { origins.insert(target.origin().ascii_serialization()); }
                    best = None; stable = 0; last_length = 0;
                    if window.navigate(target).is_err() { navigation_error = Some("网页跳转未完成".to_string()); break; }
                    continue;
                }
                Err(error) => { navigation_error = Some(error); break; }
            }
        }
        if let Ok(page) = evaluate(window, &snapshot).await {
            if uses_ctrip_session && !inspected_calendar && started.elapsed() >= Duration::from_millis(2200) && page["hotelSelection"]["checkIn"].is_null() {
                inspected_calendar = true;
                let _ = evaluate(window, "(() => { const input=[...document.querySelectorAll('input')].find(e=>/check.?in/i.test(e.id+' '+e.name) && e.getBoundingClientRect().width>0); if(input){input.focus();input.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));input.click();input.parentElement?.click();return {opened:true};}return {opened:false};})()").await;
                stable = 0;
                continue;
            }
            let length = page["content"].as_str().unwrap_or("").chars().count();
            if length >= 80 && public_url(page["url"].as_str().unwrap_or("")).is_ok() {
                if length == last_length { stable += 1; } else { stable = 0; }
                last_length = length;
                let ready = page["ready"] == "complete";
                let media_ready = !uses_ctrip_session || page["images"].as_array().is_some_and(|images| !images.is_empty()) || started.elapsed() >= Duration::from_secs(5);
                let min_wait = Duration::from_millis(if uses_ctrip_session { 2500 } else { 1500 });
                best = Some(page);
                if media_ready && (ready && stable >= 1 && started.elapsed() >= min_wait || stable >= 4) { break; }
            }
        }
    }
    drop(reader);
    if let Some(error) = navigation_error { return Err(error); }
    let mut page = best.ok_or("网页未能加载有效正文，可能需要登录、验证或网站暂不可用")?;
    let title = page["title"].as_str().unwrap_or("").to_lowercase();
    let content = page["content"].as_str().unwrap_or("");
    let head: String = content.chars().take(600).collect();
    let blocked = content.chars().count() < 180
        || content.chars().count() < 2200 && ["登录", "登入", "login", "sign in"].iter().any(|word| title.contains(word))
        || ["人机验证", "安全验证", "访问验证", "access denied", "verify you are human", "just a moment"].iter().any(|word| title.contains(word) || head.to_lowercase().contains(word));
    let requires_ctrip_login = uses_ctrip_session && ["登录后", "登录查看", "请先登录", "登录解锁", "登录看低价", "登录可查看"].iter().any(|word| content.contains(word));
    page["engine"] = json!("Windows WebView2");
    page["blocked"] = json!(blocked);
    page["ctripSessionUsed"] = json!(uses_ctrip_session && state.isolated_profile.is_none());
    if blocked { page["images"] = json!([]); }
    page["queriedAt"] = json!(chrono_time());
    if blocked { page["notice"] = json!("页面需要登录、访问验证或没有有效内容，不能据此确认价格、规则或库存"); }
    else if requires_ctrip_login && state.isolated_profile.is_some() {
        page["notice"] = json!("匿名页面仍有登录价格提示，房价与库存待核对。");
    } else if requires_ctrip_login {
        page["notice"] = json!("本页已使用本机携程浏览资料，仍有登录价格提示；这不等于已确认账号退出，也不能据此推断房价或库存。保留公开资料并继续核查。");
    }
    Ok(page)
}

pub(crate) fn chrono_time() -> String {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs().to_string()).unwrap_or_default()
}

pub async fn search(
    app: &AppHandle,
    client: &reqwest::Client,
    search_provider: &str,
    bocha_key: Option<String>,
    tavily_key: Option<String>,
    deepseek_key: Option<String>,
    payload: &Value,
) -> Result<Value, String> {
    let query = payload["query"].as_str().filter(|query| !query.is_empty() && query.chars().count() <= 128).ok_or("搜索词须为 1～128 字")?;
    let need_content = payload["need_content"].as_bool().unwrap_or(false);
    let mode = if search_provider.is_empty() { "auto" } else { search_provider };
    let mut notices: Vec<String> = Vec::new();

    // 1. Bocha (博查中文搜索)
    if (mode == "bocha" || mode == "auto") && bocha_key.is_some() {
        if let Some(key) = bocha_key {
            match client.post("https://api.bochaai.com/v1/web-search").bearer_auth(key).json(&json!({"query": query, "count": 6, "summary": true})).timeout(Duration::from_secs(25)).send().await {
                Ok(response) if response.status().is_success() => {
                    if let Ok(data) = response.json::<Value>().await {
                        if let Some(items) = data["data"]["webPages"]["value"].as_array() {
                            let results: Vec<Value> = items.iter().filter_map(|item| {
                                let url = item["url"].as_str()?;
                                let title = item["name"].as_str().unwrap_or(url);
                                let summary = item["summary"].as_str().or(item["snippet"].as_str()).unwrap_or("");
                                Some(json!({"title": title, "url": url, "summary": summary, "content": summary}))
                            }).collect();
                            if !results.is_empty() { return Ok(json!({"results": results, "provider": "博查搜索"})); }
                        }
                        notices.push("博查搜索未返回结果".into());
                    }
                }
                Ok(response) => notices.push(format!("博查搜索返回 HTTP {}", response.status().as_u16())),
                Err(_) => notices.push("博查搜索连接失败或超时".into()),
            }
        }
    }

    // 2. Tavily Search
    if (mode == "tavily" || mode == "auto") && tavily_key.is_some() {
        if let Some(key) = tavily_key {
            match client.post("https://api.tavily.com/search").json(&json!({"api_key": key, "query": query, "max_results": 6, "include_raw_content": need_content})).timeout(Duration::from_secs(25)).send().await {
                Ok(response) if response.status().is_success() => {
                    if let Ok(data) = response.json::<Value>().await {
                        if let Some(items) = data["results"].as_array() {
                            let results: Vec<Value> = items.iter().filter_map(|item| {
                                let url = item["url"].as_str()?;
                                let title = item["title"].as_str().unwrap_or(url);
                                let summary = item["content"].as_str().unwrap_or("");
                                let content = item["raw_content"].as_str().unwrap_or(summary);
                                Some(json!({"title": title, "url": url, "summary": summary, "content": content}))
                            }).collect();
                            if !results.is_empty() { return Ok(json!({"results": results, "provider": "Tavily 搜索"})); }
                        }
                        notices.push("Tavily 未返回结果".into());
                    }
                }
                Ok(response) => notices.push(format!("Tavily 返回 HTTP {}", response.status().as_u16())),
                Err(_) => notices.push("Tavily 连接失败或超时".into()),
            }
        }
    }

    // 3. DeepSeek Search (only when primary provider is DeepSeek)
    if let Some(key) = deepseek_key {
        match client.post("https://api.deepseek.com/v1/tools/search").bearer_auth(key).json(&json!({"query": query, "count": 6, "need_content": need_content})).timeout(Duration::from_secs(25)).send().await {
            Ok(response) if response.status().is_success() => {
                if let Ok(mut data) = response.json::<Value>().await {
                    if data["results"].as_array().is_some_and(|results| !results.is_empty()) {
                        data["provider"] = json!("DeepSeek Search"); return Ok(data);
                    }
                    notices.push("DeepSeek Search 没有返回结果".into());
                }
            }
            Ok(response) => notices.push(format!("DeepSeek Search 返回 HTTP {}", response.status().as_u16())),
            Err(_) => notices.push("DeepSeek Search 连接失败或超时".into()),
        }
    }

    // 4. Free public fallback (Bing + DuckDuckGo)
    let provider_error = notices.join("；");
    for base in ["https://www.bing.com/search", "https://html.duckduckgo.com/html/"] {
        let mut url = Url::parse(base).map_err(|_| "搜索地址无效")?;
        url.query_pairs_mut().append_pair("q", query);
        if let Ok(page) = read_page(app, url.as_str(), None).await {
            if page["blocked"] == true { continue; }
            if let Some(results) = page["results"].as_array().filter(|results| !results.is_empty()) {
                return Ok(json!({"results": results, "provider": "本机浏览器搜索", "notice": provider_error}));
            }
        }
    }
    Err(format!("搜索未能取得结果。{provider_error}；本机浏览器搜索也未返回可用结果。已记录失败，可更换关键词或提供官网链接。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn blocks_private_and_credential_urls() {
        for url in ["http://localhost/", "http://localhost./", "http://127.0.0.1/", "http://10.0.0.1/", "http://169.254.169.254/", "http://[::1]/", "https://u:p@example.com/", "file:///c:/test"] { assert!(public_url(url).is_err(), "{url}"); }
        assert!(public_url("https://www.dpm.org.cn/Visit.html").is_ok());
    }
}
