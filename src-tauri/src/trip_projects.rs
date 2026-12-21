use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::Serialize;
use serde_json::{json, Value};

const STORAGE: &str = "旅行项目暂时无法读取或保存，请重试。";
const STALE: &str = "需求已在其他窗口更新，请重新打开当前项目。";
pub(crate) const SPEC_STALE: &str = "旅行需求已确认了更新版本。这次任务的结果和资料仍可查看，请按当前需求开始规划。";
const SPEC_INVALID: &str = "规划任务与已确认的旅行需求版本不一致。";
const MAX_DRAFT_BYTES: usize = 128_000;
const MAX_VERSION: i64 = 9_007_199_254_740_991;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub code: &'static str,
    pub error: String,
    pub retryable: bool,
}

impl Failure {
    fn storage() -> Self { Self { code: "trip_project_storage", error: STORAGE.into(), retryable: true } }
    fn stale() -> Self { Self { code: "trip_project_conflict", error: STALE.into(), retryable: false } }
    fn deleted() -> Self { Self { code: "trip_project_deleted", error: "旅行项目已删除或不存在。".into(), retryable: false } }
    fn invalid(error: impl Into<String>) -> Self { Self { code: "trip_project_invalid", error: error.into(), retryable: false } }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    id: String,
    revision: i64,
    created_at: String,
    updated_at: String,
    draft: Value,
    confirmed_spec_version: Option<i64>,
    plan_spec_version: Option<i64>,
    plan_revision: Option<i64>,
    has_draft_changes: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecVersion {
    trip_id: String,
    version: i64,
    created_at: String,
    draft: Value,
}

pub fn initialize(database: &Connection) -> Result<(), String> {
    database.execute_batch(
        "CREATE TABLE IF NOT EXISTS trip_projects (
            id TEXT PRIMARY KEY NOT NULL,
            revision INTEGER NOT NULL CHECK(revision>=1),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            draft TEXT NOT NULL CHECK(json_valid(draft) AND json_type(draft)='object'),
            confirmed_spec_version INTEGER CHECK(confirmed_spec_version>=1)
        );
        CREATE INDEX IF NOT EXISTS trip_projects_recent ON trip_projects(updated_at DESC,id);
        CREATE TABLE IF NOT EXISTS trip_project_specs (
            trip_id TEXT NOT NULL,
            version INTEGER NOT NULL CHECK(version>=1),
            created_at TEXT NOT NULL,
            draft TEXT NOT NULL CHECK(json_valid(draft) AND json_type(draft)='object'),
            PRIMARY KEY(trip_id,version)
        );
        CREATE TABLE IF NOT EXISTS trip_plan_spec_versions (
            trip_id TEXT NOT NULL,
            trip_revision INTEGER NOT NULL CHECK(trip_revision>=0),
            spec_version INTEGER NOT NULL CHECK(spec_version>=1),
            PRIMARY KEY(trip_id,trip_revision)
        );
        CREATE TABLE IF NOT EXISTS trip_plan_spec_pending (
            trip_id TEXT PRIMARY KEY NOT NULL,
            spec_version INTEGER NOT NULL CHECK(spec_version>=1)
        );
        CREATE TRIGGER IF NOT EXISTS trip_projects_not_recreated BEFORE INSERT ON trip_projects
            WHEN EXISTS(SELECT 1 FROM trip_tombstones WHERE id=NEW.id)
            BEGIN SELECT RAISE(ABORT,'deleted project'); END;
        CREATE TRIGGER IF NOT EXISTS trip_project_specs_immutable BEFORE UPDATE ON trip_project_specs
            BEGIN SELECT RAISE(ABORT,'immutable project spec'); END;
        CREATE TRIGGER IF NOT EXISTS trip_project_specs_no_replace BEFORE INSERT ON trip_project_specs
            WHEN EXISTS(SELECT 1 FROM trip_project_specs WHERE trip_id=NEW.trip_id AND version=NEW.version)
            BEGIN SELECT RAISE(ABORT,'immutable project spec'); END;
        CREATE TRIGGER IF NOT EXISTS trip_project_specs_keep BEFORE DELETE ON trip_project_specs
            WHEN EXISTS(SELECT 1 FROM trip_projects WHERE id=OLD.trip_id)
            BEGIN SELECT RAISE(ABORT,'project still exists'); END;
        CREATE TRIGGER IF NOT EXISTS trip_plan_spec_immutable BEFORE UPDATE ON trip_plan_spec_versions
            BEGIN SELECT RAISE(ABORT,'immutable plan provenance'); END;
        CREATE TRIGGER IF NOT EXISTS trip_plan_spec_no_replace BEFORE INSERT ON trip_plan_spec_versions
            WHEN EXISTS(SELECT 1 FROM trip_plan_spec_versions WHERE trip_id=NEW.trip_id AND trip_revision=NEW.trip_revision)
            BEGIN SELECT RAISE(ABORT,'immutable plan provenance'); END;
        CREATE TRIGGER IF NOT EXISTS trip_plan_spec_keep BEFORE DELETE ON trip_plan_spec_versions
            WHEN EXISTS(SELECT 1 FROM trips WHERE id=OLD.trip_id)
            BEGIN SELECT RAISE(ABORT,'plan still exists'); END;
        CREATE TRIGGER IF NOT EXISTS trip_project_requires_first_plan_binding BEFORE INSERT ON trips
            WHEN EXISTS(SELECT 1 FROM trip_projects WHERE id=NEW.id)
              AND NOT EXISTS(SELECT 1 FROM trip_plan_spec_pending WHERE trip_id=NEW.id)
            BEGIN SELECT RAISE(ABORT,'managed project requires confirmed spec'); END;
        CREATE TRIGGER IF NOT EXISTS trip_project_bind_plan_insert AFTER INSERT ON trips BEGIN
            INSERT INTO trip_plan_spec_versions(trip_id,trip_revision,spec_version)
                SELECT NEW.id,NEW.revision,spec_version FROM trip_plan_spec_pending WHERE trip_id=NEW.id;
            DELETE FROM trip_plan_spec_pending WHERE trip_id=NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS trip_project_bind_plan_update AFTER UPDATE OF revision ON trips BEGIN
            INSERT INTO trip_plan_spec_versions(trip_id,trip_revision,spec_version)
                SELECT NEW.id,NEW.revision,COALESCE(
                    (SELECT spec_version FROM trip_plan_spec_pending WHERE trip_id=NEW.id),
                    (SELECT spec_version FROM trip_plan_spec_versions WHERE trip_id=OLD.id AND trip_revision=OLD.revision)
                )
                WHERE EXISTS(SELECT 1 FROM trip_plan_spec_pending WHERE trip_id=NEW.id)
                   OR EXISTS(SELECT 1 FROM trip_plan_spec_versions WHERE trip_id=OLD.id AND trip_revision=OLD.revision);
            DELETE FROM trip_plan_spec_pending WHERE trip_id=NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS trip_project_cleanup AFTER DELETE ON trip_projects BEGIN
            INSERT OR IGNORE INTO trip_tombstones(id,deleted_at) VALUES(OLD.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
            DELETE FROM trip_plan_spec_pending WHERE trip_id=OLD.id;
            DELETE FROM trip_project_specs WHERE trip_id=OLD.id;
            DELETE FROM trip_commit_receipts WHERE trip_id=OLD.id;
            DELETE FROM planning_runs WHERE id IN (SELECT id FROM planning_jobs WHERE trip_id=OLD.id)
                OR CASE WHEN json_valid(data) THEN OLD.id IN (json_extract(data,'$.tripId'),json_extract(data,'$.previous.id'),
                    json_extract(data,'$.result.id'),json_extract(data,'$.apiRun.tripId')) ELSE 0 END;
            DELETE FROM planning_jobs WHERE trip_id=OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS trip_project_cleanup_legacy_plan AFTER DELETE ON trips BEGIN
            DELETE FROM trip_projects WHERE id=OLD.id;
            DELETE FROM trip_plan_spec_versions WHERE trip_id=OLD.id;
        END;",
    ).map_err(|_| STORAGE.into())
}

fn validate_id(id: &str) -> Result<(), Failure> {
    if id.trim().is_empty() || id.encode_utf16().count() > 1000 {
        return Err(Failure::invalid("旅行项目编号无效。"));
    }
    Ok(())
}

fn valid_research(draft: &Value) -> bool {
    let text = |v: &Value, key: &str, max: usize| {
        v[key].as_str().is_some_and(|s| s.encode_utf16().count() <= max)
    };
    let spots = draft.get("spotResearch").is_none_or(|v| v.as_array().is_some_and(|a| {
        a.len() <= 32 && a.iter().all(|r| {
            r.as_object().is_some_and(|o| match o.get("suburb") {
                None => o.len() == 5,
                Some(Value::Bool(true)) => o.len() == 6,
                _ => false,
            }) &&
            text(r,"city",80) && text(r,"name",80) && text(r,"duration",40) &&
            text(r,"advice",180) && r["sourceCount"].as_u64().is_some()
        })
    }));
    spots && draft.get("travelResearch").is_none_or(|v| v.as_array().is_some_and(|a| {
        a.len() <= 60 && a.iter().all(|r| {
            r.as_object().is_some_and(|o| o.len() == 7) &&
            text(r,"city",80) && r["city"] != "" && text(r,"place",80) &&
            text(r,"excerpt",160) && r["excerpt"] != "" &&
            matches!(r["topic"].as_str(), Some("route"|"stay"|"food"|"ticket"|"alternative")) &&
            matches!(r["kind"].as_str(), Some("正文"|"评论")) &&
            matches!(r["stance"].as_str(), Some("推荐"|"提醒"|"劝退"|"中性")) &&
            r["url"].as_str().and_then(|url| url.strip_prefix("https://www.xiaohongshu.com/explore/"))
                .is_some_and(|id| (12..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric()))
        })
    }))
}

fn serialize_draft(draft: &Value) -> Result<String, Failure> {
    let mut draft = draft.as_object().cloned().ok_or_else(|| Failure::invalid("需求草稿格式无效。"))?;
    let strings = [("origin",100),("destination",160),("diet",1000),("mustVisit",1000),("notes",3000),("description",5000),
        ("startDate",MAX_DRAFT_BYTES),("endDate",MAX_DRAFT_BYTES),("startTime",MAX_DRAFT_BYTES),("endTime",MAX_DRAFT_BYTES),
        ("companions",MAX_DRAFT_BYTES),("transport",MAX_DRAFT_BYTES),("hotel",MAX_DRAFT_BYTES)];
    let keys = ["waypoints","budget","budgetType","budgetHardLimit","includeTransport","travelers","childAges","roomCount","roomAssignments","hotelBudgetStrict",
        "hotelNightlyBudget","pace","interests","fixedCommitments","dietRestrictions","mobility","preferences","spotResearch","travelResearch"];
    draft.retain(|key, _| strings.iter().any(|(name, _)| key == name) || keys.contains(&key.as_str()));
    // The form and draft schema default this field even when it is missing from older plans.
    draft.entry("waypoints").or_insert_with(|| json!([]));
    let mut draft = Value::Object(draft);
    let text_ok = strings.iter().all(|(key, max)| draft[*key].as_str().is_some_and(|text| text.encode_utf16().count() <= *max))
        && draft["waypoints"].as_array().is_some_and(|values| values.iter().all(|value| value.as_str().is_some_and(|text| text.encode_utf16().count() <= 160)))
        && draft["interests"].as_array().is_some_and(|values| values.len() <= 20 && values.iter().all(Value::is_string));
    let number = |value: &Value| value.as_f64().is_some_and(|number| number.abs() <= 1_000_000_000.0);
    let numbers_ok = number(&draft["travelers"]) && number(&draft["budget"]) && draft.get("roomCount").is_none_or(number)
        && draft.get("hotelNightlyBudget").is_none_or(|value| value.is_null() || number(value))
        && draft.get("childAges").is_none_or(|value| value.as_array().is_some_and(|ages| ages.len() <= 29 && ages.iter().all(|age| age.is_null() || age.as_u64().is_some_and(|age| age <= 17))));
    let controls_ok = matches!(draft["budgetType"].as_str(), Some("person" | "total"))
        && matches!(draft["pace"].as_str(), Some("relaxed" | "balanced" | "packed"))
        && draft["includeTransport"].is_boolean()
        && ["budgetHardLimit","hotelBudgetStrict"].iter().all(|key| draft.get(*key).is_none_or(Value::is_boolean));
    let diet_ok = draft.get("dietRestrictions").is_none_or(|value| value.as_object().is_some_and(|fields| fields.iter().all(|(key,value)| match key.as_str() {
        "avoid" | "allergens" => value.as_str().is_some_and(|text| text.encode_utf16().count() <= 300),
        "style" => matches!(value.as_str(), Some("vegetarian" | "vegan")),
        _ => false,
    })));
    let mobility_ok = draft.get("mobility").is_none_or(|value| value.as_object().is_some_and(|fields| fields.iter().all(|(key, value)| match key.as_str() {
        "maxWalkingMeters" => value.as_u64().is_some_and(|distance| (1..=100_000).contains(&distance)),
        "stepFree" => value.is_boolean(),
        _ => false,
    })));
    let split_ok = draft.get("roomAssignments").is_none_or(crate::hotel_party::valid_editable_assignments);
    let preferences_ok = draft.get("preferences").is_none_or(|value| value.as_array().is_some_and(|items| items.len() <= 31 && items.iter().all(|item| {
        item.as_object().is_some_and(|fields| {
            fields.get("text").and_then(Value::as_str).is_some_and(|t| t.encode_utf16().count() <= 90)
                && fields.get("category").and_then(Value::as_str).is_some_and(|c| c.encode_utf16().count() <= 30)
                && fields.iter().all(|(k, v)| match k.as_str() {
                    "text" | "category" => true,
                    "key" | "applied" | "before" => v.is_string(),
                    "tier" => matches!(v.as_str(), Some("hard" | "preference")),
                    "field" => matches!(v.as_str(), Some("origin" | "startTime" | "pace" | "transport" | "diet" | "hotel")),
                    _ => false,
                })
        })
    })));
    if !text_ok || !numbers_ok || !controls_ok || !diet_ok || !mobility_ok || !split_ok || !preferences_ok || !valid_research(&draft) || !normalize_commitments(&mut draft) {
        return Err(Failure::invalid("需求草稿格式无效，请核对文字、人数和金额。"));
    }
    draft.sort_all_objects();
    let raw = draft.to_string();
    if raw.len() > MAX_DRAFT_BYTES { return Err(Failure::invalid("旅行需求过长，请精简后保存。")); }
    Ok(raw)
}

fn normalize_commitments(draft: &mut Value) -> bool {
    let Some(value) = draft.get_mut("fixedCommitments") else { return true; };
    let Some(items) = value.as_array_mut().filter(|items| items.len() <= 30) else { return false; };
    for item in items {
        let event = match item["kind"].as_str() {
            Some("event") => true,
            Some("no_sightseeing") => false,
            _ => return false,
        };
        if !item["id"].as_str().is_some_and(|id| (1..=100).contains(&id.encode_utf16().count()))
            || !item["date"].as_str().is_some_and(valid_date) {
            return false;
        }
        if event {
            if !valid_clock(&item["startTime"]) || !valid_clock(&item["endTime"]) { return false; }
            for (key, min, max) in [("title",1,120),("city",0,100),("location",0,160)] {
                let Some(text) = item[key].as_str().map(str::trim).filter(|text| (min..=max).contains(&text.encode_utf16().count())) else { return false; };
                item[key] = json!(text);
            }
        }
        let Some(item) = item.as_object_mut() else { return false; };
        item.retain(|key, _| ["id","date","kind"].contains(&key.as_str())
            || event && ["title","city","location","startTime","endTime"].contains(&key.as_str()));
    }
    true
}

fn valid_date(value: &str) -> bool {
    let [a,b,c,d,b'-',e,f,b'-',g,h] = value.as_bytes() else { return false; };
    if ![a,b,c,d,e,f,g,h].iter().all(|digit| digit.is_ascii_digit()) { return false; }
    let year = value[0..4].parse::<u16>().unwrap_or_default();
    let month = (*e-b'0') * 10 + (*f-b'0');
    let day = (*g-b'0') * 10 + (*h-b'0');
    let limit = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 400 == 0 || year % 4 == 0 && year % 100 != 0 => 29,
        2 => 28,
        _ => 0,
    };
    day > 0 && day <= limit
}

