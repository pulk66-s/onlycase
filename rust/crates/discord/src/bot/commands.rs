//! Slash commands and the « Signaler au staff » message menu. Every answer about a member is ephemeral (only they see
//! it) and shown as an embed in the site's colours (`brand`).

use poise::serenity_prelude as serenity;
use poise::CreateReply;
use serenity::{
    ChannelId, ChannelType, CreateActionRow, CreateAllowedMentions, CreateButton, CreateEmbed,
    CreateEmbedAuthor, CreateMessage, CreateThread, EditMember, EditThread, Mentionable, Timestamp,
    User,
};

use super::brand::{self, Tone};
use super::setup::Chan;
use super::{post, sync, Context, Data, Error};
use crate::guard::{minutes_fr, parse_duration};
use crate::link_token;
use crate::roles::{self, ManagedRole};
use crate::store::{self, SanctionKind};

fn now_s(data: &Data) -> i64 {
    data.platform.clock.now().and_utc().timestamp()
}

async fn tell(ctx: &Context<'_>, tone: Tone, text: impl AsRef<str>) -> Result<(), Error> {
    ctx.send(brand::reply(tone, text)).await?;
    Ok(())
}

/* ---------- Linking ---------- */

/// The answer to /lier and to the « Relier mon compte » button.
pub async fn link_answer(
    data: &Data,
    me: &User,
) -> Result<(CreateEmbed, Vec<CreateActionRow>), Error> {
    if !data
        .platform
        .flags
        .is_enabled(platform::Flag::Discord)
        .await?
    {
        return Ok((
            brand::note(
                Tone::Info,
                "La liaison des comptes n'est pas encore ouverte : elle arrive très bientôt !",
            ),
            vec![],
        ));
    }
    if let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? {
        return Ok((brand::note(Tone::Info, format!("Ton compte Discord est déjà lié au compte OnlyCase **{}**. Pour changer, tape d'abord **/delier**.", l.username)), vec![]));
    }
    let token = link_token::sign(
        &data.config.link_secret,
        &me.id.to_string(),
        &me.name,
        now_s(data),
    );
    let e = CreateEmbed::new()
        .colour(brand::ACCENT)
        .title("🔗 Relier ton compte OnlyCase")
        .description("**1.** Clique sur le bouton\n**2.** Connecte-toi à OnlyCase si besoin\n**3.** Confirme : tes rôles arrivent aussitôt")
        .field("⏳ Valable 15 minutes", "Ce lien ne marche que pour toi : ne le partage pas.", false);
    Ok((
        e,
        vec![CreateActionRow::Buttons(vec![CreateButton::new_link(
            data.config.link_url(&token),
        )
        .label("Lier mon compte OnlyCase")
        .emoji('🔗')])],
    ))
}

/// Relie ton compte OnlyCase à ton compte Discord.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn lier(ctx: Context<'_>) -> Result<(), Error> {
    let (e, rows) = link_answer(ctx.data(), ctx.author()).await?;
    ctx.send(
        CreateReply::default()
            .embed(e)
            .components(rows)
            .ephemeral(true),
    )
    .await?;
    Ok(())
}

/// Défait la liaison entre ton compte Discord et ton compte OnlyCase.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn delier(ctx: Context<'_>) -> Result<(), Error> {
    let id = ctx.author().id.to_string();
    let removed = store::unlink(&ctx.data().platform, &id).await?;
    sync::sync_one(ctx.serenity_context(), ctx.data(), &id).await?;
    if removed {
        tell(
            &ctx,
            Tone::Ok,
            "C'est fait : tes comptes ne sont plus liés et les rôles OnlyCase ont été retirés.",
        )
        .await
    } else {
        tell(
            &ctx,
            Tone::Info,
            "Ton compte Discord n'était lié à aucun compte OnlyCase.",
        )
        .await
    }
}

