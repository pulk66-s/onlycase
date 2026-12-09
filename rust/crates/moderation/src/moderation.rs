//! Moderation (`src/server/moderation.ts`): photo reports and their automatic hiding, collection reports, the review
//! queues, decisions on a reported photo or collection, suspended collections, review before publication, bans, admin lookups and the journal.
//!
//! The journal itself is written by [`platform::audit::log`] (the `log()` of the TS file).

use chrono::NaiveDateTime;
use crate::dsa::{report_statement_tx, send_statements, Effects, CONTENT_CLAUSE};
use platform::audit::log;
use platform::legal_hold::{is_photo_held, under_takedown};
use platform::db::new_id;
use platform::ratelimit::rate_limit;
use platform::text::{js_slice, js_trim, note};
use platform::time::iso;
use platform::i18n::translate;
use platform::media_url::{series_cover_url, MediaUrls};
use platform::{vars, AppState, Error, ErrorCode, Platform, Result};
use serde::Serialize;
use sqlx::PgConnection;

pub const REPORT_REASONS: [&str; 5] = ["MINOR", "NON_CONSENSUAL", "COPYRIGHT", "ILLEGAL", "OTHER"];
pub const MAX_REPORT_DETAILS: usize = 500;
pub const MAX_NOTE: usize = 300;
/// A single report for these reasons hides the photo right away, pending review; other reasons need several members.
pub const URGENT: [&str; 3] = ["MINOR", "NON_CONSENSUAL", "ILLEGAL"];
pub const AUTO_HIDE_THRESHOLD: i64 = 3;
/// Content under an emergency takedown (`crate::legal`) is only shown again once the takedown is lifted.
const TAKEN_DOWN: &str = "Under an emergency takedown: lift it first (Authorities section).";

fn is_urgent(reason: &str) -> bool {
    URGENT.contains(&reason)
}

/// `#<number> <title> (<series title>)`, the journal label of a photo.
fn photo_label(number: i32, title: &str, series_title: &str) -> String {
    format!("#{number} {title} ({series_title})")
}

