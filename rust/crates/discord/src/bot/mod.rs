//! The Discord layer: poise commands, gateway events, background jobs. The rules it applies live in the modules
//! without Discord (crate root); this layer only reads, decides with them, and calls Discord.

pub mod assistant;
pub mod brand;
pub mod commands;
pub mod drafts;
pub mod jobs;
pub mod panels;
pub mod setup;
pub mod sync;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use platform::Platform;
use poise::serenity_prelude as serenity;
use serenity::{ActivityData, CreateAllowedMentions, CreateEmbed, CreateEmbedAuthor, CreateMessage, FullEvent, GatewayIntents, GuildId, Mentionable, OnlineStatus, Timestamp};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::RwLock;

use crate::config::Config;
use crate::guard::{is_new_account, snowflake_created_ms, JoinFlood};
use crate::lang::{both, french, ordinal, Lang};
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
    /// One /setup (or automatic layout) at a time.
    pub setup_lock: tokio::sync::Mutex<()>,
    /// One panel update at a time (the fingerprints are read, then written).
    pub panels_lock: tokio::sync::Mutex<()>,
    /// The assistant (`/question`, mentions, first answer in tickets).
    pub assistant: Arc<assistant::Service>,
}

/// More than 10 arrivals in a minute: a raid, or a link shared somewhere big.
const FLOOD_LIMIT: usize = 10;
const FLOOD_WINDOW_MS: i64 = 60_000;

/// Posts in one of the bot's channels without pinging anyone; failures are only logged (a missing channel must not
/// break a command).
pub async fn post(ctx: &serenity::Context, data: &Data, chan: Chan, msg: CreateMessage) {
    let Some(id) = data.setup.read().await.channel(chan) else { return };
    if let Err(e) = id.send_message(&ctx.http, msg.allowed_mentions(CreateAllowedMentions::new())).await {
        tracing::warn!("post in {chan:?}: {e}");
    }
}

/// Posts in one of the bot's channels and mentions one role (and only it), for those who asked for it in #roles.
pub async fn post_pinging(ctx: &serenity::Context, data: &Data, chan: Chan, msg: CreateMessage, role: setup::Extra) {
    let (id, role) = {
        let s = data.setup.read().await;
        (s.channel(chan), s.extra(role))
    };
    let Some(id) = id else { return };
    let msg = match role {
        Some(r) => msg.content(r.mention().to_string()).allowed_mentions(CreateAllowedMentions::new().roles(vec![r])),
        None => msg.allowed_mentions(CreateAllowedMentions::new()),
    };
    if let Err(e) = id.send_message(&ctx.http, msg).await {
        tracing::warn!("post in {chan:?}: {e}");
    }
}

/// A short line in one of the bot's channels, as an embed in the brand's colour.
pub async fn say(ctx: &serenity::Context, data: &Data, chan: Chan, text: String) {
    say_in(ctx, data, chan, brand::ACCENT, text).await
}

/// `say` with a colour (green for good news, red for an alert…).
pub async fn say_in(ctx: &serenity::Context, data: &Data, chan: Chan, colour: u32, text: String) {
    let e = CreateEmbed::new().colour(colour).description(text).timestamp(Timestamp::now());
    post(ctx, data, chan, CreateMessage::new().embed(e)).await
}

/// The gateway intents: members (privileged, for roles and arrivals), moderation (bans) and messages (not privileged:
/// for the mentions of the bot, the only messages whose text Discord gives without « Message Content »). No message
/// content: the bot never reads the conversations.
pub fn intents() -> GatewayIntents {
    GatewayIntents::GUILDS | GatewayIntents::GUILD_MEMBERS | GatewayIntents::GUILD_MODERATION | GatewayIntents::GUILD_MESSAGES
}

