//! Moderation journal (`log()` of `src/server/moderation.ts`): every admin action, and the automatic ones.

use sqlx::PgConnection;

use crate::db::new_id;
use crate::error::Result;
use crate::text::note;

/// Longest note kept in the journal (`MAX_NOTE`).
pub const MAX_NOTE: usize = 300;

/// Writes one journal entry. `action` is a `ModerationActionType`, `target_type` one of photo, series, user,
/// conversation, flag, access, broadcast. The note is trimmed and cut at 300 characters, empty = none.
#[allow(clippy::too_many_arguments)]
pub async fn log(
    conn: &mut PgConnection,
    admin_id: Option<&str>,
    action: &str,
    target_type: &str,
    target_id: &str,
    target_label: &str,
    raw_note: Option<&str>,
    now: chrono::NaiveDateTime,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO "ModerationLog" ("id", "adminId", "action", "targetType", "targetId", "targetLabel", "note", "createdAt")
           VALUES ($1, $2, $3::"ModerationActionType", $4, $5, $6, $7, $8)"#,
    )
    .bind(new_id())
    .bind(admin_id)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(target_label)
    .bind(note(raw_note, MAX_NOTE))
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}