fn valid_clock(value: &Value) -> bool {
    let Some(value) = value.as_str() else { return false; };
    let [a, b, b':', c, d] = value.as_bytes() else { return false; };
    [a, b, c, d].iter().all(|digit| digit.is_ascii_digit()) && (*a - b'0') * 10 + (*b - b'0') < 24 && *c < b'6'
}

fn validate_confirmation(database: &Connection, draft: &Value) -> Result<(), Failure> {
    let text_ok = ["origin", "destination"].iter().all(|key| draft[*key].as_str().is_some_and(|text| !text.trim().is_empty()))
        && draft["waypoints"].as_array().is_some_and(|values| values.iter().all(|value| value.as_str().is_some_and(|text| !text.trim().is_empty())));
    let budget_ok = draft["budget"].as_f64().is_some_and(|value| value > 0.0 && value <= 10_000_000.0)
        && match draft.get("hotelNightlyBudget").filter(|value| !value.is_null()) {
            Some(value) => value.as_f64().is_some_and(|value| value > 0.0 && value <= 10_000_000.0),
            None => draft["hotelBudgetStrict"] != true,
        };
    let children = draft["childAges"].as_array().map_or(0, Vec::len);
    let party_ok = draft["travelers"].as_u64().is_some_and(|value| (1..=30).contains(&value) && value > children as u64)
        && draft.get("roomCount").is_none_or(|value| value.as_u64().is_some_and(|value| (1..=30).contains(&value)));
    let dates = (draft["startDate"].as_str(), draft["endDate"].as_str());
    let dates_ok: bool = match dates {
        (Some(start), Some(end)) if valid_date(start) && valid_date(end) => database.query_row(
            "SELECT COALESCE(julianday(?2)-julianday(?1) BETWEEN 0 AND 13,0)", params![start, end], |row| row.get(0),
        ).map_err(|_| Failure::storage())?,
        _ => false,
    };
    let times_ok = valid_clock(&draft["startTime"]) && valid_clock(&draft["endTime"])
        && (dates.0 != dates.1 || draft["startTime"].as_str() < draft["endTime"].as_str());
    if !text_ok || !budget_ok || !party_ok || !dates_ok || !times_ok {
        return Err(Failure::invalid("请补齐旅行地、日期、时间、人数和金额后再确认需求。"));
    }
    if crate::hotel_party::assigned_occupancy(draft).is_none() {
        return Err(Failure::invalid("请核对每间房的成人数与儿童分配后再确认需求。"));
    }
    Ok(())
}

