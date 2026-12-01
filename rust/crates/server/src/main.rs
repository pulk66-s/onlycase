//! `server`: DATABASE_URL (required), HOSTNAME (127.0.0.1), PORT (4001), SERVICES (all by default), JOBS (periodic
//! jobs on unless `0`), plus every variable the Node service reads (APP_URL, SEED_MASTER_KEY, NODE_ENV,
//! PAYMENT_PROVIDER, TEST_BUDGET, SMTP_URL, …).

use std::sync::Arc;

use platform::{Platform, Settings};

#[tokio::main]
async fn main() {
    let settings = Settings::from_env();
    let database_url = settings.var("DATABASE_URL").expect("DATABASE_URL is missing").to_string();
    let pool = platform::db::connect(&database_url).await.expect("database unreachable");
    let state = Arc::new(Platform::new(pool, settings.clone()));

    // What `src/instrumentation.ts` does when the Node server starts.
    server::jobs::on_startup(&state).await;
    let jobs = if server::jobs::enabled(&settings) { server::jobs::start(state.clone()) } else { Vec::new() };

    let services: Vec<String> = match settings.var("SERVICES").filter(|s| !s.is_empty()) {
        Some(list) => list.split(',').map(|s| s.trim().to_string()).collect(),
        None => server::SERVICES.iter().map(|s| s.to_string()).collect(),
    };
    let names: Vec<&str> = services.iter().map(String::as_str).collect();
    let pool = state.pool.clone();
    let app = server::app(state, &names);

    let host = settings.var("HOSTNAME").unwrap_or("127.0.0.1");
    let port = settings.var("PORT").unwrap_or("4001");
    let listener = tokio::net::TcpListener::bind(format!("{host}:{port}")).await.expect("cannot bind");
    println!("onlycase server ({}) listening on http://{host}:{port}", names.join(", "));
    // SIGTERM / SIGINT: drain the requests (up to 15 s), let the job runs finish (2 s more), close the pool, exit 0.
    let (drain, settle) = (server::shutdown::DRAIN, server::shutdown::SETTLE);
    server::shutdown::serve_until(listener, app, server::shutdown::signal(), drain, settle, jobs, pool).await;
}