/// The answer to /moncompte and to the « Mon compte » button.
pub async fn account_answer(data: &Data, me: &User) -> Result<CreateEmbed, Error> {
    let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? else {
        return Ok(brand::note(
            Tone::Info,
            "Aucun compte OnlyCase n'est lié. Clique sur « Relier mon compte » ou tape **/lier**.",
        ));
    };
    let rules = store::role_rules(&data.platform).await?;
    let wanted = roles::desired(&l.state, rules);
    let list = if wanted.is_empty() {
        "aucun pour l'instant".to_string()
    } else {
        wanted
            .iter()
            .map(|r| format!("• {}", r.name()))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut e = CreateEmbed::new()
        .colour(brand::ACCENT)
        .author(CreateEmbedAuthor::new(me.display_name()).icon_url(me.face()))
        .title("👤 Ton compte")
        .field("Compte OnlyCase", format!("**{}**", l.username), true)
        .field("Rôles", list, true);
    if !roles::in_good_standing(&l.state, rules) && !l.state.banned && !l.state.deleted {
        e = e.field("🔓 Encore une étape", "Les salons des membres s'ouvriront quand ton âge sera vérifié sur OnlyCase (Profil → Vérifier mon âge).", false);
    }
    Ok(e)
}

/// Ton compte OnlyCase lié et les rôles qu'il te donne.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn moncompte(ctx: Context<'_>) -> Result<(), Error> {
    let e = account_answer(ctx.data(), ctx.author()).await?;
    ctx.send(CreateReply::default().embed(e).ephemeral(true))
        .await?;
    Ok(())
}

/* ---------- Tickets ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, poise::ChoiceParameter)]
pub enum Category {
    #[name = "Mon compte"]
    Account,
    #[name = "Un bug"]
    Bug,
    #[name = "Créateur"]
    Creator,
    #[name = "Signaler quelqu'un"]
    Report,
    #[name = "Autre chose"]
    Other,
}

impl Category {
    pub const ALL: [Category; 5] = [
        Category::Account,
        Category::Bug,
        Category::Creator,
        Category::Report,
        Category::Other,
    ];

    pub fn code(self) -> &'static str {
        match self {
            Category::Account => "account",
            Category::Bug => "bug",
            Category::Creator => "creator",
            Category::Report => "report",
            Category::Other => "other",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.code() == code)
    }

    pub fn label(self) -> &'static str {
        match self {
            Category::Account => "Mon compte",
            Category::Bug => "Un bug",
            Category::Creator => "Créateur",
            Category::Report => "Signaler quelqu'un",
            Category::Other => "Autre chose",
        }
    }

    pub fn emoji(self) -> char {
        match self {
            Category::Account => '👤',
            Category::Bug => '🐞',
            Category::Creator => '🎨',
            Category::Report => '🚩',
            Category::Other => '💬',
        }
    }

    pub fn hint(self) -> &'static str {
        match self {
            Category::Account => "Connexion, liaison, rôles, âge…",
            Category::Bug => "Quelque chose ne marche pas comme prévu",
            Category::Creator => "Devenir créateur, publier une collection…",
            Category::Report => "Un membre enfreint les règles",
            Category::Other => "Une question, une idée, une remarque",
        }
    }
}

const MAX_OPEN_TICKETS: i64 = 2;

/// Opens a private thread with the team in #support. `Err` holds the French reason it can't be opened.
pub async fn open_ticket(
    ctx: &serenity::Context,
    data: &Data,
    me: &User,
    cat: Category,
    subject: &str,
) -> Result<Result<ChannelId, String>, Error> {
    if subject.chars().count() < 3 {
        return Ok(Err("Décris ton souci en quelques mots.".into()));
    }
    if store::open_tickets_of(&data.platform, &me.id.to_string()).await? >= MAX_OPEN_TICKETS {
        return Ok(Err(
            "Tu as déjà des tickets ouverts : réponds dans ceux-là, ou ferme-les avec **/fermer**."
                .into(),
        ));
    }
    let (support, staff_role) = {
        let s = data.setup.read().await;
        (s.channel(Chan::Support), s.role(ManagedRole::Staff))
    };
    let Some(support) = support else {
        return Ok(Err("Le support n'est pas encore installé.".into()));
    };
    let name: String = format!("{} {} · {}", cat.emoji(), cat.label(), subject)
        .chars()
        .take(95)
        .collect();
    let thread = support
        .create_thread(
            &ctx.http,
            CreateThread::new(name)
                .kind(ChannelType::PrivateThread)
                .invitable(false),
        )
        .await?;
    thread.id.add_thread_member(&ctx.http, me.id).await?;
    store::open_ticket(
        &data.platform,
        &thread.id.to_string(),
        &me.id.to_string(),
        cat.code(),
        subject,
    )
    .await?;
    let staff = staff_role
        .map(|r| r.mention().to_string())
        .unwrap_or_else(|| "L'équipe".into());
    let e = brand::card(data, brand::OK)
        .author(CreateEmbedAuthor::new(me.display_name()).icon_url(me.face()))
        .title(format!("{} {}", cat.emoji(), cat.label()))
        .description(format!("> {subject}\n\n{staff} te répond ici dès que possible. Ajoute tous les détails utiles : ce que tu faisais, ce qui s'est passé, depuis quand."))
        .field("🔐 Sécurité", "N'envoie jamais ton mot de passe, un code de connexion ou des données de paiement, même à l'équipe. Pour un paiement, passe par l'aide du site.", false)
        .field("✅ Résolu ?", "Ferme le ticket avec **/fermer**.", false)
        .timestamp(Timestamp::now());
    thread
        .id
        .send_message(
            &ctx.http,
            CreateMessage::new()
                .content(format!(
                    "{} {}",
                    me.id.mention(),
                    staff_role
                        .map(|r| r.mention().to_string())
                        .unwrap_or_default()
                ))
                .embed(e)
                .allowed_mentions(
                    CreateAllowedMentions::new()
                        .users(vec![me.id])
                        .roles(staff_role.into_iter().collect::<Vec<_>>()),
                ),
        )
        .await?;
    Ok(Ok(thread.id))
}

