use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const MAX_AMOUNT: u64 = 1_000_000_000;
const LEDGER_SCHEMA_VERSION: u64 = 3;
const IDENTITY_FIELDS: &[&str] = &["key", "bookingId", "category", "title", "detail"];

fn list(value: &Value) -> &[Value] { value.as_array().map(Vec::as_slice).unwrap_or_default() }

fn limited(value: &Value, min: usize, max: usize) -> bool {
    value.as_str().is_some_and(|text| (min..=max).contains(&text.encode_utf16().count()))
}

fn utc_timestamp(value: &Value) -> bool {
    let Some(stamp) = value.as_str().and_then(|text| text.strip_suffix('Z')) else { return false; };
    let (base, millis) = stamp.split_once('.').map_or((stamp, None), |(base, millis)| (base, Some(millis)));
    if !(base.len() == 19 || base.len() == 16 && millis.is_none()) || millis.is_some_and(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit())) { return false; }
    let (Some(date), Some(time)) = (base.get(..10), base.get(11..)) else { return false; };
    if base.as_bytes()[10] != b'T' { return false; }
    let parts = |value: &str, separator, lengths: [usize; 3]| -> Option<Vec<u32>> {
        let fields: Vec<_> = value.split(separator).collect();
        if fields.len() != 3 { return None; }
        fields.iter().zip(lengths).map(|(field, length)| {
            (field.len() == length && field.bytes().all(|byte| byte.is_ascii_digit())).then(|| field.parse().ok()).flatten()
        }).collect()
    };
    let time = if time.len() == 5 { format!("{time}:00") } else { time.to_string() };
    let (Some(date), Some(time)) = (parts(date, '-', [4, 2, 2]), parts(&time, ':', [2, 2, 2])) else { return false; };
    let [year, month, day] = date[..] else { return false; };
    let days = match month {
        2 => if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) { 29 } else { 28 },
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    (1..=days).contains(&day) && time[0] < 24 && time[1] < 60 && time[2] < 60
}

fn canonical_entry(entry: &Value) -> Option<Value> {
    let amount = entry["amountMinor"].as_u64().filter(|amount| (1..=MAX_AMOUNT).contains(amount))?;
    let note = entry["basis"].as_str()?.trim();
    let kind = entry["kind"].as_str()?;
    if !limited(&entry["id"], 1, 100) || !matches!(kind, "refund" | "credit") || note.is_empty()
        || note.encode_utf16().count() > 500 || !utc_timestamp(&entry["recordedAt"]) { return None; }
    Some(json!({"id":entry["id"],"kind":kind,"amountMinor":amount,"basis":note,"recordedAt":entry["recordedAt"]}))
}

fn canonical_record(record: &Value, key: &str) -> Option<Value> {
    let gross = record["amountMinor"].as_u64().filter(|amount| *amount <= MAX_AMOUNT)?;
    if record["key"] != key || !limited(&record["bookingId"], 1, usize::MAX) || !limited(&record["title"], 1, 500)
        || record.get("detail").is_some_and(|detail| !limited(detail, 0, 1200))
        || !matches!(record["category"].as_str(), Some("ticket" | "hotel" | "transport")) || !utc_timestamp(&record["recordedAt"]) { return None; }
    let mut result = Map::new();
    for field in IDENTITY_FIELDS.iter().chain([&"amountMinor", &"recordedAt"]) {
        if let Some(value) = record.get(*field) { result.insert((*field).into(), value.clone()); }
    }
    let mut credits = 0;
    if let Some(entries) = record.get("entries") {
        let entries = entries.as_array().filter(|entries| (1..=50).contains(&entries.len()))?;
        let entries: Vec<Value> = entries.iter().map(canonical_entry).collect::<Option<_>>()?;
        let mut ids = HashSet::new();
        let mut refunds = 0;
        for entry in &entries {
            if !ids.insert(entry["id"].as_str()?) { return None; }
            if entry["kind"] == "refund" { refunds += entry["amountMinor"].as_u64()?; }
            else { credits += entry["amountMinor"].as_u64()?; }
        }
        if refunds > gross { return None; }
        result.insert("entries".into(), Value::Array(entries));
    }
    if credits > 0 {
        let base = record["creditBaseMinor"].as_u64().filter(|base| (credits..=MAX_AMOUNT).contains(base))?;
        result.insert("creditBaseMinor".into(), json!(base));
    } else if gross == 0 || record.get("creditBaseMinor").is_some() { return None; }
    Some(Value::Object(result))
}