const PROJECT_SELECT: &str = "SELECT project.id,project.revision,project.created_at,project.updated_at,project.draft,
    project.confirmed_spec_version,binding.spec_version,plan.revision,project.draft IS NOT confirmed.draft
    FROM trip_projects project LEFT JOIN trips plan ON plan.id=project.id
    LEFT JOIN trip_project_specs confirmed ON confirmed.trip_id=project.id AND confirmed.version=project.confirmed_spec_version
    LEFT JOIN trip_plan_spec_versions binding ON binding.trip_id=plan.id AND binding.trip_revision=plan.revision";

fn read_json(row: &Row<'_>, column: usize) -> rusqlite::Result<Value> {
    let raw: String = row.get(column)?;
    serde_json::from_str(&raw).map_err(|error| rusqlite::Error::FromSqlConversionFailure(column, rusqlite::types::Type::Text, Box::new(error)))
}

fn project_row(row: &Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?, revision: row.get(1)?, created_at: row.get(2)?, updated_at: row.get(3)?, draft: read_json(row, 4)?,
        confirmed_spec_version: row.get(5)?, plan_spec_version: row.get(6)?, plan_revision: row.get(7)?, has_draft_changes: row.get(8)?,
    })
}

pub fn load(database: &Connection, id: &str) -> Result<Option<Project>, Failure> {
    validate_id(id)?;
    database.query_row(&format!("{PROJECT_SELECT} WHERE project.id=?1"), [id], project_row)
        .optional().map_err(|_| Failure::storage())
}