/// Ouvre un fil privé avec l'équipe OnlyCase.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn ticket(
    ctx: Context<'_>,
    #[description = "De quoi s'agit-il ?"] categorie: Category,
    #[description = "En quelques mots"]
    #[max_length = 90]
    sujet: String,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    match open_ticket(
        ctx.serenity_context(),
        ctx.data(),
        ctx.author(),
        categorie,
        sujet.trim(),
    )
    .await?
    {
        Ok(thread) => {
            tell(
                &ctx,
                Tone::Ok,
                format!(
                    "Ton ticket est ouvert : {}. L'équipe te répond là-bas.",
                    thread.mention()
                ),
            )
            .await
        }
        Err(why) => tell(&ctx, Tone::No, why).await,
    }
}

/// Ferme le ticket dans lequel tu écris.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn fermer(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let channel = ctx.channel_id();
    let Some(t) = store::ticket_by_thread(&data.platform, &channel.to_string()).await? else {
        return tell(&ctx, Tone::No, "Cette commande se tape dans un ticket.").await;
    };
    let me = ctx.author().id;
    let is_staff = ctx
        .author_member()
        .await
        .and_then(|m| m.permissions)
        .is_some_and(|p| p.moderate_members() || p.administrator());
    if t.discord_id != me.to_string() && !is_staff {
        return tell(
            &ctx,
            Tone::No,
            "Seuls l'auteur du ticket et l'équipe peuvent le fermer.",
        )
        .await;
    }
    if !store::close_ticket(&data.platform, &t.thread_id, &me.to_string()).await? {
        return tell(&ctx, Tone::Info, "Ce ticket est déjà fermé.").await;
    }
    tell(&ctx, Tone::Ok, "Ticket fermé.").await?;
    let e = brand::card(data, brand::DEEP)
        .description(format!(
            "🔒 Ticket fermé par {}. Merci, et à bientôt !",
            me.mention()
        ))
        .timestamp(Timestamp::now());
    channel
        .send_message(ctx.http(), CreateMessage::new().embed(e))
        .await?;
    channel
        .edit_thread(ctx.http(), EditThread::new().archived(true).locked(true))
        .await?;
    Ok(())
}

/* ---------- Moderation ---------- */

