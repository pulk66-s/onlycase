//! DSA transparency report, art. 15 and 24 (`src/server/dsa-transparency.ts`): what the moderation did over a period, from
//! the notices, statements of reasons, complaints and the journal. Counts and durations only: no id, name, e-mail, label
//! or free text. Counts from 1 to 4 are shown as "<5" (`MIN_CELL`); in a breakdown where a single cell is hidden that
//! way, the smallest other non-zero cell is hidden too, so it can't be found back from the total. Medians and P90 are
//! left out (null) below `MIN_CELL` durations. `from` and `to` are calendar days (UTC), both included.

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime};
use platform::time::iso;
use platform::{Error, ErrorCode, Platform, Result};
use serde::ser::{Serialize, SerializeMap, Serializer};
use serde_json::{json, Value};

use crate::dsa::{DECISION_GROUNDS, DSA_DECISIONS, NOTICE_REASONS};

pub const MIN_CELL: i64 = 5;
const MAX_DAYS: i64 = 3 * 366;
/// Own-initiative actions reported, by journal action.
const OWN_ACTIONS: [&str; 6] = ["HIDE_PHOTO", "SUSPEND_SERIES", "BAN_USER", "REJECT_PHOTO", "REJECT_SERIES", "ACTION_MESSAGE_REPORT"];

/// A published count: the number, or "<5".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cell {
    N(i64),
    Small,
}

impl Serialize for Cell {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            Cell::N(n) => s.serialize_i64(*n),
            Cell::Small => s.serialize_str("<5"),
        }
    }
}

fn small(n: i64) -> bool {
    n > 0 && n < MIN_CELL
}

/// `cell(n)`.
pub fn cell(n: i64) -> Cell {
    if small(n) {
        Cell::Small
    } else {
        Cell::N(n)
    }
}

/// Exact counts in a fixed key order (the order of the TypeScript objects).
pub type Counts = Vec<(&'static str, i64)>;

/// A published breakdown, keys in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Breakdown(pub Vec<(&'static str, Cell)>);

impl Serialize for Breakdown {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(self.0.len()))?;
        for (k, v) in &self.0 {
            m.serialize_entry(k, v)?;
        }
        m.end()
    }
}

/// `breakdown(counts)`: the small-count floor plus the secondary suppression.
pub fn breakdown(counts: &[(&'static str, i64)]) -> Breakdown {
    let mut hidden: Vec<bool> = counts.iter().map(|(_, n)| small(*n)).collect();
    if hidden.iter().filter(|h| **h).count() == 1 {
        let next = counts.iter().enumerate().filter(|(i, (_, n))| !hidden[*i] && *n > 0).min_by_key(|(i, (_, n))| (*n, *i)).map(|(i, _)| i);
        if let Some(i) = next {
            hidden[i] = true;
        }
    }
    Breakdown(counts.iter().zip(hidden).map(|((k, n), h)| (*k, if h { Cell::Small } else { Cell::N(*n) })).collect())
}

/// `durations(ms)`: median (mean of the two middle values for an even count) and P90 (nearest rank), in hours with one
/// decimal; `None` below `MIN_CELL` values.
pub fn durations(ms: &[i64]) -> (Option<f64>, Option<f64>) {
    if (ms.len() as i64) < MIN_CELL {
        return (None, None);
    }
    let mut s = ms.to_vec();
    s.sort_unstable();
    let mid = s.len() / 2;
    let median = if s.len() % 2 == 1 { s[mid] as f64 } else { (s[mid - 1] + s[mid]) as f64 / 2.0 };
    let p90 = s[((0.9 * s.len() as f64).ceil() as usize) - 1] as f64;
    let hours = |v: f64| (v / 360_000.0).round() / 10.0;
    (Some(hours(median)), Some(hours(p90)))
}

/// Hours as JavaScript prints them: `4`, not `4.0`.
fn hours_json(h: Option<f64>) -> Value {
    match h {
        Some(v) if v.fract() == 0.0 => json!(v as i64),
        Some(v) => json!(v),
        None => Value::Null,
    }
}

fn iso_day(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

fn parse_day(raw: &str, field: &str) -> Result<NaiveDate> {
    let bad = || Error::msg(ErrorCode::INVALID_INPUT, format!("{field}: expected a date (YYYY-MM-DD)."));
    let shaped = raw.len() == 10 && raw.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
    if !shaped {
        return Err(bad());
    }
    NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| bad())
}

/// A report period: both days included.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Period {
    pub from: NaiveDate,
    pub to: NaiveDate,
}

/// `defaultPeriods(now)`: the previous calendar year and the current year up to today, as (from, to) strings.
pub fn default_periods(now: NaiveDateTime) -> ((String, String), (String, String)) {
    let y = now.year();
    ((format!("{}-01-01", y - 1), format!("{}-12-31", y - 1)), (format!("{y}-01-01"), iso_day(now.date())))
}

/// `parsePeriod(from, to)`: the previous calendar year when both are missing (or empty); `to` defaults to today when only
/// `from` is given.
pub fn parse_period(from: Option<&str>, to: Option<&str>, now: NaiveDateTime) -> Result<Period> {
    let ((def_from, def_to), _) = default_periods(now);
    let from_raw = from.filter(|s| !s.is_empty());
    let to_raw = to.filter(|s| !s.is_empty());
    let from_d = parse_day(from_raw.unwrap_or(&def_from), "from")?;
    let today = iso_day(now.date());
    let to_d = parse_day(to_raw.unwrap_or(if from_raw.is_some() { &today } else { &def_to }), "to")?;
    if to_d < from_d {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The period ends before it starts."));
    }
    if (to_d - from_d).num_days() >= MAX_DAYS {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The period is limited to three years."));
    }
    Ok(Period { from: from_d, to: to_d })
}

/// `transparencyCounts`: the raw figures of a period (exact counts, durations in ms). Never sent as is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransparencyCounts {
    pub notices_by_category: Counts,
    pub decisions_by_type: Counts,
    pub decisions_by_ground: Counts,
    pub decision_durations: Vec<i64>,
    pub own: Counts,
    pub own_statements_by_type: Counts,
    pub own_statements_by_ground: Counts,
    pub complaints_by_complainant: Counts,
    pub complaints_open: i64,
    pub outcomes: Counts,
    pub complaint_durations: Vec<i64>,
    pub suspensions: Counts,
}

