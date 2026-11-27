//! « Top créateurs » (port of `src/lib/top-creators.ts` and `src/server/top-creators.ts`): three rankings of the
//! creators, each over 7 days, 30 days or since the launch.
//!
//! - « Les plus collectionnés » (`collected`): collections completed (`SeriesCompletion.completedAt`) on the creator's series.
//! - « Coups de cœur » (`liked`): distinct members who starred one of the creator's cases (`Favourite.createdAt`).
//! - « Nouveaux talents » (`new`): distinct collectors (`InventoryItem.firstObtainedAt`), creators who joined less than
//!   90 days ago.
//!
//! Only what members do counts: this module never reads a payment, an opening, a subscription, an invoice or any amount
//! (`tests/top_creators.rs` scans it). Who never counts: the creator's own account, the team (role ADMIN), banned and
//! erased accounts. Listed: active creators with at least one collection on sale (the Explorer's rule). A creator needs
//! [`MIN_FANS`] distinct fans in the tab's metric to be ranked; ties go alphabetical (name, then handle).
//!
//! The nine lists are computed together and kept in memory, no table (one cache per database): again every day at 6 h
//! (Paris) by the background job, or on the first request after that time or after a restart (one computation at a time).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};

use chrono::{NaiveDate, NaiveDateTime, TimeZone};
use chrono_tz::Europe::Paris;
use platform::time::iso;
use platform::{Error, Platform, Result};
use serde::Serialize;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

pub const MIN_FANS: i64 = 3;
pub const NEW_CREATOR_DAYS: i64 = 90;
pub const LOW_DATA_UNDER: usize = 3;
pub const REFRESH_HOUR: u32 = 6;
const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TopTab {
    Collected,
    Liked,
    New,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TopPeriod {
    Days7,
    Days30,
    All,
}

pub const TOP_TABS: [TopTab; 3] = [TopTab::Collected, TopTab::Liked, TopTab::New];
pub const TOP_PERIODS: [TopPeriod; 3] = [TopPeriod::Days7, TopPeriod::Days30, TopPeriod::All];

impl TopTab {
    pub fn as_str(self) -> &'static str {
        match self {
            TopTab::Collected => "collected",
            TopTab::Liked => "liked",
            TopTab::New => "new",
        }
    }
}

impl TopPeriod {
    pub fn as_str(self) -> &'static str {
        match self {
            TopPeriod::Days7 => "7d",
            TopPeriod::Days30 => "30d",
            TopPeriod::All => "all",
        }
    }
}

/* ---------- the rules (src/lib/top-creators.ts) ---------- */

/// Lower case without accents (the Explorer search's `fold`, kept here so this module reads nothing else).
fn fold(s: &str) -> String {
    s.nfd().filter(|c| !is_combining_mark(*c)).collect::<String>().to_lowercase()
}

fn by_text(a: &str, b: &str) -> std::cmp::Ordering {
    fold(a).cmp(&fold(b)).then_with(|| a.cmp(b))
}

/// Shown before the demo creators' names: neither part of their initials nor of their alphabetical order.
const BOT: &str = "[Bot] ";

/// Alphabetical order of creators: display name without « [Bot] » (accents and case ignored, then as written), then handle.
pub fn by_creator_name(a: (&str, &str), b: (&str, &str)) -> std::cmp::Ordering {
    by_text(a.0.strip_prefix(BOT).unwrap_or(a.0), b.0.strip_prefix(BOT).unwrap_or(b.0)).then_with(|| a.1.cmp(b.1))
}

/// The avatar's initials: the first letter or digit of the first two words of the name (without « [Bot] »), else the
/// handle's first two characters.
pub fn initials_of(display_name: &str, handle: &str) -> String {
    let name = display_name.strip_prefix(BOT).unwrap_or(display_name);
    let letters: String = name.split_whitespace().filter_map(|w| w.chars().find(|c| c.is_alphanumeric())).take(2).collect();
    let out = if letters.is_empty() { handle.chars().take(2).collect() } else { letters };
    out.to_uppercase()
}

