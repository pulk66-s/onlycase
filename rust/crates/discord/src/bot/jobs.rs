//! Background work, started once the bot is connected: events from the web side, #status, flags switched on, and the
//! periodic role sync.

use std::sync::Arc;
use std::time::Duration;

use poise::serenity_prelude as serenity;
use tokio::sync::mpsc::UnboundedReceiver;

use super::setup::Chan;
use super::{brand, drafts, panels, say_in, sync, Data};
use crate::health::{Health, Transition};
use crate::lang::{both, duration, Lang};
use crate::store::{self, DraftKind};
use crate::{flags_watch, BotEvent};

const HEALTH_EVERY: Duration = Duration::from_secs(60);
const FLAGS_EVERY: Duration = Duration::from_secs(60);
const SYNC_EVERY: Duration = Duration::from_secs(10 * 60);

pub fn start(ctx: serenity::Context, data: Arc<Data>, events: UnboundedReceiver<BotEvent>) {
    tokio::spawn(event_loop(ctx.clone(), data.clone(), events));
    tokio::spawn(health_loop(ctx.clone(), data.clone()));
    tokio::spawn(flags_loop(ctx.clone(), data.clone()));
    tokio::spawn(sync_loop(ctx, data));
}

async fn event_loop(ctx: serenity::Context, data: Arc<Data>, mut events: UnboundedReceiver<BotEvent>) {
    while let Some(e) = events.recv().await {
        let res = match &e {
            BotEvent::Linked { discord_id, replaced } => async {
                if let Some(old) = replaced {
                    sync::sync_one(&ctx, &data, old).await?;
                }
                sync::sync_one(&ctx, &data, discord_id).await
            }
            .await,
            BotEvent::Draft(id) => async {
                if let Some(d) = store::get_draft(&data.platform, id).await? {
                    drafts::post(&ctx, &data, &d).await?;
                }
                Ok(())
            }
            .await,
        };
        if let Err(err) = res {
            tracing::warn!("event {e:?}: {err}");
        }
    }
}

use panels::HEALTH_KEY;

async fn check(client: &reqwest::Client, url: &str) -> bool {
    match client.get(url).send().await {
        Ok(r) => r.status().is_success() || r.status().is_redirection(),
        Err(_) => false,
    }
}

async fn health_loop(ctx: serenity::Context, data: Arc<Data>) {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).redirect(reqwest::redirect::Policy::none()).build().expect("http client");
    let mut health: Health = store::get_state(&data.platform, HEALTH_KEY).await.ok().flatten().unwrap_or_default();
    let mut tick = tokio::time::interval(HEALTH_EVERY);
    loop {
        tick.tick().await;
        let ok = check(&client, &data.config.health_url).await;
        let now = data.platform.clock.now().and_utc().timestamp();
        let before = health.clone();
        let message = match health.record(ok, now) {
            Transition::None => None,
            // <t:…:t> shows the time in each reader's own time zone.
            Transition::Opened { since } => Some((
                brand::ERR,
                both(
                    &format!("🔴 **OnlyCase is down** since <t:{since}:t>. The team knows and is on it."),
                    &format!("**OnlyCase est inaccessible** depuis <t:{since}:t>. L'équipe est prévenue, on s'en occupe."),
                ),
            )),
            Transition::Closed { lasted, .. } => Some((
                brand::OK,
                both(
                    &format!("🟢 **OnlyCase is back up.** Outage: {}.", duration(lasted, Lang::En)),
                    &format!("**OnlyCase est de nouveau accessible.** Interruption : {}.", duration(lasted, Lang::Fr)),
                ),
            )),
        };
        if health != before {
            if let Err(e) = store::put_state(&data.platform, HEALTH_KEY, &health).await {
                tracing::warn!("health state: {e}");
            }
        }
        if let Some((colour, m)) = message {
            panels::refresh_status(&ctx, &data, &health).await;
            let e = serenity::CreateEmbed::new().colour(colour).description(m.clone()).timestamp(serenity::Timestamp::now());
            super::post_pinging(&ctx, &data, Chan::Status, serenity::CreateMessage::new().embed(e), super::setup::Extra::Status).await;
            say_in(&ctx, &data, Chan::Staff, colour, format!("{m}\nCheck: {}", data.config.health_url)).await;
        }
    }
}

const FLAGS_KEY: &str = "flags";

async fn flags_tick(ctx: &serenity::Context, data: &Data) -> Result<(), super::Error> {
    let rows = store::flag_rows(&data.platform).await?;
    let previous: Option<std::collections::BTreeMap<String, bool>> = store::get_state(&data.platform, FLAGS_KEY).await?;
    for r in flags_watch::switched_on(previous.as_ref(), &rows) {
        let (title, body) = flags_watch::announcement(&r.key);
        if let Some(d) = store::create_draft(&data.platform, DraftKind::Announcement, &format!("flag:{}:{}", r.key, r.updated_ms), &title, &body).await? {
            drafts::post(ctx, data, &d).await?;
        }
    }
    store::put_state(&data.platform, FLAGS_KEY, &flags_watch::snapshot(&rows)).await?;
    // Drafts made while the staff channel didn't exist yet, or while Discord was unreachable.
    drafts::post_unposted(ctx, data).await?;
    Ok(())
}

async fn flags_loop(ctx: serenity::Context, data: Arc<Data>) {
    let mut tick = tokio::time::interval(FLAGS_EVERY);
    loop {
        tick.tick().await;
        if let Err(e) = flags_tick(&ctx, &data).await {
            tracing::warn!("flags: {e}");
        }
    }
}

async fn sync_loop(ctx: serenity::Context, data: Arc<Data>) {
    let mut tick = tokio::time::interval(SYNC_EVERY);
    loop {
        tick.tick().await;
        if let Err(e) = sync::sync_all(&ctx, &data).await {
            tracing::warn!("role sync: {e}");
        }
    }
}