/// A private message from the server's moderation, as an embed. `false` if the member's DMs are closed.
async fn notify(ctx: &Context<'_>, user: &User, colour: u32, title: &str, reason: &str) -> bool {
    let e = brand::card(ctx.data(), colour)
        .title(title)
        .field("Raison", reason, false)
        .field(
            "Une question ?",
            "Réponds calmement en ouvrant un ticket dans le salon support du serveur.",
            false,
        )
        .timestamp(Timestamp::now());
    match user.create_dm_channel(ctx.http()).await {
        Ok(dm) => dm
            .id
            .send_message(ctx.http(), CreateMessage::new().embed(e))
            .await
            .is_ok(),
        Err(_) => false,
    }
}

/// One line of the moderation log, as a card.
async fn log(
    ctx: &Context<'_>,
    colour: u32,
    title: &str,
    target: &User,
    reason: &str,
    extra: Option<String>,
) {
    let mut e = brand::card(ctx.data(), colour)
        .author(CreateEmbedAuthor::new(target.name.clone()).icon_url(target.face()))
        .title(title)
        .field("Membre", target.id.mention().to_string(), true)
        .field("Par", ctx.author().id.mention().to_string(), true);
    if let Some(x) = extra {
        e = e.field("Durée", x, true);
    }
    e = e.field("Raison", reason, false).timestamp(Timestamp::now());
    post(
        ctx.serenity_context(),
        ctx.data(),
        Chan::ModLog,
        CreateMessage::new().embed(e),
    )
    .await;
}

fn guild(ctx: &Context<'_>) -> serenity::GuildId {
    serenity::GuildId::new(ctx.data().config.guild_id)
}

fn refuse_target(ctx: &Context<'_>, user: &User) -> Option<&'static str> {
    if user.bot {
        Some("Impossible de sanctionner un bot.")
    } else if user.id == ctx.author().id {
        Some("Tu ne peux pas te sanctionner toi-même.")
    } else {
        None
    }
}

fn dm_note(sent: bool) -> &'static str {
    if sent {
        " Le membre a été prévenu en message privé."
    } else {
        " Ses messages privés sont fermés : il n'a pas été prévenu."
    }
}

/// Avertit un membre (message privé et journal).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn avertir(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        return tell(&ctx, Tone::No, r).await;
    }
    store::add_sanction(
        &ctx.data().platform,
        &membre.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Warn,
        &raison,
        None,
    )
    .await?;
    let dm = notify(
        &ctx,
        &membre,
        brand::WARN,
        "⚠️ Avertissement sur le serveur OnlyCase",
        &raison,
    )
    .await;
    log(
        &ctx,
        brand::WARN,
        "⚠️ Avertissement",
        &membre,
        &raison,
        None,
    )
    .await;
    tell(
        &ctx,
        Tone::Ok,
        format!("Avertissement enregistré.{}", dm_note(dm)),
    )
    .await
}

/// Exclut un membre temporairement (il ne peut plus écrire ni parler).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn exclure(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
    #[description = "Durée : 10m, 2h, 1j, 1sem (28 jours au plus)"] duree: String,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        return tell(&ctx, Tone::No, r).await;
    }
    let Some(minutes) = parse_duration(&duree) else {
        return tell(
            &ctx,
            Tone::No,
            "Durée invalide : par exemple 10m, 2h, 1j ou 1sem (28 jours au plus).",
        )
        .await;
    };
    let until = Timestamp::from_unix_timestamp(now_s(ctx.data()) + minutes * 60)?;
    guild(&ctx)
        .edit_member(
            ctx.http(),
            membre.id,
            EditMember::new()
                .disable_communication_until_datetime(until)
                .audit_log_reason(&raison),
        )
        .await?;
    store::add_sanction(
        &ctx.data().platform,
        &membre.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Timeout,
        &raison,
        Some(minutes),
    )
    .await?;
    let dm = notify(
        &ctx,
        &membre,
        brand::WARN,
        &format!("⏸️ Exclu du serveur OnlyCase pour {}", minutes_fr(minutes)),
        &raison,
    )
    .await;
    log(
        &ctx,
        brand::WARN,
        "⏸️ Exclusion temporaire",
        &membre,
        &raison,
        Some(minutes_fr(minutes)),
    )
    .await;
    tell(
        &ctx,
        Tone::Ok,
        format!(
            "{} est exclu pour {}.{}",
            membre.name,
            minutes_fr(minutes),
            dm_note(dm)
        ),
    )
    .await
}

