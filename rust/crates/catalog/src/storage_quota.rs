//! Storage quota (`src/lib/storage-quota.ts`, `src/server/storage-quota.ts`), behind the `storageQuota` flag (off by
//! default). Per account:
//! - bytes stored in any 24 hours: the `StorageUpload` rows of the window (one per stored file, written by
//!   [`UploadGate::commit`]);
//! - bytes stored in all: the member's photos, videos and covers (sizes read from the disk), model releases (`sizeBytes`)
//!   and feature-request attachments (`size`);
//! - draft collections at once.
//!
//! Moderators (`may_moderate`) are exempt. While the flag is off nothing here reads or writes anything but the flag, so
//! every upload behaves exactly as before. Defaults (and why) in `src/lib/storage-quota.ts`; each can be overridden by
//! `STORAGE_QUOTA_DAILY_MB`, `STORAGE_QUOTA_TOTAL_MB`, `STORAGE_QUOTA_DRAFTS`.

use chrono::{DateTime, NaiveDateTime};
use platform::auth::is_super_admin;
use platform::db::new_id;
use platform::{vars, Error, ErrorCode, Flag, Platform, Result, Settings};

use crate::storage::stored_size;

pub const MB: i64 = 1024 * 1024;
/// `STORAGE_QUOTA_DEFAULTS`: MB per rolling 24 hours, MB in all, drafts at once.
pub const DEFAULT_DAILY_MB: i64 = 2048;
pub const DEFAULT_TOTAL_MB: i64 = 20480;
pub const DEFAULT_DRAFTS: i64 = 10;
pub const WINDOW_MS: i64 = 24 * 3_600_000;

/// `QUOTA_MESSAGES` (English templates, translated like every error).
pub const DAILY_MESSAGE: &str = "Daily upload limit reached: you have uploaded {used} MB of your {limit} MB in the last 24 hours. This file will fit from {freesAt}.";
pub const TOTAL_MESSAGE: &str = "Storage limit reached: your files take up {used} MB of your {limit} MB. Delete photos, videos or draft collections to make room.";
pub const DRAFTS_MESSAGE: &str = "Draft limit reached: you already have {count} draft collections (maximum {max}). Submit or delete a draft to create a new one.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StorageQuota {
    pub daily_bytes: i64,
    pub total_bytes: i64,
    pub drafts: i64,
}

/// A positive whole number of at most 9 digits; anything else keeps the default.
fn positive(raw: Option<&str>, fallback: i64) -> i64 {
    match raw.map(platform::text::js_trim) {
        Some(t) if (1..=9).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit()) => t.parse::<i64>().ok().filter(|n| *n > 0).unwrap_or(fallback),
        _ => fallback,
    }
}

/// `storageQuotaLimits(env)`.
pub fn storage_quota_limits(s: &Settings) -> StorageQuota {
    StorageQuota {
        daily_bytes: positive(s.var("STORAGE_QUOTA_DAILY_MB"), DEFAULT_DAILY_MB) * MB,
        total_bytes: positive(s.var("STORAGE_QUOTA_TOTAL_MB"), DEFAULT_TOTAL_MB) * MB,
        drafts: positive(s.var("STORAGE_QUOTA_DRAFTS"), DEFAULT_DRAFTS),
    }
}

/// `toMb`: whole megabytes, rounded up.
pub fn to_mb(bytes: i64) -> i64 {
    (bytes.max(0) + MB - 1) / MB
}

/// `formatUtc`: `2026-12-04 14:05 UTC`, rounded up to the minute.
pub fn format_utc(at: NaiveDateTime) -> String {
    let ms = at.and_utc().timestamp_millis();
    let minute = (ms + 59_999).div_euclid(60_000) * 60_000;
    format!("{} UTC", DateTime::from_timestamp_millis(minute).expect("valid time").format("%Y-%m-%d %H:%M"))
}

/// `dailyFreesAt`: when `size` more bytes fit in the rolling window (uploads oldest first), `None` when they already do.
pub fn daily_frees_at(uploads: &[(i64, NaiveDateTime)], size: i64, limit: i64) -> Option<NaiveDateTime> {
    let used: i64 = uploads.iter().map(|u| u.0).sum();
    let mut excess = used + size - limit;
    if excess <= 0 {
        return None;
    }
    let window = chrono::Duration::milliseconds(WINDOW_MS);
    for (bytes, at) in uploads {
        excess -= bytes;
        if excess <= 0 {
            return Some(*at + window);
        }
    }
    Some(uploads.last().map(|u| u.1).unwrap_or_else(platform::time::now_ms) + window)
}