async fn on_error(error: poise::FrameworkError<'_, Shared, Error>) {
    match error {
        poise::FrameworkError::Command { error, ctx, .. } => {
            tracing::warn!("/{}: {error}", ctx.command().qualified_name);
            let text = Lang::from_locale(ctx.locale().unwrap_or("")).pick(
                "Oops, that didn't work. Try again, or tell the team if it keeps happening.",
                "Oups, ça n'a pas marché. Réessaie, ou préviens l'équipe si ça continue.",
            );
            let _ = ctx.send(poise::CreateReply::default().content(text).ephemeral(true)).await;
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
            // Layout, panels and profile: in the background, the gateway must not wait for dozens of API calls.
            let (ctx, shared) = (ctx.clone(), framework.user_data.clone());
            tokio::spawn(async move {
                if let Err(e) = setup::ensure(&ctx, &shared).await {
                    tracing::warn!("server layout: {e}");
                }
            });
        }
        // The owner switched the Community mode on: the forum, the stage, the announcement channel and the welcome screen
        // can come now. Our own changes of the server also land here: `ensure` does nothing once all is in place.
        FullEvent::GuildUpdate { new_data, .. } if new_data.id == guild && new_data.features.iter().any(|f| f == "COMMUNITY") => {
            let settings: Option<u32> = store::get_state(&data.platform, "guild-settings").await?;
            if settings != Some(setup::SETTINGS_VERSION) || !data.setup.read().await.complete() {
                let (ctx, shared) = (ctx.clone(), framework.user_data.clone());
                tokio::spawn(async move {
                    if let Err(e) = setup::ensure(&ctx, &shared).await {
                        tracing::warn!("server layout: {e}");
                    }
                });
            }
        }
        // The bot's own role changed (new invite link, permissions given by hand): settings that waited for a permission
        // (« Manage Server », Administrator for the Community mode) can be applied now, without a restart.
        FullEvent::GuildRoleUpdate { new, .. } if new.guild_id == guild && new.tags.bot_id == Some(ctx.cache.current_user().id) => {
            let settings: Option<u32> = store::get_state(&data.platform, "guild-settings").await?;
            if settings != Some(setup::SETTINGS_VERSION) || !data.setup.read().await.complete() {
                tracing::info!("own role changed: applying the waiting settings");
                let (ctx, shared) = (ctx.clone(), framework.user_data.clone());
                tokio::spawn(async move {
                    if let Err(e) = setup::ensure(&ctx, &shared).await {
                        tracing::warn!("server layout: {e}");
                    }
                });
            }
        }
        // A bot just invited: into the « 🤖 Bots » section of the member list.
        FullEvent::GuildMemberAddition { new_member } if new_member.guild_id == guild && new_member.user.bot => {
            let role = data.setup.read().await.extra(setup::Extra::Bots);
            if let Some(role) = role {
                if let Err(e) = new_member.add_role(&ctx.http, role).await {
                    tracing::warn!("bots role for {}: {e}", new_member.user.name);
                }
            }
        }
        FullEvent::GuildMemberAddition { new_member } if new_member.guild_id == guild && !new_member.user.bot => {
            let id = new_member.user.id;
            let (rules, support, fr_chan) = {
                let s = data.setup.read().await;
                (s.mention(Chan::Rules), s.mention(Chan::Support), s.mention(Chan::French))
            };
            let count = ctx.cache.guild(guild).map(|g| g.member_count).filter(|n| *n > 0);
            // Everyone reads the welcome channel: English, then French.
            let rank = count
                .map(|n| both(&format!("You're the server's **{}** member 🎉", ordinal(n, Lang::En)), &format!("Tu es le **{}** membre du serveur 🎉", ordinal(n, Lang::Fr))) + "\n\n")
                .unwrap_or_default();
            let card = brand::card(data, brand::ACCENT)
                .author(CreateEmbedAuthor::new("New member · Nouveau membre").icon_url(format!("{}/icon", data.config.app_url)))
                .title(format!("Welcome, {}!", new_member.display_name()))
                .description(format!(
                    "{rank}{} 👋\n\n📜 Start by reading {rules}\n🔗 Link your OnlyCase account with **/link** (or the button at the very top)\n🛟 A question? It all happens in {support}\n\n{}",
                    id.mention(),
                    french(&format!("Bienvenue ! Lis {rules}, relie ton compte avec **/lier**, et viens parler français dans {fr_chan}."))
                ))
                .thumbnail(new_member.face())
                .timestamp(Timestamp::now());
            post(ctx, data, Chan::Welcome, CreateMessage::new().embed(card)).await;
            let now_ms = data.platform.clock.now().and_utc().timestamp_millis();
            if is_new_account(id.get(), now_ms) {
                let created = snowflake_created_ms(id.get()) / 1000;
                say(
                    ctx,
                    data,
                    Chan::ModLog,
                    both(
                        &format!("🆕 {} just arrived with a Discord account created <t:{created}:R>.", id.mention()),
                        &format!("{} vient d'arriver avec un compte Discord créé <t:{created}:R>.", id.mention()),
                    ),
                )
                .await;
            }
            let flood = data.flood.lock().unwrap().join(now_ms);
            if flood {
                say(
                    ctx,
                    data,
                    Chan::Staff,
                    both(
                        &format!("⚠️ Flood: more than {FLOOD_LIMIT} arrivals in one minute. If it's a raid: Server Settings → Safety Setup → « Pause Invites »."),
                        &format!("Afflux : plus de {FLOOD_LIMIT} arrivées en une minute. Si c'est un raid : Paramètres du serveur → Sécurité → « Suspendre les invitations »."),
                    ),
                )
                .await;
            }
            // A member who linked before leaving gets their roles back at once (and a banned account its ban).
            sync::sync_one(ctx, data, &id.to_string()).await?;
        }
        FullEvent::GuildBanAddition { guild_id, banned_user } if *guild_id == guild => {
            if let Some(l) = store::linked_by_discord(&data.platform, &banned_user.id.to_string()).await? {
                if !l.state.banned {
                    let (who, name) = (banned_user.mention(), &l.username);
                    say(
                        ctx,
                        data,
                        Chan::Staff,
                        both(
                            &format!("🔨 {who} was banned from Discord; their OnlyCase account **{name}** isn't touched. Look at it on the site if needed."),
                            &format!("{who} a été banni de Discord ; son compte OnlyCase **{name}** n'est pas touché. À examiner sur le site si besoin."),
                        ),
                    )
                    .await;
                }
            }
        }
        FullEvent::Message { new_message } if new_message.guild_id == Some(guild) => {
            assistant::on_mention(ctx, data, new_message).await?;
        }
        FullEvent::InteractionCreate { interaction } => {
            if let Some(i) = interaction.as_message_component() {
                if !panels::on_component(ctx, data, i).await? {
                    drafts::on_button(ctx, data, i).await?;
                }
            } else if let Some(m) = interaction.as_modal_submit() {
                if !panels::on_modal(ctx, data, m).await? {
                    drafts::on_modal(ctx, data, m).await?;
                }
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
        assistant: Arc::new(assistant::Service::new(platform.clone(), config.clone())),
        platform,
        config,
        setup: RwLock::new(setup),
        flood: Mutex::new(JoinFlood::new(FLOOD_LIMIT, FLOOD_WINDOW_MS)),
        events: Mutex::new(Some(events)),
        started: AtomicBool::new(false),
        setup_lock: tokio::sync::Mutex::new(()),
        panels_lock: tokio::sync::Mutex::new(()),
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
                ctx.set_presence(Some(ActivityData::custom(brand::PRESENCE)), OnlineStatus::Online);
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
