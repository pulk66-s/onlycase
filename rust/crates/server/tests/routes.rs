//! # Feature: the Rust server answers every route of the Next.js API
//!
//! The front end calls the same paths as before; nothing may fall through. Every service can also be served alone, or
//! with others, on its own machine (`SERVICES`): then only its routes answer there.
//!
//! ## What is tested
//! `server::app` and `server::service_router` (src/lib.rs).
//!
//! ## How
//! The handlers exported by every `src/app/api/**/route.ts` are read from the TypeScript sources; each method + path
//! (parameters filled with `x-test`) is sent, without session, to the composed application whose fallback answers 599.
//! A request routed by a service never gets 599 (no route) nor 405 (route without that method).

mod common;

use axum::http::StatusCode;
use common::{app, concrete, next_routes, setup, Browser, UNROUTED};

/// Next.js endpoints the Rust server doesn't serve yet, on purpose. The MCP endpoint is ported last, when Rust takes over
/// (step 7 of docs/MCP_PLAN.md); until then the reverse proxy keeps `/api/mcp` on Node. The weekly newsletter
/// (docs/NEWSLETTER.md, flag `newsletter`) runs on Node only for now, its job included.
const NOT_PORTED_YET: &[(&str, &str)] = &[
    ("POST", "/api/mcp"),
    ("GET", "/api/admin/newsletter"),
    ("PUT", "/api/admin/newsletter"),
    ("GET", "/api/admin/newsletter/claude"),
    ("PUT", "/api/admin/newsletter/claude"),
    ("POST", "/api/admin/newsletter/prepare"),
    ("POST", "/api/admin/newsletter/send"),
    ("POST", "/api/admin/newsletter/skip"),
    ("POST", "/api/admin/newsletter/test"),
    ("PUT", "/api/me/newsletter"),
    ("GET", "/api/newsletter/unsubscribe"),
    ("POST", "/api/newsletter/unsubscribe"),
];

/// All of them: the inventory finds the 140+ endpoints of the Next.js API, and each one is routed by the Rust server.
#[tokio::test]
async fn every_nextjs_endpoint_is_routed() {
    let ctx = setup().await;
    let routes: Vec<_> = next_routes().into_iter().filter(|(m, p)| !NOT_PORTED_YET.contains(&(m.as_str(), p.as_str()))).collect();
    assert!(routes.len() >= 140, "{} endpoints found", routes.len());
    let mut browser = Browser::new(app(&ctx.p, server::SERVICES));
    let mut missing = Vec::new();
    for (method, path) in &routes {
        let body = (method != "GET").then(|| (b"{}".to_vec(), "application/json"));
        let res = browser.send(method, &concrete(path), body, &[]).await;
        if res.status.as_u16() == UNROUTED || res.status == StatusCode::METHOD_NOT_ALLOWED {
            missing.push(format!("{method} {path}"));
        }
    }
    assert!(missing.is_empty(), "endpoints not routed: {missing:?}");
}

