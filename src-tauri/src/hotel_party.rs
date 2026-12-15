use serde_json::Value;

type RoomOccupancy = Vec<(u64, Vec<i64>)>;

pub(crate) fn ages(value: Option<&Value>) -> Option<Vec<i64>> {
    let mut ages = match value {
        None => Vec::new(),
        Some(value) => value.as_array()?.iter().map(|age| {
            if age.is_null() { Some(-1) } else { age.as_i64().filter(|age| (0..=17).contains(age)) }
        }).collect::<Option<Vec<_>>>()?,
    };
    ages.sort_unstable();
    Some(ages)
}

fn assignment_rows(value: &Value) -> Option<Vec<(u64, Vec<usize>)>> {
    value.as_array().filter(|rooms| (1..=30).contains(&rooms.len()))?.iter().map(|room| {
        let object = room.as_object().filter(|row| row.len() == 2)?;
        let adults = object.get("adults")?.as_u64().filter(|value| *value <= 30)?;
        let children = object.get("children")?.as_array().filter(|children| children.len() <= 29)?.iter().map(|value| {
            value.as_u64().filter(|value| *value <= 28).map(|value| value as usize)
        }).collect::<Option<Vec<_>>>()?;
        Some((adults, children))
    }).collect()
}

pub(crate) fn valid_editable_assignments(value: &Value) -> bool {
    assignment_rows(value).is_some()
}

// None represents invalid data; Some(None) is an older trip without a split.
pub(crate) fn assigned_occupancy(draft: &Value) -> Option<Option<RoomOccupancy>> {
    let Some(value) = draft.get("roomAssignments") else { return Some(None); };
    let rooms = assignment_rows(value)?;
    let travelers = draft["travelers"].as_u64()?;
    let expected_rooms = draft["roomCount"].as_u64().unwrap_or_else(|| travelers.div_ceil(2));
    let children = draft["childAges"].as_array().map(Vec::as_slice).unwrap_or_default();
    if rooms.len() as u64 != expected_rooms || rooms.iter().map(|(adults, _)| adults).sum::<u64>().checked_add(children.len() as u64)? != travelers {
        return None;
    }
    let mut assigned = vec![false; children.len()];
    let mut result = Vec::with_capacity(rooms.len());
    for (adults, indices) in rooms {
        if adults == 0 && indices.is_empty() { return None; }
        let mut room = Vec::with_capacity(indices.len());
        for index in indices {
            let used = assigned.get_mut(index)?;
            if *used { return None; }
            *used = true;
            let age = &children[index];
            room.push(if age.is_null() { -1 } else { age.as_i64().filter(|n| (0..=17).contains(n))? });
        }
        room.sort_unstable();
        result.push((adults, room));
    }
    if assigned.iter().any(|used| !used) { return None; }
    result.sort_unstable();
    Some(Some(result))
}

pub(crate) fn quoted_occupancy(rate: &Value) -> Option<Option<RoomOccupancy>> {
    let Some(value) = rate.get("roomOccupancy") else { return Some(None); };
    let mut rooms = value.as_array().filter(|rooms| (1..=30).contains(&rooms.len()))?.iter().map(|room| {
        let adults = room["adults"].as_u64().filter(|value| *value <= 30)?;
        let ages = ages(Some(room.get("childAges")?))?;
        Some((adults, ages))
    }).collect::<Option<Vec<_>>>()?;
    rooms.sort_unstable();
    Some(Some(rooms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn room_matching_compares_who_shares_a_room_and_ignores_room_numbering() {
        let mut draft = json!({"travelers":5, "roomCount":2, "childAges":[10,8],
            "roomAssignments":[{"adults":2,"children":[0]},{"adults":1,"children":[1]}]});
        let expected = assigned_occupancy(&draft);
        assert_eq!(quoted_occupancy(&json!({"roomOccupancy":[{"adults":1,"childAges":[8]},{"adults":2,"childAges":[10]}]})), expected);
        assert_ne!(quoted_occupancy(&json!({"roomOccupancy":[{"adults":1,"childAges":[10]},{"adults":2,"childAges":[8]}]})), expected);
        draft["roomAssignments"][0]["children"] = json!([1]);
        assert!(assigned_occupancy(&draft).is_none());
    }
}
