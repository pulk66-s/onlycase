//! Authorities (`src/server/legal.ts`, docs/AUTHORITIES.md): emergency takedown, legal holds, register of requisitions and
//! the data package for an authority.
//!
//! - Emergency takedown: a photo, a collection or an account hidden everywhere at once (CSAM, or an order of an authority),
//!   with the moderation primitives (photo hidden, collection suspended, account banned) plus `takenDownAt` on the collection
//!   or account. Its evidence goes under a legal hold; the statement of reasons (art. 17 DSA) goes out at once unless the
//!   authority requires confidentiality.
//! - Legal holds: excluded from the retention purge (`crate::retention::with_holds`), from account deletion
//!   (`identity::account_deletion`) and from complaint reversals (`crate::dsa`); the checks are `platform::legal_hold`.
//! - Register of requisitions (super admin), private attachments, one JSON package with its SHA-256; every view and export
//!   journaled.
//!
//! Lifting a hold completes the erasures it deferred: that lives in `identity` (which depends on this crate), so the lift
//! route is served by the identity router.

use chrono::NaiveDateTime;
use platform::audit::log;
use platform::db::new_id;
use platform::i18n::{as_locale, t};
use platform::text::note;
use platform::time::iso;
use platform::{vars, Error, ErrorCode, Platform, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;

use crate::dsa::{create_statement_tx, send_statements, Effects, PendingStatement, StatementInput};
use crate::moderation::{ban_user_tx, suspend_series_tx};

pub const HOLD_ENTITIES: [&str; 7] = ["USER", "PHOTO", "SERIES", "MESSAGE", "CONVERSATION", "CONNECTION_LOGS", "EMAIL"];
pub const TAKEDOWN_TARGETS: [&str; 3] = ["PHOTO", "SERIES", "USER"];
pub const TAKEDOWN_GROUNDS: [&str; 2] = ["CSAM", "AUTHORITY_ORDER"];
pub const REQUISITION_STATUSES: [&str; 4] = ["RECEIVED", "IN_PROGRESS", "ANSWERED", "CLOSED"];
/// What an export may contain besides the identity of the accounts (always there).
/// "messages": only the conversations the requisition names; "allMessages": every conversation of the accounts.
pub const REQUESTED_DATA: [&str; 6] = ["connectionLogs", "purchases", "openings", "messages", "allMessages", "moderation"];

pub const MAX_SHORT: usize = 200;
pub const MAX_TEXT: usize = 4000;
pub const MAX_REASON: usize = 500;
pub const MAX_ACCOUNTS: usize = 20;
pub const MAX_CONVERSATIONS: usize = 50;
pub const MAX_FILES_PER_REQUISITION: i64 = 20;
pub const PHAROS_URL: &str = "https://www.internet-signalement.gouv.fr";
pub const CSAM_CLAUSE: &str = "French Criminal Code, art. 227-23 (child sexual abuse material)";
pub const ORDER_CLAUSE: &str = "Order of a competent authority (art. 9 DSA, art. 6 LCEN)";
pub const EXPORT_FORMAT: &str = "onlycase-requisition-export/1";

fn need(raw: Option<&str>, max: usize, message: &str) -> Result<String> {
    note(raw, max).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, message))
}

fn missing() -> Error {
    Error::msg(ErrorCode::NOT_FOUND, "Nothing matches this identifier.")
}

