//! Play money of the closed beta (`src/server/test-budget.ts`): the charge inside a purchase.

use sqlx::PgConnection;

use platform::error::{Error, ErrorCode, Result};
use platform::settings::Settings;

/// In production, "mock" is only allowed as play money: its purchases get no invoice, receipt or spending alert.
pub fn is_play_money(settings: &Settings, provider: &str) -> bool {
    provider == "mock" && settings.production()
}

/// Inside the purchase transaction (user row already locked): takes the amount from the budget, or refuses the purchase.
pub async fn charge_test_budget(conn: &mut PgConnection, settings: &Settings, user_id: &str, provider: &str, amount_cents: i32) -> Result<()> {
    if provider != "mock" || !settings.test_budget_enabled() {
        return Ok(());
    }
    let charged = sqlx::query(r#"UPDATE "User" SET "testBudgetCents" = "testBudgetCents" - $2 WHERE "id" = $1 AND "testBudgetCents" >= $2"#)
        .bind(user_id)
        .bind(amount_cents)
        .execute(conn)
        .await?;
    if charged.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::TEST_BUDGET_INSUFFICIENT, "Your test budget is too low for this purchase. Request more from your profile."));
    }
    Ok(())
}

use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::time::iso;
use platform::{vars, Platform};
use serde::Serialize;

pub const MAX_BUDGET_REQUEST_CENTS: i64 = 100_000;
pub const MIN_JUSTIFICATION: usize = 10;
pub const MAX_JUSTIFICATION: usize = 500;
pub const MAX_REVIEW_NOTE: usize = 300;

/// A budget request as the member sees it.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct BudgetRequestView {
    pub id: String,
    pub amount_cents: i32,
    pub justification: String,
    pub status: String,
    pub review_note: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub reviewed_at: Option<NaiveDateTime>,
}

const REQUEST_COLUMNS: &str = r#"r."id", r."amountCents", r."justification", r."status"::text AS "status", r."reviewNote", r."createdAt", r."reviewedAt""#;

/// `getTestBudget`: `{ enabled: false }`, or the balance and the 20 latest requests.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum TestBudget {
    Disabled { enabled: bool },
    #[serde(rename_all = "camelCase")]
    Enabled { enabled: bool, balance_cents: i32, requests: Vec<BudgetRequestView> },
}

