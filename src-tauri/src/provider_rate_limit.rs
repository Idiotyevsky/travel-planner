use serde_json::{json, Value};

const MAX_TIME_MS: u64 = 8_640_000_000_000_000;
const DEFAULT_DELAY_MS: u64 = 1000;

pub fn retry_delay(header: Option<&str>, observed_at: i64) -> u64 {
    let Some(value) = header.map(str::trim).filter(|value| !value.is_empty()) else { return DEFAULT_DELAY_MS; };
    if value.bytes().all(|character| character.is_ascii_digit()) {
        return value.parse::<u64>().unwrap_or(u64::MAX).saturating_mul(1000).min(MAX_TIME_MS);
    }
    chrono::DateTime::parse_from_rfc2822(value).map(|time| time.timestamp_millis().saturating_sub(observed_at).max(0) as u64).unwrap_or(DEFAULT_DELAY_MS)
}

pub fn receipt(error: &Value, observed_at: i64) -> Option<Value> {
    if error["status"] != 429 { return None; }
    let delay = error["retryAfter"].as_u64().unwrap_or(DEFAULT_DELAY_MS);
    let deadline = error["retryAtMs"].as_u64().unwrap_or_else(|| observed_at.max(0) as u64 + delay.min(MAX_TIME_MS)).min(MAX_TIME_MS);
    let message: String = error["error"].as_str().filter(|message| !message.is_empty()).unwrap_or("服务暂时限流，请稍后重试。").chars().take(500).collect();
    Some(json!({"status":429,"error":message,"retryAtMs":deadline}))
}

pub fn deferred(retry_at: i64, now: i64) -> String {
    json!({"status":429,"error":"服务仍在限流等待期，请稍后继续。","code":"rate_limit","dispatchState":"not_admitted",
        "retryAtMs":retry_at,"retryAfter":retry_at.saturating_sub(now).max(0)}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_accepts_seconds_and_an_http_date_without_shortening_the_delay() {
        let observed = 784111774000;
        assert_eq!(retry_delay(Some(" 7 "), observed), 7000);
        assert_eq!(retry_delay(Some("Sun, 06 Nov 1994 08:49:37 GMT"), observed), 3000);
        assert_eq!(retry_delay(Some("Sun, 06 Nov 1994 08:49:37 GMT"), observed + 4000), 0);
        assert_eq!(retry_delay(Some("invalid"), observed), 1000);
        assert_eq!(retry_delay(Some("99999999999999999999999999"), observed), MAX_TIME_MS);
    }
}
