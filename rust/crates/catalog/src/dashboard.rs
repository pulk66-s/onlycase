//! Helpers of the dashboards (`src/lib/dashboard.ts`).

use chrono::NaiveDateTime;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DayPoint {
    pub day: String,
    #[serde(serialize_with = "crate::util::js_num")]
    pub value: f64,
}

/// `fillDays(rows, days, now)`: one point per day of the window (UTC days, oldest first), 0 where nothing happened.
pub fn fill_days(rows: &[(NaiveDateTime, f64)], days: i64, now: NaiveDateTime) -> Vec<DayPoint> {
    let key = |d: &NaiveDateTime| d.format("%Y-%m-%d").to_string();
    let mut by_day = std::collections::HashMap::new();
    for (d, v) in rows {
        by_day.insert(key(d), *v);
    }
    let start = now.date().and_hms_opt(0, 0, 0).expect("midnight") - chrono::Duration::days(days - 1);
    (0..days)
        .map(|i| {
            let day = key(&(start + chrono::Duration::days(i)));
            let value = by_day.get(&day).copied().unwrap_or(0.0);
            DayPoint { day, value }
        })
        .collect()
}

/// `trend(current, previous)`: the change as a ratio (0.25 = +25 %), `None` without a previous value.
pub fn trend(current: f64, previous: f64) -> Option<f64> {
    (previous > 0.0).then(|| (current - previous) / previous)
}