/// The instant of 6:00 in Paris on the Paris date `day`.
pub fn paris_refresh_at(day: NaiveDate) -> NaiveDateTime {
    let local = day.and_hms_opt(REFRESH_HOUR, 0, 0).expect("valid hour");
    Paris.from_local_datetime(&local).earliest().map(|t| t.naive_utc()).unwrap_or(local)
}

/// The latest daily refresh time (6 h, Paris) at or before `now`: a ranking computed before it is out of date.
pub fn last_refresh_at(now: NaiveDateTime) -> NaiveDateTime {
    let day = now.and_utc().with_timezone(&Paris).date_naive();
    let today = paris_refresh_at(day);
    if today <= now { today } else { paris_refresh_at(day.pred_opt().expect("valid day")) }
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct TopCandidate {
    pub id: String,
    pub handle: String,
    pub display_name: String,
    pub created_at: NaiveDateTime,
    pub series_count: i32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TopScore {
    pub value: i64,
    pub fans: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopRow {
    pub rank: i64,
    pub handle: String,
    pub display_name: String,
    pub initials: String,
    pub value: i64,
    pub series_count: i64,
    pub joined_days_ago: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopOther {
    pub handle: String,
    pub display_name: String,
    pub initials: String,
    pub series_count: i64,
    pub is_new: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TopRanking {
    pub ranked: Vec<TopRow>,
    pub discover: Vec<TopOther>,
    pub low_data: bool,
}

fn ms_between(from: NaiveDateTime, to: NaiveDateTime) -> i64 {
    (to - from).num_milliseconds()
}

pub fn is_new_creator(created_at: NaiveDateTime, now: NaiveDateTime) -> bool {
    ms_between(created_at, now) < NEW_CREATOR_DAYS * DAY_MS
}

/// One list: the candidates with at least [`MIN_FANS`] distinct fans, highest count first, ties in alphabetical order.
/// With fewer than [`LOW_DATA_UNDER`] ranked, `low_data` and `discover`: the other candidates (only new ones in
/// « Nouveaux talents ») in alphabetical order, without a rank.
pub fn rank_creators(tab: TopTab, candidates: &[TopCandidate], scores: &HashMap<String, TopScore>, now: NaiveDateTime) -> TopRanking {
    let pool: Vec<&TopCandidate> = candidates.iter().filter(|c| tab != TopTab::New || is_new_creator(c.created_at, now)).collect();
    let score = |c: &TopCandidate| scores.get(&c.id).copied().unwrap_or_default();
    let mut ranked: Vec<&TopCandidate> = pool.iter().copied().filter(|c| score(c).fans >= MIN_FANS && score(c).value > 0).collect();
    ranked.sort_by(|a, b| score(b).value.cmp(&score(a).value).then_with(|| by_creator_name((&a.display_name, &a.handle), (&b.display_name, &b.handle))));
    let ranked: Vec<TopRow> = ranked
        .iter()
        .enumerate()
        .map(|(i, c)| TopRow {
            rank: i as i64 + 1,
            handle: c.handle.clone(),
            display_name: c.display_name.clone(),
            initials: initials_of(&c.display_name, &c.handle),
            value: score(c).value,
            series_count: i64::from(c.series_count),
            joined_days_ago: (ms_between(c.created_at, now) / DAY_MS).max(0),
        })
        .collect();
    let low_data = ranked.len() < LOW_DATA_UNDER;
    let discover = if !low_data {
        Vec::new()
    } else {
        let mut others: Vec<&TopCandidate> = pool.iter().copied().filter(|c| !ranked.iter().any(|r| r.handle == c.handle)).collect();
        others.sort_by(|a, b| by_creator_name((&a.display_name, &a.handle), (&b.display_name, &b.handle)));
        others
            .into_iter()
            .map(|c| TopOther {
                handle: c.handle.clone(),
                display_name: c.display_name.clone(),
                initials: initials_of(&c.display_name, &c.handle),
                series_count: i64::from(c.series_count),
                is_new: is_new_creator(c.created_at, now),
            })
            .collect()
    };
    TopRanking { ranked, discover, low_data }
}

/* ---------- the queries (src/server/top-creators.ts) ---------- */

/// Per creator: the value and the distinct fans over 7 days, 30 days and since the launch.
#[derive(Debug, sqlx::FromRow)]
struct Row {
    id: String,
    v7: i32,
    f7: i32,
    v30: i32,
    f30: i32,
    va: i32,
    fa: i32,
}

/// The members who count (actor `u`, creator `c`): never the creator's own account, the team, banned or erased accounts.
const ACTORS: &str = r#"u."id" <> c."userId" AND u."role" <> 'ADMIN' AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL"#;

fn collected_sql() -> String {
    format!(
        r#"SELECT s."creatorId" AS id,
             (count(*) FILTER (WHERE x."completedAt" >= $1))::int AS v7, (count(DISTINCT x."userId") FILTER (WHERE x."completedAt" >= $1))::int AS f7,
             (count(*) FILTER (WHERE x."completedAt" >= $2))::int AS v30, (count(DISTINCT x."userId") FILTER (WHERE x."completedAt" >= $2))::int AS f30,
             count(*)::int AS va, (count(DISTINCT x."userId"))::int AS fa
           FROM "SeriesCompletion" x
           JOIN "Series" s ON s."id" = x."seriesId"
           JOIN "Creator" c ON c."id" = s."creatorId"
           JOIN "User" u ON u."id" = x."userId"
           WHERE {ACTORS}
           GROUP BY s."creatorId""#
    )
}

/// A distinct-members metric (`liked`, `new`): its value is its own fan count.
fn distinct_sql(date: &str, from: &str) -> String {
    format!(
        r#"SELECT s."creatorId" AS id,
             (count(DISTINCT x."userId") FILTER (WHERE x."{date}" >= $1))::int AS v7, 0 AS f7,
             (count(DISTINCT x."userId") FILTER (WHERE x."{date}" >= $2))::int AS v30, 0 AS f30,
             (count(DISTINCT x."userId"))::int AS va, 0 AS fa
           FROM {from}
           JOIN "Creator" c ON c."id" = s."creatorId"
           JOIN "User" u ON u."id" = x."userId"
           WHERE {ACTORS}
           GROUP BY s."creatorId""#
    )
}

async fn scores(p: &Platform, sql: &str, since7: NaiveDateTime, since30: NaiveDateTime, distinct: bool) -> Result<HashMap<TopPeriod, HashMap<String, TopScore>>> {
    let rows: Vec<Row> = sqlx::query_as(sql).bind(since7).bind(since30).fetch_all(&p.pool).await?;
    let mut out: HashMap<TopPeriod, HashMap<String, TopScore>> = TOP_PERIODS.iter().map(|&k| (k, HashMap::new())).collect();
    for r in rows {
        let fans = |v: i32, f: i32| i64::from(if distinct { v } else { f });
        out.get_mut(&TopPeriod::Days7).unwrap().insert(r.id.clone(), TopScore { value: i64::from(r.v7), fans: fans(r.v7, r.f7) });
        out.get_mut(&TopPeriod::Days30).unwrap().insert(r.id.clone(), TopScore { value: i64::from(r.v30), fans: fans(r.v30, r.f30) });
        out.get_mut(&TopPeriod::All).unwrap().insert(r.id, TopScore { value: i64::from(r.va), fans: fans(r.va, r.fa) });
    }
    Ok(out)
}

/// Of these creators, those still listed right now (same rule as [`candidates`]).
async fn still_visible(p: &Platform, ids: &[String]) -> Result<HashSet<String>> {
    if ids.is_empty() {
        return Ok(HashSet::new());
    }
    let rows: Vec<String> = sqlx::query_scalar(
        r#"SELECT c."id" FROM "Creator" c
           WHERE c."id" = ANY($1) AND c."active" AND EXISTS (
             SELECT 1 FROM "Series" s JOIN "Case" k ON k."seriesId" = s."id" AND k."active"
             WHERE s."creatorId" = c."id" AND s."status" = 'LIVE')"#,
    )
    .bind(ids)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows.into_iter().collect())
}

/// Active creators with at least one collection on sale (LIVE, with an active case), and how many such collections.
async fn candidates(p: &Platform) -> Result<Vec<TopCandidate>> {
    Ok(sqlx::query_as(
        r#"SELECT c."id", c."handle", c."displayName", c."createdAt", (count(DISTINCT s."id"))::int AS "seriesCount"
           FROM "Creator" c
           JOIN "Series" s ON s."creatorId" = c."id" AND s."status" = 'LIVE'
           WHERE c."active" AND EXISTS (SELECT 1 FROM "Case" k WHERE k."seriesId" = s."id" AND k."active")
           GROUP BY c."id""#,
    )
    .fetch_all(&p.pool)
    .await?)
}

/// The creators listed at computation time, and each one's count per tab and period. Who is listed is checked again on
/// every request ([`get_top_creators`]): a creator banned, closed or taken off sale since leaves at once, ranks close up.
#[derive(Debug, Clone, PartialEq)]
pub struct TopSnapshot {
    pub computed_at: NaiveDateTime,
    pub candidates: Vec<TopCandidate>,
    pub scores: HashMap<(TopTab, TopPeriod), HashMap<String, TopScore>>,
}

/// One ranking of a snapshot, among the creators in `visible` (all of the snapshot's when `None`); ranks start at 1.
pub fn ranking_of(snap: &TopSnapshot, tab: TopTab, period: TopPeriod, visible: Option<&HashSet<String>>) -> TopRanking {
    let list: Vec<TopCandidate> = snap.candidates.iter().filter(|c| visible.is_none_or(|v| v.contains(&c.id))).cloned().collect();
    rank_creators(tab, &list, &snap.scores[&(tab, period)], snap.computed_at)
}

/// Computes the counts of the nine rankings as of `now` (no cache).
pub async fn compute_top_creators(p: &Platform, now: NaiveDateTime) -> Result<TopSnapshot> {
    let since7 = now - chrono::Duration::days(7);
    let since30 = now - chrono::Duration::days(30);
    let list = candidates(p).await?;
    let collected = scores(p, &collected_sql(), since7, since30, false).await?;
    let liked = scores(p, &distinct_sql("createdAt", r#""Favourite" x JOIN "Case" k ON k."id" = x."caseId" JOIN "Series" s ON s."id" = k."seriesId""#), since7, since30, true).await?;
    let new = scores(p, &distinct_sql("firstObtainedAt", r#""InventoryItem" x JOIN "Photo" ph ON ph."id" = x."photoId" JOIN "Series" s ON s."id" = ph."seriesId""#), since7, since30, true).await?;
    let mut scores_by = HashMap::new();
    for tab in TOP_TABS {
        let by_period = match tab {
            TopTab::Collected => &collected,
            TopTab::Liked => &liked,
            TopTab::New => &new,
        };
        for period in TOP_PERIODS {
            scores_by.insert((tab, period), by_period[&period].clone());
        }
    }
    Ok(TopSnapshot { computed_at: now, candidates: list, scores: scores_by })
}

/* ---------- the in-memory cache ---------- */

/// One database's cache: the snapshot, and when this process first used it (the job never computes before the next 6 h).
struct Slot {
    snapshot: tokio::sync::Mutex<Option<Arc<TopSnapshot>>>,
    started_at: Mutex<NaiveDateTime>,
}

static CACHES: LazyLock<Mutex<HashMap<String, Arc<Slot>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn slot(p: &Platform) -> Arc<Slot> {
    let opts = p.pool.connect_options();
    let key = format!("{}:{}/{}", opts.get_host(), opts.get_port(), opts.get_database().unwrap_or(""));
    CACHES
        .lock()
        .unwrap()
        .entry(key)
        .or_insert_with(|| Arc::new(Slot { snapshot: tokio::sync::Mutex::new(None), started_at: Mutex::new(p.now()) }))
        .clone()
}

/// The current rankings: computed now when missing or older than the latest 6 h (Paris). Concurrent callers wait for
/// the same computation.
pub async fn top_snapshot(p: &Platform) -> Result<Arc<TopSnapshot>> {
    let s = slot(p);
    let mut guard = s.snapshot.lock().await;
    let now = p.now();
    if let Some(snap) = guard.as_ref() {
        if snap.computed_at >= last_refresh_at(now) {
            return Ok(snap.clone());
        }
    }
    let snap = Arc::new(compute_top_creators(p, now).await?);
    *guard = Some(snap.clone());
    Ok(snap)
}

/// The background job: computes again once 6 h (Paris) has passed since the last computation, or since the process
/// started when nothing was computed yet. Returns whether it computed.
pub async fn refresh_top_creators_if_due(p: &Platform) -> Result<bool> {
    let s = slot(p);
    let mut guard = s.snapshot.lock().await;
    let now = p.now();
    let reference = guard.as_ref().map(|x| x.computed_at).unwrap_or_else(|| *s.started_at.lock().unwrap());
    if reference >= last_refresh_at(now) {
        return Ok(false);
    }
    *guard = Some(Arc::new(compute_top_creators(p, now).await?));
    Ok(true)
}

/// Tests: forgets this database's cache, as a restart at the clock's current time would.
pub async fn reset_top_creators_cache(p: &Platform) {
    let s = slot(p);
    *s.snapshot.lock().await = None;
    *s.started_at.lock().unwrap() = p.now();
}

/* ---------- the endpoint ---------- */

/// `parseTopParams`: the first value of each parameter; empty counts as absent; defaults `collected` and `30d`; anything
/// else is a 400 `INVALID_BODY`.
pub fn parse_top_params(query: Option<&str>) -> Result<(TopTab, TopPeriod)> {
    let mut seen: HashMap<String, String> = HashMap::new();
    for (k, v) in url::form_urlencoded::parse(query.unwrap_or("").as_bytes()) {
        seen.entry(k.into_owned()).or_insert_with(|| v.into_owned());
    }
    let get = |k: &str| seen.get(k).filter(|v| !v.is_empty()).map(String::as_str);
    let tab = match get("tab") {
        None | Some("collected") => TopTab::Collected,
        Some("liked") => TopTab::Liked,
        Some("new") => TopTab::New,
        Some(_) => return Err(Error::invalid(&["tab"], "Invalid option")),
    };
    let period = match get("period") {
        None | Some("30d") => TopPeriod::Days30,
        Some("7d") => TopPeriod::Days7,
        Some("all") => TopPeriod::All,
        Some(_) => return Err(Error::invalid(&["period"], "Invalid option")),
    };
    Ok((tab, period))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopAnswer {
    pub tab: &'static str,
    pub period: &'static str,
    #[serde(with = "iso")]
    pub computed_at: NaiveDateTime,
    pub refresh_hour: u32,
    pub min_fans: i64,
    pub new_creator_days: i64,
    pub low_data: bool,
    pub ranked: Vec<TopRow>,
    pub discover: Vec<TopOther>,
}

/// One ranking, as `GET /api/top-creators` answers it: the cached counts, among the creators still listed right now.
pub async fn get_top_creators(p: &Platform, tab: TopTab, period: TopPeriod) -> Result<TopAnswer> {
    let snap = top_snapshot(p).await?;
    let ids: Vec<String> = snap.candidates.iter().map(|c| c.id.clone()).collect();
    let visible = still_visible(p, &ids).await?;
    let list = ranking_of(&snap, tab, period, Some(&visible));
    Ok(TopAnswer {
        tab: tab.as_str(),
        period: period.as_str(),
        computed_at: snap.computed_at,
        refresh_hour: REFRESH_HOUR,
        min_fans: MIN_FANS,
        new_creator_days: NEW_CREATOR_DAYS,
        low_data: list.low_data,
        ranked: list.ranked,
        discover: list.discover,
    })
}