/* ---------- Reporting (any member) ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReportOutcome {
    pub hidden: bool,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ReportablePhoto {
    number: i32,
    title: String,
    hidden_at: Option<NaiveDateTime>,
    series_title: String,
}

/// `reportPhoto`: a member reports a photo they own. Hides it automatically when the report is serious or when enough
/// members agree.
pub async fn report_photo(p: &AppState, user_id: &str, photo_id: &str, reason: &str, details: Option<&str>) -> Result<ReportOutcome> {
    if !REPORT_REASONS.contains(&reason) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick a reason."));
    }
    let details = note(details, MAX_REPORT_DETAILS);
    if reason == "OTHER" && details.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Tell us what is wrong with this photo."));
    }
    // Only someone who can see the photo can report it (same answer as "does not exist" otherwise).
    let photo: Option<ReportablePhoto> = sqlx::query_as(
        r#"SELECT p."number", p."title", p."hiddenAt", s."title" AS "seriesTitle"
           FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId"
           WHERE p."id" = $1 AND c."userId" <> $2
             AND EXISTS (SELECT 1 FROM "InventoryItem" i WHERE i."photoId" = p."id" AND i."userId" = $2)"#,
    )
    .bind(photo_id)
    .bind(user_id)
    .fetch_optional(&p.pool)
    .await?;
    let photo = photo.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    rate_limit(p, &format!("report:{user_id}"), 10, std::time::Duration::from_millis(3_600_000)).await?;

    let created = sqlx::query(
        r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "details", "createdAt") VALUES ($1, $2, $3, $4::"ReportReason", $5, $6)"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(photo_id)
    .bind(reason)
    .bind(&details)
    .bind(p.now())
    .execute(&p.pool)
    .await
    .map_err(Error::from);
    if let Err(e) = created {
        if e.is_unique_violation() {
            return Err(Error::msg(ErrorCode::ALREADY_REPORTED, "You already reported this photo."));
        }
        return Err(e);
    }

    let result = hide_if_warranted(p, photo_id, &photo, reason).await?;
    let reporter: Option<String> = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let urgent = is_urgent(reason);
    let (title, number, series_title) = (photo.title.clone(), photo.number, photo.series_title.clone());
    let subject_title = title.clone();
    let (label, hidden) = (photo_reason_label(reason), result.hidden);
    let reporter = reporter.unwrap_or_else(|| "?".into());
    mail::review_alerts::spawn_notify_review(
        p,
        mail::review_alerts::ReviewAlert {
            kind: "PHOTO_REPORTED",
            section: mail::review_alerts::ReviewSection::Reports,
            subject: Box::new(move |l| {
                let template = if urgent { "Urgent photo report: {photo}" } else { "Photo reported: {photo}" };
                translate(l, template, &vars! { "photo" => &subject_title })
            }),
            lines: Box::new(move |l| {
                vec![
                    Some(translate(
                        l,
                        "@{user} reported photo #{number} \"{photo}\" ({series}).",
                        &vars! { "user" => &reporter, "number" => number, "photo" => &title, "series" => &series_title },
                    )),
                    Some(translate(l, "Reason: {reason}", &vars! { "reason" => platform::i18n::t(l, label) })),
                    details.as_ref().map(|d| format!("« {d} »")),
                    hidden.then(|| platform::i18n::t(l, "The photo is hidden until you review it.")),
                ]
            }),
        },
    );
    Ok(result)
}

/// The label of a photo report reason, as the member picked it (`PHOTO_REASON_LABEL`).
pub fn photo_reason_label(reason: &str) -> &'static str {
    match reason {
        "MINOR" => "A person who looks under 18",
        "NON_CONSENSUAL" => "Shared without the person's consent",
        "ILLEGAL" => "Illegal content",
        "COPYRIGHT" => "Stolen or copyrighted image",
        _ => "Something else",
    }
}

/// `hideIfWarranted`: hides the photo when the report is serious or when enough members agree.
async fn hide_if_warranted(p: &Platform, photo_id: &str, photo: &ReportablePhoto, reason: &str) -> Result<ReportOutcome> {
    if photo.hidden_at.is_some() {
        return Ok(ReportOutcome { hidden: true });
    }
    let open: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Report" WHERE "photoId" = $1 AND "status" = 'OPEN'"#)
        .bind(photo_id)
        .fetch_one(&p.pool)
        .await?;
    if !is_urgent(reason) && open < AUTO_HIDE_THRESHOLD {
        return Ok(ReportOutcome { hidden: false });
    }
    let now = p.now();
    let hidden = sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = $2 WHERE "id" = $1 AND "hiddenAt" IS NULL"#)
        .bind(photo_id)
        .bind(now)
        .execute(&p.pool)
        .await?;
    if hidden.rows_affected() > 0 {
        let why = if is_urgent(reason) { "Automatic: serious report".to_string() } else { format!("Automatic: {open} reports") };
        let mut conn = p.pool.acquire().await?;
        log(&mut conn, None, "HIDE_PHOTO", "photo", photo_id, &photo_label(photo.number, &photo.title, &photo.series_title), Some(&why), now).await?;
    }
    Ok(ReportOutcome { hidden: true })
}

/// `{ ok: true }`, the answer to a collection report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReportReceived {
    pub ok: bool,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ReportableSeries {
    id: String,
    title: String,
    creator_user_id: String,
    handle: String,
}

/// `reportSeries`: a member reports a whole collection: anyone who can see it, owner or not. Never takes it down by
/// itself, a moderator decides.
pub async fn report_series(p: &AppState, user_id: &str, slug: &str, reason: &str, details: Option<&str>) -> Result<ReportReceived> {
    if !REPORT_REASONS.contains(&reason) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick a reason."));
    }
    let details = note(details, MAX_REPORT_DETAILS);
    if reason == "OTHER" && details.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Tell us what is wrong with this collection."));
    }
    // Only collections on public view can be reported (same answer as "does not exist" otherwise).
    let series: Option<ReportableSeries> = sqlx::query_as(
        r#"SELECT s."id", s."title", c."userId" AS "creatorUserId", c."handle"
           FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId"
           WHERE s."slug" = $1 AND s."status" IN ('LIVE', 'ARCHIVED') ORDER BY s."id" LIMIT 1"#,
    )
    .bind(slug)
    .fetch_optional(&p.pool)
    .await?;
    let series = series.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if series.creator_user_id == user_id {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "You cannot report your own collection."));
    }
    rate_limit(p, &format!("report:{user_id}"), 10, std::time::Duration::from_millis(3_600_000)).await?;

    let created = sqlx::query(
        r#"INSERT INTO "SeriesReport" ("id", "reporterId", "seriesId", "reason", "details", "createdAt") VALUES ($1, $2, $3, $4::"ReportReason", $5, $6)"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(&series.id)
    .bind(reason)
    .bind(&details)
    .bind(p.now())
    .execute(&p.pool)
    .await
    .map_err(Error::from);
    if let Err(e) = created {
        if e.is_unique_violation() {
            return Err(Error::msg(ErrorCode::ALREADY_REPORTED, "You already reported this collection."));
        }
        return Err(e);
    }

    let reporter: Option<String> = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let urgent = is_urgent(reason);
    let (title, handle) = (series.title, series.handle);
    let subject_title = title.clone();
    let label = photo_reason_label(reason);
    let reporter = reporter.unwrap_or_else(|| "?".into());
    mail::review_alerts::spawn_notify_review(
        p,
        mail::review_alerts::ReviewAlert {
            kind: "SERIES_REPORTED",
            section: mail::review_alerts::ReviewSection::Collections,
            subject: Box::new(move |l| {
                let template = if urgent { "Urgent collection report: {series}" } else { "Collection reported: {series}" };
                translate(l, template, &vars! { "series" => &subject_title })
            }),
            lines: Box::new(move |l| {
                vec![
                    Some(translate(
                        l,
                        "@{user} reported the collection \"{series}\" by @{handle}.",
                        &vars! { "user" => &reporter, "series" => &title, "handle" => &handle },
                    )),
                    Some(translate(l, "Reason: {reason}", &vars! { "reason" => platform::i18n::t(l, label) })),
                    details.as_ref().map(|d| format!("« {d} »")),
                ]
            }),
        },
    );
    Ok(ReportReceived { ok: true })
}

/* ---------- Queue ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuePhoto {
    pub id: String,
    pub number: i32,
    pub title: String,
    pub hidden: bool,
    pub image_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QueueSeries {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueCreator {
    pub handle: String,
    pub display_name: String,
    pub user_id: String,
    pub banned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueReport {
    pub id: String,
    pub reason: String,
    pub details: Option<String>,
    pub status: String,
    pub reporter: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportQueueItem {
    pub photo: QueuePhoto,
    pub series: QueueSeries,
    pub creator: QueueCreator,
    pub urgent: bool,
    pub last_report_at: String,
    pub reports: Vec<QueueReport>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct QueueRow {
    id: String,
    number: i32,
    title: String,
    hidden_at: Option<NaiveDateTime>,
    series_id: String,
    series_slug: String,
    series_title: String,
    series_status: String,
    handle: String,
    display_name: String,
    creator_user_id: String,
    creator_banned_at: Option<NaiveDateTime>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ReportRow {
    id: String,
    photo_id: String,
    reason: String,
    details: Option<String>,
    status: String,
    reporter: String,
    created_at: NaiveDateTime,
}

/// `listReportQueue`: one entry per reported photo, with all its reports. `open` = awaiting review, `done` = already
/// handled (latest first). Any other view is `done` here; the route maps its query to one of the two.
/// `viewer_id`: the moderator the photo URLs are signed for.
pub async fn list_report_queue(p: &Platform, open_view: bool, viewer_id: &str) -> Result<Vec<ReportQueueItem>> {
    let urls = MediaUrls::for_user(p, viewer_id).await?;
    let (filter, order) = if open_view {
        (r#"EXISTS (SELECT 1 FROM "Report" r WHERE r."photoId" = p."id" AND r."status" = 'OPEN')"#, "ASC")
    } else {
        (
            r#"EXISTS (SELECT 1 FROM "Report" r WHERE r."photoId" = p."id") AND NOT EXISTS (SELECT 1 FROM "Report" r WHERE r."photoId" = p."id" AND r."status" = 'OPEN')"#,
            "DESC",
        )
    };
    let photos: Vec<QueueRow> = sqlx::query_as(&format!(
        r#"SELECT p."id", p."number", p."title", p."hiddenAt", s."id" AS "seriesId", s."slug" AS "seriesSlug", s."title" AS "seriesTitle",
                  s."status"::text AS "seriesStatus", c."handle", c."displayName", u."id" AS "creatorUserId", u."bannedAt" AS "creatorBannedAt"
           FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId"
           WHERE {filter} ORDER BY p."createdAt" {order} LIMIT 100"#
    ))
    .fetch_all(&p.pool)
    .await?;
    let ids: Vec<String> = photos.iter().map(|ph| ph.id.clone()).collect();
    let reports: Vec<ReportRow> = sqlx::query_as(
        r#"SELECT r."id", r."photoId", r."reason"::text AS "reason", r."details", r."status"::text AS "status", u."username" AS "reporter", r."createdAt"
           FROM "Report" r JOIN "User" u ON u."id" = r."reporterId" WHERE r."photoId" = ANY($1) ORDER BY r."createdAt" ASC"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;

    let mut items: Vec<ReportQueueItem> = photos
        .into_iter()
        .map(|ph| {
            let reports: Vec<&ReportRow> = reports.iter().filter(|r| r.photo_id == ph.id && (!open_view || r.status == "OPEN")).collect();
            ReportQueueItem {
                urgent: reports.iter().any(|r| is_urgent(&r.reason)),
                last_report_at: reports.last().map(|r| iso::format(&r.created_at)).unwrap_or_default(),
                reports: reports
                    .iter()
                    .map(|r| QueueReport {
                        id: r.id.clone(),
                        reason: r.reason.clone(),
                        details: r.details.clone(),
                        status: r.status.clone(),
                        reporter: r.reporter.clone(),
                        created_at: iso::format(&r.created_at),
                    })
                    .collect(),
                photo: QueuePhoto { image_url: urls.photo(&ph.id), id: ph.id, number: ph.number, title: ph.title, hidden: ph.hidden_at.is_some() },
                series: QueueSeries { id: ph.series_id, slug: ph.series_slug, title: ph.series_title, status: ph.series_status },
                creator: QueueCreator { handle: ph.handle, display_name: ph.display_name, user_id: ph.creator_user_id, banned: ph.creator_banned_at.is_some() },
            }
        })
        .collect();
    // Most serious first, then oldest first (ISO strings of the same shape compare like `localeCompare`).
    if open_view {
        items.sort_by(|a, b| b.urgent.cmp(&a.urgent).then_with(|| a.last_report_at.cmp(&b.last_report_at)));
    }
    Ok(items)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesQueueSeries {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub status: String,
    pub photo_count: i64,
    pub cover_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesReportQueueItem {
    pub series: SeriesQueueSeries,
    pub creator: QueueCreator,
    pub urgent: bool,
    pub last_report_at: String,
    pub reports: Vec<QueueReport>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct SeriesQueueRow {
    id: String,
    slug: String,
    title: String,
    status: String,
    photo_count: i64,
    handle: String,
    display_name: String,
    creator_user_id: String,
    creator_banned_at: Option<NaiveDateTime>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct SeriesReportRow {
    id: String,
    series_id: String,
    reason: String,
    details: Option<String>,
    status: String,
    reporter: String,
    created_at: NaiveDateTime,
}

/// `listSeriesReportQueue`: one entry per reported collection, with all its reports. Same views and order as the
/// photo queue.
pub async fn list_series_report_queue(p: &Platform, open_view: bool) -> Result<Vec<SeriesReportQueueItem>> {
    let (filter, order) = if open_view {
        (r#"EXISTS (SELECT 1 FROM "SeriesReport" r WHERE r."seriesId" = s."id" AND r."status" = 'OPEN')"#, "ASC")
    } else {
        (
            r#"EXISTS (SELECT 1 FROM "SeriesReport" r WHERE r."seriesId" = s."id") AND NOT EXISTS (SELECT 1 FROM "SeriesReport" r WHERE r."seriesId" = s."id" AND r."status" = 'OPEN')"#,
            "DESC",
        )
    };
    let rows: Vec<SeriesQueueRow> = sqlx::query_as(&format!(
        r#"SELECT s."id", s."slug", s."title", s."status"::text AS "status", (SELECT count(*) FROM "Photo" ph WHERE ph."seriesId" = s."id") AS "photoCount",
                  c."handle", c."displayName", u."id" AS "creatorUserId", u."bannedAt" AS "creatorBannedAt"
           FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId"
           WHERE {filter} ORDER BY s."createdAt" {order} LIMIT 100"#
    ))
    .fetch_all(&p.pool)
    .await?;
    let ids: Vec<String> = rows.iter().map(|s| s.id.clone()).collect();
    let reports: Vec<SeriesReportRow> = sqlx::query_as(
        r#"SELECT r."id", r."seriesId", r."reason"::text AS "reason", r."details", r."status"::text AS "status", u."username" AS "reporter", r."createdAt"
           FROM "SeriesReport" r JOIN "User" u ON u."id" = r."reporterId" WHERE r."seriesId" = ANY($1) ORDER BY r."createdAt" ASC"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;

    let mut items: Vec<SeriesReportQueueItem> = rows
        .into_iter()
        .map(|s| {
            let reports: Vec<&SeriesReportRow> = reports.iter().filter(|r| r.series_id == s.id && (!open_view || r.status == "OPEN")).collect();
            SeriesReportQueueItem {
                urgent: reports.iter().any(|r| is_urgent(&r.reason)),
                last_report_at: reports.last().map(|r| iso::format(&r.created_at)).unwrap_or_default(),
                reports: reports
                    .iter()
                    .map(|r| QueueReport {
                        id: r.id.clone(),
                        reason: r.reason.clone(),
                        details: r.details.clone(),
                        status: r.status.clone(),
                        reporter: r.reporter.clone(),
                        created_at: iso::format(&r.created_at),
                    })
                    .collect(),
                series: SeriesQueueSeries { cover_url: series_cover_url(&s.slug), id: s.id, slug: s.slug, title: s.title, status: s.status, photo_count: s.photo_count },
                creator: QueueCreator { handle: s.handle, display_name: s.display_name, user_id: s.creator_user_id, banned: s.creator_banned_at.is_some() },
            }
        })
        .collect();
    if open_view {
        items.sort_by(|a, b| b.urgent.cmp(&a.urgent).then_with(|| a.last_report_at.cmp(&b.last_report_at)));
    }
    Ok(items)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModerationCounts {
    pub open_photos: i64,
    pub open_series: i64,
    pub hidden_photos: i64,
    pub suspended_series: i64,
    pub banned_users: i64,
    pub open_messages: i64,
    pub pending_series: i64,
    /// Photos added to live collections, waiting for a moderator.
    pub pending_photos: i64,
}

/// `moderationCounts`.
pub async fn moderation_counts(p: &Platform) -> Result<ModerationCounts> {
    #[allow(clippy::type_complexity)]
    let (open_photos, open_series, hidden_photos, suspended_series, banned_users, open_messages, pending_series, pending_photos): (i64, i64, i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"SELECT
             (SELECT count(*) FROM "Photo" p WHERE EXISTS (SELECT 1 FROM "Report" r WHERE r."photoId" = p."id" AND r."status" = 'OPEN')),
             (SELECT count(*) FROM "Series" s WHERE EXISTS (SELECT 1 FROM "SeriesReport" r WHERE r."seriesId" = s."id" AND r."status" = 'OPEN')),
             (SELECT count(*) FROM "Photo" WHERE "hiddenAt" IS NOT NULL),
             (SELECT count(*) FROM "Series" WHERE "status" = 'SUSPENDED'),
             (SELECT count(*) FROM "User" WHERE "bannedAt" IS NOT NULL),
             (SELECT count(*) FROM "MessageReport" WHERE "status" = 'OPEN'),
             (SELECT count(*) FROM "Series" WHERE "status" = 'IN_REVIEW'),
             (SELECT count(*) FROM "Photo" WHERE "pendingAt" IS NOT NULL)"#,
    )
    .fetch_one(&p.pool)
    .await?;
    Ok(ModerationCounts { open_photos, open_series, hidden_photos, suspended_series, banned_users, open_messages, pending_series, pending_photos })
}

/* ---------- Decisions on a reported photo ---------- */

