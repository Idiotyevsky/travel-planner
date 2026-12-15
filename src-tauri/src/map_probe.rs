use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{Listener, Manager};

// Private tool-bridge validation only. Credentials stay inside the application's renderer.
pub async fn check(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    let parts = payload["parts"].as_array().ok_or("缺少公开验证轨迹")?;
    if parts.len() > 2000 || parts.iter().any(|part| part["path"].as_array().is_none_or(|path| path.len() < 2 || path.len() > 30000)) { return Err("验证轨迹格式无效".into()); }
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "验证时间不可用")?.as_micros();
    let event = format!("shitu-map-probe-{nonce}");
    let (send, receive) = tokio::sync::oneshot::channel::<Value>();
    let sender = Arc::new(Mutex::new(Some(send)));
    let listener = app.listen(event.clone(), move |event| { if let Ok(value) = serde_json::from_str::<Value>(event.payload()) { if let Ok(mut sender) = sender.lock() { if let Some(sender) = sender.take() { let _ = sender.send(value); } } } });
    let script = include_str!("map_probe.js").replace("__PROBE_PAYLOAD__", &json!({"event": event, "parts": parts}).to_string());
    let result = match app.get_webview_window("main") {
        Some(window) => match window.eval(script) {
            Ok(_) => match tokio::time::timeout(std::time::Duration::from_secs(40), receive).await { Ok(Ok(value)) => Ok(value), _ => Err("地图渲染验证超时".into()) },
            Err(_) => Err("无法启动地图渲染验证".into()),
        },
        None => Err("应用窗口尚未就绪".into()),
    };
    app.unlisten(listener); result
}