/// With `SERVICES=messaging`, the messaging routes answer and the others are not served here.
#[tokio::test]
async fn a_subset_of_services_only_serves_their_routes() {
    let ctx = setup().await;
    let mut browser = Browser::new(app(&ctx.p, &["messaging"]));
    assert_eq!(browser.get("/api/messages").await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(browser.send("POST", "/api/cases/x/open", None, &[]).await.status.as_u16(), UNROUTED);
    assert_eq!(browser.get("/api/fairness").await.status.as_u16(), UNROUTED);
    // The health check is always there.
    assert_eq!(browser.get("/healthz").await.status, StatusCode::OK);
}

/// Each service name maps to its router; an unknown one is refused at start-up.
#[tokio::test]
#[should_panic(expected = "unknown service")]
async fn an_unknown_service_is_refused() {
    let ctx = setup().await;
    for name in server::SERVICES {
        assert!(server::service_router(name).is_some(), "{name}");
    }
    let _ = server::app(ctx.p.clone(), &["economy", "nope"]);
}

/// The common layers are on every service: errors are translated (`oc_locale=fr`) and a state-changing request from
/// another site is refused.
#[tokio::test]
async fn the_common_layers_apply_to_every_service() {
    let ctx = setup().await;
    let mut browser = Browser::new(app(&ctx.p, server::SERVICES));
    browser.cookies.insert("oc_locale".into(), "fr".into());
    let res = browser.get("/api/messages").await;
    assert_eq!(res.json()["error"]["message"], "Connectez-vous pour continuer.");
    let res = browser.send("POST", "/api/auth/login", Some((b"{}".to_vec(), "application/json")), &[("origin", "https://evil.example")]).await;
    assert_eq!((res.status, res.json()["error"]["code"].clone()), (StatusCode::FORBIDDEN, serde_json::json!("FORBIDDEN_ORIGIN")));
}

/// Request bodies are read capped on every service (`src/server/request-body.test.ts`): a declared size over the cap is
/// refused unread (413 `PAYLOAD_TOO_LARGE`, translated), a chunked body stops being read past it, a body that is not JSON
/// is 400 `INVALID_JSON`, an honest body of exactly the cap goes through. As in Node, the session is checked before the
/// body is read: an oversized request without one still gets its 401. The KYC webhook has its own larger cap.
#[tokio::test]
async fn request_bodies_are_capped() {
    use platform::request_body::{JSON_BODY_MAX_BYTES, KYC_WEBHOOK_MAX_BYTES};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tower::ServiceExt;
    let ctx = setup().await;
    let mut browser = Browser::new(app(&ctx.p, server::SERVICES));
    let json = |b: &str| Some((b.as_bytes().to_vec(), "application/json"));
    let over = (JSON_BODY_MAX_BYTES + 1).to_string();

    let res = browser.send("POST", "/api/auth/login", json("{}"), &[("content-length", &over), ("cookie", "oc_locale=fr")]).await;
    assert_eq!(res.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(res.json(), serde_json::json!({ "error": { "code": "PAYLOAD_TOO_LARGE", "message": "La requête est trop volumineuse." } }));
    let res = browser.send("POST", "/api/auth/login", json("{nope"), &[]).await;
    assert_eq!((res.status, res.json()["error"]["code"].clone()), (StatusCode::BAD_REQUEST, serde_json::json!("INVALID_JSON")));

    // Exactly the cap: read, then validated (no email: INVALID_BODY, not a size refusal).
    let mut honest = serde_json::json!({ "password": "é".repeat(100) }).to_string();
    honest.push_str(&" ".repeat(JSON_BODY_MAX_BYTES - honest.len()));
    let res = browser.send("POST", "/api/auth/login", json(&honest), &[]).await;
    assert_eq!((res.status, res.json()["error"]["code"].clone()), (StatusCode::BAD_REQUEST, serde_json::json!("INVALID_BODY")));

    // Chunked, endless: cut off after the cap.
    let pulled = Arc::new(AtomicUsize::new(0));
    let counter = pulled.clone();
    let chunks = futures_util::stream::repeat_with(move || {
        counter.fetch_add(1, Ordering::SeqCst);
        Ok::<_, std::io::Error>(axum::body::Bytes::from(vec![b' '; 1024 * 1024]))
    });
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/api/auth/register")
        .header("host", "app.test")
        .header("content-type", "application/json")
        .body(axum::body::Body::from_stream(chunks))
        .unwrap();
    let res = app(&ctx.p, server::SERVICES).oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(pulled.load(Ordering::SeqCst) <= 2, "{} chunks read", pulled.load(Ordering::SeqCst));

    // No session: 401 first, as in Node.
    let res = browser.send("PUT", "/api/me/username", json("{}"), &[("content-length", &over)]).await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);

    // The KYC webhook: up to 1 MiB.
    let res = browser.send("POST", "/api/kyc/webhook/didit", json("{}"), &[("content-length", &(KYC_WEBHOOK_MAX_BYTES + 1).to_string())]).await;
    assert_eq!(res.status, StatusCode::PAYLOAD_TOO_LARGE);
    let res = browser.send("POST", "/api/kyc/webhook/didit", json("{}"), &[("content-length", &over)]).await;
    assert_ne!(res.status, StatusCode::PAYLOAD_TOO_LARGE);
}
