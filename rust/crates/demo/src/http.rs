//! The demo data has no HTTP route of its own: it is seeded by scripts and kept alive by the `server` jobs.

use axum::Router;
use platform::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
}