/// Expulse un membre du serveur (il peut revenir).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "KICK_MEMBERS"
)]
pub async fn expulser(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        return tell(&ctx, Tone::No, r).await;
    }
    let dm = notify(
        &ctx,
        &membre,
        brand::ERR,
        "👢 Expulsé du serveur OnlyCase",
        &raison,
    )
    .await;
    guild(&ctx)
        .kick_with_reason(ctx.http(), membre.id, &raison)
        .await?;
    store::add_sanction(
        &ctx.data().platform,
        &membre.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Kick,
        &raison,
        None,
    )
    .await?;
    log(&ctx, brand::ERR, "👢 Expulsion", &membre, &raison, None).await;
    tell(
        &ctx,
        Tone::Ok,
        format!("{} est expulsé.{}", membre.name, dm_note(dm)),
    )
    .await
}

/// Bannit un membre du serveur Discord (pas du site).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "BAN_MEMBERS"
)]
pub async fn bannir(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
    #[description = "Supprimer aussi ses messages des dernières 24 h"] supprimer_messages: Option<
        bool,
    >,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        return tell(&ctx, Tone::No, r).await;
    }
    let dm = notify(
        &ctx,
        &membre,
        brand::ERR,
        "🔨 Banni du serveur Discord d'OnlyCase",
        &raison,
    )
    .await;
    guild(&ctx)
        .ban_with_reason(
            ctx.http(),
            membre.id,
            if supprimer_messages.unwrap_or(false) {
                1
            } else {
                0
            },
            &raison,
        )
        .await?;
    store::add_sanction(
        &ctx.data().platform,
        &membre.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Ban,
        &raison,
        None,
    )
    .await?;
    log(&ctx, brand::ERR, "🔨 Bannissement", &membre, &raison, None).await;
    tell(
        &ctx,
        Tone::Ok,
        format!(
            "{} est banni du serveur Discord. Son compte OnlyCase n'est pas touché.{}",
            membre.name,
            dm_note(dm)
        ),
    )
    .await
}

/// Lève le bannissement Discord d'un membre.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "BAN_MEMBERS"
)]
pub async fn debannir(
    ctx: Context<'_>,
    #[description = "Le compte (son identifiant ou @mention)"] membre: User,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
) -> Result<(), Error> {
    guild(&ctx).unban(ctx.http(), membre.id).await?;
    store::add_sanction(
        &ctx.data().platform,
        &membre.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Unban,
        &raison,
        None,
    )
    .await?;
    log(&ctx, brand::OK, "🕊️ Débannissement", &membre, &raison, None).await;
    tell(&ctx, Tone::Ok, format!("{} n'est plus banni.", membre.name)).await
}

