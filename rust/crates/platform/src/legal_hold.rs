//! Legal holds and emergency takedowns (`src/server/legal-hold.ts`): the checks shared by every flow that could destroy or
//! undo evidence. Here, in the foundation, so the catalog (creator studio), moderation (DSA reversals, restores) and identity
//! (account deletion) crates all use the same ones. The retention purge applies the same holds in SQL
//! (`moderation::retention`, `held_by`). The rest of the feature is `moderation::legal`.

use std::collections::HashSet;

use chrono::NaiveDateTime;
use sqlx::PgConnection;

use crate::Result;

/// `REMOVED_TITLE`: what other members' exports and histories show instead of the title of a photo taken down.
pub const REMOVED_TITLE: &str = "[removed]";

async fn active(conn: &mut PgConnection, entity_type: &str, entity_id: &str) -> Result<bool> {
    let n: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "LegalHold" WHERE "entityType" = $1::"HoldEntity" AND "entityId" = $2 AND "endedAt" IS NULL"#)
        .bind(entity_type)
        .bind(entity_id)
        .fetch_one(&mut *conn)
        .await?;
    Ok(n > 0)
}

/// `isUserHeld`: the account is held as a whole (USER), or through its e-mail address (EMAIL).
pub async fn is_user_held(conn: &mut PgConnection, user_id: &str) -> Result<bool> {
    let n: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM "LegalHold" h WHERE h."endedAt" IS NULL AND ((h."entityType" = 'USER' AND h."entityId" = $1)
           OR (h."entityType" = 'EMAIL' AND h."entityId" = (SELECT lower("email") FROM "User" WHERE "id" = $1)))"#,
    )
    .bind(user_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(n > 0)
}