fn photo_label(number: i32, title: &str, series: &str) -> String {
    format!("#{number} {title} ({series})")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// SHA-256 of some bytes, in hex.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/* ---------- What a reference points to ---------- */

/// `findAccount`: an account by id, username, e-mail address or creator handle (with or without @). `(id, "@username")`.
pub async fn find_account(conn: &mut PgConnection, reference: &str) -> Result<Option<(String, String)>> {
    let key = platform::text::js_trim(reference).trim_start_matches('@').to_string();
    if key.is_empty() {
        return Ok(None);
    }
    let u: Option<(String, String)> = sqlx::query_as(
        r#"SELECT u."id", u."username" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id"
           WHERE u."id" = $1 OR u."username" = $1 OR u."email" = lower($1) OR c."handle" = $1 ORDER BY u."createdAt" LIMIT 1"#,
    )
    .bind(&key)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(u.map(|(id, username)| (id, format!("@{username}"))))
}

async fn resolve_hold_entity(conn: &mut PgConnection, kind: &str, reference: &str) -> Result<(String, String)> {
    let key = platform::text::js_trim(reference).to_string();
    match kind {
        "EMAIL" => {
            let email = key.to_lowercase();
            let valid = email.split_once('@').is_some_and(|(a, d)| !a.is_empty() && d.contains('.') && !d.starts_with('.') && !d.ends_with('.')) && !email.contains(char::is_whitespace);
            if !valid {
                return Err(Error::msg(ErrorCode::INVALID_INPUT, "Enter a valid e-mail address."));
            }
            Ok((email.clone(), email))
        }
        "USER" | "CONNECTION_LOGS" => {
            let (id, label) = find_account(conn, &key).await?.ok_or_else(missing)?;
            Ok((id, if kind == "USER" { label } else { format!("{label} (connection logs)") }))
        }
        "PHOTO" => {
            let r: Option<(String, i32, String, String)> =
                sqlx::query_as(r#"SELECT p."id", p."number", p."title", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."id" = $1"#)
                    .bind(&key)
                    .fetch_optional(&mut *conn)
                    .await?;
            let (id, n, title, series) = r.ok_or_else(missing)?;
            Ok((id, photo_label(n, &title, &series)))
        }
        "SERIES" => {
            let r: Option<(String, String)> = sqlx::query_as(r#"SELECT "id", "title" FROM "Series" WHERE "id" = $1 OR "slug" = $1 LIMIT 1"#).bind(&key).fetch_optional(&mut *conn).await?;
            r.ok_or_else(missing)
        }
        "MESSAGE" => {
            let r: Option<(String, String)> =
                sqlx::query_as(r#"SELECT m."id", u."username" FROM "Message" m JOIN "User" u ON u."id" = m."senderId" WHERE m."id" = $1"#).bind(&key).fetch_optional(&mut *conn).await?;
            let (id, username) = r.ok_or_else(missing)?;
            Ok((id, format!("Message from @{username}")))
        }
        _ => {
            let r: Option<(String, String, String)> = sqlx::query_as(
                r#"SELECT v."id", u."username", c."handle" FROM "Conversation" v JOIN "User" u ON u."id" = v."userId" JOIN "Creator" c ON c."id" = v."creatorId" WHERE v."id" = $1"#,
            )
            .bind(&key)
            .fetch_optional(&mut *conn)
            .await?;
            let (id, user, handle) = r.ok_or_else(missing)?;
            Ok((id, format!("@{user} ↔ @{handle}")))
        }
    }
}

/* ---------- Legal holds ---------- */

/// `HoldInput`.
#[derive(Debug, Clone, Default)]
pub struct HoldInput {
    pub entity_type: String,
    pub reference: String,
    pub reason: String,
    pub requisition_id: Option<String>,
    pub takedown_id: Option<String>,
}

/// `placeHoldTx`: places a hold (or returns the active one on the same entity for the same requisition / takedown).
pub async fn place_hold_tx(conn: &mut PgConnection, admin_id: &str, input: &HoldInput, now: NaiveDateTime) -> Result<String> {
    if !HOLD_ENTITIES.contains(&input.entity_type.as_str()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick what the hold applies to."));
    }
    let reason = need(Some(&input.reason), MAX_REASON, "Give the reason of the hold.")?;
    let (entity_id, label) = resolve_hold_entity(conn, &input.entity_type, &input.reference).await?;
    if let Some(r) = &input.requisition_id {
        let exists: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Requisition" WHERE "id" = $1"#).bind(r).fetch_optional(&mut *conn).await?;
        if exists.is_none() {
            return Err(Error::app(ErrorCode::NOT_FOUND));
        }
    }
    let same: Option<String> = sqlx::query_scalar(
        r#"SELECT "id" FROM "LegalHold" WHERE "entityType" = $1::"HoldEntity" AND "entityId" = $2 AND "endedAt" IS NULL
             AND "requisitionId" IS NOT DISTINCT FROM $3 AND "takedownId" IS NOT DISTINCT FROM $4 LIMIT 1"#,
    )
    .bind(&input.entity_type)
    .bind(&entity_id)
    .bind(&input.requisition_id)
    .bind(&input.takedown_id)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(id) = same {
        return Ok(id);
    }
    let id = new_id();
    sqlx::query(
        r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason", "requisitionId", "takedownId", "createdById", "startedAt")
           VALUES ($1, $2::"HoldEntity", $3, $4, $5, $6, $7, $8, $9)"#,
    )
    .bind(&id)
    .bind(&input.entity_type)
    .bind(&entity_id)
    .bind(&label)
    .bind(&reason)
    .bind(&input.requisition_id)
    .bind(&input.takedown_id)
    .bind(admin_id)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    log(conn, Some(admin_id), "PLACE_HOLD", "hold", &id, &format!("{} {label}", input.entity_type), Some(&reason), now).await?;
    Ok(id)
}

/// `placeHold`.
pub async fn place_hold(p: &Platform, admin_id: &str, input: &HoldInput) -> Result<String> {
    let mut tx = p.pool.begin().await?;
    let id = place_hold_tx(&mut tx, admin_id, input, p.now()).await?;
    tx.commit().await?;
    Ok(id)
}

/// `liftHold` (without the deferred erasures: the identity route that calls it runs them right after).
pub async fn lift_hold(p: &Platform, admin_id: &str, hold_id: &str, raw_note: Option<&str>) -> Result<()> {
    let note_text = need(raw_note, MAX_REASON, "Say why the hold ends.")?;
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let h: Option<(String, String)> = sqlx::query_as(r#"SELECT "entityType"::text, "label" FROM "LegalHold" WHERE "id" = $1"#).bind(hold_id).fetch_optional(&mut *tx).await?;
    let (kind, label) = h.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let ended = sqlx::query(r#"UPDATE "LegalHold" SET "endedAt" = $2, "endedById" = $3, "endNote" = $4 WHERE "id" = $1 AND "endedAt" IS NULL"#)
        .bind(hold_id)
        .bind(now)
        .bind(admin_id)
        .bind(&note_text)
        .execute(&mut *tx)
        .await?;
    if ended.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This hold was already lifted."));
    }
    log(&mut tx, Some(admin_id), "LIFT_HOLD", "hold", hold_id, &format!("{kind} {label}"), Some(&note_text), now).await?;
    tx.commit().await?;
    Ok(())
}

/// `listHolds`: active ones first, latest first.
pub async fn list_holds(p: &Platform) -> Result<Vec<Value>> {
    type Row = (String, String, String, String, String, NaiveDateTime, Option<NaiveDateTime>, Option<String>, Option<String>, Option<String>, Option<String>);
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT h."id", h."entityType"::text, h."entityId", h."label", h."reason", h."startedAt", h."endedAt", h."endNote", r."authority", r."reference", t."targetLabel"
           FROM "LegalHold" h LEFT JOIN "Requisition" r ON r."id" = h."requisitionId" LEFT JOIN "Takedown" t ON t."id" = h."takedownId"
           ORDER BY h."endedAt" DESC NULLS FIRST, h."startedAt" DESC LIMIT 200"#,
    )
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, kind, entity_id, label, reason, started, ended, end_note, authority, reference, takedown)| {
            json!({
                "id": id, "entityType": kind, "entityId": entity_id, "label": label, "reason": reason, "active": ended.is_none(),
                "requisition": authority.zip(reference).map(|(a, r)| format!("{a} · {r}")), "takedown": takedown,
                "startedAt": iso::format(&started), "endedAt": ended.as_ref().map(iso::format), "endNote": end_note,
            })
        })
        .collect())
}

/* ---------- Emergency takedown ---------- */

/// `TakedownInput`.
#[derive(Debug, Clone, Default)]
pub struct TakedownInput {
    pub target_type: String,
    pub reference: String,
    pub ground: String,
    pub requisition_id: Option<String>,
    pub facts: String,
    pub note: Option<String>,
    pub confidential: bool,
    pub confidential_reason: Option<String>,
    pub notify_after: Option<String>,
    pub notify_condition: Option<String>,
}

/// `resolveTakedownTarget`: `(id, label, owner user id)`.
pub async fn resolve_takedown_target(conn: &mut PgConnection, kind: &str, reference: &str) -> Result<(String, String, String)> {
    let key = platform::text::js_trim(reference).to_string();
    match kind {
        "PHOTO" => {
            let r: Option<(String, i32, String, String, String)> = sqlx::query_as(
                r#"SELECT p."id", p."number", p."title", s."title", c."userId" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" WHERE p."id" = $1"#,
            )
            .bind(&key)
            .fetch_optional(&mut *conn)
            .await?;
            let (id, n, title, series, owner) = r.ok_or_else(missing)?;
            Ok((id, photo_label(n, &title, &series), owner))
        }
        "SERIES" => {
            let r: Option<(String, String, String, String)> = sqlx::query_as(
                r#"SELECT s."id", s."title", c."handle", c."userId" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."id" = $1 OR s."slug" = $1 LIMIT 1"#,
            )
            .bind(&key)
            .fetch_optional(&mut *conn)
            .await?;
            let (id, title, handle, owner) = r.ok_or_else(missing)?;
            Ok((id, format!("{title} (@{handle})"), owner))
        }
        _ => {
            let (id, label) = find_account(conn, &key).await?.ok_or_else(missing)?;
            Ok((id.clone(), label, id))
        }
    }
}

/// Hides every photo of these collections (not hidden yet) and returns their ids.
async fn hide_all_photos(conn: &mut PgConnection, admin_id: &str, series_id: &str, journal: &str, now: NaiveDateTime) -> Result<Vec<String>> {
    let photos: Vec<(String, i32, String, String)> = sqlx::query_as(
        r#"SELECT p."id", p."number", p."title", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."seriesId" = $1 AND p."hiddenAt" IS NULL ORDER BY p."id""#,
    )
    .bind(series_id)
    .fetch_all(&mut *conn)
    .await?;
    if photos.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = photos.iter().map(|p| p.0.clone()).collect();
    sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = $2 WHERE "id" = ANY($1)"#).bind(&ids).bind(now).execute(&mut *conn).await?;
    for (id, n, title, series) in &photos {
        log(conn, Some(admin_id), "HIDE_PHOTO", "photo", id, &photo_label(*n, title, series), Some(journal), now).await?;
    }
    Ok(ids)
}

/// A collection taken down: suspended (when published), marked, all its photos hidden.
async fn take_down_series(conn: &mut PgConnection, admin_id: &str, series_id: &str, effects: &mut Effects, journal: &str, now: NaiveDateTime) -> Result<()> {
    let status: String = sqlx::query_scalar(r#"SELECT "status"::text FROM "Series" WHERE "id" = $1"#).bind(series_id).fetch_one(&mut *conn).await?;
    if status != "DRAFT" {
        if let Some((id, prev)) = suspend_series_tx(conn, admin_id, series_id, Some(journal), now).await? {
            if !effects.series.iter().any(|x| x.id == id) {
                effects.add_suspended(Some((id, prev)));
            }
        }
    }
    sqlx::query(r#"UPDATE "Series" SET "takenDownAt" = $2 WHERE "id" = $1"#).bind(series_id).bind(now).execute(&mut *conn).await?;
    effects.photos.extend(hide_all_photos(conn, admin_id, series_id, journal, now).await?);
    Ok(())
}

/// `emergencyTakedown`: returns `(id, statementSent)`.
pub async fn emergency_takedown(p: &Platform, admin_id: &str, input: &TakedownInput) -> Result<(String, bool)> {
    if !TAKEDOWN_TARGETS.contains(&input.target_type.as_str()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick what to take down."));
    }
    if !TAKEDOWN_GROUNDS.contains(&input.ground.as_str()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick the ground of the takedown."));
    }
    let facts = need(Some(&input.facts), 1000, "Describe the facts: they make the statement of reasons sent to the person concerned.")?;
    let note_text = note(input.note.as_deref(), 300);
    let confidential = input.confidential;
    let confidential_reason = if confidential { Some(need(input.confidential_reason.as_deref(), MAX_REASON, "Say which authority requires confidentiality, and why.")?) } else { None };
    let notify_after = match (confidential, input.notify_after.as_deref().filter(|s| !s.is_empty())) {
        (true, Some(raw)) => Some(iso::parse(raw).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Invalid date."))?),
        _ => None,
    };
    let notify_condition = if confidential { note(input.notify_condition.as_deref(), MAX_REASON) } else { None };
    if confidential && notify_after.is_none() && notify_condition.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Give a date or a condition for sending the statement of reasons later."));
    }
    if input.ground == "AUTHORITY_ORDER" && input.requisition_id.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Link the order in the register of requisitions first."));
    }
    let mut conn = p.pool.acquire().await?;
    let (target_id, label, owner) = resolve_takedown_target(&mut conn, &input.target_type, &input.reference).await?;
    let requisition: Option<(String, String, String)> = match &input.requisition_id {
        Some(id) => Some(
            sqlx::query_as(r#"SELECT "id", "reference", "authority" FROM "Requisition" WHERE "id" = $1"#)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?
                .ok_or(Error::app(ErrorCode::NOT_FOUND))?,
        ),
        None => None,
    };
    drop(conn);
    let journal = [
        Some(if input.ground == "CSAM" { "CSAM".to_string() } else { requisition.as_ref().map(|(_, r, a)| format!("Order {a} {r}")).unwrap_or_default() }),
        note_text,
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" · ");

    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let already: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Takedown" WHERE "targetType" = $1::"TakedownTarget" AND "targetId" = $2 AND "liftedAt" IS NULL LIMIT 1"#)
        .bind(&input.target_type)
        .bind(&target_id)
        .fetch_optional(&mut *tx)
        .await?;
    if already.is_some() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "This content is already under an emergency takedown."));
    }
    let mut effects = Effects::default();
    match input.target_type.as_str() {
        "PHOTO" => {
            let hidden = sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = $2 WHERE "id" = $1 AND "hiddenAt" IS NULL"#).bind(&target_id).bind(now).execute(&mut *tx).await?;
            if hidden.rows_affected() > 0 {
                effects.photos.push(target_id.clone());
                log(&mut tx, Some(admin_id), "HIDE_PHOTO", "photo", &target_id, &label, Some(&journal), now).await?;
            }
        }
        "SERIES" => take_down_series(&mut tx, admin_id, &target_id, &mut effects, &journal, now).await?,
        _ => {
            effects.add_ban(ban_user_tx(&mut tx, admin_id, &target_id, Some(&journal), now).await?);
            sqlx::query(r#"UPDATE "User" SET "takenDownAt" = $2 WHERE "id" = $1"#).bind(&target_id).bind(now).execute(&mut *tx).await?;
            let series: Vec<String> =
                sqlx::query_scalar(r#"SELECT s."id" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1 ORDER BY s."id""#).bind(&target_id).fetch_all(&mut *tx).await?;
            for s in &series {
                take_down_series(&mut tx, admin_id, s, &mut effects, &journal, now).await?;
            }
        }
    }
    let id = new_id();
    sqlx::query(
        r#"INSERT INTO "Takedown" ("id", "targetType", "targetId", "targetLabel", "ground", "requisitionId", "facts", "effects", "userId", "confidential",
                                   "confidentialReason", "notifyAfter", "notifyCondition", "createdById", "createdAt")
           VALUES ($1, $2::"TakedownTarget", $3, $4, $5::"TakedownGround", $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15)"#,
    )
    .bind(&id)
    .bind(&input.target_type)
    .bind(&target_id)
    .bind(&label)
    .bind(&input.ground)
    .bind(requisition.as_ref().map(|r| r.0.clone()))
    .bind(&facts)
    .bind(serde_json::to_string(&effects).expect("serializable"))
    .bind(&owner)
    .bind(confidential)
    .bind(&confidential_reason)
    .bind(notify_after)
    .bind(&notify_condition)
    .bind(admin_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    log(&mut tx, Some(admin_id), "EMERGENCY_TAKEDOWN", "takedown", &id, &label, Some(&journal), now).await?;

    let reason = if input.ground == "CSAM" {
        "Emergency takedown: child sexual abuse material".to_string()
    } else {
        format!("Emergency takedown: order {}", requisition.as_ref().map(|r| r.1.as_str()).unwrap_or(""))
    };
    let mut holds = vec![(input.target_type.clone(), target_id.clone())];
    if input.target_type != "USER" {
        holds.push(("CONNECTION_LOGS".into(), owner.clone()));
        if input.ground == "CSAM" {
            holds.push(("USER".into(), owner.clone()));
        }
    }
    for (kind, reference) in holds {
        let h = HoldInput { entity_type: kind, reference, reason: reason.clone(), requisition_id: requisition.as_ref().map(|r| r.0.clone()), takedown_id: Some(id.clone()) };
        place_hold_tx(&mut tx, admin_id, &h, now).await?;
    }
    let pending = if confidential { None } else { takedown_statement_tx(&mut tx, admin_id, &id, now).await? };
    tx.commit().await?;
    let sent = pending.is_some();
    send_statements(p, vec![pending]).await;
    Ok((id, sent))
}

/// `takedownStatementTx`: records the statement of reasons of a takedown (`send_statements` e-mails it once committed).
async fn takedown_statement_tx(conn: &mut PgConnection, admin_id: &str, takedown_id: &str, now: NaiveDateTime) -> Result<Option<PendingStatement>> {
    let row: (String, String, String, String, String, String, Option<String>) = sqlx::query_as(
        r#"SELECT "targetType"::text, "targetId", "targetLabel", "ground"::text, "facts", "effects"::text, "userId" FROM "Takedown" WHERE "id" = $1"#,
    )
    .bind(takedown_id)
    .fetch_one(&mut *conn)
    .await?;
    let (target_type, target_id, target_label, ground, facts, effects, user_id) = row;
    let Some(user_id) = user_id else { return Ok(None) };
    let locale: Option<String> = sqlx::query_scalar(r#"SELECT "locale" FROM "User" WHERE "id" = $1"#).bind(&user_id).fetch_optional(&mut *conn).await?;
    let locale = as_locale(locale.as_deref());
    let input = StatementInput {
        user_id,
        decision: if target_type == "USER" { "ACCOUNT_SUSPENDED" } else { "REMOVED" },
        target_type: target_type.to_lowercase(),
        target_id,
        target_label,
        ground: "ILLEGAL".into(),
        clause: t(locale, if ground == "CSAM" { CSAM_CLAUSE } else { ORDER_CLAUSE }),
        facts,
        notice_id: None,
        effects: serde_json::from_str(&effects).unwrap_or_default(),
    };
    let pending = create_statement_tx(conn, admin_id, input, now).await?;
    if let Some(s) = &pending {
        sqlx::query(r#"UPDATE "Takedown" SET "statementId" = $2 WHERE "id" = $1"#).bind(takedown_id).bind(&s.id).execute(&mut *conn).await?;
    }
    Ok(pending)
}

/// `sendDeferredStatement`.
pub async fn send_deferred_statement(p: &Platform, admin_id: &str, takedown_id: &str) -> Result<()> {
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let row: Option<Option<String>> = sqlx::query_scalar(r#"SELECT "statementId" FROM "Takedown" WHERE "id" = $1"#).bind(takedown_id).fetch_optional(&mut *tx).await?;
    match row {
        None => return Err(Error::app(ErrorCode::NOT_FOUND)),
        Some(Some(_)) => return Err(Error::msg(ErrorCode::INVALID_INPUT, "The statement of reasons was already sent.")),
        Some(None) => {}
    }
    let pending = takedown_statement_tx(&mut tx, admin_id, takedown_id, now)
        .await?
        .ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "The account concerned no longer exists: there is nobody to notify."))?;
    tx.commit().await?;
    send_statements(p, vec![Some(pending)]).await;
    Ok(())
}

/// `liftTakedown`: nothing is shown again by itself; the holds stay until lifted.
pub async fn lift_takedown(p: &Platform, admin_id: &str, takedown_id: &str, raw_note: Option<&str>) -> Result<()> {
    let note_text = need(raw_note, 300, "Say why the takedown is lifted.")?;
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let t: Option<(String, String, String)> =
        sqlx::query_as(r#"SELECT "targetType"::text, "targetId", "targetLabel" FROM "Takedown" WHERE "id" = $1"#).bind(takedown_id).fetch_optional(&mut *tx).await?;
    let (kind, target_id, label) = t.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let lifted = sqlx::query(r#"UPDATE "Takedown" SET "liftedAt" = $2, "liftedById" = $3, "liftNote" = $4 WHERE "id" = $1 AND "liftedAt" IS NULL"#)
        .bind(takedown_id)
        .bind(now)
        .bind(admin_id)
        .bind(&note_text)
        .execute(&mut *tx)
        .await?;
    if lifted.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This takedown was already lifted."));
    }
    let still = r#"SELECT count(*) FROM "Takedown" WHERE "targetType" = $1::"TakedownTarget" AND "targetId" = $2 AND "liftedAt" IS NULL"#;
    if kind == "USER" {
        let n: i64 = sqlx::query_scalar(still).bind("USER").bind(&target_id).fetch_one(&mut *tx).await?;
        if n == 0 {
            sqlx::query(r#"UPDATE "User" SET "takenDownAt" = NULL WHERE "id" = $1"#).bind(&target_id).execute(&mut *tx).await?;
            let series: Vec<String> = sqlx::query_scalar(
                r#"SELECT s."id" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1 AND s."takenDownAt" IS NOT NULL ORDER BY s."id""#,
            )
            .bind(&target_id)
            .fetch_all(&mut *tx)
            .await?;
            for s in &series {
                let n: i64 = sqlx::query_scalar(still).bind("SERIES").bind(s).fetch_one(&mut *tx).await?;
                if n == 0 {
                    sqlx::query(r#"UPDATE "Series" SET "takenDownAt" = NULL WHERE "id" = $1"#).bind(s).execute(&mut *tx).await?;
                }
            }
        }
    }
    if kind == "SERIES" {
        let n: i64 = sqlx::query_scalar(still).bind("SERIES").bind(&target_id).fetch_one(&mut *tx).await?;
        let owner_down: Option<Option<NaiveDateTime>> = sqlx::query_scalar(
            r#"SELECT u."takenDownAt" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId" WHERE s."id" = $1"#,
        )
        .bind(&target_id)
        .fetch_optional(&mut *tx)
        .await?;
        if n == 0 && matches!(owner_down, Some(None)) {
            sqlx::query(r#"UPDATE "Series" SET "takenDownAt" = NULL WHERE "id" = $1"#).bind(&target_id).execute(&mut *tx).await?;
        }
    }
    log(&mut tx, Some(admin_id), "LIFT_TAKEDOWN", "takedown", takedown_id, &label, Some(&note_text), now).await?;
    tx.commit().await?;
    Ok(())
}

/// `listTakedowns`.
pub async fn list_takedowns(p: &Platform) -> Result<Vec<Value>> {
    type Row = (
        String, String, String, String, String, String, Option<String>, Option<String>, Option<String>, bool, Option<String>, Option<NaiveDateTime>,
        Option<String>, NaiveDateTime, Option<NaiveDateTime>, Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT t."id", t."targetType"::text, t."targetId", t."targetLabel", t."ground"::text, t."facts", r."authority", r."reference", t."statementId", t."confidential",
                  t."confidentialReason", t."notifyAfter", t."notifyCondition", t."createdAt", t."liftedAt", t."liftNote"
           FROM "Takedown" t LEFT JOIN "Requisition" r ON r."id" = t."requisitionId"
           ORDER BY t."liftedAt" DESC NULLS FIRST, t."createdAt" DESC LIMIT 100"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let now = p.now();
    Ok(rows
        .into_iter()
        .map(|(id, kind, target_id, label, ground, facts, authority, reference, statement, confidential, reason, after, condition, created, lifted, lift_note)| {
            json!({
                "id": id, "targetType": kind, "targetId": target_id, "targetLabel": label, "ground": ground, "facts": facts,
                "requisition": authority.zip(reference).map(|(a, r)| format!("{a} · {r}")), "active": lifted.is_none(),
                "statementSent": statement.is_some(), "confidential": confidential, "confidentialReason": reason,
                "notifyAfter": after.as_ref().map(iso::format), "notifyCondition": condition,
                "statementDue": confidential && statement.is_none() && after.is_some_and(|a| a <= now),
                "createdAt": iso::format(&created), "liftedAt": lifted.as_ref().map(iso::format), "liftNote": lift_note,
            })
        })
        .collect())
}

/// `legalCounts`.
pub async fn legal_counts(p: &Platform) -> Result<Value> {
    let now = p.now();
    let (takedowns, holds, open, overdue, due): (i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"SELECT (SELECT count(*) FROM "Takedown" WHERE "liftedAt" IS NULL), (SELECT count(*) FROM "LegalHold" WHERE "endedAt" IS NULL),
                  (SELECT count(*) FROM "Requisition" WHERE "status" IN ('RECEIVED', 'IN_PROGRESS')),
                  (SELECT count(*) FROM "Requisition" WHERE "status" IN ('RECEIVED', 'IN_PROGRESS') AND "deadline" < $1),
                  (SELECT count(*) FROM "Takedown" WHERE "confidential" AND "statementId" IS NULL AND "notifyAfter" <= $1)"#,
    )
    .bind(now)
    .fetch_one(&p.pool)
    .await?;
    Ok(json!({ "takedowns": takedowns, "holds": holds, "openRequisitions": open, "overdueRequisitions": overdue, "statementsDue": due }))
}

/* ---------- Register of requisitions ---------- */

/// `RequisitionInput` (the body, already checked by the route).
#[derive(Debug, Clone, Default)]
pub struct RequisitionInput {
    pub authority: String,
    pub reference: String,
    pub received_at: String,
    pub subject: String,
    pub data_concerned: String,
    pub accounts: Vec<String>,
    pub conversations: Vec<String>,
    pub requested: Vec<String>,
    pub deadline: Option<String>,
    pub confidential: bool,
    pub response_text: Option<String>,
    pub responded_at: Option<String>,
    pub status: Option<String>,
}

struct Fields {
    authority: String,
    reference: String,
    received_at: NaiveDateTime,
    subject: String,
    data_concerned: String,
    requested: Vec<String>,
    deadline: Option<NaiveDateTime>,
    confidential: bool,
    response_text: Option<String>,
    responded_at: Option<NaiveDateTime>,
    status: Option<String>,
}

fn date(raw: Option<&str>, required: bool) -> Result<Option<NaiveDateTime>> {
    match raw.filter(|s| !s.is_empty()) {
        None if required => Err(Error::msg(ErrorCode::INVALID_INPUT, "Give the date it was received.")),
        None => Ok(None),
        Some(s) => iso::parse(s).map(Some).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Invalid date.")),
    }
}

fn fields(input: &RequisitionInput) -> Result<Fields> {
    let mut requested: Vec<String> = Vec::new();
    for r in &input.requested {
        if REQUESTED_DATA.contains(&r.as_str()) && !requested.contains(r) {
            requested.push(r.clone());
        }
    }
    Ok(Fields {
        authority: need(Some(&input.authority), MAX_SHORT, "Name the authority.")?,
        reference: need(Some(&input.reference), MAX_SHORT, "Give the authority's reference.")?,
        received_at: date(Some(&input.received_at), true)?.expect("required"),
        subject: need(Some(&input.subject), MAX_TEXT, "Describe what the requisition is about.")?,
        data_concerned: note(Some(&input.data_concerned), MAX_TEXT).unwrap_or_default(),
        requested,
        deadline: date(input.deadline.as_deref(), false)?,
        confidential: input.confidential,
        response_text: note(input.response_text.as_deref(), MAX_TEXT),
        responded_at: date(input.responded_at.as_deref(), false)?,
        status: input.status.clone().filter(|s| REQUISITION_STATUSES.contains(&s.as_str())),
    })
}

/// `conversationIds`: the conversations named by the authority; an unknown one is refused.
async fn conversation_ids(conn: &mut PgConnection, refs: &[String]) -> Result<Vec<String>> {
    let mut list: Vec<String> = Vec::new();
    for r in refs {
        let r = platform::text::js_trim(r).to_string();
        if !r.is_empty() && !list.contains(&r) {
            list.push(r);
        }
    }
    if list.len() > MAX_CONVERSATIONS {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} conversations.", vars!("max" => MAX_CONVERSATIONS)));
    }
    let found: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Conversation" WHERE "id" = ANY($1)"#).bind(&list).fetch_all(&mut *conn).await?;
    if let Some(missing) = list.iter().find(|id| !found.contains(id)) {
        return Err(Error::with_vars(ErrorCode::NOT_FOUND, "Unknown conversation: {ref}", vars!("ref" => missing)));
    }
    Ok(list)
}

/// Records the conversations of a requisition and holds the new ones.
async fn set_conversations(conn: &mut PgConnection, admin_id: &str, id: &str, reference: &str, conversations: &[String], before: &[String], now: NaiveDateTime) -> Result<()> {
    sqlx::query(r#"UPDATE "Requisition" SET "conversationIds" = $2 WHERE "id" = $1"#).bind(id).bind(conversations).execute(&mut *conn).await?;
    for c in conversations.iter().filter(|c| !before.contains(c)) {
        let h = HoldInput { entity_type: "CONVERSATION".into(), reference: c.clone(), reason: format!("Requisition {reference}"), requisition_id: Some(id.to_string()), takedown_id: None };
        place_hold_tx(conn, admin_id, &h, now).await?;
    }
    Ok(())
}

async fn account_ids(conn: &mut PgConnection, refs: &[String]) -> Result<Vec<String>> {
    let mut list: Vec<String> = Vec::new();
    for r in refs {
        let r = platform::text::js_trim(r).to_string();
        if !r.is_empty() && !list.contains(&r) {
            list.push(r);
        }
    }
    if list.len() > MAX_ACCOUNTS {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} accounts.", vars!("max" => MAX_ACCOUNTS)));
    }
    let mut out: Vec<String> = Vec::new();
    for r in &list {
        let (id, _) = find_account(conn, r).await?.ok_or_else(|| Error::with_vars(ErrorCode::NOT_FOUND, "Unknown account: {ref}", vars!("ref" => r)))?;
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

/// `createRequisition`: the accounts it names are put under a legal hold right away.
pub async fn create_requisition(p: &Platform, admin_id: &str, input: &RequisitionInput) -> Result<String> {
    let f = fields(input)?;
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let accounts = account_ids(&mut tx, &input.accounts).await?;
    let id = new_id();
    sqlx::query(
        r#"INSERT INTO "Requisition" ("id", "authority", "reference", "receivedAt", "subject", "dataConcerned", "requested", "userIds", "deadline", "confidential",
                                      "responseText", "respondedAt", "status", "createdById", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::"RequisitionStatus", $14, $15, $15)"#,
    )
    .bind(&id)
    .bind(&f.authority)
    .bind(&f.reference)
    .bind(f.received_at)
    .bind(&f.subject)
    .bind(&f.data_concerned)
    .bind(&f.requested)
    .bind(&accounts)
    .bind(f.deadline)
    .bind(f.confidential)
    .bind(&f.response_text)
    .bind(f.responded_at)
    .bind(f.status.as_deref().unwrap_or("RECEIVED"))
    .bind(admin_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    log(&mut tx, Some(admin_id), "RECORD_REQUISITION", "requisition", &id, &format!("{} · {}", f.authority, f.reference), None, now).await?;
    for a in &accounts {
        let h = HoldInput { entity_type: "USER".into(), reference: a.clone(), reason: format!("Requisition {}", f.reference), requisition_id: Some(id.clone()), takedown_id: None };
        place_hold_tx(&mut tx, admin_id, &h, now).await?;
    }
    let conversations = conversation_ids(&mut tx, &input.conversations).await?;
    set_conversations(&mut tx, admin_id, &id, &f.reference, &conversations, &[], now).await?;
    tx.commit().await?;
    Ok(id)
}

/// `updateRequisition`: newly named accounts get a hold; accounts removed keep theirs until lifted.
pub async fn update_requisition(p: &Platform, admin_id: &str, id: &str, input: &RequisitionInput) -> Result<()> {
    let f = fields(input)?;
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let before: Option<(String, Vec<String>, Vec<String>)> =
        sqlx::query_as(r#"SELECT "status"::text, "userIds", "conversationIds" FROM "Requisition" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *tx).await?;
    let (status_before, users_before, conversations_before) = before.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let conversations = conversation_ids(&mut tx, &input.conversations).await?;
    let accounts = account_ids(&mut tx, &input.accounts).await?;
    let status = f.status.clone().unwrap_or(status_before);
    sqlx::query(
        r#"UPDATE "Requisition" SET "authority" = $2, "reference" = $3, "receivedAt" = $4, "subject" = $5, "dataConcerned" = $6, "requested" = $7, "userIds" = $8,
                  "deadline" = $9, "confidential" = $10, "responseText" = $11, "respondedAt" = $12, "status" = $13::"RequisitionStatus", "updatedAt" = $14 WHERE "id" = $1"#,
    )
    .bind(id)
    .bind(&f.authority)
    .bind(&f.reference)
    .bind(f.received_at)
    .bind(&f.subject)
    .bind(&f.data_concerned)
    .bind(&f.requested)
    .bind(&accounts)
    .bind(f.deadline)
    .bind(f.confidential)
    .bind(&f.response_text)
    .bind(f.responded_at)
    .bind(&status)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    for a in accounts.iter().filter(|a| !users_before.contains(a)) {
        let h = HoldInput { entity_type: "USER".into(), reference: a.clone(), reason: format!("Requisition {}", f.reference), requisition_id: Some(id.to_string()), takedown_id: None };
        place_hold_tx(&mut tx, admin_id, &h, now).await?;
    }
    set_conversations(&mut tx, admin_id, id, &f.reference, &conversations, &conversations_before, now).await?;
    log(&mut tx, Some(admin_id), "UPDATE_REQUISITION", "requisition", id, &format!("{} · {}", f.authority, f.reference), Some(&status), now).await?;
    tx.commit().await?;
    Ok(())
}

/// `listRequisitions`: journaled.
pub async fn list_requisitions(p: &Platform, admin_id: &str) -> Result<Vec<Value>> {
    {
        let mut conn = p.pool.acquire().await?;
        log(&mut conn, Some(admin_id), "VIEW_REQUISITION", "requisition", "register", "Register of requisitions", None, p.now()).await?;
    }
    type Row = (String, String, String, NaiveDateTime, Option<NaiveDateTime>, String, bool, i64, i64);
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT r."id", r."authority", r."reference", r."receivedAt", r."deadline", r."status"::text, r."confidential",
                  (SELECT count(*) FROM "RequisitionAttachment" a WHERE a."requisitionId" = r."id"), (SELECT count(*) FROM "RequisitionExport" e WHERE e."requisitionId" = r."id")
           FROM "Requisition" r ORDER BY r."receivedAt" DESC LIMIT 200"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let now = p.now();
    Ok(rows
        .into_iter()
        .map(|(id, authority, reference, received, deadline, status, confidential, attachments, exports)| {
            let overdue = deadline.is_some_and(|d| d < now) && (status == "RECEIVED" || status == "IN_PROGRESS");
            json!({
                "id": id, "authority": authority, "reference": reference, "receivedAt": iso::format(&received), "deadline": deadline.as_ref().map(iso::format),
                "status": status, "confidential": confidential, "attachments": attachments, "exports": exports, "overdue": overdue,
            })
        })
        .collect())
}

/// `getRequisition`: every view is journaled.
pub async fn get_requisition(p: &Platform, admin_id: &str, id: &str) -> Result<Value> {
    type Row = (String, String, NaiveDateTime, String, String, Vec<String>, Vec<String>, Option<NaiveDateTime>, bool, Option<String>, Option<NaiveDateTime>, String, NaiveDateTime);
    let r: Option<Row> = sqlx::query_as(
        r#"SELECT "authority", "reference", "receivedAt", "subject", "dataConcerned", "requested", "userIds", "deadline", "confidential", "responseText", "respondedAt",
                  "status"::text, "createdAt" FROM "Requisition" WHERE "id" = $1"#,
    )
    .bind(id)
    .fetch_optional(&p.pool)
    .await?;
    let (authority, reference, received, subject, data_concerned, requested, user_ids, deadline, confidential, response, responded, status, created) =
        r.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let conversations: Vec<String> = sqlx::query_scalar(r#"SELECT "conversationIds" FROM "Requisition" WHERE "id" = $1"#).bind(id).fetch_one(&p.pool).await?;
    let now = p.now();
    let mut conn = p.pool.acquire().await?;
    log(&mut conn, Some(admin_id), "VIEW_REQUISITION", "requisition", id, &format!("{authority} · {reference}"), None, now).await?;
    let users: Vec<(String, String, String)> = sqlx::query_as(r#"SELECT "id", "username", "email" FROM "User" WHERE "id" = ANY($1)"#).bind(&user_ids).fetch_all(&mut *conn).await?;
    let accounts: Vec<Value> = user_ids
        .iter()
        .map(|uid| {
            let u = users.iter().find(|u| &u.0 == uid);
            json!({ "id": uid, "username": u.map(|u| u.1.clone()), "email": u.map(|u| u.2.clone()) })
        })
        .collect();
    let attachments: Vec<(String, String, i32, String, NaiveDateTime, Option<String>)> = sqlx::query_as(
        r#"SELECT a."id", a."name", a."size", a."sha256", a."createdAt", u."username" FROM "RequisitionAttachment" a LEFT JOIN "User" u ON u."id" = a."createdById"
           WHERE a."requisitionId" = $1 ORDER BY a."createdAt", a."id""#,
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let exports: Vec<(String, String, String, i32, NaiveDateTime, Option<String>)> = sqlx::query_as(
        r#"SELECT e."id", e."fileName", e."sha256", e."size", e."createdAt", u."username" FROM "RequisitionExport" e LEFT JOIN "User" u ON u."id" = e."createdById"
           WHERE e."requisitionId" = $1 ORDER BY e."createdAt" DESC, e."id""#,
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let holds: Vec<(String, String, String, Option<NaiveDateTime>, NaiveDateTime)> = sqlx::query_as(
        r#"SELECT "id", "entityType"::text, "label", "endedAt", "startedAt" FROM "LegalHold" WHERE "requisitionId" = $1 ORDER BY "startedAt" DESC, "id""#,
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let takedowns: Vec<(String, String, String, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT "id", "targetLabel", "ground"::text, "liftedAt" FROM "Takedown" WHERE "requisitionId" = $1 ORDER BY "createdAt" DESC, "id""#,
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(json!({
        "id": id, "authority": authority, "reference": reference, "receivedAt": iso::format(&received), "subject": subject, "dataConcerned": data_concerned,
        "requested": requested, "conversations": conversations, "deadline": deadline.as_ref().map(iso::format), "confidential": confidential, "responseText": response,
        "respondedAt": responded.as_ref().map(iso::format), "status": status, "createdAt": iso::format(&created), "accounts": accounts,
        "attachments": attachments.into_iter().map(|(id, name, size, sha, at, by)| json!({ "id": id, "name": name, "size": size, "sha256": sha, "createdAt": iso::format(&at), "by": by })).collect::<Vec<_>>(),
        "exports": exports.into_iter().map(|(id, name, sha, size, at, by)| json!({ "id": id, "fileName": name, "sha256": sha, "size": size, "createdAt": iso::format(&at), "by": by })).collect::<Vec<_>>(),
        "holds": holds.into_iter().map(|(id, kind, label, ended, started)| json!({ "id": id, "entityType": kind, "label": label, "active": ended.is_none(), "startedAt": iso::format(&started) })).collect::<Vec<_>>(),
        "takedowns": takedowns.into_iter().map(|(id, label, ground, lifted)| json!({ "id": id, "targetLabel": label, "ground": ground, "active": lifted.is_none() })).collect::<Vec<_>>(),
    }))
}

/// `addRequisitionFile`: PDF, JPEG or PNG, 20 MB at most, stored as received, privately.
pub async fn add_requisition_file(p: &Platform, admin_id: &str, requisition_id: &str, name: &str, data: Vec<u8>) -> Result<String> {
    let r: Option<(String, String, i64)> = sqlx::query_as(
        r#"SELECT r."authority", r."reference", (SELECT count(*) FROM "RequisitionAttachment" a WHERE a."requisitionId" = r."id") FROM "Requisition" r WHERE r."id" = $1"#,
    )
    .bind(requisition_id)
    .fetch_optional(&p.pool)
    .await?;
    let (authority, reference, files) = r.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if files >= MAX_FILES_PER_REQUISITION {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} files.", vars!("max" => MAX_FILES_PER_REQUISITION)));
    }
    let name = note(Some(name), 200).unwrap_or_else(|| "file".into()).replace(['\\', '/'], "_");
    let sha = sha256_hex(&data);
    let (key, size) = catalog::storage::save_legal_file(p, data).await?;
    let id = new_id();
    let now = p.now();
    let saved: Result<()> = async {
        let mut tx = p.pool.begin().await?;
        sqlx::query(
            r#"INSERT INTO "RequisitionAttachment" ("id", "requisitionId", "name", "storageKey", "size", "sha256", "createdById", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
        )
        .bind(&id)
        .bind(requisition_id)
        .bind(&name)
        .bind(&key)
        .bind(size as i32)
        .bind(&sha)
        .bind(admin_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        log(&mut tx, Some(admin_id), "UPDATE_REQUISITION", "requisition", requisition_id, &format!("{authority} · {reference}"), Some(&format!("File added: {name}")), now).await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    if let Err(e) = saved {
        catalog::storage::delete_legal_file(p, &key).await;
        return Err(e);
    }
    Ok(id)
}

/// `requisitionFile`: `(name, key, bytes)`; every download is journaled.
pub async fn requisition_file(p: &Platform, admin_id: &str, file_id: &str) -> Result<(String, String, Vec<u8>)> {
    let a: Option<(String, String, String, String, String)> = sqlx::query_as(
        r#"SELECT a."name", a."storageKey", r."id", r."authority", r."reference" FROM "RequisitionAttachment" a JOIN "Requisition" r ON r."id" = a."requisitionId" WHERE a."id" = $1"#,
    )
    .bind(file_id)
    .fetch_optional(&p.pool)
    .await?;
    let (name, key, requisition_id, authority, reference) = a.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let data = catalog::storage::read_legal_file(p, &key).await?;
    let mut conn = p.pool.acquire().await?;
    log(&mut conn, Some(admin_id), "VIEW_REQUISITION_FILE", "requisition", &requisition_id, &format!("{authority} · {reference}"), Some(&name), p.now()).await?;
    Ok((name, key, data))
}

/* ---------- Data package for an authority ---------- */

fn rows_json(rows: Vec<sqlx::postgres::PgRow>) -> Vec<Value> {
    rows.into_iter().map(|r| sqlx::Row::get::<Value, _>(&r, 0)).collect()
}

/// What the package holds about one account (`accountData`).
async fn account_data(conn: &mut PgConnection, user_id: &str, requested: &[String], named: &[String]) -> Result<Value> {
    let identity: Option<Value> = sqlx::query_scalar(
        r#"SELECT json_build_object('id', u."id", 'email', u."email", 'username', u."username", 'role', u."role", 'createdAt', u."createdAt",
                  'emailVerifiedAt', u."emailVerifiedAt", 'bannedAt', u."bannedAt", 'banReason', u."banReason", 'deletedAt', u."deletedAt",
                  'erasureDeferredAt', u."erasureDeferredAt", 'takenDownAt', u."takenDownAt",
                  'creator', CASE WHEN c."id" IS NULL THEN NULL ELSE json_build_object('handle', c."handle", 'displayName', c."displayName", 'kycVerifiedAt', c."kycVerifiedAt",
                      'kycStatus', k."status", 'kycProvider', k."provider", 'kycUpdatedAt', k."updatedAt") END)
           FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id"
           LEFT JOIN LATERAL (SELECT "status", "provider", "updatedAt" FROM "KycSession" WHERE "creatorId" = c."id" ORDER BY "createdAt" DESC LIMIT 1) k ON true
           WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    // KYC: the status only, never the documents (they stay at the provider).
    let Some(identity) = identity else { return Ok(json!({ "id": user_id, "missing": true })) };
    let mut out = serde_json::Map::new();
    out.insert("identity".into(), identity);
    let want = |k: &str| requested.iter().any(|r| r == k);
    if want("connectionLogs") {
        let rows = sqlx::query(
            r#"SELECT json_build_object('createdAt', "createdAt", 'ip', "ip", 'userAgent', "userAgent", 'method', "method", 'success', "success", 'reason', "reason")
               FROM "ConnectionLog" WHERE "userId" = $1 ORDER BY "createdAt", "id""#,
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        out.insert("connectionLogs".into(), Value::Array(rows_json(rows)));
    }
    if want("purchases") {
        let rows = sqlx::query(
            r#"SELECT json_build_object('id', p."id", 'createdAt', p."createdAt", 'paidAt', p."paidAt", 'status', p."status", 'kind', p."kind", 'amountCents', p."amountCents",
                      'currency', p."currency", 'quantity', p."quantity", 'provider', p."provider", 'providerRef', p."providerRef", 'case', json_build_object('slug', c."slug"),
                      'invoice', CASE WHEN i."id" IS NULL THEN NULL ELSE json_build_object('number', i."number") END)
               FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" LEFT JOIN "Invoice" i ON i."purchaseId" = p."id" WHERE p."userId" = $1 ORDER BY p."createdAt", p."id""#,
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        out.insert("purchases".into(), Value::Array(rows_json(rows)));
    }
    if want("openings") {
        let rows = sqlx::query(
            r#"SELECT json_build_object('id', o."id", 'createdAt', o."createdAt", 'purchaseId', o."purchaseId", 'case', c."slug", 'rarity', o."rarity",
                      'photo', json_build_object('id', ph."id", 'number', ph."number", 'title', ph."title", 'series', s."slug"))
               FROM "Opening" o JOIN "Case" c ON c."id" = o."caseId" JOIN "Photo" ph ON ph."id" = o."photoId" JOIN "Series" s ON s."id" = ph."seriesId"
               WHERE o."userId" = $1 ORDER BY o."createdAt", o."id""#,
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        out.insert("openings".into(), Value::Array(rows_json(rows)));
    }
    // Minimisation: only the conversations the requisition names, unless every message was explicitly requested.
    let all = want("allMessages");
    if all || (want("messages") && !named.is_empty()) {
        let rows = sqlx::query(
            r#"SELECT json_build_object('id', v."id", 'createdAt', v."createdAt", 'member', json_build_object('id', u."id", 'username', u."username"),
                      'creator', json_build_object('userId', c."userId", 'handle', c."handle"),
                      'messages', COALESCE((SELECT json_agg(json_build_object('id', m."id", 'at', m."createdAt", 'senderId', m."senderId", 'body', m."body") ORDER BY m."createdAt", m."id")
                                            FROM "Message" m WHERE m."conversationId" = v."id"), '[]'::json))
               FROM "Conversation" v JOIN "User" u ON u."id" = v."userId" JOIN "Creator" c ON c."id" = v."creatorId"
               WHERE (v."userId" = $1 OR c."userId" = $1) AND ($2 OR v."id" = ANY($3)) ORDER BY v."createdAt", v."id""#,
        )
        .bind(user_id)
        .bind(all)
        .bind(named)
        .fetch_all(&mut *conn)
        .await?;
        out.insert("conversations".into(), Value::Array(rows_json(rows)));
    }
    if want("moderation") {
        let ids: Vec<String> = sqlx::query_scalar(
            r#"SELECT $1::text UNION ALL SELECT s."id" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1
               UNION ALL SELECT p."id" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1"#,
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        let journal = sqlx::query(
            r#"SELECT json_build_object('createdAt', "createdAt", 'action', "action", 'targetType', "targetType", 'targetId', "targetId", 'targetLabel', "targetLabel", 'note', "note")
               FROM "ModerationLog" WHERE "targetId" = ANY($1) ORDER BY "createdAt", "id""#,
        )
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?;
        let statements = sqlx::query(
            r#"SELECT json_build_object('id', "id", 'createdAt', "createdAt", 'decision', "decision", 'targetType', "targetType", 'targetId', "targetId", 'targetLabel', "targetLabel",
                      'ground', "ground", 'clause', "clause", 'facts', "facts") FROM "Statement" WHERE "userId" = $1 ORDER BY "createdAt", "id""#,
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        let reports = sqlx::query(
            r#"SELECT json_build_object('id', "id", 'createdAt', "createdAt", 'reason', "reason", 'status', "status", 'bodySnapshot', "bodySnapshot", 'conversationId', "conversationId")
               FROM "MessageReport" WHERE "reportedUserId" = $1 ORDER BY "createdAt", "id""#,
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        let notices = sqlx::query(
            r#"SELECT json_build_object('id', "id", 'createdAt', "createdAt", 'targetType', "targetType", 'targetId', "targetId", 'targetLabel', "targetLabel", 'reason', "reason",
                      'status', "status", 'decision', "decision") FROM "Notice" WHERE "targetId" = ANY($1) ORDER BY "createdAt", "id""#,
        )
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?;
        out.insert(
            "moderation".into(),
            json!({ "journal": rows_json(journal), "statements": rows_json(statements), "messageReports": rows_json(reports), "notices": rows_json(notices) }),
        );
    }
    Ok(Value::Object(out))
}

/// The package handed over: its file name, SHA-256 and exact bytes.
#[derive(Debug, Clone)]
pub struct ExportPackage {
    pub file_name: String,
    pub sha256: String,
    pub bytes: Vec<u8>,
}

/// `exportRequisition`: one JSON file; its SHA-256 and the time are recorded in the register, and the export journaled.
pub async fn export_requisition(p: &Platform, admin_id: &str, requisition_id: &str) -> Result<ExportPackage> {
    type Row = (String, String, NaiveDateTime, String, String, Vec<String>, Vec<String>);
    let r: Option<Row> = sqlx::query_as(r#"SELECT "authority", "reference", "receivedAt", "subject", "dataConcerned", "requested", "userIds" FROM "Requisition" WHERE "id" = $1"#)
        .bind(requisition_id)
        .fetch_optional(&p.pool)
        .await?;
    let (authority, reference, received, subject, data_concerned, requested, user_ids) = r.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let named: Vec<String> = sqlx::query_scalar(r#"SELECT "conversationIds" FROM "Requisition" WHERE "id" = $1"#).bind(requisition_id).fetch_one(&p.pool).await?;
    let messages = if requested.iter().any(|r| r == "allMessages") {
        json!({ "scope": "all" })
    } else if requested.iter().any(|r| r == "messages") {
        json!({ "scope": "named", "conversations": named })
    } else {
        json!({ "scope": "none" })
    };
    let mut conn = p.pool.acquire().await?;
    let takedowns = rows_json(
        sqlx::query(
            r#"SELECT json_build_object('id', "id", 'at', "createdAt", 'targetType', "targetType", 'targetId', "targetId", 'targetLabel', "targetLabel", 'ground', "ground", 'facts', "facts")
               FROM "Takedown" WHERE "requisitionId" = $1 ORDER BY "createdAt", "id""#,
        )
        .bind(requisition_id)
        .fetch_all(&mut *conn)
        .await?,
    );
    if user_ids.is_empty() && takedowns.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Name the accounts concerned first: the package would be empty."));
    }
    let admin: Option<String> = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(admin_id).fetch_optional(&mut *conn).await?;
    let now = p.now();
    let mut accounts = Vec::new();
    for id in &user_ids {
        accounts.push(account_data(&mut conn, id, &requested, &named).await?);
    }
    let mut all_requested = vec!["identity".to_string()];
    all_requested.extend(requested.iter().cloned());
    let pkg = json!({
        "format": EXPORT_FORMAT,
        "generatedAt": iso::format(&now),
        "generatedBy": admin,
        "controller": "OnlyCase",
        "requisition": { "id": requisition_id, "authority": authority, "reference": reference, "receivedAt": iso::format(&received), "subject": subject, "dataConcerned": data_concerned, "requested": all_requested, "messages": messages },
        "accounts": accounts,
        "takedowns": takedowns,
    });
    let mut bytes = serde_json::to_vec_pretty(&pkg).map_err(|e| Error::internal(e.to_string()))?;
    bytes.push(b'\n');
    let sha256 = sha256_hex(&bytes);
    let stamp = now.format("%Y%m%dT%H%M%SZ").to_string();
    let safe: String = {
        let mut s = String::new();
        let mut last_sep = false;
        for c in reference.chars() {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                s.push(c);
                last_sep = false;
            } else if !last_sep {
                s.push('_');
                last_sep = true;
            }
        }
        s.chars().take(60).collect()
    };
    let file_name = format!("requisition-{safe}-{stamp}.json");
    drop(conn);
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"INSERT INTO "RequisitionExport" ("id", "requisitionId", "fileName", "sha256", "size", "createdById", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7)"#)
        .bind(new_id())
        .bind(requisition_id)
        .bind(&file_name)
        .bind(&sha256)
        .bind(bytes.len() as i32)
        .bind(admin_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    log(&mut tx, Some(admin_id), "EXPORT_REQUISITION", "requisition", requisition_id, &format!("{authority} · {reference}"), Some(&format!("sha256 {sha256}")), now).await?;
    tx.commit().await?;
    Ok(ExportPackage { file_name, sha256, bytes })
}
