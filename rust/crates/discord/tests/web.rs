//! # Feature: the link page and the GitHub webhook (rust/crates/discord/src/web.rs)
//!
//! `/discord/link` only exists with the `discord` flag; it needs a valid token from /link and the member signed in on
//! the site; the confirmation only counts when it comes from the site itself. `/discord/github` only exists with a
//! secret, checks the signature, and turns a merged pull request into one draft.
//!
//! ## How
//! The real router on a real database, called with `tower::ServiceExt::oneshot`; sessions made with the fixtures.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use discord::config::Config;
use discord::link_token;
use discord::web::{router, WebState};
use discord::{store, BotEvent};
use hmac::{Hmac, Mac};
use http_body_util::BodyExt;
use platform::{Platform, Settings};
use sha2::Sha256;
use test_support::{create_fan, create_session, now, TestDb};
use tokio::sync::mpsc::UnboundedReceiver;
use tower::ServiceExt;

const APP: &str = "https://onlycase.fr";
const SECRET: &str = "0123456789abcdef0123456789abcdef";

struct T {
    _db: TestDb,
    p: Arc<Platform>,
    config: Arc<Config>,
    app: Router,
    events: UnboundedReceiver<BotEvent>,
}

async fn setup(flag_on: bool, github: bool) -> T {
    let db = TestDb::new().await;
    let mut settings = Settings::development().with("APP_URL", APP).with("DISCORD_LINK_SECRET", SECRET);
    if github {
        settings = settings.with("GITHUB_WEBHOOK_SECRET", "gh-secret");
    }
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings.clone()));
    if flag_on {
        sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('discord', true, now())"#).execute(&p.pool).await.unwrap();
    }
    let config = Arc::new(Config::from_settings(&settings).unwrap());
    let (tx, events) = tokio::sync::mpsc::unbounded_channel();
    let app = router(WebState { platform: p.clone(), config: config.clone(), events: tx });
    T { _db: db, p, config, app, events }
}

async fn call(app: &Router, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, String) {
    let res = app.clone().oneshot(req).await.unwrap();
    let (parts, body) = res.into_parts();
    (parts.status, parts.headers, String::from_utf8(body.collect().await.unwrap().to_bytes().to_vec()).unwrap())
}

fn token(t: &T, discord_id: &str, name: &str) -> String {
    link_token::sign(&t.config.link_secret, discord_id, name, t.p.clock.now().and_utc().timestamp())
}

fn get(t: &str, cookie: Option<&str>) -> Request<Body> {
    let mut b = Request::get(format!("/discord/link?t={}", url::form_urlencoded::byte_serialize(t.as_bytes()).collect::<String>()));
    if let Some(c) = cookie {
        b = b.header("cookie", format!("oc_session={c}"));
    }
    b.body(Body::empty()).unwrap()
}

fn post(t: &str, cookie: Option<&str>, origin: Option<&str>) -> Request<Body> {
    let mut b = Request::post("/discord/link").header("content-type", "application/x-www-form-urlencoded");
    if let Some(c) = cookie {
        b = b.header("cookie", format!("oc_session={c}"));
    }
    if let Some(o) = origin {
        b = b.header("origin", o);
    }
    b.body(Body::from(format!("t={}", url::form_urlencoded::byte_serialize(t.as_bytes()).collect::<String>()))).unwrap()
}

#[tokio::test]
async fn the_page_does_not_exist_while_the_flag_is_off() {
    let t = setup(false, false).await;
    let tok = token(&t, "111", "alice");
    assert_eq!(call(&t.app, get(&tok, None)).await.0, StatusCode::NOT_FOUND);
    assert_eq!(call(&t.app, post(&tok, None, Some(APP))).await.0, StatusCode::NOT_FOUND);
    assert_eq!(call(&t.app, Request::get("/discord/health").body(Body::empty()).unwrap()).await.2, "ok");
}

