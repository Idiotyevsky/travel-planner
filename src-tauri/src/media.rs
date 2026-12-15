use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::{net::IpAddr, time::Duration};
use tauri::{AppHandle, Manager};
use crate::{image_archive, AppState};

fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast() || ip.is_multicast() || ip.octets()[0] == 0,
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || ip.segments()[0] & 0xfe00 == 0xfc00 || ip.segments()[0] & 0xffc0 == 0xfe80 || ip.to_ipv4_mapped().is_some(),
    }
}
async fn checked_url(value: &str) -> Result<Url, String> {
    let url = crate::research::public_url(value)?;
    let host = url.host_str().ok_or("图片缺少域名")?.trim_matches(['[', ']']);
    let addresses = tokio::net::lookup_host((host, url.port_or_known_default().unwrap_or(443))).await.map_err(|_| "图片域名暂时无法访问")?;
    if addresses.into_iter().any(|address| private_ip(address.ip())) { return Err("不读取私有网络中的图片".into()); }
    Ok(url)
}
async fn image_bytes(client: &Client, value: &str, referer: Option<&str>) -> Result<(Vec<u8>, String), String> {
    let mut url = checked_url(value).await?;
    for _ in 0..5 {
        let mut request = client.get(url.clone()).header("User-Agent", "ShituTravel/0.3.5").timeout(Duration::from_secs(18));
        if let Some(referer) = referer { request = request.header("Referer", referer); }
        let mut response = request.send().await.map_err(|_| "参考图片暂时无法加载")?;
        if response.status().is_redirection() {
            let next = response.headers().get("location").and_then(|value| value.to_str().ok()).ok_or("图片跳转地址无效")?;
            url = checked_url(url.join(next).map_err(|_| "图片地址无效")?.as_str()).await?; continue;
        }
        if !response.status().is_success() { return Err("图片来源暂时拒绝访问，可打开原页面查看".into()); }
        let mime = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_string();
        if !["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].contains(&mime.as_str()) { return Err("来源未返回可展示的照片或导览图".into()); }
        if response.content_length().is_some_and(|length| length > image_archive::MAX_BYTES as u64) { return Err("图片过大，请在来源页查看原图".into()); }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "图片读取中断")? {
            if bytes.len() + chunk.len() > image_archive::MAX_BYTES { return Err("图片过大，请在来源页查看原图".into()); }
            bytes.extend_from_slice(&chunk);
        }
        if image_archive::raster_mime(&bytes) != Some(mime.as_str()) { return Err("图片格式无法识别，请打开来源查看".into()); }
        return Ok((bytes, mime));
    }
    Err("图片跳转次数过多".into())
}
pub fn reference_identity(payload: &Value) -> Result<(Url, Url, String), String> {
    let parse = |key: &str| -> Result<Url, String> {
        let mut url = crate::research::public_url(payload[key].as_str().filter(|value| value.len() <= 8192).ok_or("缺少有效的图片地址或来源")?)?;
        url.set_fragment(None);
        Ok(url)
    };
    let url = parse("url")?;
    let source = parse("sourceUrl")?;
    if crate::ctrip::is_private_page(&source) { return Err("不读取私人账号页面的图片".into()); }
    let observed = payload["observedAt"].as_str().filter(|value| !value.is_empty() && value.len() <= 64);
    if !payload["observedAt"].is_null() && observed.is_none() { return Err("图片观察时间无效".into()); }
    let key = image_archive::identity(url.as_str(), source.as_str(), observed);
    Ok((url, source, key))
}

pub async fn load_image(state: &AppState, payload: &Value) -> Result<Value, String> {
    let (url, source, key) = reference_identity(payload)?;
    {
        let db = state.database.lock().map_err(|_| "图片本机存档不可用")?;
        if let Some(saved) = image_archive::load(&db, &state.image_directory, &key)? { return Ok(saved); }
    }
    if payload["cachedOnly"] == true { return Ok(json!({"dataUrl":null})); }
    let source = checked_url(source.as_str()).await?;
    let (bytes, mime) = image_bytes(&state.client, url.as_str(), Some(source.as_str())).await?;
    let db = state.database.lock().map_err(|_| "图片本机存档不可用")?;
    image_archive::save(&db, &state.image_directory, &key, &bytes, &mime)
}
pub async fn map_tile(app: &AppHandle, client: &Client, payload: &Value) -> Result<Value, String> {
    let z = payload["z"].as_u64().filter(|value| *value <= 18).ok_or("地图层级无效")?;
    let x = payload["x"].as_u64().filter(|value| *value < 1u64 << z).ok_or("地图位置无效")?;
    let y = payload["y"].as_u64().filter(|value| *value < 1u64 << z).ok_or("地图位置无效")?;
    let directory = app.path().app_cache_dir().map_err(|_| "地图缓存不可用")?.join("map-tiles").join(z.to_string());
    let file = directory.join(format!("{x}-{y}.png"));
    if let Ok(metadata) = std::fs::metadata(&file) {
        if metadata.modified().ok().and_then(|time| time.elapsed().ok()).is_some_and(|age| age.as_secs() < 7 * 86400) {
            if let Ok(bytes) = std::fs::read(&file) { return Ok(json!({"dataUrl": format!("data:image/png;base64,{}", STANDARD.encode(bytes))})); }
        }
    }
    let (bytes, mime) = image_bytes(client, &format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png"), None).await?;
    if mime != "image/png" { return Err("地图图块格式不正确".into()); }
    if std::fs::create_dir_all(&directory).is_ok() { let _ = std::fs::write(&file, &bytes); }
    Ok(json!({"dataUrl": format!("data:image/png;base64,{}", STANDARD.encode(bytes))}))
}
