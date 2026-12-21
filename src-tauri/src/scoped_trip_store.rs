use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

use crate::{desktop_planning::Lease, hotel_party, job_queue, trip_store};
#[path = "scoped_booking_ledger.rs"]
mod ledger;

const OUTSIDE_SCOPE: &str = "局部修改超出了允许范围，原行程已保留。";
const COMMON: &[&str] = &["checks", "status", "routeNeedsReview"];
const GEO_FIELDS: &[&str] = &["mapPreparation", "hotelMapPreparation", "research", "apiRuns"];
const HOTEL_PLAN: &[&str] = &["stay", "nightAssignments", "budgetStrategy", "hotelDecision", "hotelDecisions"];
const HOTEL_ACTIVITY: &[&str] = &["title", "description", "location", "bookingId", "sourceIds", "cost"];
const LEGACY_HOTEL_PRICE: &[&str] = &["price", "priceBasis", "priceType", "priceScope", "priceOrigin", "priceIssue", "priceText", "estimate", "hotelQuote", "observedPrice", "policyObservation", "appliesTo", "evidence", "sourceIds", "cancellation", "stayPrices", "comparison"];

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Scope {
    Geography,
    Media { key: String },
    Weather,
    Hotel { booking_id: String, option_index: usize, #[serde(default, skip_serializing_if = "Option::is_none")] segment_key: Option<String> },
    Ledger { key: String },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged)]
enum PathPart { Field(String), Index(usize) }

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SetEdit { path: Vec<PathPart>, value: Value }

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RemoveEdit { path: Vec<PathPart>, remove: bool }

#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged)]
enum Edit { Set(SetEdit), Remove(RemoveEdit) }

