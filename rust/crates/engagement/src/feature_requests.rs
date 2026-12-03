//! Beta feature requests (`src/server/feature-requests.ts`): members suggest features, the admin answers on a board every
//! member can read.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use chrono::NaiveDateTime;
use platform::auth::may_moderate;
use platform::db::new_id;
use platform::i18n::as_locale;
use platform::text::{js_len, js_slice, js_trim};
use platform::time::iso;
use platform::users::User;
use platform::{vars, AppState, Error, ErrorCode, Platform, Result};
use serde::Serialize;

use crate::beta_score::{drop_feature_request_points, sync_feature_request_points};

pub const MAX_TITLE: usize = 120;
pub const MAX_DESCRIPTION: usize = 5000;
pub const MAX_RESPONSE: usize = 1000;
pub const MAX_ATTACHMENTS: usize = 8;
/// For the whole request, every file included.
pub const MAX_TOTAL_BYTES: usize = 50 * 1024 * 1024;
pub const FEATURE_STATUSES: [&str; 6] = ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED", "REJECTED"];

#[derive(Debug, Clone)]
pub struct UploadedFile {
    pub name: String,
    pub data: Vec<u8>,
}

pub fn attachment_url(id: &str) -> String {
    format!("/api/feature-requests/attachments/{id}")
}