fn get(c: &Counts, k: &str) -> i64 {
    c.iter().find(|(x, _)| *x == k).map(|(_, n)| *n).unwrap_or(0)
}

fn bump(c: &mut Counts, k: &str, by: i64) {
    if let Some(e) = c.iter_mut().find(|(x, _)| *x == k) {
        e.1 += by;
    }
}

fn zeros(keys: &[&'static str]) -> Counts {
    keys.iter().map(|k| (*k, 0)).collect()
}

fn total(c: &Counts) -> i64 {
    c.iter().map(|(_, n)| n).sum()
}

fn ms(a: NaiveDateTime, b: NaiveDateTime) -> i64 {
    (b - a).num_milliseconds()
}

pub async fn transparency_counts(p: &Platform, period: Period) -> Result<TransparencyCounts> {
    let from = period.from.and_hms_opt(0, 0, 0).expect("midnight");
    let to = (period.to + Duration::days(1)).and_hms_opt(0, 0, 0).expect("midnight");

    // Notices received (art. 15(1)(b)), by category.
    let mut notices_by_category = zeros(&NOTICE_REASONS);
    let rows: Vec<(String, i64)> = sqlx::query_as(
        r#"SELECT "reason"::text, count(*) FROM "Notice" WHERE "createdAt" >= $1 AND "createdAt" < $2 GROUP BY "reason""#,
    )
    .bind(from)
    .bind(to)
    .fetch_all(&p.pool)
    .await?;
    for (k, n) in rows {
        bump(&mut notices_by_category, &k, n);
    }

    // Decisions on notices: type, ground of their statement of reasons ("no action" has none), time to decide.
    let decided: Vec<(Option<String>, NaiveDateTime, NaiveDateTime, Option<String>)> = sqlx::query_as(
        r#"SELECT n."decision"::text, n."createdAt", n."resolvedAt",
                  (SELECT s."ground"::text FROM "Statement" s WHERE s."noticeId" = n."id" ORDER BY s."createdAt" LIMIT 1)
           FROM "Notice" n WHERE n."status" = 'DECIDED' AND n."resolvedAt" >= $1 AND n."resolvedAt" < $2"#,
    )
    .bind(from)
    .bind(to)
    .fetch_all(&p.pool)
    .await?;
    let mut decisions_by_type = zeros(&DSA_DECISIONS);
    let mut grounds: Vec<&'static str> = DECISION_GROUNDS.to_vec();
    grounds.push("NONE");
    let mut decisions_by_ground = zeros(&grounds);
    for (decision, _, _, ground) in &decided {
        if let Some(d) = decision {
            bump(&mut decisions_by_type, d, 1);
        }
        bump(&mut decisions_by_ground, ground.as_deref().unwrap_or("NONE"), 1);
    }
    let decision_durations = decided.iter().map(|(_, c, r, _)| ms(*c, *r)).collect();

    // Statements of reasons: those of notice decisions say what the decision did (photos hidden, collections suspended by
    // RESTRICTED, account banned), which is taken out of the journal's own-initiative counts.
    let statements: Vec<(Option<String>, String, String, String)> = sqlx::query_as(
        r#"SELECT "noticeId", "decision"::text, "ground"::text, "effects"::text FROM "Statement" WHERE "createdAt" >= $1 AND "createdAt" < $2"#,
    )
    .bind(from)
    .bind(to)
    .fetch_all(&p.pool)
    .await?;
    let (mut hides_n, mut suspends_n, mut bans_n) = (0i64, 0i64, 0i64);
    let mut own_statements_by_type = zeros(&DSA_DECISIONS[1..]);
    let mut own_statements_by_ground = zeros(&DECISION_GROUNDS);
    for (notice_id, decision, ground, effects) in &statements {
        if notice_id.is_some() {
            let e: Value = serde_json::from_str(effects).unwrap_or(Value::Null);
            let len = |k: &str| e.get(k).and_then(Value::as_array).map(|a| a.len() as i64).unwrap_or(0);
            hides_n += len("photos");
            if decision == "RESTRICTED" {
                suspends_n += len("series");
            }
            if e.get("banned").and_then(Value::as_bool) == Some(true) {
                bans_n += 1;
            }
        } else {
            bump(&mut own_statements_by_type, decision, 1);
            bump(&mut own_statements_by_ground, ground, 1);
        }
    }

    // Own-initiative moderation (art. 15(1)(c)), from the journal.
    let logged: Vec<(String, i64)> = sqlx::query_as(
        r#"SELECT "action"::text, count(*) FROM "ModerationLog" WHERE "createdAt" >= $1 AND "createdAt" < $2 AND "action"::text = ANY($3) GROUP BY "action""#,
    )
    .bind(from)
    .bind(to)
    .bind(OWN_ACTIONS.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    .fetch_all(&p.pool)
    .await?;
    let mut l = zeros(&OWN_ACTIONS);
    for (k, n) in logged {
        bump(&mut l, &k, n);
    }
    let (automatic,): (i64,) = sqlx::query_as(
        r#"SELECT count(*) FROM "ModerationLog" WHERE "createdAt" >= $1 AND "createdAt" < $2 AND "action" = 'HIDE_PHOTO' AND "adminId" IS NULL AND "note" LIKE 'Automatic%'"#,
    )
    .bind(from)
    .bind(to)
    .fetch_one(&p.pool)
    .await?;
    let own_bans = (get(&l, "BAN_USER") - bans_n).max(0);
    let own: Counts = vec![
        ("HIDE_PHOTO", (get(&l, "HIDE_PHOTO") - hides_n - automatic).max(0)),
        ("AUTOMATIC_HIDE_PHOTO", automatic),
        ("SUSPEND_SERIES", (get(&l, "SUSPEND_SERIES") - suspends_n).max(0)),
        ("BAN_USER", own_bans),
        ("REJECT_PHOTO", get(&l, "REJECT_PHOTO")),
        ("REJECT_SERIES", get(&l, "REJECT_SERIES")),
        ("MESSAGE_REPORT_ACTIONED", get(&l, "ACTION_MESSAGE_REPORT")),
    ];

    // Internal complaints (art. 15(1)(d)). A reversal that could not undo everything is journaled "(partly restored)".
    let received: Vec<(Option<String>, String)> =
        sqlx::query_as(r#"SELECT "statementId", "status"::text FROM "Complaint" WHERE "createdAt" >= $1 AND "createdAt" < $2"#)
            .bind(from)
            .bind(to)
            .fetch_all(&p.pool)
            .await?;
    let done: Vec<(String, NaiveDateTime, NaiveDateTime, bool)> = sqlx::query_as(
        r#"SELECT k."status"::text, k."createdAt", k."resolvedAt",
                  EXISTS (SELECT 1 FROM "ModerationLog" l WHERE l."action" = 'DECIDE_COMPLAINT' AND l."targetId" = k."id" AND l."note" LIKE '%(partly restored)%')
           FROM "Complaint" k WHERE k."status" <> 'OPEN' AND k."resolvedAt" >= $1 AND k."resolvedAt" < $2"#,
    )
    .bind(from)
    .bind(to)
    .fetch_all(&p.pool)
    .await?;
    let mut outcomes = zeros(&["MAINTAINED", "REVERSED", "PARTIALLY_REVERSED"]);
    for (status, _, _, partly) in &done {
        let k = if status == "UPHELD" {
            "MAINTAINED"
        } else if *partly {
            "PARTIALLY_REVERSED"
        } else {
            "REVERSED"
        };
        bump(&mut outcomes, k, 1);
    }
    let affected = received.iter().filter(|(s, _)| s.is_some()).count() as i64;

    Ok(TransparencyCounts {
        notices_by_category,
        decisions_by_type,
        decisions_by_ground,
        decision_durations,
        own,
        own_statements_by_type,
        own_statements_by_ground,
        complaints_by_complainant: vec![("PERSON_AFFECTED", affected), ("NOTIFIER", received.len() as i64 - affected)],
        complaints_open: received.iter().filter(|(_, s)| s == "OPEN").count() as i64,
        outcomes,
        complaint_durations: done.iter().map(|(_, c, r, _)| ms(*c, *r)).collect(),
        suspensions: vec![("ON_NOTICES", bans_n), ("OWN_INITIATIVE", own_bans)],
    })
}

/// `transparencyReport`: the report of a period as published (floored counts, durations in hours).
pub async fn transparency_report(p: &Platform, period: Period) -> Result<Value> {
    let c = transparency_counts(p, period).await?;
    let received = total(&c.notices_by_category);
    let (median, p90) = durations(&c.decision_durations);
    let ws = &c.own_statements_by_type;
    let wg = &c.own_statements_by_ground;
    let mut suspensions = serde_json::to_value(breakdown(&c.suspensions)).expect("serializable");
    suspensions.as_object_mut().expect("object").insert("total".into(), json!(cell(total(&c.suspensions))));
    Ok(json!({
        "period": { "from": iso_day(period.from), "to": iso_day(period.to) },
        "generatedAt": iso::format(&p.now()),
        "smallCountFloor": MIN_CELL,
        "notices": {
            "received": cell(received),
            "byCategory": breakdown(&c.notices_by_category),
            "bySource": breakdown(&[("INDIVIDUALS", received), ("TRUSTED_FLAGGERS", 0), ("AUTHORITIES", 0)]),
            "authorityOrders": 0,
        },
        "noticeDecisions": {
            "total": cell(c.decision_durations.len() as i64),
            "byType": breakdown(&c.decisions_by_type),
            "byGround": breakdown(&c.decisions_by_ground),
            "medianHours": hours_json(median),
            "p90Hours": hours_json(p90),
        },
        "ownInitiative": {
            "total": cell(total(&c.own)),
            "byType": breakdown(&c.own),
            "statementsOfReasons": { "total": cell(total(wg)), "byType": breakdown(ws), "byGround": breakdown(wg) },
        },
        "complaints": {
            "received": cell(total(&c.complaints_by_complainant)),
            "byComplainant": breakdown(&c.complaints_by_complainant),
            "stillOpen": cell(c.complaints_open),
            "decided": cell(c.complaint_durations.len() as i64),
            "outcomes": breakdown(&c.outcomes),
            "medianHours": hours_json(durations(&c.complaint_durations).0),
        },
        "accountSuspensions": suspensions,
        // Facts only: no automated analysis of content; automated hiding pending a moderator's review (one serious report or
        // three open reports), counted separately; the decision after the review is a moderator's (`automatedMeans` in TS).
        "automatedMeans": {
            "contentAnalysis": "none",
            "automatedHiding": "pending human review",
            "automaticHides": cell(get(&c.own, "AUTOMATIC_HIDE_PHOTO")),
            "decisionAfterReview": "moderator",
        },
    }))
}
