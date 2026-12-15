use serde_json::{json, Value};
use std::{io::{BufRead, Write}, path::PathBuf};
use tauri::{AppHandle, Manager};

pub fn config() -> Result<Option<PathBuf>, Box<dyn std::error::Error>> {
    crate::background_qa::isolated_directory("--qa-public-pages", "shitu-public-pages-", ".shitu-public-pages-qa", b"anonymous public page acceptance\n")
}

fn date(value: &Value) -> Option<&str> {
    let value = value.as_str()?;
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' || !bytes.iter().enumerate().all(|(i, byte)| i == 4 || i == 7 || byte.is_ascii_digit()) {
        return None;
    }
    let year: u32 = value[..4].parse().ok()?;
    let month: usize = value[5..7].parse().ok()?;
    let day: u32 = value[8..].parse().ok()?;
    let days = [31, if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let max = days.get(month.checked_sub(1)?)?;
    (year >= 2020 && (1..=*max).contains(&day)).then_some(value)
}

fn sample_url(id: &str, input: &Value) -> Option<String> {
    Some(match id {
        "palace" => "https://www.dpm.org.cn/singles_detail/257830.html".into(),
        "coach" => "https://jtw.sh.gov.cn/xwfb2/20250117/31bb2c9986bc49d8b1a00072dbfc05d2.html".into(),
        "ferry" => "https://www.shanghai.gov.cn/nw17239/20260923/561e19bf5ce140c3a83d80cea944f00f.html".into(),
        "hotel" => {
            let from = date(&input["checkIn"])?;
            let to = date(&input["checkOut"])?;
            if from >= to { return None; }
            format!("https://hotels.ctrip.com/hotels/968377.html?checkin={from}&checkout={to}&adult=2&crn=1")
        }
        _ => return None,
    })
}

pub fn start(app: &AppHandle, directory: PathBuf) {
    app.manage(crate::research::ResearchBrowser::new(Some(directory.join("webview"))));
    let app = app.clone();
    std::thread::spawn(move || {
        let mut attempted = std::collections::HashSet::new();
        for line in std::io::stdin().lock().lines().map_while(Result::ok).take(4) {
            let Ok(input) = serde_json::from_str::<Value>(&line) else { break; };
            let id = input["case"].as_str().unwrap_or_default();
            let result = match sample_url(id, &input) {
                Some(url) if attempted.insert(id.to_owned()) => tauri::async_runtime::block_on(crate::research::read_page(&app, &url, None)),
                _ => Err("验收只读取预设的公开页面，每页一次".into()),
            };
            let response = match result {
                Ok(data) => json!({"case": id, "data": data}),
                Err(error) => json!({"case": id, "error": error}),
            };
            let mut output = std::io::stdout().lock();
            if writeln!(output, "{response}").and_then(|_| output.flush()).is_err() { break; }
        }
        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_fixture_date_and_refuses_arbitrary_pages() {
        assert!(sample_url("https://example.com", &json!({})).is_none());
        assert!(sample_url("hotel", &json!({"checkIn":"2026-02-30","checkOut":"2026-03-03"})).is_none());
        assert!(sample_url("hotel", &json!({"checkIn":"2026-02-28&adult=1","checkOut":"2026-03-03"})).is_none());
        assert!(sample_url("hotel", &json!({"checkIn":"2026-02-28","checkOut":"2026-02-28"})).is_none());
        assert!(sample_url("hotel", &json!({"checkIn":"2028-02-29","checkOut":"2028-03-02"})).is_some());
    }
}
