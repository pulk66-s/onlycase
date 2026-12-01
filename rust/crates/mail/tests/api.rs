//! # Feature: the mail routes
//!
//! - `GET /api/admin/emails` (`?q=`, `?status=SENT|FAILED`, `?before=`): the email log, for the super admin only
//!   (everyone else gets 401 without a session, 404 otherwise, as for a route that does not exist). Any other status
//!   value is ignored.
//! - `GET /api/auth/dev-mail?email=`: development only (`MAIL_DEV_LINKS=1`, not production), the latest link emailed to
//!   that address (`{ link }`, `null` when none); a bare 404 otherwise.
//!
//! ## What is tested
//! `mail::http::router()` (src/http.rs) with the common layers of the server.
//!
//! ## How
//! Real requests through the router (`tower::ServiceExt::oneshot`) on a fresh database, with sessions created in SQL.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use chrono::Duration;
use common::with_transport;
use http_body_util::BodyExt;
use mail::{mails, send_mail};
use platform::{Locale, MailTransport, Settings};
use serde_json::{json, Value};
use test_support::{create_fan, create_session, now, TestDb};
use tower::ServiceExt;

async fn get(app: &axum::Router, uri: &str, cookie: Option<&str>) -> (StatusCode, Value, usize) {
    let mut req = Request::builder().uri(uri).header("host", "localhost");
    if let Some(c) = cookie {
        req = req.header("cookie", format!("oc_session={c}"));
    }
    let res = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null), bytes.len())
}

async fn session(db: &TestDb, email: &str, username: &str, admin: bool) -> String {
    let id = create_fan(&db.pool, email, username).await;
    if admin {
        sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = $1"#).bind(&id).execute(&db.pool).await.unwrap();
    }
    create_session(&db.pool, &id, now() + Duration::days(1)).await
}

/// Without a session: 401. A member, or an ADMIN who is not the super admin: 404. The super admin: the log, filtered by
/// status (an unknown status is ignored) and by recipient.
#[tokio::test]
async fn the_email_log_is_for_the_super_admin_only() {
    let db = TestDb::new().await;
    let settings = Settings::development().with("SUPER_ADMIN_EMAIL", "Boss@X.fr");
    let p = with_transport(db.pool.clone(), settings, MailTransport::memory());
    let app = platform::http::with_common_layers(mail::http::router(), p.clone());
    let boss = session(&db, "boss@x.fr", "boss", false).await;
    let member = session(&db, "member@x.fr", "member", false).await;
    let other_admin = session(&db, "admin2@x.fr", "admin2", true).await;
    send_mail(&p, mails::reset("bob@x.fr", "l", Locale::EN)).await.unwrap();
    sqlx::query(r#"INSERT INTO "EmailLog" ("id", "to", "kind", "subject", "status", "error") VALUES ('f', 'carol@x.fr', 'RECEIPT', 'S', 'FAILED', 'boom')"#).execute(&db.pool).await.unwrap();

    assert_eq!(get(&app, "/api/admin/emails", None).await.0, StatusCode::UNAUTHORIZED);
    let (status, body, _) = get(&app, "/api/admin/emails", Some(&member)).await;
    assert_eq!((status, body), (StatusCode::NOT_FOUND, json!({ "error": { "code": "NOT_FOUND", "message": "NOT_FOUND" } })));
    assert_eq!(get(&app, "/api/admin/emails", Some(&other_admin)).await.0, StatusCode::NOT_FOUND);

    let (status, all, _) = get(&app, "/api/admin/emails", Some(&boss)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(all["emails"].as_array().unwrap().len(), 2);
    assert_eq!(all["last7Days"], json!({ "sent": 1, "failed": 1 }));
    assert_eq!(all["more"], false);
    let first = &all["emails"][0];
    for key in ["id", "to", "username", "kind", "subject", "status", "error", "createdAt"] {
        assert!(first.get(key).is_some(), "{key}");
    }
    assert!(first["createdAt"].as_str().unwrap().ends_with('Z'));

    let (_, failed, _) = get(&app, "/api/admin/emails?status=FAILED", Some(&boss)).await;
    assert_eq!(failed["emails"].as_array().unwrap().iter().map(|e| e["to"].clone()).collect::<Vec<_>>(), vec![json!("carol@x.fr")]);
    let (_, ignored, _) = get(&app, "/api/admin/emails?status=BOUNCED", Some(&boss)).await;
    assert_eq!(ignored["emails"].as_array().unwrap().len(), 2);
    let (_, by_q, _) = get(&app, "/api/admin/emails?q=bob", Some(&boss)).await;
    assert_eq!(by_q["emails"].as_array().unwrap().len(), 1);
}

/// The dev-mail helper: a bare 404 unless `MAIL_DEV_LINKS=1` outside production; otherwise `{ link }` or `{ link: null }`.
#[tokio::test]
async fn the_dev_mail_helper_only_exists_in_development() {
    let db = TestDb::new().await;
    let off = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    let app = platform::http::with_common_layers(mail::http::router(), off);
    let (status, _, len) = get(&app, "/api/auth/dev-mail?email=x", None).await;
    assert_eq!((status, len), (StatusCode::NOT_FOUND, 0));

    let prod = with_transport(db.pool.clone(), Settings::development().with("MAIL_DEV_LINKS", "1").with("NODE_ENV", "production"), MailTransport::memory());
    assert_eq!(get(&platform::http::with_common_layers(mail::http::router(), prod), "/api/auth/dev-mail?email=x", None).await.0, StatusCode::NOT_FOUND);

    let p = with_transport(db.pool.clone(), Settings::development().with("MAIL_DEV_LINKS", "1"), MailTransport::memory());
    let app = platform::http::with_common_layers(mail::http::router(), p.clone());
    send_mail(&p, mails::verify("route-dev@test.local", "http://localhost:3000/?verify=abc", Locale::EN)).await.unwrap();
    assert_eq!(get(&app, "/api/auth/dev-mail?email=Route-Dev@test.local", None).await.1, json!({ "link": "http://localhost:3000/?verify=abc" }));
    assert_eq!(get(&app, "/api/auth/dev-mail?email=unknown-route@test.local", None).await.1, json!({ "link": null }));
    assert_eq!(get(&app, "/api/auth/dev-mail", None).await.1, json!({ "link": null }));
}
