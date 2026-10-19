//! Demo fans (`src/server/demo-fans.ts`): demo members ("bot_…") who keep streaks going with the demo creators, so the
//! streak screens show live streaks. They have no password, so nobody can sign in as them. Their check-ins are real
//! ones (same code as a member's), replayed day by day; a periodic sweep checks them in every day.

use engagement::rules::streak::streak_day;
use engagement::streaks::check_in_streak;
use platform::{AppState, Result};

use crate::data::{data, FanSpec};
use crate::BOT_PREFIX;

/// A streak broken for longer than this (the sweep did not run for weeks) starts over instead of being replayed.
pub const MAX_REPLAY_DAYS: i32 = 60;

pub fn demo_fans() -> &'static [FanSpec] {
    &data().fans
}

pub fn fan_email(username: &str) -> String {
    format!("{username}@onlycase.local")
}

/// The demo fan's account, only if it really is one (our email, no password): a real member named "bot_…" is never touched.
async fn find_fan(p: &AppState, username: &str) -> Result<Option<String>> {
    let u: Option<(String, String, Option<String>)> = sqlx::query_as(r#"SELECT "id", "email", "passwordHash" FROM "User" WHERE "username" = $1"#)
        .bind(username)
        .fetch_optional(&p.pool)
        .await?;
    Ok(u.filter(|(_, email, hash)| *email == fan_email(username) && hash.is_none()).map(|(id, _, _)| id))
}

/// Brings a fan's streak with a demo creator up to today: replays the days since its last check-in, or `days` days for a new one.
async fn keep_streak(p: &AppState, user_id: &str, handle: &str, days: i32, today: i32) -> Result<i32> {
    let creator: Option<(String, bool, String)> = sqlx::query_as(r#"SELECT "id", "active", "displayName" FROM "Creator" WHERE "handle" = $1"#)
        .bind(handle)
        .fetch_optional(&p.pool)
        .await?;
    let Some((creator_id, active, display_name)) = creator else { return Ok(0) };
    if !active || !display_name.starts_with(BOT_PREFIX) {
        return Ok(0);
    }
    let last_day: Option<i32> = sqlx::query_scalar(r#"SELECT "lastDay" FROM "CreatorStreak" WHERE "userId" = $1 AND "creatorId" = $2"#)
        .bind(user_id)
        .bind(&creator_id)
        .fetch_optional(&p.pool)
        .await?;
    let from = match last_day {
        Some(last) if last >= today - MAX_REPLAY_DAYS => last + 1,
        _ => today - days + 1,
    };
    let mut check_ins = 0;
    for day in from..=today {
        check_in_streak(p, user_id, handle, Some(day)).await?;
        check_ins += 1;
    }
    Ok(check_ins)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DemoFansRun {
    pub fans: usize,
    pub check_ins: i32,
}

/// `runDemoFans({ create, today })`: keeps the demo fans' streaks going up to today. With `create`, also creates the
/// fans missing (seeds); without it (the periodic sweep), only fans already in the database act, so a database without
/// demo data is left alone. Idempotent within a day. A failing check-in is logged and the others go on.
pub async fn run_demo_fans(p: &AppState, create: bool, today: Option<i32>) -> Result<DemoFansRun> {
    let today = today.unwrap_or_else(|| streak_day(p.now()));
    let mut run = DemoFansRun::default();
    for spec in demo_fans() {
        let mut fan = find_fan(p, &spec.username).await?;
        if fan.is_none() && create {
            let taken: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "username" = $1"#).bind(&spec.username).fetch_optional(&p.pool).await?;
            if taken.is_none() {
                let mut conn = p.pool.acquire().await?;
                let user = identity::create_user(
                    p,
                    &mut conn,
                    identity::NewUser { email: &fan_email(&spec.username), username: &spec.username, age_verified_at: Some(p.now()), weekly_spend_limit_cents: None, withdrawal_waived_at: None },
                )
                .await?;
                fan = Some(user.id);
            }
        }
        let Some(fan) = fan else { continue };
        run.fans += 1;
        for (handle, days) in &spec.follows {
            match keep_streak(p, &fan, handle, *days, today).await {
                Ok(n) => run.check_ins += n,
                Err(e) => eprintln!("demo fan check-in failed {} {handle} {e:?}", spec.username),
            }
        }
    }
    Ok(run)
}
