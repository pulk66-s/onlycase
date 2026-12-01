//! Composition of the services into one HTTP application.
//!
//! Every service exposes `http::router()`; `app()` merges those listed in `SERVICES` (comma-separated names, all of
//! them when unset) and adds the layers every Next.js route had (origin check, translated errors). Serving a subset on
//! another machine is only a matter of `SERVICES=messaging,moderation` there and routing those paths to it.

pub mod jobs;
pub mod shutdown;

use axum::Router;
use platform::AppState;

/// Every service, by name.
pub const SERVICES: &[&str] = &["economy", "mail", "catalog", "moderation", "messaging", "engagement", "identity", "demo"];

pub fn service_router(name: &str) -> Option<Router<AppState>> {
    Some(match name {
        "economy" => economy::http::router(),
        "mail" => mail::http::router(),
        "catalog" => catalog::http::router(),
        "moderation" => moderation::http::router(),
        "messaging" => messaging::http::router(),
        "engagement" => engagement::http::router(),
        "identity" => identity::http::router(),
        "demo" => demo::http::router(),
        _ => return None,
    })
}

/// The application serving `services` (unknown names are refused at start-up).
pub fn app(state: AppState, services: &[&str]) -> Router {
    let mut router = Router::new().route("/healthz", axum::routing::get(|| async { "ok" }));
    for name in services {
        router = router.merge(service_router(name).unwrap_or_else(|| panic!("unknown service {name:?}")));
    }
    platform::http::with_common_layers(router, state)
}
