//! Beta score (`src/server/beta-score.ts`), for the beta testers' contest. Points are a ledger (`BetaPoint`): one row per
//! rewarded contribution, never more than one per (reason, source), so re-rating a report or moving a request back and
//! forth never counts it twice.

use std::collections::{BTreeMap, HashMap};

use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::text::{js_len, js_slice};
use platform::time::{iso, millis};
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgConnection;

use crate::rules::beta_score::{FEATURE_ACCEPTED_POINTS, FEATURE_SHIPPED_POINTS, FEEDBACK_POINTS, LEADERBOARD_SIZE};
use crate::rules::quests::{parse_quest_source, parse_tree_source};

const ACCEPTED: [&str; 4] = ["ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED"];

/// `setPoints`: 0 or less removes the row, otherwise it is created or its points replaced.
pub async fn set_points(conn: &mut PgConnection, now: NaiveDateTime, user_id: &str, reason: &str, source_id: &str, points: i32) -> Result<()> {
    if points <= 0 {
        sqlx::query(r#"DELETE FROM "BetaPoint" WHERE "reason" = $1::"BetaPointReason" AND "sourceId" = $2"#).bind(reason).bind(source_id).execute(conn).await?;
        return Ok(());
    }
    sqlx::query(
        r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points", "createdAt") VALUES ($1, $2, $3::"BetaPointReason", $4, $5, $6)
           ON CONFLICT ("reason", "sourceId") DO UPDATE SET "points" = EXCLUDED."points""#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(reason)
    .bind(source_id)
    .bind(points)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/// `syncFeatureRequestPoints`: accepted (any step after review), then shipped.
pub async fn sync_feature_request_points(conn: &mut PgConnection, now: NaiveDateTime, request_id: &str, user_id: &str, status: &str) -> Result<()> {
    set_points(&mut *conn, now, user_id, "FEATURE_ACCEPTED", request_id, if ACCEPTED.contains(&status) { FEATURE_ACCEPTED_POINTS } else { 0 }).await?;
    set_points(conn, now, user_id, "FEATURE_SHIPPED", request_id, if status == "SHIPPED" { FEATURE_SHIPPED_POINTS } else { 0 }).await
}

/// `dropFeatureRequestPoints`: a removed feature request takes its points with it.
pub async fn drop_feature_request_points(conn: &mut PgConnection, request_id: &str) -> Result<()> {
    sqlx::query(r#"DELETE FROM "BetaPoint" WHERE "reason" IN ('FEATURE_ACCEPTED', 'FEATURE_SHIPPED') AND "sourceId" = $1"#).bind(request_id).execute(conn).await?;
    Ok(())
}

/// `rateFeedback`: rates a bug report or an idea (0 takes the points back). Rating it also marks it handled.
pub async fn rate_feedback(p: &Platform, admin_id: &str, id: &str, points: i64) -> Result<()> {
    if !FEEDBACK_POINTS.iter().any(|v| i64::from(*v) == points) {
        return Err(Error::app(ErrorCode::INVALID_INPUT));
    }
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let f: Option<(String, String)> = sqlx::query_as(r#"SELECT "userId", "status"::text FROM "Feedback" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *tx).await?;
    let (user_id, status) = f.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    set_points(&mut tx, now, &user_id, "FEEDBACK", id, points as i32).await?;
    if points > 0 && status == "OPEN" {
        sqlx::query(r#"UPDATE "Feedback" SET "status" = 'RESOLVED', "resolvedAt" = $2, "resolvedById" = $3 WHERE "id" = $1"#)
            .bind(id)
            .bind(now)
            .bind(admin_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// `feedbackPoints`: points given to each of these feedback rows.
pub async fn feedback_points(p: &Platform, ids: &[String]) -> Result<HashMap<String, i32>> {
    Ok(sqlx::query_as::<_, (String, i32)>(r#"SELECT "sourceId", "points" FROM "BetaPoint" WHERE "reason" = 'FEEDBACK' AND "sourceId" = ANY($1)"#)
        .bind(ids)
        .fetch_all(&p.pool)
        .await?
        .into_iter()
        .collect())
}

#[derive(Debug, Clone, PartialEq)]
pub struct Ranked {
    pub user_id: String,
    pub points: i64,
    pub reached_at: i64,
}

/// `betaRanking()`: every competing member's score, best first (ties: whoever got there first).
#[derive(Debug, Clone, PartialEq)]
pub struct Ranking {
    pub ranked: Vec<Ranked>,
}

impl Ranking {
    pub fn participants(&self) -> usize {
        self.ranked.len()
    }
    /// Ties share a rank.
    pub fn rank_at(&self, i: usize) -> usize {
        self.ranked.iter().position(|s| s.points == self.ranked[i].points).expect("same score") + 1
    }
    pub fn rank_of(&self, user_id: &str) -> Option<usize> {
        self.ranked.iter().position(|s| s.user_id == user_id).map(|at| self.rank_at(at))
    }
}

/// Admins and suspended or deleted accounts don't compete.
pub async fn beta_ranking(p: &Platform) -> Result<Ranking> {
    let sums: Vec<(String, Option<i64>, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT b."userId", SUM(b."points")::bigint, MAX(b."createdAt") FROM "BetaPoint" b JOIN "User" u ON u."id" = b."userId"
           WHERE u."deletedAt" IS NULL AND u."bannedAt" IS NULL AND u."role" <> 'ADMIN' GROUP BY b."userId" ORDER BY b."userId""#,
    )
    .fetch_all(&p.pool)
    .await?;
    let mut ranked: Vec<Ranked> = sums
        .into_iter()
        .map(|(user_id, points, at)| Ranked { user_id, points: points.unwrap_or(0), reached_at: at.map(|a| millis(&a)).unwrap_or(0) })
        .filter(|s| s.points > 0)
        .collect();
    ranked.sort_by(|a, b| b.points.cmp(&a.points).then(a.reached_at.cmp(&b.reached_at)));
    Ok(Ranking { ranked })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Me {
    pub points: i64,
    pub rank: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LeaderboardRow {
    pub rank: usize,
    pub username: String,
    pub points: i64,
    pub me: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryRow {
    pub id: String,
    pub reason: String,
    pub points: i32,
    pub at: String,
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Scoreboard {
    pub me: Me,
    pub participants: usize,
    pub leaderboard: Vec<LeaderboardRow>,
    pub history: Vec<HistoryRow>,
}

/// `betaScoreboard`: the leaderboard and where the viewer stands.
pub async fn beta_scoreboard(p: &Platform, viewer_id: &str) -> Result<Scoreboard> {
    let ranking = beta_ranking(p).await?;
    let top: Vec<&Ranked> = ranking.ranked.iter().take(LEADERBOARD_SIZE).collect();
    let ids: Vec<String> = top.iter().map(|s| s.user_id.clone()).collect();
    let names: HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>(r#"SELECT "id", "username" FROM "User" WHERE "id" = ANY($1)"#).bind(&ids).fetch_all(&p.pool).await?.into_iter().collect();
    let mine: Option<i64> = sqlx::query_scalar(r#"SELECT SUM("points")::bigint FROM "BetaPoint" WHERE "userId" = $1"#).bind(viewer_id).fetch_one(&p.pool).await?;
    Ok(Scoreboard {
        me: Me { points: mine.unwrap_or(0), rank: ranking.rank_of(viewer_id) },
        participants: ranking.participants(),
        leaderboard: top
            .iter()
            .enumerate()
            .map(|(i, s)| LeaderboardRow {
                rank: ranking.rank_at(i),
                username: names.get(&s.user_id).cloned().unwrap_or_else(|| "—".into()),
                points: s.points,
                me: s.user_id == viewer_id,
            })
            .collect(),
        history: my_point_history(p, viewer_id).await?,
    })
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PointRow {
    id: String,
    user_id: String,
    reason: String,
    source_id: String,
    points: i32,
    created_at: NaiveDateTime,
}

const POINT_COLUMNS: &str = r#""id", "userId", "reason"::text AS "reason", "sourceId", "points", "createdAt""#;

/// What earned the member their points, newest first, with what it was about.
async fn my_point_history(p: &Platform, user_id: &str) -> Result<Vec<HistoryRow>> {
    let rows: Vec<PointRow> = sqlx::query_as(&format!(r#"SELECT {POINT_COLUMNS} FROM "BetaPoint" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 100"#))
        .bind(user_id)
        .fetch_all(&p.pool)
        .await?;
    let feedback_ids: Vec<String> = rows.iter().filter(|r| r.reason == "FEEDBACK").map(|r| r.source_id.clone()).collect();
    let request_ids: Vec<String> = rows.iter().filter(|r| r.reason == "FEATURE_ACCEPTED" || r.reason == "FEATURE_SHIPPED").map(|r| r.source_id.clone()).collect();
    let feedback: Vec<(String, String, String)> = sqlx::query_as(r#"SELECT "id", "kind"::text, "message" FROM "Feedback" WHERE "id" = ANY($1)"#).bind(&feedback_ids).fetch_all(&p.pool).await?;
    let requests: Vec<(String, String)> = sqlx::query_as(r#"SELECT "id", "title" FROM "FeatureRequest" WHERE "id" = ANY($1)"#).bind(&request_ids).fetch_all(&p.pool).await?;
    let mut about: HashMap<String, (String, String)> = HashMap::new();
    for (id, kind, message) in feedback {
        let text = if js_len(&message) > 90 { format!("{}…", js_slice(&message, 90)) } else { message };
        about.insert(id, (kind, text));
    }
    for (id, title) in requests {
        about.insert(id, ("FEATURE".into(), title));
    }
    let quest = |source_id: &str| -> Option<(String, String)> {
        if let Some(tree) = parse_tree_source(source_id) {
            return Some(("QUEST".into(), format!("tree:{tree}")));
        }
        parse_quest_source(source_id).map(|q| ("QUEST".into(), format!("{}:{}", q.period.as_str(), q.key)))
    };
    Ok(rows
        .into_iter()
        .map(|r| {
            let (kind, text) = if r.reason == "QUEST" { quest(&r.source_id) } else { about.get(&r.source_id).cloned() }.unwrap_or_else(|| ("OTHER".into(), String::new()));
            HistoryRow { id: r.id, reason: r.reason, points: r.points, at: iso::format(&r.created_at), kind, text }
        })
        .collect())
}

/* ---------- Admin ---------- */

/// What a ledger row counts as on the admin leaderboard: quests are split by kind.
fn source_of(reason: &str, source_id: &str) -> &'static str {
    if reason == "FEEDBACK" {
        "feedback"
    } else if reason != "QUEST" {
        "features"
    } else if parse_tree_source(source_id).is_some() {
        "tree"
    } else {
        parse_quest_source(source_id).map(|q| q.period.as_str()).unwrap_or("daily")
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct SourceTotal {
    pub points: i64,
    pub entries: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct BySource {
    pub feedback: SourceTotal,
    pub features: SourceTotal,
    pub daily: SourceTotal,
    pub weekly: SourceTotal,
    pub tree: SourceTotal,
}

impl BySource {
    fn get(&mut self, source: &str) -> &mut SourceTotal {
        match source {
            "feedback" => &mut self.feedback,
            "features" => &mut self.features,
            "weekly" => &mut self.weekly,
            "tree" => &mut self.tree,
            _ => &mut self.daily,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminMember {
    pub id: String,
    pub username: String,
    pub email: String,
    pub rank: Option<usize>,
    pub excluded: Option<&'static str>,
    pub points: i64,
    pub entries: i64,
    pub last_at: String,
    pub by: BySource,
}

/// `adminBetaLeaderboard`: everyone who has points, best first, with what their score is made of; the accounts that
/// don't compete too (admins, suspended), without a rank.
pub async fn admin_beta_leaderboard(p: &Platform) -> Result<Vec<AdminMember>> {
    let ranking = beta_ranking(p).await?;
    let rows: Vec<PointRow> = sqlx::query_as(&format!(r#"SELECT {POINT_COLUMNS} FROM "BetaPoint""#)).fetch_all(&p.pool).await?;
    let mut members: BTreeMap<String, (i64, i64, NaiveDateTime, BySource)> = BTreeMap::new();
    for r in &rows {
        let m = members.entry(r.user_id.clone()).or_insert_with(|| (0, 0, r.created_at, BySource::default()));
        let s = m.3.get(source_of(&r.reason, &r.source_id));
        s.points += i64::from(r.points);
        s.entries += 1;
        m.0 += i64::from(r.points);
        m.1 += 1;
        if r.created_at > m.2 {
            m.2 = r.created_at;
        }
    }
    let ids: Vec<String> = members.keys().cloned().collect();
    #[allow(clippy::type_complexity)]
    let users: Vec<(String, String, String, String, Option<NaiveDateTime>, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT "id", "username", "email", "role"::text, "bannedAt", "deletedAt" FROM "User" WHERE "id" = ANY($1) ORDER BY "id""#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;
    let mut out: Vec<AdminMember> = users
        .into_iter()
        .map(|(id, username, email, role, banned_at, deleted_at)| {
            let (points, entries, last_at, by) = members[&id].clone();
            AdminMember {
                rank: ranking.rank_of(&id),
                excluded: if deleted_at.is_some() {
                    Some("deleted")
                } else if banned_at.is_some() {
                    Some("banned")
                } else if role == "ADMIN" {
                    Some("admin")
                } else {
                    None
                },
                id,
                username,
                email,
                points,
                entries,
                last_at: iso::format(&last_at),
                by,
            }
        })
        .collect();
    out.sort_by(|a, b| a.rank.unwrap_or(usize::MAX).cmp(&b.rank.unwrap_or(usize::MAX)).then(b.points.cmp(&a.points)));
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AdminPoints {
    pub username: String,
    pub email: String,
    pub rank: Option<usize>,
    pub entries: Vec<Value>,
}

/// `adminBetaPoints`: every row of a member's score, with what it rewards and who validated it.
pub async fn admin_beta_points(p: &Platform, user_id: &str) -> Result<AdminPoints> {
    let user: Option<(String, String)> = sqlx::query_as(r#"SELECT "username", "email" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let (username, email) = user.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let rows: Vec<PointRow> = sqlx::query_as(&format!(r#"SELECT {POINT_COLUMNS} FROM "BetaPoint" WHERE "userId" = $1 ORDER BY "createdAt" DESC"#))
        .bind(user_id)
        .fetch_all(&p.pool)
        .await?;
    let ids = |reasons: &[&str]| -> Vec<String> { rows.iter().filter(|r| reasons.contains(&r.reason.as_str())).map(|r| r.source_id.clone()).collect() };
    #[allow(clippy::type_complexity)]
    let feedback: Vec<(String, String, String, Option<String>, NaiveDateTime, String, Option<String>, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT f."id", f."kind"::text, f."message", f."page", f."createdAt", f."status"::text, r."username", f."resolvedAt"
           FROM "Feedback" f LEFT JOIN "User" r ON r."id" = f."resolvedById" WHERE f."id" = ANY($1)"#,
    )
    .bind(ids(&["FEEDBACK"]))
    .fetch_all(&p.pool)
    .await?;
    #[allow(clippy::type_complexity)]
    let requests: Vec<(String, String, String, Option<String>, NaiveDateTime, Option<NaiveDateTime>, Option<String>)> = sqlx::query_as(
        r#"SELECT q."id", q."title", q."status"::text, q."response", q."createdAt", q."statusChangedAt", c."username"
           FROM "FeatureRequest" q LEFT JOIN "User" c ON c."id" = q."statusChangedById" WHERE q."id" = ANY($1)"#,
    )
    .bind(ids(&["FEATURE_ACCEPTED", "FEATURE_SHIPPED"]))
    .fetch_all(&p.pool)
    .await?;
    let fb: HashMap<String, Value> = feedback
        .into_iter()
        .map(|(id, kind, message, page, sent, status, rated_by, handled)| {
            (id, json!({ "kind": kind, "message": message, "page": page, "sentAt": iso::format(&sent), "status": status, "ratedBy": rated_by, "handledAt": handled.map(|h| iso::format(&h)) }))
        })
        .collect();
    let fr: HashMap<String, Value> = requests
        .into_iter()
        .map(|(id, title, status, response, sent, changed, by)| {
            (id, json!({ "title": title, "status": status, "response": response, "sentAt": iso::format(&sent), "changedAt": changed.map(|c| iso::format(&c)), "changedBy": by }))
        })
        .collect();
    let entries = rows
        .iter()
        .map(|r| {
            let mut base = json!({ "id": r.id, "reason": r.reason, "source": source_of(&r.reason, &r.source_id), "points": r.points, "at": iso::format(&r.created_at) });
            let obj = base.as_object_mut().expect("object");
            if r.reason == "FEEDBACK" {
                obj.insert("feedback".into(), fb.get(&r.source_id).cloned().unwrap_or(Value::Null));
            } else if r.reason != "QUEST" {
                obj.insert("feature".into(), fr.get(&r.source_id).cloned().unwrap_or(Value::Null));
            } else {
                let quest = match (parse_tree_source(&r.source_id), parse_quest_source(&r.source_id)) {
                    (Some(tree), _) => json!({ "period": "tree", "key": tree, "day": null }),
                    (None, Some(q)) => json!({ "period": q.period.as_str(), "key": q.key, "day": q.day }),
                    _ => Value::Null,
                };
                obj.insert("quest".into(), quest);
            }
            base
        })
        .collect();
    Ok(AdminPoints { username, email, rank: beta_ranking(p).await?.rank_of(user_id), entries })
}