pub fn list(database: &Connection) -> Result<Vec<Project>, Failure> {
    let mut statement = database.prepare(&format!("{PROJECT_SELECT} ORDER BY project.updated_at DESC,project.id")).map_err(|_| Failure::storage())?;
    let rows = statement.query_map([], project_row).map_err(|_| Failure::storage())?;
    rows.map(|row| row.map_err(|_| Failure::storage())).collect()
}

fn spec_row(row: &Row<'_>) -> rusqlite::Result<SpecVersion> {
    Ok(SpecVersion { trip_id: row.get(0)?, version: row.get(1)?, created_at: row.get(2)?, draft: read_json(row, 3)? })
}

pub fn load_spec(database: &Connection, id: &str, version: i64) -> Result<Option<SpecVersion>, Failure> {
    validate_id(id)?;
    if !(1..=MAX_VERSION).contains(&version) { return Err(Failure::invalid("需求版本无效。")); }
    database.query_row("SELECT trip_id,version,created_at,draft FROM trip_project_specs WHERE trip_id=?1 AND version=?2",
        params![id, version], spec_row).optional().map_err(|_| Failure::storage())
}

pub fn list_specs(database: &Connection, id: &str) -> Result<Vec<SpecVersion>, Failure> {
    validate_id(id)?;
    let mut statement = database.prepare("SELECT trip_id,version,created_at,draft FROM trip_project_specs WHERE trip_id=?1 ORDER BY version DESC").map_err(|_| Failure::storage())?;
    let rows = statement.query_map([id], spec_row).map_err(|_| Failure::storage())?;
    rows.map(|row| row.map_err(|_| Failure::storage())).collect()
}

fn tombstoned(database: &Connection, id: &str) -> Result<bool, Failure> {
    database.query_row("SELECT EXISTS(SELECT 1 FROM trip_tombstones WHERE id=?1)", [id], |row| row.get(0)).map_err(|_| Failure::storage())
}

fn project_time(database: &Connection) -> Result<String, Failure> {
    database.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |row| row.get(0)).map_err(|_| Failure::storage())
}

fn begin(database: &mut Connection) -> Result<Transaction<'_>, Failure> {
    database.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| Failure::storage())
}

fn current(database: &Connection, id: &str, expected_revision: i64) -> Result<Project, Failure> {
    let project = project_for_edit(database, id, expected_revision)?;
    if project.revision != expected_revision { return Err(Failure::stale()); }
    Ok(project)
}

fn project_for_edit(database: &Connection, id: &str, expected_revision: i64) -> Result<Project, Failure> {
    if !(1..=MAX_VERSION).contains(&expected_revision) { return Err(Failure::invalid("旅行项目版本无效。")); }
    load(database, id)?.ok_or_else(Failure::deleted)
}

fn append_spec(database: &Connection, id: &str, version: i64, at: &str, draft: &str) -> Result<(), Failure> {
    database.execute("INSERT INTO trip_project_specs(trip_id,version,created_at,draft) VALUES(?1,?2,?3,?4)",
        params![id, version, at, draft]).map_err(|_| Failure::storage())?;
    Ok(())
}

