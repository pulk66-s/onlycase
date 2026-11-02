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
/// (step 7 of docs/MCP_PLAN.md); until then the reverse proxy keeps `/api/mcp` on Node.
const NOT_PORTED_YET: &[(&str, &str)] = &[("POST", "/api/mcp")];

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