/// `PhotoDecision`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhotoDecision {
    /// The photo is fine (and is shown again if it had been hidden automatically).
    Dismiss,
    /// The photo is hidden for everyone.
    Remove,
    /// Remove + the whole collection is taken down.
    SuspendSeries,
    /// Suspend + the creator's account is banned.
    BanCreator,
}

impl PhotoDecision {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "dismiss" => Self::Dismiss,
            "remove" => Self::Remove,
            "suspend_series" => Self::SuspendSeries,
            "ban_creator" => Self::BanCreator,
            _ => return None,
        })
    }
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct DecidedPhoto {
    number: i32,
    title: String,
    hidden_at: Option<NaiveDateTime>,
    series_id: String,
    series_title: String,
    creator_user_id: String,
}

/// `decideOnPhoto`: settles the open reports of a photo.
/// `facts`: what the creator reads in the statement of reasons (required for any sanction; `raw_note` stays in the journal).
pub async fn decide_on_photo(p: &Platform, admin_id: &str, photo_id: &str, decision: PhotoDecision, raw_note: Option<&str>, facts: Option<&str>) -> Result<()> {
    // Flag dsa off: decisions on member reports work as before, without facts or a statement of reasons.
    let dsa_on = p.flags.is_enabled(platform::Flag::Dsa).await?;
    let photo: Option<DecidedPhoto> = sqlx::query_as(
        r#"SELECT p."number", p."title", p."hiddenAt", s."id" AS "seriesId", s."title" AS "seriesTitle", c."userId" AS "creatorUserId"
           FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" WHERE p."id" = $1"#,
    )
    .bind(photo_id)
    .fetch_optional(&p.pool)
    .await?;
    let photo = photo.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let label = photo_label(photo.number, &photo.title, &photo.series_title);
    let now = p.now();

    let mut tx = p.pool.begin().await?;
    let reasons: Vec<String> = sqlx::query_scalar(r#"SELECT "reason"::text FROM "Report" WHERE "photoId" = $1 AND "status" = 'OPEN' ORDER BY "createdAt", "id""#)
        .bind(photo_id)
        .fetch_all(&mut *tx)
        .await?;
    let reasons: Vec<&str> = reasons.iter().map(|r| photo_reason_label(r)).collect();
    let status = if decision == PhotoDecision::Dismiss { "DISMISSED" } else { "ACTIONED" };
    let settled = sqlx::query(
        r#"UPDATE "Report" SET "status" = $2::"ReportStatus", "resolvedById" = $3, "resolvedAt" = $4 WHERE "photoId" = $1 AND "status" = 'OPEN'"#,
    )
    .bind(photo_id)
    .bind(status)
    .bind(admin_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if settled.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "These reports were already handled."));
    }

    if decision == PhotoDecision::Dismiss {
        if photo.hidden_at.is_some() && under_takedown(&mut tx, "photo", photo_id).await? {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, TAKEN_DOWN));
        }
        if photo.hidden_at.is_some() {
            sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = NULL WHERE "id" = $1"#).bind(photo_id).execute(&mut *tx).await?;
            log(&mut tx, Some(admin_id), "RESTORE_PHOTO", "photo", photo_id, &label, raw_note, now).await?;
        }
        log(&mut tx, Some(admin_id), "DISMISS_REPORTS", "photo", photo_id, &label, raw_note, now).await?;
        tx.commit().await?;
        return Ok(());
    }
    // The photo is this decision's doing if it hides it now, or if it was hidden automatically by the reports being decided
    // (latest hide by the system). Hidden by an earlier, separate decision: a reversal of this one must not show it again.
    let own_hide = photo.hidden_at.is_none() || {
        let last: Option<Option<String>> =
            sqlx::query_scalar(r#"SELECT "adminId" FROM "ModerationLog" WHERE "action" = 'HIDE_PHOTO' AND "targetId" = $1 ORDER BY "createdAt" DESC, "id" DESC LIMIT 1"#)
                .bind(photo_id)
                .fetch_optional(&mut *tx)
                .await?;
        matches!(last, Some(None))
    };
    if photo.hidden_at.is_none() {
        sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = $2 WHERE "id" = $1"#).bind(photo_id).bind(now).execute(&mut *tx).await?;
    }
    log(&mut tx, Some(admin_id), "HIDE_PHOTO", "photo", photo_id, &label, raw_note, now).await?;
    let user_id = photo.creator_user_id.as_str();
    let mut effects = Effects { photos: if own_hide { vec![photo_id.to_string()] } else { Vec::new() }, ..Default::default() };
    let statement = match decision {
        PhotoDecision::Remove => report_statement_tx(&mut tx, dsa_on, admin_id, user_id, "REMOVED", ("photo", photo_id, &label), &reasons, CONTENT_CLAUSE, facts, effects, now).await?,
        PhotoDecision::SuspendSeries => {
            effects.add_suspended(suspend_series_tx(&mut tx, admin_id, &photo.series_id, raw_note, now).await?);
            report_statement_tx(&mut tx, dsa_on, admin_id, user_id, "RESTRICTED", ("series", &photo.series_id, &photo.series_title), &reasons, CONTENT_CLAUSE, facts, effects, now).await?
        }
        _ => {
            effects.add_suspended(suspend_series_tx(&mut tx, admin_id, &photo.series_id, raw_note, now).await?);
            effects.add_ban(ban_user_tx(&mut tx, admin_id, user_id, raw_note, now).await?);
            report_statement_tx(&mut tx, dsa_on, admin_id, user_id, "ACCOUNT_SUSPENDED", ("user", user_id, &label), &reasons, CONTENT_CLAUSE, facts, effects, now).await?
        }
    };
    tx.commit().await?;
    // Art. 17 DSA: the creator gets the statement of reasons of a decision against their content or account.
    send_statements(p, vec![statement]).await;
    Ok(())
}