pub async fn get_test_budget(p: &Platform, user_id: &str) -> Result<TestBudget> {
    if !p.settings.test_budget_enabled() {
        return Ok(TestBudget::Disabled { enabled: false });
    }
    let balance: i32 = sqlx::query_scalar(r#"SELECT "testBudgetCents" FROM "User" WHERE "id" = $1"#)
        .bind(user_id)
        .fetch_optional(&p.pool)
        .await?
        .ok_or_else(|| Error::internal("No User found"))?;
    let requests = sqlx::query_as(&format!(r#"SELECT {REQUEST_COLUMNS} FROM "BudgetRequest" r WHERE r."userId" = $1 ORDER BY r."createdAt" DESC LIMIT 20"#))
        .bind(user_id)
        .fetch_all(&p.pool)
        .await?;
    Ok(TestBudget::Enabled { enabled: true, balance_cents: balance, requests })
}

/// `requestTestBudget`: one pending request at a time per account; 1 € to 1 000 €, with a 10 to 500 character
/// justification. Returns the new request.
/// One pending request at a time per account; the moderators get an email about it (not awaited).
pub async fn request_test_budget(p: &std::sync::Arc<Platform>, user_id: &str, amount_cents: f64, justification: &str) -> Result<BudgetRequestView> {
    if !p.settings.test_budget_enabled() {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let text = platform::text::js_trim(justification);
    if amount_cents.fract() != 0.0 || !(100.0..=MAX_BUDGET_REQUEST_CENTS as f64).contains(&amount_cents) {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "Ask for between 1 € and {max} €.", vars! { "max" => MAX_BUDGET_REQUEST_CENTS / 100 }));
    }
    let len = platform::text::js_len(text);
    if !(MIN_JUSTIFICATION..=MAX_JUSTIFICATION).contains(&len) {
        return Err(Error::with_vars(
            ErrorCode::INVALID_INPUT,
            "Explain why you need this budget ({min} to {max} characters).",
            vars! { "min" => MIN_JUSTIFICATION, "max" => MAX_JUSTIFICATION },
        ));
    }
    let mut tx = p.pool.begin().await?;
    // User lock: two simultaneous requests can't both go through.
    sqlx::query(r#"SELECT 1 FROM "User" WHERE "id" = $1 FOR UPDATE"#).bind(user_id).execute(&mut *tx).await?;
    let pending: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "BudgetRequest" WHERE "userId" = $1 AND "status" = 'PENDING' LIMIT 1"#)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;
    if pending.is_some() {
        return Err(Error::msg(ErrorCode::BUDGET_REQUEST_PENDING, "You already have a pending budget request."));
    }
    let created = sqlx::query_as(&format!(
        r#"INSERT INTO "BudgetRequest" AS r ("id", "userId", "amountCents", "justification", "createdAt") VALUES ($1, $2, $3, $4, $5) RETURNING {REQUEST_COLUMNS}"#
    ))
    .bind(new_id())
    .bind(user_id)
    .bind(amount_cents as i32)
    .bind(text)
    .bind(p.now())
    .fetch_one(&mut *tx)
    .await?;
    let username: String = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let amount = crate::format::money(amount_cents as i64, "EUR", platform::Locale::FR);
    let text = text.to_string();
    let v = move || vars! { "user" => &username, "amount" => &amount };
    let (subject_vars, line_vars) = (v.clone(), v);
    mail::review_alerts::spawn_notify_review(
        p,
        mail::review_alerts::ReviewAlert {
            kind: "BUDGET_REQUESTED",
            section: mail::review_alerts::ReviewSection::Budgets,
            subject: Box::new(move |l| platform::i18n::translate(l, "Test budget request from @{user}: {amount}", &subject_vars())),
            lines: Box::new(move |l| vec![Some(platform::i18n::translate(l, "@{user} asks for a test budget of {amount}:", &line_vars())), Some(format!("« {text} »"))]),
        },
    );
    Ok(created)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Requester {
    pub username: String,
    pub email: String,
    pub balance_cents: i32,
}

/// A budget request in the super admin's list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetRequestAdminView {
    #[serde(flatten)]
    pub request: BudgetRequestView,
    pub user: Requester,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct AdminRow {
    #[sqlx(flatten)]
    request: BudgetRequestView,
    username: String,
    email: String,
    test_budget_cents: i32,
}

/// `listBudgetRequests(status)`: 200 at most, oldest first for PENDING, newest first otherwise.
pub async fn list_budget_requests(p: &Platform, status: &str) -> Result<Vec<BudgetRequestAdminView>> {
    let order = if status == "PENDING" { "ASC" } else { "DESC" };
    let rows: Vec<AdminRow> = sqlx::query_as(&format!(
        r#"SELECT {REQUEST_COLUMNS}, u."username", u."email", u."testBudgetCents" FROM "BudgetRequest" r JOIN "User" u ON u."id" = r."userId"
           WHERE r."status" = $1::"BudgetRequestStatus" ORDER BY r."createdAt" {order} LIMIT 200"#
    ))
    .bind(status)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| BudgetRequestAdminView { request: r.request, user: Requester { username: r.username, email: r.email, balance_cents: r.test_budget_cents } })
        .collect())
}

/// `pendingBudgetCount`.
pub async fn pending_budget_count(p: &Platform) -> Result<i64> {
    Ok(sqlx::query_scalar(r#"SELECT count(*) FROM "BudgetRequest" WHERE "status" = 'PENDING'"#).fetch_one(&p.pool).await?)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub balance_cents: i32,
}

/// `decideBudgetRequest`: approves (credits the amount) or refuses a pending request. Final: a decided request can't be
/// decided again. The note is trimmed and cut at 300 characters.
pub async fn decide_budget_request(p: &Platform, id: &str, approve: bool, note: Option<&str>) -> Result<Decision> {
    let review_note = platform::text::note(note, MAX_REVIEW_NOTE);
    let mut tx = p.pool.begin().await?;
    let req: Option<(String, i32)> =
        sqlx::query_as(r#"SELECT "userId", "amountCents" FROM "BudgetRequest" WHERE "id" = $1"#).bind(id).fetch_optional(&mut *tx).await?;
    let (user_id, amount) = req.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let claimed = sqlx::query(
        r#"UPDATE "BudgetRequest" SET "status" = $2::"BudgetRequestStatus", "reviewNote" = $3, "reviewedAt" = $4 WHERE "id" = $1 AND "status" = 'PENDING'"#,
    )
    .bind(id)
    .bind(if approve { "APPROVED" } else { "REJECTED" })
    .bind(&review_note)
    .bind(p.now())
    .execute(&mut *tx)
    .await?;
    if claimed.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::BUDGET_REQUEST_DECIDED, "This request has already been decided."));
    }
    if approve {
        sqlx::query(r#"UPDATE "User" SET "testBudgetCents" = "testBudgetCents" + $2 WHERE "id" = $1"#).bind(&user_id).bind(amount).execute(&mut *tx).await?;
    }
    let balance: i32 = sqlx::query_scalar(r#"SELECT "testBudgetCents" FROM "User" WHERE "id" = $1"#).bind(&user_id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Decision { balance_cents: balance })
}
