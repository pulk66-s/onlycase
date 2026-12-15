//! The Discord layer: poise commands, gateway events, background jobs. The rules it applies live in the modules
//! without Discord (crate root); this layer only reads, decides with them, and calls Discord.

pub mod commands;
pub mod drafts;
pub mod jobs;
pub mod setup;
pub mod sync;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use platform::Platform;
use poise::serenity_prelude as serenity;
use serenity::{CreateAllowedMentions, CreateMessage, FullEvent, GatewayIntents, GuildId, Mentionable};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::RwLock;

use crate::config::Config;
use crate::guard::{is_new_account, snowflake_created_ms, JoinFlood};
use crate::store;
use crate::BotEvent;
use setup::{Chan, Setup};

pub type Error = Box<dyn std::error::Error + Send + Sync>;
/// The bot's state, shared by the commands, the event handler and the jobs.
pub type Shared = Arc<Data>;
pub type Context<'a> = poise::Context<'a, Shared, Error>;

pub struct Data {
    pub platform: Arc<Platform>,
    pub config: Arc<Config>,
    pub setup: RwLock<Setup>,
    flood: Mutex<JoinFlood>,
    events: Mutex<Option<UnboundedReceiver<BotEvent>>>,
    started: AtomicBool,
}

/// More than 10 arrivals in a minute: a raid, or a link shared somewhere big.
const FLOOD_LIMIT: usize = 10;
const FLOOD_WINDOW_MS: i64 = 60_000;

/// Posts in one of the bot's channels without pinging anyone; failures are only logged (a missing channel must not
/// break a command).
pub async fn say(ctx: &serenity::Context, data: &Data, chan: Chan, text: String) {
    let Some(id) = data.setup.read().await.channel(chan) else { return };
    let msg = CreateMessage::new().content(text).allowed_mentions(CreateAllowedMentions::new());
    if let Err(e) = id.send_message(&ctx.http, msg).await {
        tracing::warn!("post in {chan:?}: {e}");
    }
}

/// The gateway intents: members (privileged, for roles and arrivals) and moderation (bans). No message content.
pub fn intents() -> GatewayIntents {
    GatewayIntents::GUILDS | GatewayIntents::GUILD_MEMBERS | GatewayIntents::GUILD_MODERATION
}

async fn on_error(error: poise::FrameworkError<'_, Shared, Error>) {
    match error {
        poise::FrameworkError::Command { error, ctx, .. } => {
            tracing::warn!("/{}: {error}", ctx.command().qualified_name);
            let _ = ctx.send(poise::CreateReply::default().content("Oups, ça n'a pas marché. Réessaie, ou préviens l'équipe si ça continue.").ephemeral(true)).await;
        }
        other => {
            if let Err(e) = poise::builtins::on_error(other).await {
                tracing::warn!("error handler: {e}");
            }
        }
    }
}