/// `SeriesDecision`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeriesDecision {
    /// The collection is fine.
    Dismiss,
    /// The collection is taken down (off sale, restorable from "Taken down").
    SuspendSeries,
    /// Suspend + the creator's account is banned.
    BanCreator,
}

impl SeriesDecision {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "dismiss" => Self::Dismiss,
            "suspend_series" => Self::SuspendSeries,
            "ban_creator" => Self::BanCreator,
            _ => return None,
        })
    }
}

/// `decideOnSeries`: settles the open reports of a collection.
pub async fn decide_on_series(p: &Platform, admin_id: &str, series_id: &str, decision: SeriesDecision, raw_note: Option<&str>, facts: Option<&str>) -> Result<()> {
    // Flag dsa off: decisions on member reports work as before, without facts or a statement of reasons.
    let dsa_on = p.flags.is_enabled(platform::Flag::Dsa).await?;
    let series: Option<(String, String)> = sqlx::query_as(
        r#"SELECT s."title", c."userId" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."id" = $1"#,
    )
    .bind(series_id)
    .fetch_optional(&p.pool)
    .await?;
    let (title, creator_user_id) = series.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let now = p.now();

    let mut tx = p.pool.begin().await?;
    let reasons: Vec<String> = sqlx::query_scalar(r#"SELECT "reason"::text FROM "SeriesReport" WHERE "seriesId" = $1 AND "status" = 'OPEN' ORDER BY "createdAt", "id""#)
        .bind(series_id)
        .fetch_all(&mut *tx)
        .await?;
    let reasons: Vec<&str> = reasons.iter().map(|r| photo_reason_label(r)).collect();
    let status = if decision == SeriesDecision::Dismiss { "DISMISSED" } else { "ACTIONED" };
    let settled = sqlx::query(
        r#"UPDATE "SeriesReport" SET "status" = $2::"ReportStatus", "resolvedById" = $3, "resolvedAt" = $4 WHERE "seriesId" = $1 AND "status" = 'OPEN'"#,
    )
    .bind(series_id)
    .bind(status)
    .bind(admin_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if settled.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "These reports were already handled."));
    }

    if decision == SeriesDecision::Dismiss {
        log(&mut tx, Some(admin_id), "DISMISS_REPORTS", "series", series_id, &title, raw_note, now).await?;
        tx.commit().await?;
        return Ok(());
    }
    let mut effects = Effects::default();
    effects.add_suspended(suspend_series_tx(&mut tx, admin_id, series_id, raw_note, now).await?);
    let statement = if decision == SeriesDecision::BanCreator {
        effects.add_ban(ban_user_tx(&mut tx, admin_id, &creator_user_id, raw_note, now).await?);
        report_statement_tx(&mut tx, dsa_on, admin_id, &creator_user_id, "ACCOUNT_SUSPENDED", ("user", &creator_user_id, &title), &reasons, CONTENT_CLAUSE, facts, effects, now).await?
    } else {
        report_statement_tx(&mut tx, dsa_on, admin_id, &creator_user_id, "RESTRICTED", ("series", series_id, &title), &reasons, CONTENT_CLAUSE, facts, effects, now).await?
    };
    tx.commit().await?;
    send_statements(p, vec![statement]).await;
    Ok(())
}

