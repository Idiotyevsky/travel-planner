//! The reader keeps its original WebView, navigation policy and data directory.
//! Only its native child surface moves. No remote URL is loaded into main.
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone, Copy, Deserialize, PartialEq, Debug)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Display {
    Hidden,
    Embedded(Bounds),
    External,
}

#[derive(Clone, Default)]
pub struct Gate {
    paused: Arc<AtomicBool>,
    reset: Arc<AtomicBool>,
    attention: Arc<AtomicBool>,
}
impl Gate {
    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::Acquire)
    }
    /// True when the page shows a login wall or human verification the user should handle.
    pub fn attention(&self) -> bool {
        self.attention.load(Ordering::Acquire)
    }
    pub fn flag_attention(&self, value: bool) {
        self.attention.store(value, Ordering::Release);
    }
    pub fn reset(&self) -> bool {
        self.reset.swap(false, Ordering::AcqRel)
    }
    fn set(&self, paused: bool) {
        if paused {
            self.reset.store(true, Ordering::Release);
        } else {
            self.attention.store(false, Ordering::Release);
        }
        self.paused.store(paused, Ordering::Release);
    }
}

struct Page {
    run: String,
    label: String,
    host: String,
    gate: Gate,
    display: Display,
    closed: bool,
}
#[derive(Default)]
pub struct Dock(Mutex<Vec<Page>>);
impl Dock {
    pub fn register(&self, run: &str, label: &str, host: String) -> Gate {
        let gate = Gate::default();
        if let Ok(mut pages) = self.0.lock() {
            pages.push(Page {
                run: run.into(),
                label: label.into(),
                host,
                gate: gate.clone(),
                display: Display::Hidden,
                closed: false,
            });
        }
        gate
    }
    pub fn close_external(&self, label: &str) {
        if let Ok(mut pages) = self.0.lock() {
            if let Some(page) = pages.iter_mut().find(|p| p.label == label) {
                page.closed = true;
                page.gate.set(false);
            }
        }
    }
    pub fn remove(&self, label: &str) {
        if let Ok(mut pages) = self.0.lock() {
            pages.retain(|p| p.label != label);
        }
    }
}