/// L'historique des sanctions d'un membre, et son compte OnlyCase s'il en a lié un.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn sanctions(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
) -> Result<(), Error> {
    let p = &ctx.data().platform;
    let list = store::sanctions(p, &membre.id.to_string(), 15).await?;
    let account = match store::linked_by_discord(p, &membre.id.to_string()).await? {
        Some(l) => format!(
            "**{}**{}",
            l.username,
            if l.state.banned {
                " · banni sur le site"
            } else {
                ""
            }
        ),
        None => "aucun compte lié".into(),
    };
    let history = if list.is_empty() {
        "Aucune sanction.".to_string()
    } else {
        list.iter()
            .map(|s| {
                let by = s
                    .moderator_id
                    .as_ref()
                    .map(|m| format!("<@{m}>"))
                    .unwrap_or_else(|| "le bot".into());
                let length = s
                    .duration_minutes
                    .map(|m| format!(" ({})", minutes_fr(m as i64)))
                    .unwrap_or_default();
                format!(
                    "• <t:{}:d> **{}**{length} par {by} : {}",
                    s.created_at.and_utc().timestamp(),
                    store::SanctionKind::label_fr(&s.kind),
                    s.reason
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let history: String = history.chars().take(4000).collect();
    let e = CreateEmbed::new()
        .colour(if list.is_empty() {
            brand::OK
        } else {
            brand::WARN
        })
        .author(CreateEmbedAuthor::new(membre.name.clone()).icon_url(membre.face()))
        .title("📋 Sanctions")
        .field("Compte OnlyCase", account, false)
        .description(history);
    ctx.send(
        CreateReply::default()
            .embed(e)
            .allowed_mentions(CreateAllowedMentions::new())
            .ephemeral(true),
    )
    .await?;
    Ok(())
}

/// Signale ce message à l'équipe.
#[poise::command(context_menu_command = "Signaler au staff", guild_only, ephemeral)]
pub async fn signaler(ctx: Context<'_>, message: serenity::Message) -> Result<(), Error> {
    let excerpt: String = message.content.chars().take(400).collect();
    let e = brand::card(ctx.data(), brand::ERR)
        .author(CreateEmbedAuthor::new(message.author.name.clone()).icon_url(message.author.face()))
        .title("🚩 Message signalé")
        .description(if excerpt.is_empty() {
            "*(sans texte)*".to_string()
        } else {
            format!("> {}", excerpt.replace('\n', "\n> "))
        })
        .field("Auteur", message.author.id.mention().to_string(), true)
        .field("Signalé par", ctx.author().id.mention().to_string(), true)
        .field("Salon", message.channel_id.mention().to_string(), true)
        .timestamp(Timestamp::now());
    let rows = vec![CreateActionRow::Buttons(vec![CreateButton::new_link(
        message.link(),
    )
    .label("Voir le message")
    .emoji('🔎')])];
    post(
        ctx.serenity_context(),
        ctx.data(),
        Chan::Staff,
        CreateMessage::new().embed(e).components(rows),
    )
    .await;
    tell(&ctx, Tone::Ok, "Merci, l'équipe a été prévenue.").await
}

/// État du bot : comptes liés, brouillons en attente, incident, flag.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn etat(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let p = &data.platform;
    let links = store::count_links(p).await?;
    let drafts = store::count_pending_drafts(p).await?;
    let flag = p.flags.is_enabled(platform::Flag::Discord).await?;
    let health: Option<crate::health::Health> =
        store::get_state(p, super::panels::HEALTH_KEY).await?;
    let (colour, site) = match health.and_then(|h| h.incident_since) {
        Some(since) => (brand::ERR, format!("🔴 inaccessible depuis <t:{since}:R>")),
        None => (brand::OK, "🟢 accessible".into()),
    };
    let setup = if data.setup.read().await.complete() {
        "✅ en place"
    } else {
        "⚠️ incomplet : lance /setup"
    };
    let e = CreateEmbed::new()
        .colour(colour)
        .title("🩺 État du bot")
        .field("Site", site, true)
        .field("Comptes liés", format!("**{links}**"), true)
        .field("Brouillons en attente", format!("**{drafts}**"), true)
        .field(
            "Flag `discord`",
            if flag {
                "🟢 activé"
            } else {
                "⚪ coupé (liaison fermée)"
            },
            true,
        )
        .field("Salons et rôles", setup, true)
        .field(
            "Webhook GitHub",
            if data.config.github_secret.is_some() {
                "✅ configuré"
            } else {
                "⚪ non configuré"
            },
            true,
        );
    ctx.send(CreateReply::default().embed(e).ephemeral(true))
        .await?;
    Ok(())
}

pub fn all() -> Vec<poise::Command<super::Shared, Error>> {
    vec![
        lier(),
        delier(),
        moncompte(),
        ticket(),
        fermer(),
        avertir(),
        exclure(),
        expulser(),
        bannir(),
        debannir(),
        sanctions(),
        signaler(),
        etat(),
        super::setup::setup(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticket_categories_round_trip() {
        for c in Category::ALL {
            assert_eq!(Category::from_code(c.code()), Some(c));
            assert!(c.hint().chars().count() <= 100 && c.label().chars().count() <= 100);
        }
        assert_eq!(Category::from_code("nope"), None);
    }
}