/* ---------- Direct actions ---------- */

/// `suspendSeriesTx`: inside the caller's transaction. A draft cannot be suspended; an already suspended one is left as is.
/// Returns the collection and the status it had when this call suspended it (`None` when it already was).
pub async fn suspend_series_tx(conn: &mut PgConnection, admin_id: &str, series_id: &str, raw_note: Option<&str>, now: NaiveDateTime) -> Result<Option<(String, String)>> {
    let s: Option<(String, String)> = sqlx::query_as(r#"SELECT "title", "status"::text FROM "Series" WHERE "id" = $1"#).bind(series_id).fetch_optional(&mut *conn).await?;
    let (title, status) = s.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if status == "DRAFT" {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "A draft is not public: there is nothing to suspend."));
    }
    if status == "SUSPENDED" {
        return Ok(None);
    }
    sqlx::query(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "id" = $1"#).bind(series_id).execute(&mut *conn).await?;
    log(conn, Some(admin_id), "SUSPEND_SERIES", "series", series_id, &title, raw_note, now).await?;
    Ok(Some((series_id.to_string(), status)))
}

/// `suspendSeries`.
pub async fn suspend_series(p: &Platform, admin_id: &str, series_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    suspend_series_tx(&mut tx, admin_id, series_id, raw_note, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/// `restoreSeries`: only a suspended collection, and not while its creator is banned.
pub async fn restore_series(p: &Platform, admin_id: &str, series_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let s: Option<(String, String, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT s."title", s."status"::text, u."bannedAt" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId"
           WHERE s."id" = $1"#,
    )
    .bind(series_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (title, _, banned_at) = s.filter(|(_, status, _)| status == "SUSPENDED").ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if banned_at.is_some() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The creator is banned: lift the ban first."));
    }
    if under_takedown(&mut tx, "series", series_id).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, TAKEN_DOWN));
    }
    sqlx::query(r#"UPDATE "Series" SET "status" = 'LIVE' WHERE "id" = $1"#).bind(series_id).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "RESTORE_SERIES", "series", series_id, &title, raw_note, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/* ---------- Review before publication ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct PendingCase {
    pub name: String,
    pub price_cents: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPhoto {
    pub id: String,
    pub number: i32,
    pub title: String,
    pub rarity: String,
    pub is_bonus: bool,
    pub image_url: String,
    pub full_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSeries {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    #[serde(with = "iso::option")]
    pub submitted_at: Option<NaiveDateTime>,
    pub creator: String,
    pub creator_name: String,
    pub kyc_verified: bool,
    pub cases: Vec<PendingCase>,
    pub photos: Vec<PendingPhoto>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PendingRow {
    id: String,
    title: String,
    description: Option<String>,
    rights_attested_at: Option<NaiveDateTime>,
    handle: String,
    display_name: String,
    kyc_verified_at: Option<NaiveDateTime>,
}

/// `listPendingSeries`: collections submitted by their creators, oldest first, with what a reviewer needs to decide.
pub async fn list_pending_series(p: &Platform, viewer_id: &str) -> Result<Vec<PendingSeries>> {
    let urls = MediaUrls::for_user(p, viewer_id).await?;
    let rows: Vec<PendingRow> = sqlx::query_as(
        r#"SELECT s."id", s."title", s."description", s."rightsAttestedAt", c."handle", c."displayName", c."kycVerifiedAt"
           FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."status" = 'IN_REVIEW' ORDER BY s."createdAt" ASC"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for s in rows {
        let cases: Vec<PendingCase> = sqlx::query_as(r#"SELECT "name", "priceCents" FROM "Case" WHERE "seriesId" = $1 ORDER BY "id""#).bind(&s.id).fetch_all(&p.pool).await?;
        let photos: Vec<(String, i32, String, String, bool)> =
            sqlx::query_as(r#"SELECT "id", "number", "title", "rarity", "isBonus" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "number" ASC"#)
                .bind(&s.id)
                .fetch_all(&p.pool)
                .await?;
        out.push(PendingSeries {
            id: s.id,
            title: s.title,
            description: s.description,
            submitted_at: s.rights_attested_at,
            creator: s.handle,
            creator_name: s.display_name,
            kyc_verified: s.kyc_verified_at.is_some(),
            cases,
            photos: photos
                .into_iter()
                .map(|(id, number, title, rarity, is_bonus)| PendingPhoto { image_url: urls.thumb(&id), full_url: urls.photo(&id), id, number, title, rarity, is_bonus })
                .collect(),
        });
    }
    Ok(out)
}

/// `approveSeries`: a submitted collection goes on sale.
pub async fn approve_series(p: &Platform, admin_id: &str, series_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let s: Option<(String, String, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT s."title", s."status"::text, u."bannedAt" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId"
           WHERE s."id" = $1"#,
    )
    .bind(series_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (title, _, banned_at) = s.filter(|(_, status, _)| status == "IN_REVIEW").ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if banned_at.is_some() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The creator is banned."));
    }
    if under_takedown(&mut tx, "series", series_id).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, TAKEN_DOWN));
    }
    sqlx::query(r#"UPDATE "Series" SET "status" = 'LIVE', "reviewNote" = NULL WHERE "id" = $1"#).bind(series_id).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "APPROVE_SERIES", "series", series_id, &title, raw_note, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/// `rejectSeries`: back to draft; the reason is required and shown to the creator.
pub async fn reject_series(p: &Platform, admin_id: &str, series_id: &str, raw_note: Option<&str>) -> Result<()> {
    let reason = note(raw_note, MAX_NOTE).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Give the creator a reason."))?;
    let mut tx = p.pool.begin().await?;
    let s: Option<(String, String)> = sqlx::query_as(r#"SELECT "title", "status"::text FROM "Series" WHERE "id" = $1"#).bind(series_id).fetch_optional(&mut *tx).await?;
    let (title, _) = s.filter(|(_, status)| status == "IN_REVIEW").ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    sqlx::query(r#"UPDATE "Series" SET "status" = 'DRAFT', "reviewNote" = $2 WHERE "id" = $1"#).bind(series_id).bind(&reason).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "REJECT_SERIES", "series", series_id, &title, Some(&reason), p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/// `restorePhoto`: shows a hidden photo again.
/* ---------- Photos added to a published collection ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedPhoto {
    pub id: String,
    pub number: i32,
    pub title: String,
    /// The rarity's label (its key when the collection no longer has it).
    pub rarity: String,
    #[serde(with = "iso")]
    pub added_at: NaiveDateTime,
    pub image_url: String,
    pub full_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPhotosOfSeries {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub creator_name: String,
    pub photos: Vec<AddedPhoto>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct AddedPhotoRow {
    id: String,
    number: i32,
    title: String,
    rarity: String,
    pending_at: NaiveDateTime,
    series_id: String,
    series_title: String,
    rarities: serde_json::Value,
    handle: String,
    display_name: String,
}

/// `listPendingPhotos`: photos added to live collections and waiting for a moderator, grouped by collection, oldest
/// first.
pub async fn list_pending_photos(p: &Platform, viewer_id: &str) -> Result<Vec<PendingPhotosOfSeries>> {
    let urls = MediaUrls::for_user(p, viewer_id).await?;
    let rows: Vec<AddedPhotoRow> = sqlx::query_as(
        r#"SELECT p."id", p."number", p."title", p."rarity", p."pendingAt", s."id" AS "seriesId", s."title" AS "seriesTitle", s."rarities",
                  c."handle", c."displayName"
           FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId"
           WHERE p."pendingAt" IS NOT NULL ORDER BY p."pendingAt" ASC, p."id" ASC"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let mut out: Vec<PendingPhotosOfSeries> = Vec::new();
    for r in rows {
        let label = r
            .rarities
            .as_array()
            .and_then(|tiers| tiers.iter().find(|t| t.get("key").and_then(|k| k.as_str()) == Some(r.rarity.as_str())))
            .and_then(|t| t.get("label").and_then(|l| l.as_str()))
            .map(str::to_string)
            .unwrap_or_else(|| r.rarity.clone());
        let photo = AddedPhoto { image_url: urls.thumb(&r.id), full_url: urls.photo(&r.id), id: r.id, number: r.number, title: r.title, rarity: label, added_at: r.pending_at };
        match out.iter_mut().find(|s| s.id == r.series_id) {
            Some(s) => s.photos.push(photo),
            None => out.push(PendingPhotosOfSeries { id: r.series_id, title: r.series_title, creator: r.handle, creator_name: r.display_name, photos: vec![photo] }),
        }
    }
    Ok(out)
}

/// `approvePhoto`: the photo enters the draw from now on (fairness verification counts it from `releasedAt`).
pub async fn approve_photo(p: &Platform, admin_id: &str, photo_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let ph: Option<(i32, String, Option<NaiveDateTime>, String)> = sqlx::query_as(
        r#"SELECT p."number", p."title", p."pendingAt", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."id" = $1"#,
    )
    .bind(photo_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (number, title, _, series_title) = ph.filter(|(_, _, pending, _)| pending.is_some()).ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let now = p.now();
    if under_takedown(&mut tx, "photo", photo_id).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, TAKEN_DOWN));
    }
    sqlx::query(r#"UPDATE "Photo" SET "pendingAt" = NULL, "releasedAt" = $2 WHERE "id" = $1"#).bind(photo_id).bind(now).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "APPROVE_PHOTO", "photo", photo_id, &photo_label(number, &title, &series_title), raw_note, now).await?;
    tx.commit().await?;
    Ok(())
}

/// `rejectPhoto`: deletes a refused photo (nobody ever drew it); the reason is shown to the creator in their studio.
pub async fn reject_photo(p: &Platform, admin_id: &str, photo_id: &str, raw_note: Option<&str>) -> Result<()> {
    let Some(reason) = note(raw_note, MAX_NOTE) else {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Give the creator a reason."));
    };
    let ph: Option<(i32, String, Option<NaiveDateTime>, String, String, String)> = sqlx::query_as(
        r#"SELECT p."number", p."title", p."pendingAt", p."seriesId", p."storageKey", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."id" = $1"#,
    )
    .bind(photo_id)
    .fetch_optional(&p.pool)
    .await?;
    let (number, title, _, series_id, storage_key, series_title) = ph.filter(|r| r.2.is_some()).ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if is_photo_held(&mut *p.pool.acquire().await?, photo_id).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Under a legal hold: this photo cannot be deleted. Hide it instead."));
    }
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let deleted = sqlx::query(r#"DELETE FROM "Photo" WHERE "id" = $1 AND "pendingAt" IS NOT NULL"#).bind(photo_id).execute(&mut *tx).await?;
    // Prisma's delete with a condition throws P2025 when the photo was decided meanwhile.
    if deleted.rows_affected() == 0 {
        return Err(Error::internal("No record was found for a delete."));
    }
    sqlx::query(r#"UPDATE "Series" SET "reviewNote" = $2 WHERE "id" = $1"#).bind(&series_id).bind(format!("#{number} {title}: {reason}")).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "REJECT_PHOTO", "photo", photo_id, &photo_label(number, &title, &series_title), Some(&reason), now).await?;
    tx.commit().await?;
    catalog::storage::delete_image(p, Some(&storage_key)).await;
    Ok(())
}

pub async fn restore_photo(p: &Platform, admin_id: &str, photo_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let ph: Option<(i32, String, Option<NaiveDateTime>, String)> = sqlx::query_as(
        r#"SELECT p."number", p."title", p."hiddenAt", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."id" = $1"#,
    )
    .bind(photo_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (number, title, _, series_title) = ph.filter(|(_, _, hidden, _)| hidden.is_some()).ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if under_takedown(&mut tx, "photo", photo_id).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, TAKEN_DOWN));
    }
    sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = NULL WHERE "id" = $1"#).bind(photo_id).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "RESTORE_PHOTO", "photo", photo_id, &photo_label(number, &title, &series_title), raw_note, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/// (id, username, role, bannedAt, creator id) of the account to ban.
type BanTarget = (String, String, String, Option<NaiveDateTime>, Option<String>);

/// `BanEffects`: what a ban changed (nothing when the account already was banned), so a reversed decision can undo exactly that.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BanEffects {
    pub banned: bool,
    /// The creator profile it switched off (it was active).
    pub creator_id: Option<String>,
    /// The cases it took off sale (they were on sale).
    pub cases: Vec<String>,
    /// The collections it suspended, with the status they had.
    pub series: Vec<(String, String)>,
}

/// `banUserTx`: inside the caller's transaction. Sessions are revoked, open trades closed, creator mode switched off
/// (cases off sale, live and archived collections suspended). Moderators and oneself cannot be banned; an already
/// banned account is left as is. Returns what it changed.
pub async fn ban_user_tx(conn: &mut PgConnection, admin_id: &str, user_id: &str, raw_note: Option<&str>, now: NaiveDateTime) -> Result<BanEffects> {
    let user: Option<BanTarget> = sqlx::query_as(
        r#"SELECT u."id", u."username", u."role"::text, u."bannedAt", c."id" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id" WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    let (id, username, role, banned_at, creator_id) = user.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if role == "ADMIN" {
        return Err(Error::msg(ErrorCode::FORBIDDEN, "Moderators cannot be banned."));
    }
    if id == admin_id {
        return Err(Error::msg(ErrorCode::FORBIDDEN, "You cannot ban yourself."));
    }
    let mut effects = BanEffects::default();
    if banned_at.is_some() {
        return Ok(effects);
    }
    effects.banned = true;
    sqlx::query(r#"UPDATE "User" SET "bannedAt" = $2, "banReason" = $3 WHERE "id" = $1"#)
        .bind(user_id)
        .bind(now)
        .bind(note(raw_note, MAX_NOTE))
        .execute(&mut *conn)
        .await?;
    sqlx::query(r#"DELETE FROM "Session" WHERE "userId" = $1"#).bind(user_id).execute(&mut *conn).await?;
    sqlx::query(r#"DELETE FROM "ApiToken" WHERE "userId" = $1"#).bind(user_id).execute(&mut *conn).await?;
    economy::trades::close_open_trades(&mut *conn, user_id, now).await?;
    if let Some(creator_id) = creator_id {
        let active: bool = sqlx::query_scalar(r#"SELECT "active" FROM "Creator" WHERE "id" = $1"#).bind(&creator_id).fetch_one(&mut *conn).await?;
        if active {
            effects.creator_id = Some(creator_id.clone());
        }
        sqlx::query(r#"UPDATE "Creator" SET "active" = false WHERE "id" = $1"#).bind(&creator_id).execute(&mut *conn).await?;
        effects.cases = sqlx::query_scalar(r#"SELECT "id" FROM "Case" WHERE "active" AND "seriesId" IN (SELECT "id" FROM "Series" WHERE "creatorId" = $1) ORDER BY "id""#)
            .bind(&creator_id)
            .fetch_all(&mut *conn)
            .await?;
        sqlx::query(r#"UPDATE "Case" SET "active" = false WHERE "seriesId" IN (SELECT "id" FROM "Series" WHERE "creatorId" = $1)"#)
            .bind(&creator_id)
            .execute(&mut *conn)
            .await?;
        effects.series = sqlx::query_as(r#"SELECT "id", "status"::text FROM "Series" WHERE "creatorId" = $1 AND "status" IN ('LIVE', 'ARCHIVED') ORDER BY "id""#)
            .bind(&creator_id)
            .fetch_all(&mut *conn)
            .await?;
        sqlx::query(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "creatorId" = $1 AND "status" IN ('LIVE', 'ARCHIVED')"#)
            .bind(&creator_id)
            .execute(&mut *conn)
            .await?;
    }
    log(conn, Some(admin_id), "BAN_USER", "user", user_id, &username, raw_note, now).await?;
    Ok(effects)
}

/// `banUser`.
pub async fn ban_user(p: &Platform, admin_id: &str, user_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    ban_user_tx(&mut tx, admin_id, user_id, raw_note, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/// `unbanUser`: lifts a ban. Suspended collections stay suspended: restore them one by one after review.
pub async fn unban_user(p: &Platform, admin_id: &str, user_id: &str, raw_note: Option<&str>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let user: Option<(String, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "username", "bannedAt" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&mut *tx).await?;
    let (username, _) = user.filter(|(_, banned)| banned.is_some()).ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if under_takedown(&mut tx, "user", user_id).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, TAKEN_DOWN));
    }
    sqlx::query(r#"UPDATE "User" SET "bannedAt" = NULL, "banReason" = NULL WHERE "id" = $1"#).bind(user_id).execute(&mut *tx).await?;
    log(&mut tx, Some(admin_id), "UNBAN_USER", "user", user_id, &username, raw_note, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/* ---------- Lookups ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
pub struct CreatorSeries {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FoundCreator {
    pub handle: String,
    pub series: Vec<CreatorSeries>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundUser {
    pub id: String,
    pub username: String,
    pub email: String,
    pub role: String,
    pub banned: bool,
    pub ban_reason: Option<String>,
    pub verified: bool,
    pub deleted: bool,
    /// A demo account (`@onlycase.local`).
    pub demo: bool,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub reports_made: i64,
    pub creator: Option<FoundCreator>,
}

/// One page of the accounts list, and how many match in all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsersPage {
    pub users: Vec<FoundUser>,
    pub total: i64,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct FoundRow {
    id: String,
    username: String,
    email: String,
    role: String,
    banned_at: Option<NaiveDateTime>,
    ban_reason: Option<String>,
    email_verified_at: Option<NaiveDateTime>,
    deleted_at: Option<NaiveDateTime>,
    created_at: NaiveDateTime,
    reports_made: i64,
    creator_id: Option<String>,
    handle: Option<String>,
}

/// The query of an admin search: trimmed and cut at 60 characters.
pub fn search_query(query: &str) -> String {
    js_slice(js_trim(query), 60).to_string()
}

/// Accounts per page of the admin list (`USERS_PAGE`).
pub const USERS_PAGE: i64 = 50;

/// `searchUsers`: every account (newest first), or only the banned ones (latest ban first), optionally narrowed by
/// username or email (case-insensitive substring); a page at a time from `skip`, with the total that match.
pub async fn search_users(p: &Platform, query: &str, banned: bool, skip: i64) -> Result<UsersPage> {
    let q = search_query(query);
    let mut filters = vec!["TRUE"];
    if !q.is_empty() {
        filters.push(r#"(u."username" ILIKE '%' || $1 || '%' OR u."email" ILIKE '%' || $1 || '%')"#);
    }
    if banned {
        filters.push(r#"u."bannedAt" IS NOT NULL"#);
    }
    let filter = filters.join(" AND ");
    let order = if banned { r#"u."bannedAt" DESC, u."id""# } else { r#"u."createdAt" DESC, u."id""# };
    let rows: Vec<FoundRow> = sqlx::query_as(&format!(
        r#"SELECT u."id", u."username", u."email", u."role"::text AS "role", u."bannedAt", u."banReason", u."emailVerifiedAt", u."deletedAt", u."createdAt",
                  (SELECT count(*) FROM "Report" r WHERE r."reporterId" = u."id")
                    + (SELECT count(*) FROM "SeriesReport" r WHERE r."reporterId" = u."id") AS "reportsMade", c."id" AS "creatorId", c."handle"
           FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id"
           WHERE {filter} AND ($1::text IS NOT NULL) ORDER BY {order} OFFSET $2 LIMIT $3"#
    ))
    .bind(&q)
    .bind(skip.max(0))
    .bind(USERS_PAGE)
    .fetch_all(&p.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(&format!(r#"SELECT count(*) FROM "User" u WHERE {filter} AND ($1::text IS NOT NULL)"#)).bind(&q).fetch_one(&p.pool).await?;
    let mut users = Vec::with_capacity(rows.len());
    for u in rows {
        let creator = match (u.creator_id, u.handle) {
            (Some(creator_id), Some(handle)) => {
                let series: Vec<CreatorSeries> = sqlx::query_as(
                    r#"SELECT "id", "slug", "title", "status"::text AS "status" FROM "Series" WHERE "creatorId" = $1 AND "status" <> 'DRAFT' ORDER BY "id""#,
                )
                .bind(&creator_id)
                .fetch_all(&p.pool)
                .await?;
                Some(FoundCreator { handle, series })
            }
            _ => None,
        };
        users.push(FoundUser {
            demo: u.email.ends_with("@onlycase.local"),
            id: u.id,
            username: u.username,
            email: u.email,
            role: u.role,
            banned: u.banned_at.is_some(),
            ban_reason: u.ban_reason,
            verified: u.email_verified_at.is_some(),
            deleted: u.deleted_at.is_some(),
            created_at: u.created_at,
            reports_made: u.reports_made,
            creator,
        });
    }
    Ok(UsersPage { users, total })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TakedownSeries {
    pub id: String,
    pub title: String,
    pub creator: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TakedownPhoto {
    pub id: String,
    pub label: String,
    pub series: String,
    pub image_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Takedowns {
    pub series: Vec<TakedownSeries>,
    pub photos: Vec<TakedownPhoto>,
}

/// `listTakedowns`: series and photos currently taken down (50 of each, latest first), so they can be restored.
pub async fn list_takedowns(p: &Platform, viewer_id: &str) -> Result<Takedowns> {
    let urls = MediaUrls::for_user(p, viewer_id).await?;
    let series: Vec<(String, String, String)> = sqlx::query_as(
        r#"SELECT s."id", s."title", c."handle" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId"
           WHERE s."status" = 'SUSPENDED' ORDER BY s."createdAt" DESC LIMIT 50"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let photos: Vec<(String, i32, String, String)> = sqlx::query_as(
        r#"SELECT p."id", p."number", p."title", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId"
           WHERE p."hiddenAt" IS NOT NULL ORDER BY p."hiddenAt" DESC LIMIT 50"#,
    )
    .fetch_all(&p.pool)
    .await?;
    Ok(Takedowns {
        series: series.into_iter().map(|(id, title, creator)| TakedownSeries { id, title, creator }).collect(),
        photos: photos.into_iter().map(|(id, number, title, series)| TakedownPhoto { image_url: urls.photo(&id), id, label: format!("#{number} {title}"), series }).collect(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: String,
    pub action: String,
    pub target_type: String,
    pub target: String,
    pub note: Option<String>,
    pub by: String,
    pub created_at: String,
}

/// (id, action, targetType, targetLabel, note, admin username, createdAt).
type LogRow = (String, String, String, String, Option<String>, Option<String>, NaiveDateTime);

/// `listModerationLog`: the latest 100 entries; `by` is "system" for automatic actions.
pub async fn list_moderation_log(p: &Platform) -> Result<Vec<LogEntry>> {
    let rows: Vec<LogRow> = sqlx::query_as(
        r#"SELECT l."id", l."action"::text, l."targetType", l."targetLabel", l."note", u."username", l."createdAt"
           FROM "ModerationLog" l LEFT JOIN "User" u ON u."id" = l."adminId" ORDER BY l."createdAt" DESC LIMIT 100"#,
    )
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, action, target_type, target, note, by, created_at)| LogEntry {
            id,
            action,
            target_type,
            target,
            note,
            by: by.unwrap_or_else(|| "system".into()),
            created_at: iso::format(&created_at),
        })
        .collect())
}