fn matches_booking(trip: &Value, record: &Value, key: &str) -> bool {
    let Ok(Value::Array(key)) = serde_json::from_str::<Value>(key) else { return false; };
    if key.len() != 4 || !key[3].is_array() || key[0] != record["bookingId"] || key[1] != record["category"] { return false; }
    let mut matches = list(&trip["plan"]["bookings"]).iter().filter(|booking| booking["id"] == key[0]);
    matches.next().is_some_and(|booking| booking["category"] == key[1] && booking["title"] == key[2]) && matches.next().is_none()
}

pub(super) fn apply(trip: &Value, key: &str, value: Option<&Value>) -> Option<Value> {
    let mut records = list(&trip["bookingPayments"]).to_vec();
    let indices: Vec<_> = records.iter().enumerate().filter(|(_, record)| record["key"] == key).map(|(index, _)| index).collect();
    if indices.len() > 1 { return None; }
    let mut next = trip.clone();
    let update = value.map(|record| canonical_record(record, key)).unwrap_or(Some(Value::Null))?;
    let entries = list(&update["entries"]);
    if let Some(&index) = indices.first() {
        let raw = &records[index];
        let old = canonical_record(raw, key)?;
        let prior_entries = list(&old["entries"]);
        if value.is_none() {
            if !prior_entries.is_empty() && !(old["amountMinor"] == 0 && prior_entries.len() == 1 && prior_entries[0]["kind"] == "credit") { return None; }
            records.remove(index);
        } else {
            if IDENTITY_FIELDS.iter().any(|field| old[*field] != update[*field]) { return None; }
            if old == update { return Some(next); }
            let old_ids: HashSet<_> = prior_entries.iter().filter_map(|entry| entry["id"].as_str()).collect();
            let new_ids: HashSet<_> = entries.iter().filter_map(|entry| entry["id"].as_str()).collect();
            let retained: Vec<_> = prior_entries.iter().filter(|entry| entry["id"].as_str().is_some_and(|id| new_ids.contains(id))).collect();
            let remaining: Vec<_> = entries.iter().filter(|entry| entry["id"].as_str().is_some_and(|id| old_ids.contains(id))).collect();
            if retained != remaining { return None; }
            let delta = prior_entries.len() + entries.len() - retained.len() * 2;
            let gross_unchanged = old["amountMinor"] == update["amountMinor"];
            if delta != usize::from(gross_unchanged) || gross_unchanged && old["recordedAt"] != update["recordedAt"] { return None; }
            if entries.len() > prior_entries.len() && entries.last().and_then(|entry| entry["id"].as_str()).is_some_and(|id| old_ids.contains(id)) { return None; }
            if !old["creditBaseMinor"].is_null() && !update["creditBaseMinor"].is_null() && old["creditBaseMinor"] != update["creditBaseMinor"] { return None; }
            let old_entries: HashMap<_, _> = list(&raw["entries"]).iter().filter_map(|entry| Some((entry["id"].as_str()?, entry))).collect();
            let mut merged = raw.clone();
            let object = merged.as_object_mut()?;
            for field in ["amountMinor", "recordedAt", "creditBaseMinor", "entries"] {
                if let Some(value) = update.get(field) { object.insert(field.into(), value.clone()); } else { object.remove(field); }
            }
            if !entries.is_empty() {
                merged["entries"] = Value::Array(entries.iter().map(|entry| entry["id"].as_str().and_then(|id| old_entries.get(id)).map_or_else(|| entry.clone(), |saved| (*saved).clone())).collect());
            }
            records[index] = merged;
        }
    } else if value.is_some() {
        let starts_with_credit = update["amountMinor"] == 0 && entries.len() == 1 && entries[0]["kind"] == "credit";
        if records.len() >= 200 || !matches_booking(trip, &update, key) || !starts_with_credit && !(update["amountMinor"].as_u64()? > 0 && entries.is_empty()) { return None; }
        records.push(update.clone());
    } else { return Some(next); }
    next["bookingPayments"] = Value::Array(records);
    if !entries.is_empty() {
        next["schemaVersion"] = json!(trip["schemaVersion"].as_u64().unwrap_or(1).max(LEDGER_SCHEMA_VERSION));
    }
    Some(next)
}