pub fn create(database: &mut Connection, id: &str, draft: &Value) -> Result<Project, Failure> {
    validate_id(id)?;
    let transaction = begin(database)?;
    if let Some(project) = load(&transaction, id)? { return Ok(project); }
    if tombstoned(&transaction, id)? { return Err(Failure::deleted()); }
    let draft = serialize_draft(draft)?;
    let at = project_time(&transaction)?;
    let legacy: Option<(i64, Option<String>, Option<String>)> = transaction.query_row(
        "SELECT revision,CASE WHEN typeof(data)='text' AND json_valid(data) THEN CAST(data AS TEXT) END,
            strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) FROM trips WHERE id=?1",
        [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).optional().map_err(|_| Failure::storage())?;
    let original = legacy.and_then(|(revision, raw, saved_at)| {
        let saved: Value = serde_json::from_str(&raw?).ok()?;
        if saved["id"] != id { return None; }
        let legacy_draft = serialize_draft(&saved["draft"]).ok()?;
        let normalized: Value = serde_json::from_str(&legacy_draft).ok()?;
        Some((revision, legacy_draft, normalized, saved_at))
    });
    let editable = original.as_ref().map_or(draft.as_str(), |(_, prior, _, _)| prior);
    let confirmed = original.as_ref().filter(|(_, _, requirements, _)| validate_confirmation(&transaction, requirements).is_ok());
    transaction.execute("INSERT INTO trip_projects(id,revision,created_at,updated_at,draft,confirmed_spec_version)
        VALUES(?1,1,?2,?2,?3,?4)", params![id, at, editable, confirmed.as_ref().map(|_| 1)]).map_err(|_| Failure::storage())?;
    if let Some((plan_revision, saved_draft, _, saved_at)) = confirmed {
        append_spec(&transaction, id, 1, saved_at.as_deref().unwrap_or(&at), saved_draft)?;
        transaction.execute("INSERT INTO trip_plan_spec_versions(trip_id,trip_revision,spec_version) VALUES(?1,?2,1)",
            params![id, plan_revision]).map_err(|_| Failure::storage())?;
    }
    let project = load(&transaction, id)?.ok_or_else(Failure::storage)?;
    transaction.commit().map_err(|_| Failure::storage())?;
    Ok(project)
}

fn update(database: &Connection, project: &Project, draft: &str, confirmed_version: Option<i64>, at: &str) -> Result<(), Failure> {
    if project.revision >= MAX_VERSION { return Err(Failure::invalid("这个旅行项目已达到版本上限。")); }
    let changed = database.execute("UPDATE trip_projects SET revision=revision+1,draft=?3,confirmed_spec_version=?4,updated_at=?5
        WHERE id=?1 AND revision=?2", params![project.id, project.revision, draft, confirmed_version, at]).map_err(|_| Failure::storage())?;
    if changed != 1 { return Err(Failure::stale()); }
    Ok(())
}

pub fn save_draft(database: &mut Connection, id: &str, expected_revision: i64, draft: &Value) -> Result<Project, Failure> {
    let draft = serialize_draft(draft)?;
    let transaction = begin(database)?;
    let project = project_for_edit(&transaction, id, expected_revision)?;
    if draft == serialize_draft(&project.draft)? && matches!(project.revision - expected_revision, 0 | 1) { return Ok(project); }
    if project.revision != expected_revision { return Err(Failure::stale()); }
    let at = crate::trip_store::next_trip_timestamp(&transaction, &project.updated_at).map_err(|_| Failure::storage())?;
    update(&transaction, &project, &draft, project.confirmed_spec_version, &at)?;
    let next = load(&transaction, id)?.ok_or_else(Failure::storage)?;
    transaction.commit().map_err(|_| Failure::storage())?;
    Ok(next)
}

fn confirm_spec(database: &Transaction<'_>, project: &Project, draft: &str, editable: &str) -> Result<i64, Failure> {
    let version = project.confirmed_spec_version.unwrap_or(0) + 1;
    if version > MAX_VERSION { return Err(Failure::invalid("这个旅行项目已达到需求版本上限。")); }
    let at = crate::trip_store::next_trip_timestamp(database, &project.updated_at).map_err(|_| Failure::storage())?;
    append_spec(database, &project.id, version, &at, draft)?;
    update(database, project, editable, Some(version), &at)?;
    Ok(version)
}

pub fn confirm(database: &mut Connection, id: &str, expected_revision: i64) -> Result<Project, Failure> {
    let transaction = begin(database)?;
    let project = project_for_edit(&transaction, id, expected_revision)?;
    if !project.has_draft_changes && matches!(project.revision - expected_revision, 0 | 1) { return Ok(project); }
    if project.revision != expected_revision { return Err(Failure::stale()); }
    validate_confirmation(&transaction, &project.draft)?;
    let draft = serialize_draft(&project.draft)?;
    confirm_spec(&transaction, &project, &draft, &draft)?;
    let next = load(&transaction, id)?.ok_or_else(Failure::storage)?;
    transaction.commit().map_err(|_| Failure::storage())?;
    Ok(next)
}

pub fn assert_run_spec(database: &Connection, id: &str, run: &Value, check_current: bool) -> Result<(), String> {
    if !projects_initialized(database)? {
        return if run["specVersion"].is_null() { Ok(()) } else { Err(SPEC_INVALID.into()) };
    }
    let project = load(database, id).map_err(|error| error.error)?;
    if let Some(claim) = run.get("specVersion").filter(|value| !value.is_null()) {
        let version = claim.as_i64().filter(|version| (1..=MAX_VERSION).contains(version)).ok_or(SPEC_INVALID)?;
        let spec = load_spec(database, id, version).map_err(|error| error.error)?.ok_or(SPEC_INVALID)?;
        if run["tripId"] != id || serialize_draft(&run["draft"]).map_err(|_| SPEC_INVALID)? != serialize_draft(&spec.draft).map_err(|_| SPEC_INVALID)? {
            return Err(SPEC_INVALID.into());
        }
        if check_current && project.as_ref().and_then(|project| project.confirmed_spec_version) != Some(version) { return Err(SPEC_STALE.into()); }
        if let Some(base) = run.get("confirmedBase").filter(|value| !value.is_null()) {
            let plan_revision = base["planRevision"].as_i64().filter(|revision| *revision >= 0).ok_or(SPEC_INVALID)?;
            let spec_version = base["specVersion"].as_i64().filter(|prior| *prior > 0 && *prior < version).ok_or(SPEC_INVALID)?;
            let recorded: Option<i64> = database.query_row("SELECT spec_version FROM trip_plan_spec_versions WHERE trip_id=?1 AND trip_revision=?2",
                params![id, plan_revision], |row| row.get(0)).optional().map_err(|_| STORAGE)?;
            let original = load_spec(database, id, spec_version).map_err(|error| error.error)?.ok_or(SPEC_INVALID)?;
            if recorded != Some(spec_version) || run["previous"]["id"] != id ||
                serialize_draft(&run["previous"]["draft"]).map_err(|_| SPEC_INVALID)? != serialize_draft(&original.draft).map_err(|_| SPEC_INVALID)? {
                return Err(SPEC_INVALID.into());
            }
            if check_current && run["revision"].as_i64() == Some(1) && project.and_then(|project| project.plan_revision) != Some(plan_revision) {
                return Err(SPEC_STALE.into());
            }
        }
    } else if check_current {
        if let Some(project) = project.filter(|project| project.confirmed_spec_version.is_some()) {
            let previous = &run["previous"];
            if previous["id"] != id || !previous["specVersion"].is_null() || project.plan_spec_version != project.confirmed_spec_version { return Err(SPEC_STALE.into()); }
            let version = project.confirmed_spec_version.ok_or(SPEC_STALE)?;
            let spec = load_spec(database, id, version).map_err(|error| error.error)?.ok_or(SPEC_STALE)?;
            if serialize_draft(&run["draft"]).map_err(|_| SPEC_STALE)? != serialize_draft(&spec.draft).map_err(|_| SPEC_STALE)? { return Err(SPEC_STALE.into()); }
        }
    }
    Ok(())
}

fn projects_initialized(database: &Connection) -> Result<bool, String> {
    database.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='trip_projects')",
        [], |row| row.get(0)).map_err(|_| STORAGE.into())
}

pub fn confirmed_version(database: &Connection, id: &str) -> Result<Option<i64>, String> {
    if !projects_initialized(database)? { return Ok(None); }
    database.query_row("SELECT confirmed_spec_version FROM trip_projects WHERE id=?1", [id], |row| row.get::<_, Option<i64>>(0))
        .optional().map(Option::flatten).map_err(|_| STORAGE.into())
}