#[tokio::test]
async fn linking_from_start_to_end() {
    let mut t = setup(true, false).await;
    let alice = create_fan(&t.p.pool, "a@x.test", "alice").await;
    let session = create_session(&t.p.pool, &alice, now() + chrono::Duration::days(1)).await;
    let tok = token(&t, "111", "<b>alice</b>");

    // Invalid or expired token.
    let (status, _, body) = call(&t.app, get("v1.111.0.YQ.00", Some(&session))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("isn&#39;t valid") || body.contains("isn't valid"), "{body}");
    assert!(body.contains(r#"<html lang="en">"#));

    // Not signed in: asked to sign in first, nothing linked. In English, whatever the browser's language.
    let (status, _, body) = call(&t.app, get(&tok, None)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("Sign in first"), "{body}");
    let mut fr = get(&tok, None);
    fr.headers_mut().insert("accept-language", "fr-FR,fr;q=0.9,en;q=0.8".parse().unwrap());
    assert!(call(&t.app, fr).await.2.contains("Sign in first"));
    // The links sent before 18/12/2026 (`/discord/lier?…&l=fr`) still open the page.
    let old = Request::get(format!("/discord/lier?t={}&l=fr", url::form_urlencoded::byte_serialize(tok.as_bytes()).collect::<String>())).body(Body::empty()).unwrap();
    let body = call(&t.app, old).await.2;
    assert!(body.contains("Sign in first") && body.contains(r#"<html lang="en">"#), "{body}");

    // Signed in: the confirmation, with the Discord name escaped, never framed, never cached.
    let (status, headers, body) = call(&t.app, get(&tok, Some(&session))).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains(r#"action="/discord/link""#), "{body}");
    assert!(body.contains("&lt;b&gt;alice&lt;/b&gt;") && !body.contains("<b><b>"), "{body}");
    assert!(body.contains("<b>alice</b>"), "the OnlyCase username");
    assert_eq!(headers["x-frame-options"], "DENY");
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(headers["referrer-policy"], "same-origin");
    assert!(headers["content-security-policy"].to_str().unwrap().contains("frame-ancestors 'none'"));
    assert!(store::linked_by_discord(&t.p, "111").await.unwrap().is_none());

    // The confirmation from another site, or without Origin, is refused.
    for origin in [None, Some("https://evil.example"), Some("null")] {
        assert_eq!(call(&t.app, post(&tok, Some(&session), origin)).await.0, StatusCode::FORBIDDEN, "{origin:?}");
    }
    // Session gone: refused.
    assert_eq!(call(&t.app, post(&tok, None, Some(APP))).await.0, StatusCode::UNAUTHORIZED);
    assert!(store::linked_by_discord(&t.p, "111").await.unwrap().is_none());

    // From the site, signed in: linked, and the bot is told. A form of the old page (with `l=fr`) still counts.
    let mut confirm = post(&tok, Some(&session), Some(APP));
    *confirm.body_mut() = Body::from(format!("t={}&l=fr", url::form_urlencoded::byte_serialize(tok.as_bytes()).collect::<String>()));
    let (status, _, body) = call(&t.app, confirm).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(store::linked_by_discord(&t.p, "111").await.unwrap().unwrap().user_id, alice);
    assert_eq!(t.events.try_recv().unwrap(), BotEvent::Linked { discord_id: "111".into(), replaced: None });
    // create_fan has not ticked the adult box: the page says the members' channels wait for the verified age.
    assert!(body.contains("as soon as your age is verified"), "{body}");

    // Someone else can't take that Discord account.
    let bob = create_fan(&t.p.pool, "b@x.test", "bob").await;
    let bob_session = create_session(&t.p.pool, &bob, now() + chrono::Duration::days(1)).await;
    assert_eq!(call(&t.app, post(&tok, Some(&bob_session), Some(APP))).await.0, StatusCode::CONFLICT);
    assert_eq!(store::linked_by_discord(&t.p, "111").await.unwrap().unwrap().user_id, alice);
}

#[tokio::test]
async fn a_token_signed_with_another_secret_links_nothing() {
    let t = setup(true, false).await;
    let alice = create_fan(&t.p.pool, "a@x.test", "alice").await;
    let session = create_session(&t.p.pool, &alice, now() + chrono::Duration::days(1)).await;
    let forged = link_token::sign(b"not-the-secret-not-the-secret!!!", "111", "x", t.p.clock.now().and_utc().timestamp());
    assert_eq!(call(&t.app, post(&forged, Some(&session), Some(APP))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(store::count_links(&t.p).await.unwrap(), 0);
}

fn signed(body: &[u8], secret: &[u8]) -> String {
    let mut m = Hmac::<Sha256>::new_from_slice(secret).unwrap();
    m.update(body);
    format!("sha256={}", hex::encode(m.finalize().into_bytes()))
}

fn webhook(event: &str, body: &[u8], signature: &str) -> Request<Body> {
    Request::post("/discord/github").header("x-github-event", event).header("x-hub-signature-256", signature).body(Body::from(body.to_vec())).unwrap()
}

#[tokio::test]
async fn github_webhook() {
    let merged = serde_json::to_vec(&serde_json::json!({
        "action": "closed",
        "pull_request": { "number": 7, "title": "feat: trades by link", "body": "Échanger par lien.", "merged": true, "base": { "ref": "main" }, "labels": [] },
        "repository": { "default_branch": "main" },
    }))
    .unwrap();

    // No secret configured: the endpoint doesn't exist.
    let t = setup(false, false).await;
    assert_eq!(call(&t.app, webhook("pull_request", &merged, &signed(&merged, b"gh-secret"))).await.0, StatusCode::NOT_FOUND);

    let mut t = setup(false, true).await;
    assert_eq!(call(&t.app, webhook("pull_request", &merged, &signed(&merged, b"wrong"))).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(call(&t.app, webhook("ping", b"{}", &signed(b"{}", b"gh-secret"))).await.0, StatusCode::NO_CONTENT);
    assert_eq!(call(&t.app, webhook("pull_request", &merged, &signed(&merged, b"gh-secret"))).await.0, StatusCode::CREATED);
    let BotEvent::Draft(id) = t.events.try_recv().unwrap() else { panic!("a draft event") };
    let d = store::get_draft(&t.p, &id).await.unwrap().unwrap();
    assert_eq!((d.source_ref.as_str(), d.title.as_str(), d.body.as_str()), ("pr:7", "✨ Trades by link", "Échanger par lien."));
    // Delivered again (GitHub retries): no second draft.
    assert_eq!(call(&t.app, webhook("pull_request", &merged, &signed(&merged, b"gh-secret"))).await.0, StatusCode::OK);
    assert!(t.events.try_recv().is_err());
}