async fn on_event(framework: poise::FrameworkContext<'_, Shared, Error>, event: &FullEvent) -> Result<(), Error> {
    let ctx = framework.serenity_context;
    let data: &Data = framework.user_data;
    let guild = GuildId::new(data.config.guild_id);
    match event {
        // The bot serves only the OnlyCase server: it leaves any other one it is added to.
        FullEvent::GuildCreate { guild: g, .. } if g.id != guild => {
            tracing::warn!("leaving guild {} ({})", g.id, g.name);
            g.id.leave(&ctx.http).await?;
        }
        // The OnlyCase server became reachable (the bot was just invited, or Discord sent it again after a reconnection):
        // register the commands there. Idempotent.
        FullEvent::GuildCreate { guild: g, .. } => {
            poise::builtins::register_in_guild(ctx, &framework.options.commands, g.id).await?;
            tracing::info!("commands registered in {}", g.id);
        }
        FullEvent::GuildMemberAddition { new_member } if new_member.guild_id == guild && !new_member.user.bot => {
            let id = new_member.user.id;
            let rules = data.setup.read().await.channel(Chan::Rules);
            let rules = rules.map(|c| c.mention().to_string()).unwrap_or_else(|| "#règles".into());
            say(ctx, data, Chan::Welcome, format!("Bienvenue {} ! Lis {rules}, puis tape **/lier** pour relier ton compte OnlyCase et ouvrir les salons des membres. Une question : **/ticket**.", id.mention()))
                .await;
            let now_ms = data.platform.clock.now().and_utc().timestamp_millis();
            if is_new_account(id.get(), now_ms) {
                say(ctx, data, Chan::ModLog, format!("🆕 {} vient d'arriver avec un compte Discord créé <t:{}:R>.", id.mention(), snowflake_created_ms(id.get()) / 1000)).await;
            }
            let flood = data.flood.lock().unwrap().join(now_ms);
            if flood {
                say(ctx, data, Chan::Staff, format!("⚠️ Afflux : plus de {FLOOD_LIMIT} arrivées en une minute. Si c'est un raid : Paramètres du serveur → Sécurité → « Suspendre les invitations »."))
                    .await;
            }
            // A member who linked before leaving gets their roles back at once (and a banned account its ban).
            sync::sync_one(ctx, data, &id.to_string()).await?;
        }
        FullEvent::GuildBanAddition { guild_id, banned_user } if *guild_id == guild => {
            if let Some(l) = store::linked_by_discord(&data.platform, &banned_user.id.to_string()).await? {
                if !l.state.banned {
                    say(ctx, data, Chan::Staff, format!("🔨 {} a été banni de Discord ; son compte OnlyCase **{}** n'est pas touché. À examiner sur le site si besoin.", banned_user.mention(), l.username))
                        .await;
                }
            }
        }
        FullEvent::InteractionCreate { interaction } => {
            if let Some(i) = interaction.as_message_component() {
                drafts::on_button(ctx, data, i).await?;
            } else if let Some(m) = interaction.as_modal_submit() {
                drafts::on_modal(ctx, data, m).await?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Connects to Discord and runs until the process stops.
pub async fn run(platform: Arc<Platform>, config: Arc<Config>, events: UnboundedReceiver<BotEvent>) -> Result<(), Error> {
    let token = config.token.clone().ok_or("DISCORD_TOKEN is missing")?;
    let setup: Setup = store::get_state(&platform, setup::STATE_KEY).await?.unwrap_or_default();
    let data: Shared = Arc::new(Data {
        platform,
        config,
        setup: RwLock::new(setup),
        flood: Mutex::new(JoinFlood::new(FLOOD_LIMIT, FLOOD_WINDOW_MS)),
        events: Mutex::new(Some(events)),
        started: AtomicBool::new(false),
    });
    let framework = poise::Framework::builder()
        .options(poise::FrameworkOptions {
            commands: commands::all(),
            on_error: |e| Box::pin(on_error(e)),
            event_handler: |framework, event| Box::pin(on_event(framework, event)),
            ..Default::default()
        })
        .setup(move |ctx, ready, framework| {
            Box::pin(async move {
                let guild = GuildId::new(data.config.guild_id);
                // Not on the server yet (bot not invited): keep going, the commands are registered when it joins.
                match poise::builtins::register_in_guild(ctx, &framework.options().commands, guild).await {
                    Ok(()) => tracing::info!("connected as {}, commands registered in {guild}", ready.user.name),
                    Err(e) => tracing::warn!("connected as {}, but the commands could not be registered in {guild} ({e}): invite the bot", ready.user.name),
                }
                // The setup runs once per process, but stay safe: start the jobs only once.
                if !data.started.swap(true, Ordering::SeqCst) {
                    let rx = data.events.lock().unwrap().take();
                    if let Some(rx) = rx {
                        jobs::start(ctx.clone(), data.clone(), rx);
                    }
                }
                Ok(data)
            })
        })
        .build();
    let mut client = serenity::ClientBuilder::new(token, intents()).framework(framework).await?;
    client.start().await?;
    Ok(())
}
