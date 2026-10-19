//! Beta feature requests (`src/server/feature-requests.ts`): members suggest features, the admin answers on a board every
//! member can read.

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

    let mut saved: Vec<(String, String, usize)> = Vec::new();
    let result = async {
        for f in &files {
            let (key, size) = catalog::storage::save_attachment(p, f.data.clone()).await?;
            saved.push((clean_name(&f.name), key, size));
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
    Ok(rows
        .into_iter()
        .map(|(id, owner, title, description, status, response, username, deleted_at, created_at, changed_at)| {
            let mine = owner == viewer.id;
            FeatureRequestView {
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

/// `updateFeatureRequest`: moves a request along (turning it down needs a reason); its author's beta score follows.
pub async fn update_feature_request(p: &Platform, admin_id: &str, id: &str, status: &str, response: Option<&str>) -> Result<()> {
    let response = response.map(js_trim).filter(|r| !r.is_empty()).map(str::to_string);
    if response.as_deref().is_some_and(|r| js_len(r) > MAX_RESPONSE) {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} characters.", vars! { "max" => MAX_RESPONSE }));
    }
    if status == "REJECTED" && response.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Say why the request is turned down."));
    }
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let current: Option<(String, String)> = sqlx::query_as(r#"SELECT "status"::text, "userId" FROM "FeatureRequest" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *tx).await?;
    let (current_status, user_id) = current.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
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
