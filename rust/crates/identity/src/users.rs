//! `createUser` (`src/server/users.ts`): the account and its first server seed of the verifiable draw.

use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::users::{User, USER_COLUMNS};
use platform::{Platform, Result};
use sqlx::PgConnection;

#[derive(Debug, Clone, Default)]
pub struct NewUser<'a> {
    pub email: &'a str,
    pub username: &'a str,
    pub age_verified_at: Option<NaiveDateTime>,
    pub weekly_spend_limit_cents: Option<i32>,
    pub withdrawal_waived_at: Option<NaiveDateTime>,
}

/// Creates the user and its active server seed (only the salt and the hash are stored), in the caller's connection or
/// transaction (`db` of the TS). A taken email or username is a unique violation (`Error::is_unique_violation`).
pub async fn create_user(p: &Platform, conn: &mut PgConnection, input: NewUser<'_>) -> Result<User> {
    let seed = economy::seeds::new_seed_record(p)?;
    let now = p.now();
    // One statement, so a unique violation leaves no half-created account (Prisma's nested create runs in a transaction).
    let user: User = sqlx::query_as(&format!(
        r#"WITH u AS (
             INSERT INTO "User" ("id", "email", "username", "ageVerifiedAt", "weeklySpendLimitCents", "withdrawalWaivedAt", "createdAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *
           ), s AS (
             INSERT INTO "ServerSeed" ("id", "userId", "seed", "salt", "hash", "createdAt") SELECT $8, u."id", '', $9, $10, $7 FROM u
           )
           SELECT {USER_COLUMNS} FROM u"#
    ))
    .bind(new_id())
    .bind(input.email)
    .bind(input.username)
    .bind(input.age_verified_at)
    .bind(input.weekly_spend_limit_cents)
    .bind(input.withdrawal_waived_at)
    .bind(now)
    .bind(new_id())
    .bind(&seed.salt)
    .bind(&seed.hash)
    .fetch_one(conn)
    .await?;
    Ok(user)
}

/// The unique constraint a violation is about (`User_email_key`, `User_username_key`…), if it is one.
pub fn violated_constraint(e: &platform::Error) -> Option<String> {
    match e {
        platform::Error::Db(sqlx::Error::Database(d)) if d.code().as_deref() == Some("23505") => d.constraint().map(str::to_string),
        _ => None,
    }
}