/// `isSeriesHeld`: the collection itself, or its creator's account.
pub async fn is_series_held(conn: &mut PgConnection, series_id: &str) -> Result<bool> {
    if active(conn, "SERIES", series_id).await? {
        return Ok(true);
    }
    let owner: Option<String> = sqlx::query_scalar(r#"SELECT c."userId" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."id" = $1"#)
        .bind(series_id)
        .fetch_optional(&mut *conn)
        .await?;
    match owner {
        Some(u) => is_user_held(conn, &u).await,
        None => Ok(false),
    }
}

/// `isPhotoHeld`: the photo itself, its collection, or its creator's account.
pub async fn is_photo_held(conn: &mut PgConnection, photo_id: &str) -> Result<bool> {
    if active(conn, "PHOTO", photo_id).await? {
        return Ok(true);
    }
    let series: Option<String> = sqlx::query_scalar(r#"SELECT "seriesId" FROM "Photo" WHERE "id" = $1"#).bind(photo_id).fetch_optional(&mut *conn).await?;
    match series {
        Some(s) => is_series_held(conn, &s).await,
        None => Ok(false),
    }
}

/// `messageHeld`: the message itself, its conversation, or either side's account.
pub async fn message_held(conn: &mut PgConnection, message_id: &str) -> Result<bool> {
    let m: Option<(String, String, String, String)> = sqlx::query_as(
        r#"SELECT m."senderId", m."conversationId", v."userId", c."userId" FROM "Message" m JOIN "Conversation" v ON v."id" = m."conversationId"
           JOIN "Creator" c ON c."id" = v."creatorId" WHERE m."id" = $1"#,
    )
    .bind(message_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((sender, conversation, fan, creator)) = m else { return Ok(false) };
    if active(conn, "MESSAGE", message_id).await? || active(conn, "CONVERSATION", &conversation).await? {
        return Ok(true);
    }
    for u in [sender, fan, creator].into_iter().collect::<HashSet<_>>() {
        if is_user_held(conn, &u).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// `underTakedown`: is this content under an active emergency takedown (itself, its collection, its creator's account)?
/// `kind` is "photo", "series" or "user".
pub async fn under_takedown(conn: &mut PgConnection, kind: &str, id: &str) -> Result<bool> {
    match kind {
        "user" => {
            let at: Option<Option<NaiveDateTime>> = sqlx::query_scalar(r#"SELECT "takenDownAt" FROM "User" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *conn).await?;
            Ok(matches!(at, Some(Some(_))))
        }
        "series" => {
            let n: i64 = sqlx::query_scalar(
                r#"SELECT count(*) FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId"
                   WHERE s."id" = $1 AND (s."takenDownAt" IS NOT NULL OR u."takenDownAt" IS NOT NULL)"#,
            )
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
            Ok(n > 0)
        }
        _ => {
            let n: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Takedown" WHERE "targetType" = 'PHOTO' AND "targetId" = $1 AND "liftedAt" IS NULL"#)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?;
            if n > 0 {
                return Ok(true);
            }
            let series: Option<String> = sqlx::query_scalar(r#"SELECT "seriesId" FROM "Photo" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *conn).await?;
            match series {
                Some(s) => Box::pin(under_takedown(conn, "series", &s)).await,
                None => Ok(false),
            }
        }
    }
}

/// `shownPhoto` in SQL: the title of the photo `alias` as a member may see it, [`REMOVED_TITLE`] when it (or its
/// collection) is under an active emergency takedown. For the paths that list photos by title (exports, history).
pub fn shown_title_sql(alias: &str) -> String {
    format!(
        r#"(CASE WHEN EXISTS (SELECT 1 FROM "Series" tds WHERE tds."id" = {alias}."seriesId" AND tds."takenDownAt" IS NOT NULL)
              OR EXISTS (SELECT 1 FROM "Takedown" tdp WHERE tdp."targetType" = 'PHOTO' AND tdp."targetId" = {alias}."id" AND tdp."liftedAt" IS NULL)
            THEN '{REMOVED_TITLE}' ELSE {alias}."title" END)"#
    )
}

/// What a taken-down account wrote, in other members' exports: [`REMOVED_TITLE`] instead of the body of message `alias`.
pub fn shown_body_sql(alias: &str) -> String {
    format!(r#"(CASE WHEN EXISTS (SELECT 1 FROM "User" tdu WHERE tdu."id" = {alias}."senderId" AND tdu."takenDownAt" IS NOT NULL) THEN '{REMOVED_TITLE}' ELSE {alias}."body" END)"#)
}

/// `takenDownPhoto`: the photos under an active PHOTO takedown (those of a taken-down collection are told by its
/// `takenDownAt`, see [`shown_title`]).
pub async fn taken_down_photos(conn: &mut PgConnection) -> Result<HashSet<String>> {
    let ids: Vec<String> = sqlx::query_scalar(r#"SELECT "targetId" FROM "Takedown" WHERE "targetType" = 'PHOTO' AND "liftedAt" IS NULL"#).fetch_all(&mut *conn).await?;
    Ok(ids.into_iter().collect())
}

/// `shownPhoto`: the title a member may see: the photo's, or [`REMOVED_TITLE`] when it (or its collection) was taken down.
pub fn shown_title(taken_down: &HashSet<String>, photo_id: &str, series_taken_down: bool, title: &str) -> String {
    if series_taken_down || taken_down.contains(photo_id) {
        REMOVED_TITLE.to_string()
    } else {
        title.to_string()
    }
}

/* ---------- The holds in SQL (`src/server/hold-sql.ts`) ---------- */

/// What an active hold `h` covers, given SQL expressions for the ids of the row: the same fragments as `hold` in Node, so
/// the SQL is identical (checked against `moderation/tests/retention_holds.json`, written by rust/tools/retention-holds-golden.ts).
/// Shared by the retention purge (`moderation::retention`) and the account deletion (`identity::account_deletion`).
pub mod hold_sql {
    pub fn user(id: &str) -> String {
        format!(r#"(h."entityType" = 'USER' AND h."entityId" = {id})"#)
    }
    /// An address: held itself, or the account that has it.
    pub fn email(addr: &str) -> String {
        format!(
            r#"((h."entityType" = 'EMAIL' AND h."entityId" = lower({addr})) OR (h."entityType" = 'USER' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = h."entityId" AND lower(hu."email") = lower({addr}))))"#
        )
    }
    /// An account: held itself, or through its address.
    pub fn account(id: &str) -> String {
        format!(r#"({} OR (h."entityType" = 'EMAIL' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = {id} AND lower(hu."email") = h."entityId")))"#, user(id))
    }
    pub fn creator(creator_id: &str) -> String {
        format!(r#"EXISTS (SELECT 1 FROM "Creator" hc WHERE hc."id" = {creator_id} AND {})"#, account(r#"hc."userId""#))
    }
    pub fn series(id: &str) -> String {
        format!(r#"((h."entityType" = 'SERIES' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Series" hs WHERE hs."id" = {id} AND {}))"#, creator(r#"hs."creatorId""#))
    }
    pub fn photo(id: &str) -> String {
        format!(r#"((h."entityType" = 'PHOTO' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Photo" hp WHERE hp."id" = {id} AND {}))"#, series(r#"hp."seriesId""#))
    }
    pub fn conversation(id: &str) -> String {
        format!(
            r#"((h."entityType" = 'CONVERSATION' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Conversation" hv WHERE hv."id" = {id} AND ({} OR {} OR (h."entityType" = 'MESSAGE' AND EXISTS (SELECT 1 FROM "Message" hm WHERE hm."conversationId" = hv."id" AND hm."id" = h."entityId")))))"#,
            account(r#"hv."userId""#),
            creator(r#"hv."creatorId""#)
        )
    }
    pub fn message(id: &str) -> String {
        format!(
            r#"((h."entityType" = 'MESSAGE' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Message" hm2 WHERE hm2."id" = {id} AND ({} OR {})))"#,
            account(r#"hm2."senderId""#),
            conversation(r#"hm2."conversationId""#)
        )
    }
    /// A DSA or journal target: `kind` is "photo", "series", "user", "creator", "message" or "conversation" (any case).
    pub fn target(kind: &str, id: &str) -> String {
        format!(
            r#"((lower({kind}::text) = 'photo' AND {}) OR (lower({kind}::text) = 'series' AND {}) OR (lower({kind}::text) = 'user' AND {}) OR (lower({kind}::text) = 'creator' AND {}) OR (lower({kind}::text) = 'message' AND {}) OR (lower({kind}::text) = 'conversation' AND {}))"#,
            photo(id),
            series(id),
            account(id),
            creator(id),
            message(id),
            conversation(id)
        )
    }
    pub fn notice(n: &str) -> String {
        format!(r#"({} OR {} OR {})"#, target(&format!(r#"{n}."targetType""#), &format!(r#"{n}."targetId""#)), account(&format!(r#"{n}."notifierId""#)), email(&format!(r#"{n}."notifierEmail""#)))
    }
    /// `isHeldSql`: true when an active hold covers what `fragment` (one of these, in terms of `h`) describes.
    pub fn is_held(fragment: &str) -> String {
        format!(r#"EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND {fragment})"#)
    }
    pub fn statement(s: &str) -> String {
        format!(r#"({} OR {})"#, account(&format!(r#"{s}."userId""#)), target(&format!(r#"{s}."targetType""#), &format!(r#"{s}."targetId""#)))
    }
}