impl Edit {
    fn path(&self) -> &[PathPart] { match self { Self::Set(edit) => &edit.path, Self::Remove(edit) => &edit.path } }
    fn value(&self) -> Option<&Value> { match self { Self::Set(edit) => Some(&edit.value), Self::Remove(_) => None } }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change { trip_id: String, command_id: String, base_updated_at: String, scope: Scope, edits: Vec<Edit> }

#[derive(Debug, Serialize)]
pub struct Receipt { trip: Value, revision: i64 }

#[derive(Debug, Serialize)]
pub struct Failure { pub code: &'static str, error: String, retryable: bool }

fn failure(code: &'static str, text: impl Into<String>, retryable: bool) -> Failure { Failure { code, error: text.into(), retryable } }
fn storage() -> Failure { failure("trip_scope_storage", "局部修改暂未保存，可重试。", true) }
fn invalid() -> Failure { failure("trip_scope_invalid", OUTSIDE_SCOPE, false) }
fn unauthorized(error: impl Into<String>) -> Failure { failure("trip_scope_unauthorized", error, false) }

fn operation_key(value: &Value) -> bool {
    value.as_str().is_some_and(|key| (1..=160).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || b":_-".contains(&byte)))
}

fn array(value: &Value) -> &[Value] { value.as_array().map(Vec::as_slice).unwrap_or(&[]) }
fn text(value: &Value) -> &str { value.as_str().unwrap_or("") }
fn field(key: &PathPart) -> &str { match key { PathPart::Field(value) => value, PathPart::Index(_) => "" } }
fn without(value: &Value, skipped: &[&str]) -> Map<String, Value> {
    value.as_object().into_iter().flatten().filter(|(key, _)| !skipped.contains(&key.as_str())).map(|(key, value)| (key.clone(), value.clone())).collect()
}
fn stable_segment(segment: &Value) -> String { format!("{}:{}:{}",text(&segment["checkIn"]),text(&segment["checkOut"]),text(&segment["city"])) }
fn same_city(a: &Value, b: &Value) -> bool { text(a).trim().trim_end_matches('市') == text(b).trim().trim_end_matches('市') }
fn on_night(day: &str, segment: &Value) -> bool { day >= text(&segment["checkIn"]) && day < text(&segment["checkOut"]) }
fn checkout(title: &str) -> bool {
    title.contains("退房") || title.contains("离店") || ["取", "拿"].iter().any(|key| title.split_once(key).is_some_and(|(_, after)| after.contains("行李")))
}

fn locked(trip: &Value, id: &Value) -> bool {
    array(&trip["bookedIds"]).contains(id) || array(&trip["bookingPayments"]).iter().any(|payment| &payment["bookingId"] == id)
}

struct StayScope<'a> { segments: &'a [Value], affected: Vec<usize>, booking_id: &'a str, option: usize }

impl<'a> StayScope<'a> {
    fn contains(&self, day: &str, title: &str) -> bool {
        self.segments.is_empty() || self.affected.iter().any(|index| {
            let segment = &self.segments[*index];
            if checkout(title) { day == text(&segment["checkOut"]) } else { on_night(day, segment) }
        })
    }
}

fn hotel_scope<'a>(trip: &'a Value, booking_id: &'a str, option: usize, key: Option<&str>) -> Result<StayScope<'a>, Failure> {
    let plan = &trip["plan"];
    let bookings = array(&plan["bookings"]);
    let booking = bookings.iter().find(|booking| booking["id"] == booking_id && booking["category"] == "hotel").ok_or_else(invalid)?;
    if array(&booking["options"]).get(option).is_none() || locked(trip, &booking["id"]) { return Err(invalid()); }
    let segments = array(&plan["stay"]["segments"]);
    let affected: Vec<usize> = segments.iter().enumerate().filter(|(_, segment)| key.is_none_or(|key| stable_segment(segment) == key)
        && if text(&booking["city"]).is_empty() { segment["bookingId"] == booking_id || segments.len() == 1 } else { same_city(&booking["city"], &segment["city"]) }).map(|(index, _)| index).collect();
    if (!segments.is_empty() || key.is_some()) && affected.is_empty()
        || affected.iter().any(|index| locked(trip, &segments[*index]["bookingId"]))
        || segments.is_empty() && bookings.iter().any(|item| item["category"] == "hotel" && locked(trip, &item["id"])) { return Err(invalid()); }
    Ok(StayScope { segments, affected, booking_id, option })
}

fn matches_stay_price(trip: &Value, rate: &Value, scope: &StayScope<'_>) -> bool {
    let [index] = scope.affected.as_slice() else { return false; };
    let segment = &scope.segments[*index];
    let draft = &trip["draft"];
    let (Some(children), Some(rate_children), Some(travelers)) = (hotel_party::ages(draft.get("childAges")),
        hotel_party::ages(rate.get("childAges")), draft["travelers"].as_u64()) else { return false; };
    let (Some(assigned), Some(quoted)) = (hotel_party::assigned_occupancy(draft), hotel_party::quoted_occupancy(rate)) else { return false; };
    let Some(adults) = travelers.checked_sub(children.len() as u64).filter(|adults| *adults > 0) else { return false; };
    let rooms = if draft["roomCount"].is_null() { Some(travelers.div_ceil(2)) } else { draft["roomCount"].as_u64().filter(|rooms| *rooms > 0) };
    let companions = text(&draft["companions"]);
    let uncertain = children.contains(&-1) || draft.get("childAges").is_none() && ["亲子", "带儿童", "带孩子", "带小孩", "带着儿童", "带着孩子", "带着小孩"].iter().any(|label| companions.contains(label));
    segment["checkIn"].is_string() && segment["checkOut"].is_string()
        && rate["checkIn"] == segment["checkIn"] && rate["checkOut"] == segment["checkOut"]
        && assigned == quoted && children == rate_children && rate.get("partyUnconfirmed") == uncertain.then_some(&Value::Bool(true))
        && rate["adults"].as_u64() == Some(adults) && rooms.is_some_and(|rooms| rate["rooms"].as_u64() == Some(rooms))
}

fn replace_stay_price(trip: &Value, next: &mut Value, edit: &Edit, scope: &StayScope<'_>, booking: usize, room: usize) -> Result<(), Failure> {
    let [rate] = edit.value().and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) else { return Err(invalid()); };
    if !matches_stay_price(trip, rate, scope) || !rate["price"].is_null() && !rate["price"].as_f64().is_some_and(|price| price.is_finite() && price >= 0.0) {
        return Err(invalid());
    }
    let prior = &trip["plan"]["bookings"][booking]["options"][room]["stayPrices"];
    let mut updated: Vec<_> = array(prior).iter().filter(|price| !matches_stay_price(trip, price, scope)).cloned().collect();
    if updated.len() >= 56 { return Err(invalid()); }
    updated.push(rate.clone());
    assign(next, edit.path(), Some(&Value::Array(updated)))
}

fn assign(root: &mut Value, path: &[PathPart], value: Option<&Value>) -> Result<(), Failure> {
    let (key, rest) = path.split_first().ok_or_else(invalid)?;
    if rest.is_empty() {
        match key {
            PathPart::Field(key) => {
                let object = root.as_object_mut().ok_or_else(invalid)?;
                if let Some(value) = value { object.insert(key.clone(), value.clone()); } else { object.remove(key); }
            }
            PathPart::Index(index) => {
                let items = root.as_array_mut().ok_or_else(invalid)?;
                let value = value.ok_or_else(invalid)?;
                if *index == items.len() { items.push(value.clone()); }
                else if let Some(item) = items.get_mut(*index) { *item = value.clone(); } else { return Err(invalid()); }
            }
        }
        return Ok(());
    }
    let child = match key {
        PathPart::Field(key) => {
            let object = root.as_object_mut().ok_or_else(invalid)?;
            if !object.get(key).is_some_and(Value::is_object) && matches!(rest[0], PathPart::Field(_)) { object.insert(key.clone(), json!({})); }
            object.get_mut(key).ok_or_else(invalid)?
        }
        PathPart::Index(index) => root.as_array_mut().and_then(|items| items.get_mut(*index)).ok_or_else(invalid)?,
    };
    assign(child, rest, value)
}

fn lodging(row: &Value) -> bool {
    let label = text(&row["category"]);
    label == "lodging" || !["往返", "跨城", "机票", "高铁", "大交通"].iter().any(|item| label.contains(item))
        && ["酒店", "住宿", "房费", "客房"].iter().any(|item| label.contains(item))
}

fn replace_lodging(plan: &mut Value, edit: &Edit, segmented: bool) -> Result<(), Failure> {
    let rows = edit.value().and_then(Value::as_array).filter(|rows| rows.len() <= 4 && rows.iter().all(lodging)).ok_or_else(invalid)?;
    let current = plan["budget"].as_array_mut().ok_or_else(invalid)?;
    let index = current.iter().position(lodging);
    current.retain(|row| !lodging(row));
    let at = if segmented { current.len() } else { index.unwrap_or(current.len()).min(current.len()) };
    current.splice(at..at, rows.iter().cloned());
    Ok(())
}

fn geography_allowed(trip: &Value, edit: &Edit) -> bool {
    let path = edit.path();
    if path.len() == 1 { return GEO_FIELDS.contains(&field(&path[0])); }
    let (Some(value), [root, key]) = (edit.value(), path) else { return false; };
    match (field(root), key) {
        ("localChange", PathPart::Field(key)) if key == "pending" => {
            let (Some(old), Some(next)) = (trip["localChange"]["pending"].as_array(), value.as_array()) else { return false; };
            next.iter().enumerate().all(|(index, flag)| {
                ["map_connections", "travel_times"].contains(&text(flag)) && old.contains(flag) && !next[..index].contains(flag)
            })
        }
        ("directions", PathPart::Field(key)) => {
            let old = &trip["directions"][key];
            ["ready", "partial", "error"].contains(&text(&value["status"]))
                && value["queriedAt"].as_str().is_some_and(|date| date >= text(&old["queriedAt"]))
                && !(old["status"] == "ready" && value["status"] == "error")
        }
        ("placeLookups", PathPart::Field(_)) => value["checkedAt"].is_string() && value["candidates"].as_array().is_some_and(|items| items.len() <= 10),
        ("routeGuides", PathPart::Field(_)) => value["generatedAt"].is_string() && value["headline"].is_string() && value["legs"].as_array().is_some(),
        ("sources", PathPart::Index(index)) if *index < 200 => match array(&trip["sources"]).get(*index) {
            Some(old) => without(old, &["images", "guideLinks"]) == without(value, &["images", "guideLinks"]),
            None => value["id"].as_str().is_some_and(|id| !id.is_empty()),
        },
        _ => false,
    }
}

fn bounded_text(value: &Value, limit: usize) -> bool {
    value.as_str().is_some_and(|text| text.encode_utf16().count() <= limit)
}

fn timestamp(value: &Value) -> bool {
    value.as_str().is_some_and(|value| (20..=40).contains(&value.len()) && value.contains('T') && value.ends_with('Z'))
}

fn public_media_url(value: &Value) -> Option<reqwest::Url> {
    if !bounded_text(value, 8192) { return None; }
    crate::research::public_url(text(value)).ok().filter(|url| !crate::ctrip::is_private_page(url))
}

fn valid_media_key(key: &str) -> bool {
    key.encode_utf16().count() <= 2048 && ["hotel:", "sight:"].iter().any(|prefix| key.strip_prefix(prefix).is_some_and(|value| !value.is_empty()))
}

fn media_patch_valid(source: &Value) -> bool {
    let images = source.get("images").is_none_or(|value| value.as_array().is_some_and(|rows| rows.len() <= 36 && rows.iter().all(|image| {
        bounded_text(&image["id"], 30) && image.get("caption").is_none_or(|value| bounded_text(value, 200))
            && image.get("kind").is_none_or(|value| ["photo", "map"].contains(&text(value)))
            && public_media_url(&image["url"]).is_some()
            && ["width", "height"].iter().all(|field| image.get(field).is_none_or(|value| value.as_f64().is_some_and(|value| value.is_finite() && value >= 0.0)))
    })));
    let guides = source.get("guideLinks").is_none_or(|value| value.as_array().is_some_and(|rows| rows.len() <= 8 && rows.iter().all(|link|
        bounded_text(&link["title"], 100) && public_media_url(&link["url"]).is_some())));
    images && guides
}

fn media_allowed(trip: &Value, edit: &Edit, target: &str) -> bool {
    let (Some(value), [root, key]) = (edit.value(), edit.path()) else { return false; };
    match (field(root), key) {
        ("mediaLookups", PathPart::Field(key)) if key == target => value.as_object().is_some_and(|value| value.len() == 2)
            && timestamp(&value["checkedAt"]) && text(&value["checkedAt"]) >= text(&trip["mediaLookups"][key]["checkedAt"])
            && bounded_text(&value["message"], 1500),
        ("sources", PathPart::Index(index)) if *index < 200 => {
            if value["kind"] != "web" || value["state"] != "read" || !media_patch_valid(value) { return false; }
            if let Some(old) = array(&trip["sources"]).get(*index) {
                return without(old, &["images", "guideLinks"]) == without(value, &["images", "guideLinks"]);
            }
            let Some(url) = public_media_url(&value["url"]) else { return false; };
            let hotel_url = url.host_str().is_some_and(|host| host == "ctrip.com" || host.ends_with(".ctrip.com"));
            (!target.starts_with("hotel:") || hotel_url) && !text(&value["id"]).is_empty()
                && timestamp(&value["queriedAt"]) && value["title"].is_string() && value["excerpt"].is_string()
                && value.get("content").is_none_or(|value| bounded_text(value, 40000))
                && value.get("engine").is_none_or(Value::is_string) && value.get("hotelContext").is_none() && value.get("places").is_none()
        }
        _ => false,
    }
}

fn weather_allowed(trip: &Value, edit: &Edit) -> bool {
    let (Some(value), [root, PathPart::Index(index)]) = (edit.value(), edit.path()) else { return false; };
    let sources = array(&trip["sources"]);
    let forecast = &value["weatherForecast"];
    let extended = forecast["provider"] == "open_meteo";
    let provider_url = if extended { "https://open-meteo.com/" } else { "https://lbs.amap.com/api/webservice/guide/api-advanced/weatherinfo" };
    if field(root) != "sources" || *index != sources.len() || *index >= 200 || value["kind"] != "weather" || value["state"] != "read"
        || value["url"] != provider_url
        || !text(&value["id"]).starts_with("weather-") || sources.iter().any(|source| source["id"] == value["id"])
        || !timestamp(&value["queriedAt"]) || !bounded_text(&value["title"], 120) || !bounded_text(&value["excerpt"], 200) || !bounded_text(&value["content"], 4000)
        || !timestamp(&forecast["issuedAt"]) || !bounded_text(&forecast["city"], 100)
        || !forecast["adcode"].as_str().is_some_and(|code| code.len() == 6 && code.bytes().all(|value| value.is_ascii_digit())) {
        return false;
    }
    let days = array(&forecast["days"]);
    let mut dates = HashSet::new();
    (1..=if extended { 16 } else { 4 }).contains(&days.len()) && days.iter().all(|day| {
        let date = text(&day["date"]);
        date.len() == 10 && dates.insert(date) && bounded_text(&day["day"], 20) && bounded_text(&day["night"], 20)
            && ["dayTemp", "nightTemp"].iter().all(|key| day[*key].as_i64().is_some_and(|number| (-90..=65).contains(&number)))
    })
}

fn merged_usage<'a>(previous: &'a [Value], owned: &'a Value) -> Vec<&'a Value> {
    let mut merged: Vec<&Value> = Vec::new();
    for run in previous {
        if let Some(current) = merged.iter_mut().find(|current| current["id"] == run["id"]) { *current = run; }
        else { merged.push(run); }
    }
    if let Some(current) = merged.iter_mut().find(|current| current["id"] == owned["id"]) {
        if text(&owned["updatedAt"]) >= text(&current["updatedAt"]) { *current = owned; }
    } else { merged.push(owned); }
    merged.sort_by_key(|run| text(&run["startedAt"]));
    let skip = merged.len().saturating_sub(50);
    merged.into_iter().skip(skip).collect()
}

fn usage_identity(left: &Value, right: &Value) -> bool {
    ["id", "startedAt", "updatedAt"].iter().all(|key| left[key] == right[key])
}

fn usage_merge(trip: &Value, edit: &Edit, kinds: &[&str], checkpoint: Option<&Value>) -> Option<Value> {
    let incoming = edit.value().and_then(Value::as_array).filter(|rows| rows.len() <= 50)?;
    let previous = array(&trip["apiRuns"]);
    // Without a worker the renderer contributes one new or refreshed accounting run.
    let owned = match checkpoint {
        Some(checkpoint) if checkpoint["apiRun"]["id"] == checkpoint["id"] => &checkpoint["apiRun"],
        Some(_) => return None,
        None => {
            let mut changed = incoming.iter().filter(|candidate| !previous.iter().any(|saved| usage_identity(candidate, saved)));
            let owned = changed.next()?;
            if changed.next().is_some() { return None; }
            owned
        }
    };
    if owned["tripId"] != trip["id"] || !kinds.contains(&text(&owned["kind"])) || text(&owned["id"]).is_empty()
        || !timestamp(&owned["startedAt"]) || !timestamp(&owned["updatedAt"])
        || owned["calls"].as_array().is_none_or(|calls| calls.len() > 1000)
    { return None; }
    let merged = merged_usage(previous, owned);
    if merged.len() != incoming.len() || !merged.iter().zip(incoming).all(|(saved, proposed)| {
        usage_identity(saved, proposed) && (!usage_identity(saved, owned) || *saved == proposed)
    }) {
        return None;
    }
    // Reconstruct the merge from existing raw records to preserve older fields.
    Some(Value::Array(merged.into_iter().cloned().collect()))
}

fn appended_sources_unique(prior: &Value, next: &Value) -> bool {
    let previous = array(&prior["sources"]);
    let mut ids: HashSet<&str> = previous.iter().filter_map(|source| source["id"].as_str()).collect();
    array(&next["sources"]).iter().skip(previous.len()).all(|source| ids.insert(text(&source["id"])))
}

fn hotel_allowed(trip: &Value, edit: &Edit, scope: &StayScope<'_>) -> bool {
    let path = edit.path();
    match path {
        [root] => field(root) == "localChange" || field(root) == "lastAdjustment" && edit.value().is_none(),
        [root, part] => field(root) == "plan" && HOTEL_PLAN.contains(&field(part)),
        [root, part, PathPart::Index(index), middle, PathPart::Index(row), leaf] if field(root) == "plan" => match (field(part), field(middle)) {
            ("days", "items") => {
                let day = &trip["plan"]["days"][*index]; let item = &day["items"][*row];
                item["category"] == "hotel" && scope.contains(text(&day["date"]), text(&item["title"])) && HOTEL_ACTIVITY.contains(&field(leaf))
            }
            ("bookings", "options") => {
                let booking = &trip["plan"]["bookings"][*index];
                if booking["category"] != "hotel" || array(&booking["options"]).get(*row).is_none() || locked(trip, &booking["id"]) { return false; }
                let name = field(leaf);
                if name == "selected" { return edit.value().is_some_and(Value::is_boolean); }
                let price_allowed = if scope.segments.is_empty() { LEGACY_HOTEL_PRICE.contains(&name) } else { name == "stayPrices" };
                booking["id"] == scope.booking_id && *row == scope.option && price_allowed
            }
            _ => false,
        },
        _ => false,
    }
}

fn validate_hotel(trip: &Value, next: &Value, scope: &StayScope<'_>) -> Result<(), Failure> {
    let old_plan = &trip["plan"]; let plan = &next["plan"];
    let segments = array(&plan["stay"]["segments"]);
    if segments.len() != scope.segments.len() || without(&old_plan["stay"], &["area", "reason", "nights", "nightlyBudget", "segments"]) != without(&plan["stay"], &["area", "reason", "nights", "nightlyBudget", "segments"]) { return Err(invalid()); }
    for (index, (old, current)) in scope.segments.iter().zip(segments).enumerate() {
        let mut expected = old.clone();
        if scope.affected.contains(&index) {
            expected["bookingId"] = json!(scope.booking_id);
            expected["optionIndex"] = json!(scope.option);
            if let Some(segment) = expected.as_object_mut() { segment.remove("selectionPending"); }
        }
        if &expected != current { return Err(invalid()); }
    }
    let old_nights = array(&old_plan["nightAssignments"]); let nights = array(&plan["nightAssignments"]);
    if old_nights.len() != nights.len() { return Err(invalid()); }
    for (original, next) in old_nights.iter().zip(nights) {
        let mut expected = original.clone();
        if original["kind"] == "hotel" {
            if let Some(window) = scope.affected.iter().map(|index| &scope.segments[*index]).find(|window| on_night(text(&original["date"]), window)) {
                expected["bookingId"] = json!(scope.booking_id); expected["city"] = window["city"].clone();
            }
        }
        if &expected != next { return Err(invalid()); }
    }
    for (old, booking) in array(&old_plan["bookings"]).iter().zip(array(&plan["bookings"])) {
        if booking["category"] != "hotel" { continue; }
        for (index, option) in array(&booking["options"]).iter().enumerate() {
            let selected = option["selected"].as_bool().unwrap_or(false);
            let target = booking["id"] == scope.booking_id && index == scope.option;
            if !segments.is_empty() && !target && selected == old["options"][index]["selected"].as_bool().unwrap_or(false) { continue; }
            let expected = if segments.is_empty() { target } else { segments.iter().any(|segment| segment["bookingId"] == booking["id"] && segment["optionIndex"].as_u64() == Some(index as u64)) };
            if selected != expected { return Err(invalid()); }
        }
    }
    if next["localChange"]["bookingId"] != scope.booking_id || next["localChange"]["optionIndex"].as_u64() != Some(scope.option as u64) { return Err(invalid()); }
    Ok(())
}

pub fn apply(db: &mut Connection, change: &Change) -> Result<Receipt, Failure> {
    apply_with_lease(db, change, None, 0)
}

pub fn apply_with_lease(db: &mut Connection, change: &Change, worker: Option<(&Lease, i64)>, now: i64) -> Result<Receipt, Failure> {
    if change.trip_id.is_empty() || change.trip_id.encode_utf16().count() > 1000 || change.edits.len() > 4000
        || change.command_id.is_empty() || change.command_id.len() > 100 || !change.command_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') { return Err(invalid()); }
    if let Scope::Media { key } = &change.scope {
        if !valid_media_key(key) { return Err(invalid()); }
    }
    if let Scope::Ledger { key } = &change.scope {
        if key.is_empty() || key.encode_utf16().count() > 16000 { return Err(invalid()); }
    }
    let serialized = serde_json::to_value(change).map_err(|_| invalid())?;
    let fingerprint = trip_store::request_fingerprint(&json!({"scopedTripChange":serialized}), None);
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| storage())?;
    let checkpoint = if let Some((lease, revision)) = worker {
        let run = job_queue::auxiliary_checkpoint(&tx, &lease.run_id, lease.generation, now, &change.trip_id, revision).map_err(unauthorized)?;
        let target = &run["auxiliary"];
        let matched = match &change.scope {
            Scope::Geography => target["kind"] == "map",
            Scope::Media { key } => target["kind"] == "media" && target["target"]["key"] == key.as_str(),
            Scope::Weather => target["kind"] == "weather",
            Scope::Hotel { .. } | Scope::Ledger { .. } => false,
        };
        if !matched || run["scopedSubmission"] != serialized || !operation_key(&run["scopedOperationKey"])
            || !["running", "completed"].contains(&text(&run["status"]))
        {
            return Err(unauthorized("本次局部变更与已登记的后台任务检查点不一致。"));
        }
        Some(run)
    } else { None };
    if matches!(&change.scope, Scope::Weather) && checkpoint.is_none() { return Err(unauthorized("天气资料缺少已登记的补查结果。")); }
    let replay = trip_store::receipt_matches(&tx, &change.command_id, &change.trip_id, &fingerprint).map_err(|text| failure("trip_change_receipt", text, false))?;
    let (raw, updated, mut revision): (String, String, i64) = tx.query_row("SELECT data,updated_at,revision FROM trips WHERE id=?1", [&change.trip_id], |row| {
        Ok((row.get(0)?,row.get(1)?,row.get(2)?))
    }).optional().map_err(|_| storage())?.ok_or_else(|| failure("trip_removed", "这份行程已删除或不存在，当前变更未保存。", false))?;
    let prior: Value = serde_json::from_str(&raw).map_err(|_| invalid())?;
    if replay { return Ok(Receipt { trip: prior, revision }); }
    if updated != change.base_updated_at { return Err(failure("trip_scope_stale", "行程已有新版本，正在核对局部修改是否仍然适用。", false)); }
    if prior["id"] != change.trip_id || prior["schemaVersion"].as_u64().unwrap_or(1) > trip_store::TRIP_SCHEMA_VERSION { return Err(invalid()); }
    let mut next = if let Scope::Ledger { key } = &change.scope {
        match change.edits.as_slice() {
            [] => prior.clone(),
            [edit] if matches!(edit.path(), [part] if field(part) == "bookingPayments") && !matches!(edit, Edit::Remove(remove) if !remove.remove) =>
                ledger::apply(&prior, key, edit.value()).ok_or_else(invalid)?,
            _ => return Err(invalid()),
        }
    } else { prior.clone() };
    let hotel = match &change.scope {
        Scope::Hotel { booking_id, option_index, segment_key } => Some(hotel_scope(&prior, booking_id, *option_index, segment_key.as_deref())?),
        Scope::Geography | Scope::Media { .. } | Scope::Weather | Scope::Ledger { .. } => None,
    };
    let mut seen = HashSet::new();
    let remaining_edits = if matches!(&change.scope, Scope::Ledger { .. }) { &[][..] } else { change.edits.as_slice() };
    for edit in remaining_edits {
        let path = edit.path();
        if path.is_empty() || path.len() > 6 || path.iter().any(|part| match part {
            PathPart::Field(name) => name.is_empty() || name.encode_utf16().count() > 2048 || ["__proto__", "prototype", "constructor"].contains(&name.as_str()),
            PathPart::Index(index) => *index > 10000,
        }) || matches!(edit, Edit::Remove(remove) if !remove.remove) { return Err(invalid()); }
        let path_key = serde_json::to_string(path).map_err(|_| invalid())?;
        if !seen.insert(path_key) { return Err(invalid()); }
        if path.len() == 1 && COMMON.contains(&field(&path[0])) && matches!(&change.scope, Scope::Geography | Scope::Hotel { .. }) {
            assign(&mut next, path, edit.value())?; continue;
        }
        if path.len() == 1 && field(&path[0]) == "apiRuns" {
            let merged = match &change.scope {
                Scope::Geography if checkpoint.is_some() => usage_merge(&prior, edit, &["places","routes"], checkpoint.as_ref()),
                Scope::Media { .. } => usage_merge(&prior, edit, &["media"], checkpoint.as_ref()),
                Scope::Weather => usage_merge(&prior, edit, &["weather"], checkpoint.as_ref()),
                _ => None,
            };
            if let Some(merged) = merged { assign(&mut next, path, Some(&merged))?; continue; }
            if checkpoint.is_some() || matches!(&change.scope, Scope::Media { .. }) { return Err(invalid()); }
        }
        match &hotel {
            Some(hotel) if path.len() == 2 && field(&path[0]) == "plan" && field(&path[1]) == "lodgingBudget" => replace_lodging(&mut next["plan"], edit, !hotel.segments.is_empty())?,
            Some(hotel) if hotel_allowed(&prior, edit, hotel) => match path {
                [_, part, PathPart::Index(booking), _, PathPart::Index(room), leaf] if !hotel.segments.is_empty() && field(part) == "bookings" && field(leaf) == "stayPrices" =>
                    replace_stay_price(&prior, &mut next, edit, hotel, *booking, *room)?,
                _ => assign(&mut next, path, edit.value())?,
            },
            None if matches!(&change.scope, Scope::Geography) && geography_allowed(&prior, edit) => assign(&mut next, path, edit.value())?,
            None if matches!(&change.scope, Scope::Media { key } if media_allowed(&prior, edit, key)) => assign(&mut next, path, edit.value())?,
            None if matches!(&change.scope, Scope::Weather) && weather_allowed(&next, edit) => assign(&mut next, path, edit.value())?,
            _ => return Err(invalid()),
        }
    }
    if next != prior {
        if let Some(hotel) = &hotel { validate_hotel(&prior, &next, hotel)?; }
        if matches!(&change.scope, Scope::Media { .. }) && !appended_sources_unique(&prior, &next) { return Err(invalid()); }
        let now = trip_store::next_trip_timestamp(&tx, &updated).map_err(|_| storage())?;
        next["updatedAt"] = json!(now);
        let data = next.to_string();
        if data.len() > trip_store::TRIP_STORAGE_BYTES { return Err(failure("trip_scope_invalid", "行程资料超过 32 MB，请精简后保存。", false)); }
        crate::evidence_archive::stage(&tx, &next).map_err(|_| storage())?;
        let count = tx.execute("UPDATE trips SET data=?2,updated_at=?3,revision=revision+1 WHERE id=?1 AND revision=?4",params![change.trip_id,data,now,revision]).map_err(|_| storage())?;
        if count != 1 { return Err(storage()); }
        if let Some((lease, _)) = worker {
            job_queue::record_trip_commit(&tx, &lease.run_id, lease.generation, &now).map_err(unauthorized)?;
        }
        revision += 1;
    }
    trip_store::record_receipt(&tx, &change.command_id, &change.trip_id, &fingerprint).map_err(|_| storage())?;
    tx.commit().map_err(|_| storage())?;
    Ok(Receipt { trip: next, revision })
}