pub fn assert_direct_trip_spec(database: &Connection, id: &str, trip: &Value) -> Result<(), String> {
    if !projects_initialized(database)? { return Ok(()); }
    let Some(project) = load(database, id).map_err(|error| error.error)? else { return Ok(()); };
    if project.plan_revision.is_none() { return Err("请确认旅行需求并从该项目生成首份行程。".into()); }
    let previous: Option<String> = database.query_row("SELECT CASE WHEN json_valid(data) THEN json_extract(data,'$.draft') END
        FROM trips WHERE id=?1", [id], |row| row.get(0)).map_err(|_| STORAGE)?;
    let draft: Value = previous.and_then(|raw| serde_json::from_str(&raw).ok()).ok_or("现有行程的需求无法核对。")?;
    if serialize_draft(&draft).map_err(|error| error.error)? != serialize_draft(&trip["draft"]).map_err(|error| error.error)? {
        return Err("正式行程的需求已锁定，请在旅行项目中确认新需求后生成方案。".into());
    }
    Ok(())
}

pub fn confirm_result_spec(database: &Transaction<'_>, id: &str, base_version: i64, draft: &Value) -> Result<i64, String> {
    let project = load(database, id).map_err(|error| error.error)?.ok_or(SPEC_STALE)?;
    if project.confirmed_spec_version != Some(base_version) { return Err(SPEC_STALE.into()); }
    let current = load_spec(database, id, base_version).map_err(|error| error.error)?.ok_or(SPEC_STALE)?;
    let proposed = serialize_draft(draft).map_err(|error| error.error)?;
    if proposed == serialize_draft(&current.draft).map_err(|error| error.error)? { return Ok(base_version); }
    let normalized: Value = serde_json::from_str(&proposed).map_err(|_| STORAGE)?;
    validate_confirmation(database, &normalized).map_err(|error| error.error)?;
    let editable = if project.has_draft_changes { serialize_draft(&project.draft).map_err(|error| error.error)? } else { proposed.clone() };
    confirm_spec(database, &project, &proposed, &editable).map_err(|error| error.error)
}

/// Stage the reviewed spec within the same transaction that writes the next plan revision.
pub fn record_plan_spec(database: &Transaction<'_>, id: &str, version: i64) -> Result<(), String> {
    let count = database.execute("INSERT INTO trip_plan_spec_pending(trip_id,spec_version)
        SELECT project.id,spec.version FROM trip_projects project JOIN trip_project_specs spec
            ON spec.trip_id=project.id AND spec.version=project.confirmed_spec_version
        WHERE project.id=?1 AND spec.version=?2", params![id, version]).map_err(|_| STORAGE)?;
    if count != 1 { return Err(SPEC_STALE.into()); }
    Ok(())
}

pub fn delete(database: &mut Connection, id: &str, expected_revision: i64) -> Result<(), Failure> {
    let transaction = begin(database)?;
    if current(&transaction, id, expected_revision)?.plan_revision.is_some() {
        return Err(Failure { code: "trip_project_conflict", error: "项目已有正式行程，请从最新行程记录删除。".into(), retryable: false });
    }
    let count = transaction.execute("DELETE FROM trip_projects WHERE id=?1 AND revision=?2", params![id, expected_revision]).map_err(|_| Failure::storage())?;
    if count != 1 { return Err(Failure::stale()); }
    transaction.commit().map_err(|_| Failure::storage())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let database = Connection::open_in_memory().unwrap();
        crate::trip_versions::migrate(&database, std::path::Path::new("."), |transaction| {
            transaction.execute_batch("CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS planning_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL);").unwrap();
            crate::trip_store::initialize(transaction)?;
            initialize(transaction)
        }).unwrap();
        initialize(&database).unwrap();
        database
    }

    fn draft(destination: &str) -> Value {
        json!({"origin":"苏州","destination":destination,"waypoints":[],"startDate":"2027-03-20","endDate":"2027-03-22",
            "startTime":"09:00","endTime":"21:00","budget":2500,"budgetType":"total","includeTransport":true,
            "travelers":2,"companions":"两人同行","pace":"balanced","interests":[],"transport":"铁路","hotel":"灵活选择",
            "hotelNightlyBudget":null,"diet":"","mustVisit":"","notes":"","description":""})
    }

    fn save_bound_plan(database: &mut Connection, id: &str, version: i64, draft: &Value) {
        let transaction = begin(database).unwrap();
        record_plan_spec(&transaction, id, version).unwrap();
        let previous: Option<String> = transaction.query_row("SELECT updated_at FROM trips WHERE id=?1", [id], |row| row.get(0)).optional().unwrap();
        let at = match previous {
            Some(ref previous) => crate::trip_store::next_trip_timestamp(&transaction, previous).unwrap(),
            None => project_time(&transaction).unwrap(),
        };
        let saved = json!({"id":id,"draft":draft,"updatedAt":at,"plan":{"title":"行程"}}).to_string();
        if previous.is_none() {
            transaction.execute("INSERT INTO trips(id,revision,updated_at,data) VALUES(?1,1,?2,?3)", params![id,at,saved]).unwrap();
        } else {
            transaction.execute("UPDATE trips SET revision=revision+1,updated_at=?2,data=?3 WHERE id=?1", params![id,at,saved]).unwrap();
        }
        transaction.commit().unwrap();
    }

    #[test]
    fn structured_diet_is_versioned_on_confirmation() {
        let mut db = database();
        let initial = draft("杭州");
        let project = create(&mut db, "diet", &initial).unwrap();
        let first = confirm(&mut db, "diet", project.revision).unwrap();
        let mut later = initial.clone();
        later["dietRestrictions"] = json!({"avoid":"辣椒","allergens":"花生","style":"vegan"});
        let saved = save_draft(&mut db, "diet", first.revision, &later).unwrap();
        let confirmed = confirm(&mut db, "diet", saved.revision).unwrap();
        assert_eq!(confirmed.confirmed_spec_version, Some(2));
        assert_eq!(confirmed.draft["dietRestrictions"], later["dietRestrictions"]);
        later["dietRestrictions"]["style"] = json!("unsupported");
        assert_eq!(save_draft(&mut db, "diet", confirmed.revision, &later).unwrap_err().code, "trip_project_invalid");
    }

    #[test]
    fn structured_mobility_is_versioned_and_rejects_invalid_controls() {
        let mut db = database();
        let initial = draft("杭州");
        let project = create(&mut db, "mobility", &initial).unwrap();
        let first = confirm(&mut db, "mobility", project.revision).unwrap();
        let mut amended = initial.clone();
        amended["mobility"] = json!({"maxWalkingMeters":400,"stepFree":true});
        let saved = save_draft(&mut db, "mobility", first.revision, &amended).unwrap();
        let confirmed = confirm(&mut db, "mobility", saved.revision).unwrap();
        assert_eq!(confirmed.confirmed_spec_version, Some(2));
        assert_eq!(confirmed.draft["mobility"], amended["mobility"]);
        for invalid in [json!({"maxWalkingMeters":0}), json!({"maxWalkingMeters":1.5}), json!({"maxWalkingMeters":100001}), json!({"stepFree":"true"})] {
            amended["mobility"] = invalid;
            assert_eq!(save_draft(&mut db, "mobility", confirmed.revision, &amended).unwrap_err().code, "trip_project_invalid");
        }
    }

    #[test]
    fn child_ages_are_saved_without_inference_and_advance_the_confirmed_spec() {
        let mut db = database();
        let mut family = draft("杭州");
        family["companions"] = json!("亲子出游");
        family["travelers"] = json!(3);
        family["childAges"] = json!([null]);
        let created = create(&mut db, "family", &family).unwrap();
        let first = confirm(&mut db, "family", created.revision).unwrap();
        family["childAges"] = json!([8]);
        let edited = save_draft(&mut db, "family", first.revision, &family).unwrap();
        let confirmed = confirm(&mut db, "family", edited.revision).unwrap();
        assert_eq!(confirmed.confirmed_spec_version, Some(2));
        assert_eq!(confirmed.draft["childAges"], json!([8]));
        family["travelers"] = json!(1);
        let invalid = save_draft(&mut db, "family", confirmed.revision, &family).unwrap();
        assert_eq!(confirm(&mut db, "family", invalid.revision).unwrap_err().code, "trip_project_invalid");
    }

    #[test]
    fn draft_confirmation_uses_integer_cas_and_no_placeholder_plan() {
        let mut db = database();
        let initial = draft("杭州");
        let created = create(&mut db, "trip", &initial).unwrap();
        assert_eq!(created.revision, 1);
        assert!(created.plan_revision.is_none() && created.has_draft_changes);
        assert_eq!(list(&db).unwrap().len(), 1);
        assert!(assert_direct_trip_spec(&db, "trip", &json!({"draft":initial})).is_err());
        let unbound = json!({"id":"trip","draft":initial,"updatedAt":created.updated_at});
        assert!(db.execute("INSERT INTO trips(id,revision,data,updated_at) VALUES('trip',1,?1,?2)",
            params![unbound.to_string(),created.updated_at]).is_err());
        let mut incomplete = initial.clone();
        incomplete["travelers"] = json!(0);
        let saved = save_draft(&mut db, "trip", 1, &incomplete).unwrap();
        assert_eq!(saved.revision, 2);
        assert_eq!(confirm(&mut db, "trip", 2).unwrap_err().code, "trip_project_invalid");
        assert_eq!(save_draft(&mut db, "trip", 1, &initial).unwrap_err().code, "trip_project_conflict");
        let mut next = draft("南京");
        next.as_object_mut().unwrap().remove("waypoints");
        let saved = save_draft(&mut db, "trip", 2, &next).unwrap();
        assert_eq!(save_draft(&mut db, "trip", 2, &next).unwrap().revision, saved.revision);
        let confirmed = confirm(&mut db, "trip", saved.revision).unwrap();
        assert!(!confirmed.has_draft_changes);
        assert_eq!(confirmed.confirmed_spec_version, Some(1));
        assert_eq!(confirmed.revision, 4);
        assert_eq!(confirm(&mut db, "trip", 4).unwrap().revision, 4);
        assert_eq!(confirm(&mut db, "trip", 3).unwrap().revision, 4);
        assert_eq!(create(&mut db, "trip", &initial).unwrap().draft, draft("南京"));
        assert_eq!(list_specs(&db, "trip").unwrap()[0].draft, draft("南京"));
        assert_eq!(db.query_row("SELECT count(*) FROM trips", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn confirmed_history_and_plan_provenance_survive_new_editable_versions() {
        let mut db = database();
        let first = draft("杭州");
        create(&mut db, "trip", &first).unwrap();
        confirm(&mut db, "trip", 1).unwrap();
        save_bound_plan(&mut db, "trip", 1, &first);
        let second = draft("南京");
        let saved = save_draft(&mut db, "trip", 2, &second).unwrap();
        let confirmed = confirm(&mut db, "trip", saved.revision).unwrap();
        assert_eq!((confirmed.confirmed_spec_version, confirmed.plan_spec_version, confirmed.plan_revision), (Some(2),Some(1),Some(1)));
        assert_run_spec(&db, "trip", &json!({"tripId":"trip","specVersion":1,"draft":first}), false).unwrap();
        assert_eq!(assert_run_spec(&db, "trip", &json!({"tripId":"trip","specVersion":1,"draft":first}), true).unwrap_err(), SPEC_STALE);
        assert_eq!(assert_run_spec(&db, "trip", &json!({"tripId":"trip","specVersion":2,"draft":first}), false).unwrap_err(), SPEC_INVALID);
        let reuse = json!({"tripId":"trip","revision":1,"specVersion":2,"draft":second,
            "confirmedBase":{"planRevision":1,"specVersion":1},"previous":{"id":"trip","draft":first}});
        assert_run_spec(&db, "trip", &reuse, true).unwrap();
        let mut wrong_base = reuse.clone();
        wrong_base["confirmedBase"]["planRevision"] = json!(0);
        assert_eq!(assert_run_spec(&db, "trip", &wrong_base, false).unwrap_err(), SPEC_INVALID);
        wrong_base = reuse.clone();
        wrong_base["previous"]["draft"] = second.clone();
        assert_eq!(assert_run_spec(&db, "trip", &wrong_base, true).unwrap_err(), SPEC_INVALID);
        assert!(assert_run_spec(&db, "trip", &json!({"previous":{"id":"trip"}}), true).is_err());
        assert!(assert_direct_trip_spec(&db, "trip", &json!({"draft":first})).is_ok());
        assert!(assert_direct_trip_spec(&db, "trip", &json!({"draft":second})).is_err());
        let editable = save_draft(&mut db, "trip", confirmed.revision, &draft("北京")).unwrap();
        let third = draft("无锡");
        {
            let transaction = begin(&mut db).unwrap();
            assert_eq!(confirm_result_spec(&transaction, "trip", 2, &third).unwrap(), 3);
            transaction.commit().unwrap();
        }
        let edited = load(&db, "trip").unwrap().unwrap();
        assert_eq!(edited.revision, editable.revision + 1);
        assert_eq!(edited.draft["destination"], "北京");
        assert!(edited.has_draft_changes);
        assert_eq!(edited.plan_spec_version, Some(1));
        db.execute("UPDATE trips SET revision=revision+1 WHERE id='trip'", []).unwrap();
        save_bound_plan(&mut db, "trip", 3, &third);
        let current = load(&db, "trip").unwrap().unwrap();
        assert_eq!((current.confirmed_spec_version,current.plan_spec_version,current.plan_revision), (Some(3),Some(3),Some(3)));
        let versions = db.prepare("SELECT spec_version FROM trip_plan_spec_versions ORDER BY trip_revision").unwrap()
            .query_map([], |row| row.get::<_, i64>(0)).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(versions, vec![1,1,3]);
        let listed = crate::trip_versions::list(&db, "trip").unwrap();
        assert_eq!(listed.iter().map(|version| version.spec_version).collect::<Vec<_>>(), vec![Some(3),Some(1),Some(1)]);
        assert_eq!(load_spec(&db, "trip", 1).unwrap().unwrap().draft, first);
        assert!(db.execute("UPDATE trip_project_specs SET draft='{}' WHERE trip_id='trip' AND version=1", []).is_err());
        assert!(db.execute("UPDATE trip_plan_spec_versions SET spec_version=3 WHERE trip_id='trip' AND trip_revision=1", []).is_err());
    }

    #[test]
    fn draft_deletion_tombstones_and_cleans_runs_and_jobs_without_deleting_a_saved_plan() {
        let mut db = database();
        let original = draft("杭州");
        create(&mut db, "trip", &original).unwrap();
        confirm(&mut db, "trip", 1).unwrap();
        db.execute("INSERT INTO planning_runs VALUES('run',?1,'now',1)", [json!({"id":"run","tripId":"trip"}).to_string()]).unwrap();
        db.execute("INSERT INTO planning_jobs(id,trip_id,status,generation,queued_at,updated_at) VALUES('run','trip','queued',0,0,0),('orphan','trip','queued',0,0,0)", []).unwrap();
        assert_eq!(delete(&mut db, "trip", 1).unwrap_err().code, "trip_project_conflict");
        delete(&mut db, "trip", 2).unwrap();
        for table in ["trip_projects","trip_project_specs","planning_runs","planning_jobs"] {
            assert_eq!(db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        }
        assert!(tombstoned(&db, "trip").unwrap());
        assert_eq!(create(&mut db, "trip", &original).unwrap_err().code, "trip_project_deleted");

        create(&mut db, "saved", &original).unwrap();
        confirm(&mut db, "saved", 1).unwrap();
        save_bound_plan(&mut db, "saved", 1, &original);
        assert_eq!(delete(&mut db, "saved", 2).unwrap_err().code, "trip_project_conflict");
        assert_eq!(load(&db, "saved").unwrap().unwrap().plan_revision, Some(1));
        let at: String = db.query_row("SELECT updated_at FROM trips WHERE id='saved'", [], |row| row.get(0)).unwrap();
        crate::trip_store::delete(&db, "saved", &at).unwrap();
        assert!(tombstoned(&db, "saved").unwrap() && load(&db, "saved").unwrap().is_none());
        assert!(list_specs(&db, "saved").unwrap().is_empty());
        assert!(crate::trip_versions::list(&db, "saved").unwrap().is_empty());
    }

    #[test]
    fn existing_plan_is_seeded_from_its_own_saved_draft() {
        let mut db = database();
        let saved = draft("苏州");
        let plan = json!({"id":"legacy","updatedAt":"2026-12-01T00:00:00.000Z","draft":saved});
        db.execute("INSERT INTO trips(id,data,updated_at) VALUES('legacy',?1,'2026-12-01T00:00:00.000Z')", [plan.to_string()]).unwrap();
        let editable = draft("南京");
        let project = create(&mut db, "legacy", &editable).unwrap();
        assert_eq!((project.confirmed_spec_version,project.plan_spec_version,project.plan_revision), (Some(1),Some(1),Some(0)));
        assert_eq!(project.draft, saved);
        assert!(!project.has_draft_changes);
        assert_eq!(load_spec(&db, "legacy", 1).unwrap().unwrap().draft, saved);
        assert_run_spec(&db, "legacy", &json!({"previous":{"id":"legacy"},"draft":saved}), true).unwrap();
        assert_eq!(crate::trip_versions::load(&db, "legacy", 0).unwrap(), Some(plan));
    }

    #[test]
    fn research_survives_reopening_and_confirmation() {
        let mut db = database();
        let mut input = draft("泉州");
        let created = create(&mut db, "study", &input).unwrap();
        input["spotResearch"] = json!([{"city":"泉州","name":"开元寺","duration":"2小时","advice":"清晨游览","sourceCount":2}]);
        assert!(serialize_draft(&input).is_ok());
        input["spotResearch"][0]["suburb"] = json!(false);
        assert!(serialize_draft(&input).is_err());
        input["spotResearch"][0]["suburb"] = json!(true);
        input["travelResearch"] = json!([{"city":"泉州","place":"开元寺","topic":"route","kind":"评论","stance":"提醒","excerpt":"开元寺早上人少","url":"https://www.xiaohongshu.com/explore/001234567890"}]);
        let saved = save_draft(&mut db, "study", created.revision, &input).unwrap();
        let loaded = load(&db, "study").unwrap().unwrap();
        assert_eq!(loaded.draft, saved.draft);
        let confirmed = confirm(&mut db, "study", loaded.revision).unwrap();
        let spec = load_spec(&db,"study",confirmed.confirmed_spec_version.unwrap()).unwrap().unwrap();
        for key in ["spotResearch","travelResearch"] {
            assert_eq!(spec.draft[key], input[key]);
            assert_eq!(confirmed.draft[key], input[key]);
        }
        let mut invalid = input.clone();
        invalid["travelResearch"][0]["url"] = json!("https://www.xiaohongshu.com/explore/001234567890?xsec_token=private");
        assert!(serialize_draft(&invalid).is_err());
        input["spotResearch"][0]["advice"] = json!("长".repeat(181));
        assert!(serialize_draft(&input).is_err());
    }

    #[test]
    fn draft_preserves_travel_preferences_across_create_save_and_confirm() {
        let mut db = database();
        let mut input = draft("泉州");
        input["preferences"] = json!([
            {
                "key": "pace.density",
                "text": "喜欢慢节奏",
                "category": "pace",
                "tier": "preference",
                "field": "pace",
                "applied": "relaxed",
                "before": "balanced"
            },
            {
                "text": "住宿需要安静",
                "category": "stay",
                "tier": "hard"
            }
        ]);
        let created = create(&mut db, "pref-trip", &input).unwrap();
        assert_eq!(created.draft["preferences"], input["preferences"]);
        input["destination"] = json!("厦门");
        let updated = save_draft(&mut db, "pref-trip", created.revision, &input).unwrap();
        assert_eq!(updated.draft["preferences"], input["preferences"]);
        let confirmed = confirm(&mut db, "pref-trip", updated.revision).unwrap();
        assert_eq!(confirmed.confirmed_spec_version, Some(1));
        assert!(!confirmed.has_draft_changes);
        assert_eq!(confirmed.draft["preferences"], input["preferences"]);
    }
}