/// `cleanName`: a displayable name: no path, no control characters, at most 120 characters, "file" when nothing is left.
pub fn clean_name(name: &str) -> String {
    let last = name.split(['\\', '/']).next_back().unwrap_or("");
    let no_controls: String = last.chars().filter(|c| !(('\u{0000}'..='\u{001f}').contains(c) || *c == '\u{007f}')).collect();
    let cut = js_slice(js_trim(&no_controls), 120).to_string();
    if cut.is_empty() {
        "file".into()
    } else {
        cut
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Created {
    pub id: String,
}

/// `createFeatureRequest`: stores the request with its files (images re-encoded, zips kept), then emails the admins
/// without waiting for it. Nothing is kept when a file is refused.
pub async fn create_feature_request(p: &AppState, user_id: &str, title: &str, description: &str, files: Vec<UploadedFile>) -> Result<Created> {
    let title = js_trim(title).to_string();
    let description = js_trim(description).to_string();
    if title.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Give your request a title."));
    }
    if description.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Describe the feature you would like."));
    }
    if js_len(&title) > MAX_TITLE || js_len(&description) > MAX_DESCRIPTION {
        let max = if js_len(&title) > MAX_TITLE { MAX_TITLE } else { MAX_DESCRIPTION };
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} characters.", vars! { "max" => max }));
    }
    if files.len() > MAX_ATTACHMENTS {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} files.", vars! { "max" => MAX_ATTACHMENTS }));
    }
    if files.iter().map(|f| f.data.len()).sum::<usize>() > MAX_TOTAL_BYTES {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Attachments are too large (50 MB in total)."));
    }

    let quota = if files.is_empty() { None } else { catalog::storage_quota::open_upload(p, user_id, "attachment", files.iter().map(|f| f.data.len() as i64).sum()).await? };
    let mut saved: Vec<(String, String, usize)> = Vec::new();
    let result = async {
        for f in &files {
            let (key, size) = catalog::storage::save_attachment(p, f.data.clone()).await?;
            saved.push((clean_name(&f.name), key, size));
        }
        if let Some(gate) = &quota {
            gate.commit(p, saved.iter().map(|s| s.2 as i64).sum()).await?;
        }
        let now = p.now();
        let id = new_id();
        let mut tx = p.pool.begin().await?;
        sqlx::query(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description", "createdAt") VALUES ($1, $2, $3, $4, $5)"#)
            .bind(&id)
            .bind(user_id)
            .bind(&title)
            .bind(&description)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        // One millisecond apart, so the board lists them in the order they were sent.
        for (i, (name, key, size)) in saved.iter().enumerate() {
            sqlx::query(r#"INSERT INTO "FeatureRequestAttachment" ("id", "requestId", "name", "storageKey", "size", "createdAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
                .bind(new_id())
                .bind(&id)
                .bind(name)
                .bind(key)
                .bind(*size as i32)
                .bind(now + chrono::Duration::milliseconds(i as i64))
                .execute(&mut *tx)
                .await?;
        }
        // The author follows their request (emails on new comments and statuses).
        sqlx::query(r#"INSERT INTO "FeatureFollow" ("requestId", "userId", "createdAt") VALUES ($1, $2, $3)"#).bind(&id).bind(user_id).bind(now).execute(&mut *tx).await?;
        let author: String = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&mut *tx).await?;
        tx.commit().await?;
        Ok::<_, Error>((id, author))
    }
    .await;
    match result {
        Ok((id, author)) => {
            // Not awaited: the member's answer must not depend on the mail server.
            let info = mail::mails::FeatureRequestInfo { title, description, author, files: saved.iter().map(|s| s.0.clone()).collect() };
            let platform = Arc::clone(p);
            tokio::spawn(async move { notify_admins(&platform, &info).await });
            Ok(Created { id })
        }
        Err(e) => {
            for (_, key, _) in &saved {
                catalog::storage::delete_attachment(p, key).await;
            }
            Err(e)
        }
    }
}

/// `notifyAdmins`: emails the super admin (SUPER_ADMIN_EMAIL), or every admin when it isn't set. Never fails.
pub async fn notify_admins(p: &Platform, req: &mail::mails::FeatureRequestInfo) {
    let run = async {
        let link = format!("{}/#features", mail::app_url(p));
        for a in mail::review_alerts::review_recipients(p).await? {
            mail::send_mail(p, mail::mails::feature_requested(&a.email, req, &link, as_locale(Some(&a.locale)))).await?;
        }
        Ok::<_, Error>(())
    };
    if let Err(e) = run.await {
        eprintln!("feature request notification failed {e:?}");
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AttachmentView {
    pub id: String,
    pub name: String,
    pub size: i32,
    pub image: bool,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureRequestView {
    pub id: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub response: Option<String>,
    pub author: Option<String>,
    pub mine: bool,
    /// Sum of the votes (up 1, down -1).
    pub score: i64,
    /// The viewer's vote: 1, -1, or 0 for none.
    pub my_vote: i32,
    /// Comments that weren't removed.
    pub comments: i64,
    /// Whether the viewer gets the emails about it.
    pub following: bool,
    pub created_at: String,
    pub status_changed_at: Option<String>,
    pub attachments: Vec<AttachmentView>,
}

/// `listFeatureRequests`: the board, newest first (500 at most). Images are shown to everyone; other files are listed to
/// everyone but only the author and the admins get their link.
pub async fn list_feature_requests(p: &Platform, viewer: &User) -> Result<Vec<FeatureRequestView>> {
    let admin = may_moderate(p, viewer);
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, String, Option<String>, String, Option<NaiveDateTime>, NaiveDateTime, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT r."id", r."userId", r."title", r."description", r."status"::text, r."response", u."username", u."deletedAt", r."createdAt", r."statusChangedAt"
           FROM "FeatureRequest" r JOIN "User" u ON u."id" = r."userId" ORDER BY r."createdAt" DESC LIMIT 500"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let ids: Vec<String> = rows.iter().map(|r| r.0.clone()).collect();
    let attachments: Vec<(String, String, String, String, i32)> = sqlx::query_as(
        r#"SELECT "requestId", "id", "name", "storageKey", "size" FROM "FeatureRequestAttachment" WHERE "requestId" = ANY($1) ORDER BY "createdAt" ASC"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;
    let scores: HashMap<String, i64> =
        sqlx::query_as::<_, (String, Option<i64>)>(r#"SELECT "requestId", SUM("value") FROM "FeatureVote" WHERE "requestId" = ANY($1) GROUP BY "requestId""#)
            .bind(&ids)
            .fetch_all(&p.pool)
            .await?
            .into_iter()
            .map(|(id, sum)| (id, sum.unwrap_or(0)))
            .collect();
    let comments: HashMap<String, i64> = sqlx::query_as(
        r#"SELECT "requestId", COUNT(*) FROM "FeatureComment" WHERE "requestId" = ANY($1) AND "deletedAt" IS NULL GROUP BY "requestId""#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .collect();
    let votes: HashMap<String, i32> = sqlx::query_as(r#"SELECT "requestId", "value" FROM "FeatureVote" WHERE "userId" = $1 AND "requestId" = ANY($2)"#)
        .bind(&viewer.id)
        .bind(&ids)
        .fetch_all(&p.pool)
        .await?
        .into_iter()
        .collect();
    let following: HashSet<String> =
        sqlx::query_scalar(r#"SELECT "requestId" FROM "FeatureFollow" WHERE "userId" = $1 AND "requestId" = ANY($2) AND "following" = true"#)
            .bind(&viewer.id)
            .bind(&ids)
            .fetch_all(&p.pool)
            .await?
            .into_iter()
            .collect();
    Ok(rows
        .into_iter()
        .map(|(id, owner, title, description, status, response, username, deleted_at, created_at, changed_at)| {
            let mine = owner == viewer.id;
            FeatureRequestView {
                score: scores.get(&id).copied().unwrap_or(0),
                my_vote: votes.get(&id).copied().unwrap_or(0),
                comments: comments.get(&id).copied().unwrap_or(0),
                following: following.contains(&id),
                attachments: attachments
                    .iter()
                    .filter(|a| a.0 == id)
                    .map(|(_, aid, name, key, size)| {
                        let image = catalog::storage::attachment_is_image(key);
                        AttachmentView { id: aid.clone(), name: name.clone(), size: *size, image, url: (image || mine || admin).then(|| attachment_url(aid)) }
                    })
                    .collect(),
                id,
                title,
                description,
                status,
                response,
                author: deleted_at.is_none().then_some(username),
                mine,
                created_at: iso::format(&created_at),
                status_changed_at: changed_at.map(|c| iso::format(&c)),
            }
        })
        .collect())
}

/// `updateFeatureRequest`: moves a request along (turning it down needs a reason); its author's beta score follows. Its
/// followers hear about a new status or a new answer, without the admin waiting for it; saving the same decision again
/// sends nothing.
pub async fn update_feature_request(p: &AppState, admin_id: &str, id: &str, status: &str, response: Option<&str>) -> Result<()> {
    let response = response.map(js_trim).filter(|r| !r.is_empty()).map(str::to_string);
    if response.as_deref().is_some_and(|r| js_len(r) > MAX_RESPONSE) {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} characters.", vars! { "max" => MAX_RESPONSE }));
    }
    if status == "REJECTED" && response.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Say why the request is turned down."));
    }
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let current: Option<(String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "status"::text, "userId", "response" FROM "FeatureRequest" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *tx).await?;
    let (current_status, user_id, current_response) = current.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let changed = current_status != status || current_response != response;
    if current_status != status {
        sqlx::query(r#"UPDATE "FeatureRequest" SET "status" = $2::"FeatureRequestStatus", "response" = $3, "statusChangedAt" = $4, "statusChangedById" = $5 WHERE "id" = $1"#)
            .bind(id)
            .bind(status)
            .bind(&response)
            .bind(now)
            .bind(admin_id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query(r#"UPDATE "FeatureRequest" SET "status" = $2::"FeatureRequestStatus", "response" = $3 WHERE "id" = $1"#).bind(id).bind(status).bind(&response).execute(&mut *tx).await?;
    }
    sync_feature_request_points(&mut tx, now, id, &user_id, status).await?;
    tx.commit().await?;
    if changed {
        // Not awaited, like every notification: the admin's answer must not depend on the mail server.
        let event = FeatureEvent::Status { status: status.to_string(), response };
        spawn_notify_followers(p, id, admin_id, event);
    }
    Ok(())
}

/// `deleteFeatureRequest`: removes a request (spam, duplicate), its points and its files.
pub async fn delete_feature_request(p: &Platform, id: &str) -> Result<()> {
    let keys: Vec<String> = sqlx::query_scalar(r#"SELECT "storageKey" FROM "FeatureRequestAttachment" WHERE "requestId" = $1"#).bind(id).fetch_all(&p.pool).await?;
    let mut tx = p.pool.begin().await?;
    drop_feature_request_points(&mut tx, id).await?;
    let done = sqlx::query(r#"DELETE FROM "FeatureRequest" WHERE "id" = $1"#).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    if done.rows_affected() != 1 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    for key in keys {
        catalog::storage::delete_attachment(p, &key).await;
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentFor {
    pub name: String,
    pub storage_key: String,
    pub image: bool,
}

/// `attachmentFor`: the file, if this member may download it (images: any member; other files: the author and the admins).
pub async fn attachment_for(p: &Platform, viewer: &User, id: &str) -> Result<AttachmentFor> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        r#"SELECT a."name", a."storageKey", r."userId" FROM "FeatureRequestAttachment" a JOIN "FeatureRequest" r ON r."id" = a."requestId" WHERE a."id" = $1"#,
    )
    .bind(id)
    .fetch_optional(&p.pool)
    .await?;
    let (name, storage_key, owner) = row.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let image = catalog::storage::attachment_is_image(&storage_key);
    if !image && owner != viewer.id && !may_moderate(p, viewer) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    Ok(AttachmentFor { name, storage_key, image })
}

/// `featureRequestFilesOf`: account deletion: the storage keys to remove once the rows are gone.
pub async fn feature_request_files_of(p: &Platform, user_id: &str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        r#"SELECT a."storageKey" FROM "FeatureRequestAttachment" a JOIN "FeatureRequest" r ON r."id" = a."requestId" WHERE r."userId" = $1"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?)
}

/* ---------- Votes, comments, followers ---------- */

pub const MAX_COMMENT: usize = 2000;
/// A follower gets at most one email per request in this window for new comments (a new status is always sent).
pub const COMMENT_EMAIL_COOLDOWN_MS: i64 = 60 * 60 * 1000;

/// `requestOrThrow`: the request's author, or NOT_FOUND.
async fn request_or_throw(p: &Platform, id: &str) -> Result<String> {
    let owner: Option<String> = sqlx::query_scalar(r#"SELECT "userId" FROM "FeatureRequest" WHERE "id" = $1"#).bind(id).fetch_optional(&p.pool).await?;
    owner.ok_or(Error::app(ErrorCode::NOT_FOUND))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoteResult {
    pub score: i64,
    pub my_vote: i32,
}

/// `voteFeatureRequest`: up (1), down (-1) or takes the vote back (0). Voting a request up follows it, unless the member
/// turned that off.
pub async fn vote_feature_request(p: &Platform, user_id: &str, id: &str, value: i32) -> Result<VoteResult> {
    let owner = request_or_throw(p, id).await?;
    if owner == user_id {
        return Err(Error::msg(ErrorCode::FORBIDDEN, "You can't vote on your own request."));
    }
    if value == 0 {
        sqlx::query(r#"DELETE FROM "FeatureVote" WHERE "requestId" = $1 AND "userId" = $2"#).bind(id).bind(user_id).execute(&p.pool).await?;
    } else {
        let now = p.now();
        sqlx::query(
            r#"INSERT INTO "FeatureVote" ("requestId", "userId", "value", "createdAt") VALUES ($1, $2, $3, $4)
               ON CONFLICT ("requestId", "userId") DO UPDATE SET "value" = EXCLUDED."value""#,
        )
        .bind(id)
        .bind(user_id)
        .bind(value)
        .bind(now)
        .execute(&p.pool)
        .await?;
        if value == 1 {
            sqlx::query(r#"INSERT INTO "FeatureFollow" ("requestId", "userId", "createdAt") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING"#)
                .bind(id)
                .bind(user_id)
                .bind(now)
                .execute(&p.pool)
                .await?;
        }
    }
    let score: Option<i64> = sqlx::query_scalar(r#"SELECT SUM("value") FROM "FeatureVote" WHERE "requestId" = $1"#).bind(id).fetch_one(&p.pool).await?;
    Ok(VoteResult { score: score.unwrap_or(0), my_vote: value })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FollowResult {
    pub following: bool,
}

/// `followFeatureRequest`: follows a request (emails on new comments and statuses) or stops following it.
pub async fn follow_feature_request(p: &Platform, user_id: &str, id: &str, following: bool) -> Result<FollowResult> {
    request_or_throw(p, id).await?;
    sqlx::query(
        r#"INSERT INTO "FeatureFollow" ("requestId", "userId", "following", "createdAt") VALUES ($1, $2, $3, $4)
           ON CONFLICT ("requestId", "userId") DO UPDATE SET "following" = EXCLUDED."following""#,
    )
    .bind(id)
    .bind(user_id)
    .bind(following)
    .bind(p.now())
    .execute(&p.pool)
    .await?;
    Ok(FollowResult { following })
}

/// A comment as the thread shows it (`commentOut`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureCommentView {
    pub id: String,
    pub parent_id: Option<String>,
    pub body: String,
    pub deleted: bool,
    pub author: Option<String>,
    pub team: bool,
    pub mine: bool,
    pub created_at: String,
}

/// `COMMENT_INCLUDE`: the comment with its author's name, role and erasure.
const COMMENT_SELECT: &str = r#"SELECT c."id", c."parentId", c."userId", c."body", c."createdAt", c."deletedAt", u."username", u."role"::text, u."deletedAt"
    FROM "FeatureComment" c JOIN "User" u ON u."id" = c."userId""#;

type CommentRow = (String, Option<String>, String, String, NaiveDateTime, Option<NaiveDateTime>, String, String, Option<NaiveDateTime>);

fn comment_out(c: CommentRow, viewer_id: &str) -> FeatureCommentView {
    let (id, parent_id, user_id, body, created_at, deleted_at, username, role, user_deleted_at) = c;
    let gone = deleted_at.is_some();
    FeatureCommentView {
        id,
        parent_id,
        body: if gone { String::new() } else { body },
        deleted: gone,
        author: (!gone && user_deleted_at.is_none()).then_some(username),
        team: !gone && role == "ADMIN",
        mine: !gone && user_id == viewer_id,
        created_at: iso::format(&created_at),
    }
}

/// `listFeatureComments`: a request's thread, oldest first (the client nests replies under their parent). Removed
/// comments stay as placeholders.
pub async fn list_feature_comments(p: &Platform, viewer: &User, id: &str) -> Result<Vec<FeatureCommentView>> {
    request_or_throw(p, id).await?;
    let rows: Vec<CommentRow> =
        sqlx::query_as(&format!(r#"{COMMENT_SELECT} WHERE c."requestId" = $1 ORDER BY c."createdAt" ASC, c."id" ASC"#)).bind(id).fetch_all(&p.pool).await?;
    Ok(rows.into_iter().map(|c| comment_out(c, &viewer.id)).collect())
}

/// `addFeatureComment`: comments on a request, or answers a comment of its thread. The commenter follows the request;
/// its followers are emailed without the member waiting for it.
pub async fn add_feature_comment(p: &AppState, user_id: &str, id: &str, body: &str, parent_id: Option<&str>) -> Result<FeatureCommentView> {
    let body = js_trim(body).to_string();
    if body.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Write a comment."));
    }
    if js_len(&body) > MAX_COMMENT {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} characters.", vars! { "max" => MAX_COMMENT }));
    }
    request_or_throw(p, id).await?;
    let parent_id = parent_id.filter(|s| !s.is_empty());
    if let Some(parent) = parent_id {
        let row: Option<(String, Option<NaiveDateTime>)> =
            sqlx::query_as(r#"SELECT "requestId", "deletedAt" FROM "FeatureComment" WHERE "id" = $1"#).bind(parent).fetch_optional(&p.pool).await?;
        if !matches!(&row, Some((request_id, None)) if request_id == id) {
            return Err(Error::app(ErrorCode::NOT_FOUND));
        }
    }
    let now = p.now();
    let comment_id = new_id();
    sqlx::query(r#"INSERT INTO "FeatureComment" ("id", "requestId", "userId", "parentId", "body", "createdAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
        .bind(&comment_id)
        .bind(id)
        .bind(user_id)
        .bind(parent_id)
        .bind(&body)
        .bind(now)
        .execute(&p.pool)
        .await?;
    let created: CommentRow = sqlx::query_as(&format!(r#"{COMMENT_SELECT} WHERE c."id" = $1"#)).bind(&comment_id).fetch_one(&p.pool).await?;
    sqlx::query(
        r#"INSERT INTO "FeatureFollow" ("requestId", "userId", "createdAt") VALUES ($1, $2, $3)
           ON CONFLICT ("requestId", "userId") DO UPDATE SET "following" = true"#,
    )
    .bind(id)
    .bind(user_id)
    .bind(now)
    .execute(&p.pool)
    .await?;
    // Not awaited: the member's answer must not depend on the mail server.
    let event = FeatureEvent::Comment { author: created.6.clone(), body, reply: parent_id.is_some() };
    spawn_notify_followers(p, id, user_id, event);
    Ok(comment_out(created, user_id))
}

/// `deleteFeatureComment`: its author or a moderator removes a comment: the text goes, the replies stay.
pub async fn delete_feature_comment(p: &Platform, viewer: &User, comment_id: &str) -> Result<()> {
    let row: Option<(String, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "userId", "deletedAt" FROM "FeatureComment" WHERE "id" = $1"#).bind(comment_id).fetch_optional(&p.pool).await?;
    let author = match row {
        Some((author, None)) => author,
        _ => return Err(Error::app(ErrorCode::NOT_FOUND)),
    };
    if author != viewer.id && !may_moderate(p, viewer) {
        return Err(Error::app(ErrorCode::FORBIDDEN));
    }
    sqlx::query(r#"UPDATE "FeatureComment" SET "body" = '', "deletedAt" = $2 WHERE "id" = $1"#).bind(comment_id).bind(p.now()).execute(&p.pool).await?;
    Ok(())
}

/// `FeatureEvent`: what the followers are told about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeatureEvent {
    Comment { author: String, body: String, reply: bool },
    Status { status: String, response: Option<String> },
}

/// `void notifyFollowers(...)`: runs in the background, like the admins' notification.
fn spawn_notify_followers(p: &AppState, request_id: &str, actor_id: &str, event: FeatureEvent) {
    let platform = Arc::clone(p);
    let (request_id, actor_id) = (request_id.to_string(), actor_id.to_string());
    tokio::spawn(async move { notify_followers(&platform, &request_id, &actor_id, &event).await });
}

/// `notifyFollowers`: emails the request's followers, except the member who acted and deleted or suspended accounts. For
/// comments, a follower gets at most one email per request every `COMMENT_EMAIL_COOLDOWN_MS` (`notifiedAt` is the last
/// comment email): the slot is claimed in the database first, so two comments at once don't both send it. A new status
/// is always sent and doesn't use up the slot. Failures are logged, never returned: the comment or the decision is
/// already saved.
pub async fn notify_followers(p: &Platform, request_id: &str, actor_id: &str, event: &FeatureEvent) {
    let run = async {
        let title: Option<String> = sqlx::query_scalar(r#"SELECT "title" FROM "FeatureRequest" WHERE "id" = $1"#).bind(request_id).fetch_optional(&p.pool).await?;
        let Some(title) = title else { return Ok(()) };
        let followers: Vec<(String, String, Option<String>)> = sqlx::query_as(
            r#"SELECT f."userId", u."email", u."locale" FROM "FeatureFollow" f JOIN "User" u ON u."id" = f."userId"
               WHERE f."requestId" = $1 AND f."following" = true AND f."userId" <> $2 AND u."deletedAt" IS NULL AND u."bannedAt" IS NULL
               ORDER BY f."createdAt" ASC"#,
        )
        .bind(request_id)
        .bind(actor_id)
        .fetch_all(&p.pool)
        .await?;
        let link = format!("{}/#feature={request_id}", mail::app_url(p));
        for (user_id, email, locale) in followers {
            if matches!(event, FeatureEvent::Comment { .. }) {
                let now = p.now();
                let claimed = sqlx::query(
                    r#"UPDATE "FeatureFollow" SET "notifiedAt" = $3 WHERE "requestId" = $1 AND "userId" = $2 AND "following" = true
                       AND ("notifiedAt" IS NULL OR "notifiedAt" < $4)"#,
                )
                .bind(request_id)
                .bind(&user_id)
                .bind(now)
                .bind(now - chrono::Duration::milliseconds(COMMENT_EMAIL_COOLDOWN_MS))
                .execute(&p.pool)
                .await?;
                if claimed.rows_affected() != 1 {
                    continue;
                }
            }
            let locale = as_locale(locale.as_deref());
            let m = match event {
                FeatureEvent::Comment { author, body, reply } => mail::mails::feature_commented(
                    &email,
                    &mail::mails::FeatureCommentInfo { title: title.clone(), author: author.clone(), body: body.clone(), reply: *reply },
                    &link,
                    locale,
                ),
                FeatureEvent::Status { status, response } => mail::mails::feature_status_changed(
                    &email,
                    &mail::mails::FeatureStatusInfo { title: title.clone(), status: status.clone(), response: response.clone() },
                    &link,
                    locale,
                ),
            };
            if let Err(e) = mail::send_mail(p, m).await {
                eprintln!("feature request notification failed {e:?}");
            }
        }
        Ok::<_, Error>(())
    };
    if let Err(e) = run.await {
        eprintln!("feature request notification failed {e:?}");
    }
}