/// `quotaFor`: the limits that apply to this member, or `None` (flag off, moderator, unknown account).
pub async fn quota_for(p: &Platform, user_id: &str) -> Result<Option<StorageQuota>> {
    if !p.flags.is_enabled(Flag::StorageQuota).await? {
        return Ok(None);
    }
    let user: Option<(String, String)> = sqlx::query_as(r#"SELECT "email", "role"::text FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let Some((email, role)) = user else { return Ok(None) };
    let moderator = role == "ADMIN" && (p.settings.super_admin_email().is_none() || is_super_admin(p, &email));
    Ok(if moderator { None } else { Some(storage_quota_limits(&p.settings)) })
}

/// `storedBytes`: what the member stores now.
pub async fn stored_bytes(p: &Platform, user_id: &str) -> Result<i64> {
    let keys: Vec<String> = sqlx::query_scalar(
        r#"SELECT ph."storageKey" FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1
           UNION ALL
           SELECT s."coverKey" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1 AND s."coverKey" IS NOT NULL"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    let mut files = 0i64;
    for key in &keys {
        files += stored_size(p, key).await.map(|n| n as i64).unwrap_or(0);
    }
    let columns: i64 = sqlx::query_scalar(
        r#"SELECT (SELECT COALESCE(SUM(r."sizeBytes"), 0) FROM "ModelRelease" r JOIN "Series" s ON s."id" = r."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."userId" = $1)::bigint
                + (SELECT COALESCE(SUM(a."size"), 0) FROM "FeatureRequestAttachment" a JOIN "FeatureRequest" f ON f."id" = a."requestId" WHERE f."userId" = $1)::bigint"#,
    )
    .bind(user_id)
    .fetch_one(&p.pool)
    .await?;
    Ok(files + columns)
}

async fn window_uploads(conn: &mut sqlx::PgConnection, user_id: &str, now: NaiveDateTime) -> Result<Vec<(i64, NaiveDateTime)>> {
    let rows: Vec<(i32, NaiveDateTime)> = sqlx::query_as(r#"SELECT "bytes", "createdAt" FROM "StorageUpload" WHERE "userId" = $1 AND "createdAt" > $2 ORDER BY "createdAt", "id""#)
        .bind(user_id)
        .bind(now - chrono::Duration::milliseconds(WINDOW_MS))
        .fetch_all(conn)
        .await?;
    Ok(rows.into_iter().map(|(b, at)| (i64::from(b), at)).collect())
}

fn daily_error(uploads: &[(i64, NaiveDateTime)], size: i64, limit: i64) -> Error {
    let frees_at = daily_frees_at(uploads, size, limit).expect("over the limit");
    let used: i64 = uploads.iter().map(|u| u.0).sum();
    Error::with_vars(ErrorCode::STORAGE_QUOTA_REACHED, DAILY_MESSAGE, vars! { "used" => to_mb(used), "limit" => to_mb(limit), "freesAt" => format_utc(frees_at) })
}

fn total_error(used: i64, limit: i64) -> Error {
    Error::with_vars(ErrorCode::STORAGE_QUOTA_REACHED, TOTAL_MESSAGE, vars! { "used" => to_mb(used), "limit" => to_mb(limit) })
}

/// What [`open_upload`] hands back while a quota applies: [`UploadGate::commit`] once the file is stored.
pub struct UploadGate {
    user_id: String,
    kind: &'static str,
    quota: StorageQuota,
}

/// `openUpload`: before an upload is processed, refuses at once when the member has no room left at all (`estimate`:
/// the size sent, to say when it will fit). `None` when no quota applies.
pub async fn open_upload(p: &Platform, user_id: &str, kind: &'static str, estimate: i64) -> Result<Option<UploadGate>> {
    let Some(quota) = quota_for(p, user_id).await? else { return Ok(None) };
    let stored = stored_bytes(p, user_id).await?;
    if stored >= quota.total_bytes {
        return Err(total_error(stored, quota.total_bytes));
    }
    let mut conn = p.pool.acquire().await?;
    let uploads = window_uploads(&mut conn, user_id, p.now()).await?;
    if uploads.iter().map(|u| u.0).sum::<i64>() >= quota.daily_bytes {
        return Err(daily_error(&uploads, estimate.max(1), quota.daily_bytes));
    }
    Ok(Some(UploadGate { user_id: user_id.to_string(), kind, quota }))
}

impl UploadGate {
    /// The file is on disk (`bytes`: its stored size): counts it, or refuses it when it doesn't fit (the caller then
    /// deletes it). One member's uploads are counted one at a time (advisory lock).
    pub async fn commit(&self, p: &Platform, bytes: i64) -> Result<()> {
        let total = stored_bytes(p, &self.user_id).await?;
        let mut tx = p.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(format!("storage-quota:{}", self.user_id)).execute(&mut *tx).await?;
        if total + bytes > self.quota.total_bytes {
            return Err(total_error(total, self.quota.total_bytes));
        }
        let now = p.now();
        let window = window_uploads(&mut tx, &self.user_id, now).await?;
        if window.iter().map(|u| u.0).sum::<i64>() + bytes > self.quota.daily_bytes {
            return Err(daily_error(&window, bytes, self.quota.daily_bytes));
        }
        sqlx::query(r#"INSERT INTO "StorageUpload" ("id", "userId", "kind", "bytes", "createdAt") VALUES ($1, $2, $3, $4, $5)"#)
            .bind(new_id())
            .bind(&self.user_id)
            .bind(self.kind)
            .bind(i32::try_from(bytes).unwrap_or(i32::MAX))
            .bind(now)
            .execute(&mut *tx)
            .await?;
        // Rows that left the window count for nothing any more.
        sqlx::query(r#"DELETE FROM "StorageUpload" WHERE "userId" = $1 AND "createdAt" <= $2"#)
            .bind(&self.user_id)
            .bind(now - chrono::Duration::milliseconds(WINDOW_MS))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}

/// `assertDraftRoom`: before a new collection, at most `drafts` collections in draft at once.
pub async fn assert_draft_room(p: &Platform, user_id: &str, creator_id: &str) -> Result<()> {
    let Some(quota) = quota_for(p, user_id).await? else { return Ok(()) };
    let count: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Series" WHERE "creatorId" = $1 AND "status" = 'DRAFT'"#).bind(creator_id).fetch_one(&p.pool).await?;
    if count >= quota.drafts {
        return Err(Error::with_vars(ErrorCode::STORAGE_QUOTA_REACHED, DRAFTS_MESSAGE, vars! { "count" => count, "max" => quota.drafts }));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(day: u32, h: u32, m: u32, s: u32, ms: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, day).unwrap().and_hms_milli_opt(h, m, s, ms).unwrap()
    }

    #[test]
    fn defaults_and_overrides() {
        let none = Settings::from_vars::<&str, &str>([]);
        assert_eq!(storage_quota_limits(&none), StorageQuota { daily_bytes: 2048 * MB, total_bytes: 20480 * MB, drafts: 10 });
        let set = Settings::from_vars([("STORAGE_QUOTA_DAILY_MB", "100"), ("STORAGE_QUOTA_TOTAL_MB", " 500 "), ("STORAGE_QUOTA_DRAFTS", "3")]);
        assert_eq!(storage_quota_limits(&set), StorageQuota { daily_bytes: 100 * MB, total_bytes: 500 * MB, drafts: 3 });
        for bad in ["0", "-5", "1.5", "lots", "", "1234567890"] {
            let s = Settings::from_vars([("STORAGE_QUOTA_DAILY_MB", bad), ("STORAGE_QUOTA_TOTAL_MB", bad), ("STORAGE_QUOTA_DRAFTS", bad)]);
            assert_eq!(storage_quota_limits(&s), storage_quota_limits(&none), "{bad:?}");
        }
    }

    #[test]
    fn sizes_and_times_as_shown() {
        assert_eq!([to_mb(0), to_mb(1), to_mb(MB), to_mb(MB + 1)], [0, 1, 1, 2]);
        assert_eq!(format_utc(at(4, 14, 5, 0, 0)), "2026-12-04 14:05 UTC");
        assert_eq!(format_utc(at(4, 14, 5, 0, 1)), "2026-12-04 14:06 UTC");
    }

    #[test]
    fn when_a_file_fits_in_the_window() {
        let uploads = [(600, at(3, 1, 0, 0, 0)), (300, at(3, 2, 0, 0, 0)), (100, at(3, 3, 0, 0, 0))];
        assert_eq!(daily_frees_at(&uploads, 0, 1000), None);
        assert_eq!(daily_frees_at(&uploads, 1, 1000), Some(at(4, 1, 0, 0, 0)));
        assert_eq!(daily_frees_at(&uploads, 600, 1000), Some(at(4, 1, 0, 0, 0)));
        assert_eq!(daily_frees_at(&uploads, 601, 1000), Some(at(4, 2, 0, 0, 0)));
        assert_eq!(daily_frees_at(&uploads, 950, 1000), Some(at(4, 3, 0, 0, 0)));
        assert_eq!(daily_frees_at(&[], 10, 1000), None);
    }
}