#[cfg(windows)]
async fn display(
    main: &WebviewWindow,
    reader: &WebviewWindow,
    mode: Display,
    manual: bool,
) -> Result<(), String> {
    use windows::Win32::{
        Foundation::{HWND, RECT},
        UI::{Input::KeyboardAndMouse::EnableWindow, WindowsAndMessaging::*},
    };
    let host = reader.hwnd().map_err(|e| e.to_string())?.0 as usize;
    let main_hwnd = main.hwnd().map_err(|e| e.to_string())?.0 as usize;
    // Desktop sites are laid out for ~1240 CSS px. Scale them down into a narrow stage so the
    // price table is fully visible instead of a cropped header. Full size elsewhere.
    let scale = main.scale_factor().unwrap_or(1.0).max(0.5);
    let zoom = match mode {
        Display::Embedded(b) => ((b.width as f64 / scale) / 1240.0).clamp(0.5, 1.0),
        _ => 1.0,
    };
    if !matches!(mode, Display::External) {
        let _ = reader.hide();
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    reader
        .with_webview(move |view| {
            // WebView2 COM calls must run on the window thread. Only move the
            // dedicated Wry child, never either top-level window.
            let apply = || -> Result<(), String> {
                unsafe {
                    let controller = view.controller();
                    let mut child = HWND::default();
                    controller
                        .ParentWindow(&mut child)
                        .map_err(|e| e.to_string())?;
                    let original = HWND(host as _);
                    let target = HWND(main_hwnd as _);
                    let parent = GetParent(child).map_err(|e| e.to_string())?;
                    if child == original
                        || child == target
                        || (parent != original && parent != target)
                    {
                        return Err("当前浏览器不支持内嵌，请使用独立窗口".into());
                    }
                    let (dest, x, y, w, h) = match mode {
                        Display::Embedded(b) => {
                            let mut rect = RECT::default();
                            GetClientRect(target, &mut rect).map_err(|e| e.to_string())?;
                            if b.x < 0
                                || b.y < 0
                                || b.width < 160
                                || b.height < 100
                                || b.x.saturating_add(b.width) > rect.right + 2
                                || b.y.saturating_add(b.height) > rect.bottom + 2
                            {
                                return Err("网页区域超出窗口".into());
                            }
                            (target, b.x, b.y, b.width, b.height)
                        }
                        _ => {
                            let mut rect = RECT::default();
                            GetClientRect(original, &mut rect).map_err(|e| e.to_string())?;
                            (original, 0, 0, rect.right, rect.bottom)
                        }
                    };
                    if parent != dest {
                        SetParent(child, Some(dest)).map_err(|e| e.to_string())?;
                    }
                    let _ = EnableWindow(child, manual);
                    SetWindowPos(
                        child,
                        Some(HWND_TOP),
                        x,
                        y,
                        w,
                        h,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| e.to_string())?;
                    let _ = controller.SetZoomFactor(zoom);
                    controller
                        .SetBounds(RECT {
                            left: 0,
                            top: 0,
                            right: w,
                            bottom: h,
                        })
                        .map_err(|e| e.to_string())?;
                    controller
                        .SetIsVisible(mode != Display::Hidden)
                        .map_err(|e| e.to_string())?;
                    let _ = controller.NotifyParentWindowPositionChanged();
                    Ok(())
                }
            };
            let _ = tx.send(apply());
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "调查页面已关闭".to_string())??;
    if mode == Display::External {
        reader.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[cfg(not(windows))]
async fn display(
    _: &WebviewWindow,
    reader: &WebviewWindow,
    mode: Display,
    _: bool,
) -> Result<(), String> {
    match mode {
        Display::Hidden => reader.hide(),
        Display::External => reader.show(),
        _ => return Err("请使用独立窗口".into()),
    }
    .map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Status {
    label: String,
    host: String,
    manual: bool,
    external: bool,
    embedded: bool,
    closed: bool,
    attention: bool,
}

#[tauri::command]
pub async fn research_dock(
    app: AppHandle,
    window: WebviewWindow,
    run_id: String,
    mode: String,
    bounds: Option<Bounds>,
    takeover: Option<String>,
) -> Result<Option<Status>, String> {
    if window.label() != "main" {
        return Err("仅可在主窗口查看调查".into());
    }
    // A settings probe or unrelated ad hoc lookup has no planning lease.
    if run_id.is_empty() {
        return Ok(None);
    }
    let dock = app.state::<Dock>();
    let (label, host, gate, next, previous, manual, changed, closed, attention) = {
        let mut pages = dock.0.lock().map_err(|_| "调查窗口暂不可用")?;
        let Some(page) = pages.iter_mut().find(|p| p.run == run_id) else {
            return Ok(None);
        };
        let closed = std::mem::take(&mut page.closed);
        let next = match mode.as_str() {
            "external" if closed => Display::Hidden,
            "embedded" => bounds.map(Display::Embedded).unwrap_or(Display::Hidden),
            "external" => Display::External,
            _ => Display::Hidden,
        };
        let manual = !closed && takeover.as_deref() == Some(&page.label) && mode != "off";
        let changed = page.display != next || page.gate.paused() != manual;
        let previous = page.display;
        page.display = next;
        if manual {
            page.gate.set(true);
        }
        (
            page.label.clone(),
            page.host.clone(),
            page.gate.clone(),
            next,
            previous,
            manual,
            changed,
            closed,
            page.gate.attention(),
        )
    };
    if changed {
        let Some(reader) = app.get_webview_window(&label) else {
            return Ok(None);
        };
        if let Err(e) = display(&window, &reader, next, manual).await {
            if let Ok(mut pages) = dock.0.lock() {
                if let Some(p) = pages.iter_mut().find(|p| p.label == label) {
                    p.display = previous;
                }
            }
            gate.set(false);
            return Err(e);
        }
        if !manual {
            gate.set(false);
        }
    }
    Ok(Some(Status {
        label,
        host,
        manual,
        closed,
        external: next == Display::External,
        embedded: matches!(next, Display::Embedded(_)),
        attention: attention && !manual,
    }))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[cfg(feature = "native-dock-test")]
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    #[test]
    fn independent_reader_gates() {
        let dock = Dock::default();
        let first = dock.register("one", "a", "a.example".into());
        let second = dock.register("two", "b", "b.example".into());
        first.set(true);
        assert!(first.paused());
        assert!(!second.paused());
        dock.close_external("a");
        assert!(!first.paused());
        assert!(first.reset());
        assert!(!first.reset());
        dock.remove("a");
        assert_eq!(dock.0.lock().unwrap()[0].label, "b");
    }

    #[test]
    #[cfg(feature = "native-dock-test")]
    #[ignore = "Requires a Windows WebView2 desktop session"]
    fn native_dock_roundtrip() {
        let app = tauri::Builder::default()
            .any_thread()
            .build(tauri::generate_context!())
            .unwrap();
        let handle = app.handle().clone();
        let (send, recv) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let test = || -> Result<(), String> {
                let dir =
                    std::env::temp_dir().join(format!("shitu-dock-test-{}", std::process::id()));
                let build = |label: &str| {
                    WebviewWindowBuilder::new(
                        &handle,
                        label,
                        WebviewUrl::External("about:blank".parse().unwrap()),
                    )
                    .visible(false)
                    .inner_size(1000., 700.)
                    .data_directory(dir.clone())
                    .build()
                    .map_err(|e| e.to_string())
                };
                let main = build("main")?;
                let reader = build("research-test")?;
                tauri::async_runtime::block_on(async {
                    let rect = Bounds {
                        x: 300,
                        y: 110,
                        width: 540,
                        height: 350,
                    };
                    display(&main, &reader, Display::Embedded(rect), false).await?;
                    display(
                        &main,
                        &reader,
                        Display::Embedded(Bounds { width: 400, ..rect }),
                        true,
                    )
                    .await?;
                    display(&main, &reader, Display::Hidden, false).await?;
                    let val = crate::research::evaluate(&reader, "({ok: true})").await?;
                    if val["ok"] != true {
                        return Err("reader lost after detach".into());
                    }
                    Ok(())
                })
            };
            let result = test();
            let _ = send.send(result);
            handle.exit(0);
        });
        app.run_return(|_, _| {});
        recv.recv().unwrap().unwrap();
    }
}
