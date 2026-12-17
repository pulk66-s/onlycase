//! `onlycase-discord`: the Discord bot and its small web side (link page, GitHub webhook), in one process.
//! Reads the same environment as the site (`DATABASE_URL`, `APP_URL`…) plus its own variables (docs/DISCORD.md).

use std::sync::Arc;

use discord::config::Config;
use discord::{bot, web};
use platform::{Platform, Settings};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,serenity=warn,tracing=warn".into()))
        .with_ansi(false)
        .init();
    if let Err(e) = run().await {
        tracing::error!("{e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // The Claude client (assistant) uses rustls without a built-in crypto provider: ring, like the rest of the workspace.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let settings = Settings::from_env();
    let config = Arc::new(Config::from_settings(&settings)?);
    let database_url = settings.var("DATABASE_URL").ok_or("DATABASE_URL is missing")?.to_string();
    let pool = platform::db::connect(&database_url).await?;
    let platform = Arc::new(Platform::new(pool, settings));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();

    let listener = tokio::net::TcpListener::bind(&config.http_addr).await?;
    tracing::info!("web side on http://{}/discord/", config.http_addr);
    let app = web::router(web::WebState { platform: platform.clone(), config: config.clone(), events: tx });
    let web = async move { axum::serve(listener, app).await };

    // Without a token (not created yet), only the web side runs: the GitHub webhook still stores its drafts, which the
    // bot posts in the staff channel once it connects.
    let has_token = config.token.is_some();
    if !has_token {
        tracing::warn!("DISCORD_TOKEN is missing: web side only, the bot stays offline");
    }
    let discord = async move {
        if has_token {
            bot::run(platform, config, rx).await
        } else {
            let _keep = rx;
            std::future::pending().await
        }
    };

    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    tokio::select! {
        r = discord => r?,
        r = web => r?,
        _ = term.recv() => tracing::info!("SIGTERM: stopping"),
        _ = tokio::signal::ctrl_c() => tracing::info!("SIGINT: stopping"),
    }
    Ok(())
}
