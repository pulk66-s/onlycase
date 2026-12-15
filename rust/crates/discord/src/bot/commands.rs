//! Slash commands and the « Signaler au staff » message menu. Every answer about a member is ephemeral (only they see it).

use poise::serenity_prelude as serenity;
use poise::{ChoiceParameter, CreateReply};
use serenity::{
    ChannelType, CreateActionRow, CreateAllowedMentions, CreateButton, CreateMessage, CreateThread, EditMember, EditThread, Mentionable, Timestamp, User,
};

use super::setup::Chan;
use super::{say, sync, Context, Error};
use crate::guard::{minutes_fr, parse_duration};
use crate::link_token;
use crate::roles::{self, ManagedRole};
use crate::store::{self, SanctionKind};

fn data_now_s(ctx: &Context<'_>) -> i64 {
    ctx.data().platform.clock.now().and_utc().timestamp()
}

/* ---------- Linking ---------- */

/// Relie ton compte OnlyCase à ton compte Discord.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn lier(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    if !data.platform.flags.is_enabled(platform::Flag::Discord).await? {
        ctx.say("La liaison des comptes n'est pas encore ouverte. Elle arrive bientôt !").await?;
        return Ok(());
    }
    let me = ctx.author();
    if let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? {
        ctx.say(format!("Ton compte Discord est déjà lié au compte OnlyCase **{}**. Pour changer, tape d'abord /delier.", l.username)).await?;
        return Ok(());
    }
    let token = link_token::sign(&data.config.link_secret, &me.id.to_string(), &me.name, data_now_s(&ctx));
    ctx.send(
        CreateReply::default()
            .content("Clique sur le bouton, connecte-toi à OnlyCase si besoin, puis confirme. Le lien est valable 15 minutes et ne marche que pour toi : ne le partage pas.")
            .components(vec![CreateActionRow::Buttons(vec![CreateButton::new_link(data.config.link_url(&token)).label("Lier mon compte OnlyCase")])]),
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
    ctx.say(if removed { "C'est fait : tes comptes ne sont plus liés et les rôles OnlyCase ont été retirés." } else { "Ton compte Discord n'était lié à aucun compte OnlyCase." }).await?;
    Ok(())
}

/// Ton compte OnlyCase lié et les rôles qu'il te donne.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn moncompte(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let Some(l) = store::linked_by_discord(&data.platform, &ctx.author().id.to_string()).await? else {
        ctx.say("Aucun compte OnlyCase n'est lié. Tape /lier pour le faire.").await?;
        return Ok(());
    };
    let rules = store::role_rules(&data.platform).await?;
    let wanted = roles::desired(&l.state, rules);
    let list = if wanted.is_empty() { "aucun pour l'instant".to_string() } else { wanted.iter().map(|r| r.name()).collect::<Vec<_>>().join(", ") };
    let mut msg = format!("Compte OnlyCase : **{}**\nRôles : {list}", l.username);
    if !roles::in_good_standing(&l.state, rules) && !l.state.banned && !l.state.deleted {
        msg.push_str("\n\nLes salons des membres s'ouvriront quand ton âge sera vérifié sur OnlyCase (Profil → Vérifier mon âge).");
    }
    ctx.say(msg).await?;
    Ok(())
}

/* ---------- Tickets ---------- */

#[derive(Debug, Clone, Copy, poise::ChoiceParameter)]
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
    fn code(self) -> &'static str {
        match self {
            Category::Account => "account",
            Category::Bug => "bug",
            Category::Creator => "creator",
            Category::Report => "report",
            Category::Other => "other",
        }
    }
}

const MAX_OPEN_TICKETS: i64 = 2;

/// Ouvre un fil privé avec l'équipe OnlyCase.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn ticket(
    ctx: Context<'_>,
    #[description = "De quoi s'agit-il ?"] categorie: Category,
    #[description = "En quelques mots"]
    #[max_length = 90]
    sujet: String,
) -> Result<(), Error> {
    let data = ctx.data();
    let me = ctx.author();
    if store::open_tickets_of(&data.platform, &me.id.to_string()).await? >= MAX_OPEN_TICKETS {
        ctx.say("Tu as déjà des tickets ouverts : réponds dans ceux-là (ou ferme-les avec /fermer).").await?;
        return Ok(());
    }
    let (support, staff_role) = {
        let s = data.setup.read().await;
        (s.channel(Chan::Support), s.role(ManagedRole::Staff))
    };
    let Some(support) = support else {
        ctx.say("Le support n'est pas encore installé (/setup).").await?;
        return Ok(());
    };
    ctx.defer_ephemeral().await?;
    let name: String = format!("{} · {}", categorie.name(), sujet).chars().take(95).collect();
    let thread = support.create_thread(ctx.http(), CreateThread::new(name).kind(ChannelType::PrivateThread).invitable(false)).await?;
    thread.id.add_thread_member(ctx.http(), me.id).await?;
    store::open_ticket(&data.platform, &thread.id.to_string(), &me.id.to_string(), categorie.code(), &sujet).await?;
    let staff = staff_role.map(|r| r.mention().to_string()).unwrap_or_else(|| "l'équipe".into());
    thread
        .id
        .send_message(
            ctx.http(),
            CreateMessage::new()
                .content(format!(
                    "{} a ouvert un ticket **{}** : {sujet}\n{staff} vous répondra ici.\n\n⚠️ N'envoie jamais ton mot de passe, un code de connexion ou des données de paiement, même à l'équipe. Pour un paiement, passe par l'aide du site. Ferme le ticket avec /fermer.",
                    me.mention(),
                    categorie.name()
                ))
                .allowed_mentions(CreateAllowedMentions::new().users(vec![me.id]).roles(staff_role.into_iter().collect::<Vec<_>>())),
        )
        .await?;
    ctx.say(format!("Ton ticket est ouvert : {}", thread.id.mention())).await?;
    Ok(())
}

/// Ferme le ticket dans lequel tu écris.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn fermer(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let channel = ctx.channel_id();
    let Some(t) = store::ticket_by_thread(&data.platform, &channel.to_string()).await? else {
        ctx.say("Cette commande se tape dans un ticket.").await?;
        return Ok(());
    };
    let me = ctx.author().id;
    let is_staff = ctx.author_member().await.and_then(|m| m.permissions).is_some_and(|p| p.moderate_members() || p.administrator());
    if t.discord_id != me.to_string() && !is_staff {
        ctx.say("Seuls l'auteur du ticket et l'équipe peuvent le fermer.").await?;
        return Ok(());
    }
    if !store::close_ticket(&data.platform, &t.thread_id, &me.to_string()).await? {
        ctx.say("Ce ticket est déjà fermé.").await?;
        return Ok(());
    }
    ctx.say("Ticket fermé.").await?;
    channel.send_message(ctx.http(), CreateMessage::new().content(format!("🔒 Ticket fermé par {}. Merci !", me.mention()))).await?;
    channel.edit_thread(ctx.http(), EditThread::new().archived(true).locked(true)).await?;
    Ok(())
}

/* ---------- Moderation ---------- */

async fn notify(ctx: &Context<'_>, user: &User, text: String) -> bool {
    match user.create_dm_channel(ctx.http()).await {
        Ok(dm) => dm.id.send_message(ctx.http(), CreateMessage::new().content(text)).await.is_ok(),
        Err(_) => false,
    }
}

async fn log(ctx: &Context<'_>, text: String) {
    say(ctx.serenity_context(), ctx.data(), Chan::ModLog, text).await;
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

/// Avertit un membre (message privé et journal).
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "MODERATE_MEMBERS")]
pub async fn avertir(ctx: Context<'_>, #[description = "Le membre"] membre: User, #[description = "Pourquoi"] #[max_length = 500] raison: String) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        ctx.say(r).await?;
        return Ok(());
    }
    store::add_sanction(&ctx.data().platform, &membre.id.to_string(), Some(&ctx.author().id.to_string()), SanctionKind::Warn, &raison, None).await?;
    let dm = notify(&ctx, &membre, format!("⚠️ Tu as reçu un avertissement sur le serveur OnlyCase : {raison}")).await;
    log(&ctx, format!("⚠️ {} averti par {} : {raison}", membre.mention(), ctx.author().mention())).await;
    ctx.say(format!("Avertissement enregistré{}.", if dm { " et envoyé en message privé" } else { " (ses messages privés sont fermés)" })).await?;
    Ok(())
}

/// Exclut un membre temporairement (il ne peut plus écrire ni parler).
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "MODERATE_MEMBERS")]
pub async fn exclure(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
    #[description = "Durée : 10m, 2h, 1j, 1sem (28 jours au plus)"] duree: String,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        ctx.say(r).await?;
        return Ok(());
    }
    let Some(minutes) = parse_duration(&duree) else {
        ctx.say("Durée invalide : par exemple 10m, 2h, 1j ou 1sem (28 jours au plus).").await?;
        return Ok(());
    };
    let until = Timestamp::from_unix_timestamp(data_now_s(&ctx) + minutes * 60)?;
    guild(&ctx).edit_member(ctx.http(), membre.id, EditMember::new().disable_communication_until_datetime(until).audit_log_reason(&raison)).await?;
    store::add_sanction(&ctx.data().platform, &membre.id.to_string(), Some(&ctx.author().id.to_string()), SanctionKind::Timeout, &raison, Some(minutes)).await?;
    notify(&ctx, &membre, format!("⏸️ Tu es exclu du serveur OnlyCase pour {} : {raison}", minutes_fr(minutes))).await;
    log(&ctx, format!("⏸️ {} exclu {} par {} : {raison}", membre.mention(), minutes_fr(minutes), ctx.author().mention())).await;
    ctx.say(format!("{} est exclu pour {}.", membre.name, minutes_fr(minutes))).await?;
    Ok(())
}

/// Expulse un membre du serveur (il peut revenir).
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "KICK_MEMBERS")]
pub async fn expulser(ctx: Context<'_>, #[description = "Le membre"] membre: User, #[description = "Pourquoi"] #[max_length = 500] raison: String) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        ctx.say(r).await?;
        return Ok(());
    }
    notify(&ctx, &membre, format!("👢 Tu as été expulsé du serveur OnlyCase : {raison}")).await;
    guild(&ctx).kick_with_reason(ctx.http(), membre.id, &raison).await?;
    store::add_sanction(&ctx.data().platform, &membre.id.to_string(), Some(&ctx.author().id.to_string()), SanctionKind::Kick, &raison, None).await?;
    log(&ctx, format!("👢 {} expulsé par {} : {raison}", membre.mention(), ctx.author().mention())).await;
    ctx.say(format!("{} est expulsé.", membre.name)).await?;
    Ok(())
}

/// Bannit un membre du serveur Discord (pas du site).
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "BAN_MEMBERS")]
pub async fn bannir(
    ctx: Context<'_>,
    #[description = "Le membre"] membre: User,
    #[description = "Pourquoi"]
    #[max_length = 500]
    raison: String,
    #[description = "Supprimer aussi ses messages des dernières 24 h"] supprimer_messages: Option<bool>,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &membre) {
        ctx.say(r).await?;
        return Ok(());
    }
    notify(&ctx, &membre, format!("🔨 Tu as été banni du serveur Discord d'OnlyCase : {raison}")).await;
    guild(&ctx).ban_with_reason(ctx.http(), membre.id, if supprimer_messages.unwrap_or(false) { 1 } else { 0 }, &raison).await?;
    store::add_sanction(&ctx.data().platform, &membre.id.to_string(), Some(&ctx.author().id.to_string()), SanctionKind::Ban, &raison, None).await?;
    log(&ctx, format!("🔨 {} banni par {} : {raison}", membre.mention(), ctx.author().mention())).await;
    ctx.say(format!("{} est banni du serveur Discord. Son compte OnlyCase n'est pas touché.", membre.name)).await?;
    Ok(())
}

/// Lève le bannissement Discord d'un membre.
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "BAN_MEMBERS")]
pub async fn debannir(ctx: Context<'_>, #[description = "Le compte (son identifiant ou @mention)"] membre: User, #[description = "Pourquoi"] #[max_length = 500] raison: String) -> Result<(), Error> {
    guild(&ctx).unban(ctx.http(), membre.id).await?;
    store::add_sanction(&ctx.data().platform, &membre.id.to_string(), Some(&ctx.author().id.to_string()), SanctionKind::Unban, &raison, None).await?;
    log(&ctx, format!("🕊️ {} débanni par {} : {raison}", membre.mention(), ctx.author().mention())).await;
    ctx.say(format!("{} n'est plus banni.", membre.name)).await?;
    Ok(())
}

/// L'historique des sanctions d'un membre, et son compte OnlyCase s'il en a lié un.
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "MODERATE_MEMBERS")]
pub async fn sanctions(ctx: Context<'_>, #[description = "Le membre"] membre: User) -> Result<(), Error> {
    let p = &ctx.data().platform;
    let list = store::sanctions(p, &membre.id.to_string(), 15).await?;
    let mut out = match store::linked_by_discord(p, &membre.id.to_string()).await? {
        Some(l) => format!("**{}** · compte OnlyCase **{}**{}\n", membre.name, l.username, if l.state.banned { " (banni sur le site)" } else { "" }),
        None => format!("**{}** · aucun compte OnlyCase lié\n", membre.name),
    };
    if list.is_empty() {
        out.push_str("Aucune sanction.");
    }
    for s in list {
        let by = s.moderator_id.map(|m| format!("<@{m}>")).unwrap_or_else(|| "le bot".into());
        let length = s.duration_minutes.map(|m| format!(" ({})", minutes_fr(m as i64))).unwrap_or_default();
        out.push_str(&format!("• <t:{}:d> {}{length} par {by} : {}\n", s.created_at.and_utc().timestamp(), store::SanctionKind::label_fr(&s.kind), s.reason));
    }
    ctx.send(CreateReply::default().content(out).allowed_mentions(CreateAllowedMentions::new())).await?;
    Ok(())
}

/// Signale ce message à l'équipe.
#[poise::command(context_menu_command = "Signaler au staff", guild_only, ephemeral)]
pub async fn signaler(ctx: Context<'_>, message: serenity::Message) -> Result<(), Error> {
    let excerpt: String = message.content.chars().take(400).collect();
    let text = format!(
        "🚩 {} signale un message de {} dans {} : {}\n> {}",
        ctx.author().mention(),
        message.author.mention(),
        message.channel_id.mention(),
        message.link(),
        if excerpt.is_empty() { "(sans texte)".into() } else { excerpt.replace('\n', "\n> ") }
    );
    say(ctx.serenity_context(), ctx.data(), Chan::Staff, text).await;
    ctx.say("Merci, l'équipe a été prévenue.").await?;
    Ok(())
}

/// État du bot : comptes liés, brouillons en attente, incident, flag.
#[poise::command(slash_command, guild_only, ephemeral, default_member_permissions = "MODERATE_MEMBERS")]
pub async fn etat(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let p = &data.platform;
    let links = store::count_links(p).await?;
    let drafts = store::count_pending_drafts(p).await?;
    let flag = p.flags.is_enabled(platform::Flag::Discord).await?;
    let health: Option<crate::health::Health> = store::get_state(p, "health").await?;
    let incident = match health.and_then(|h| h.incident_since) {
        Some(since) => format!("🔴 site inaccessible depuis <t:{since}:R>"),
        None => "🟢 site accessible".into(),
    };
    let setup = if data.setup.read().await.complete() { "installé" } else { "incomplet : lance /setup" };
    ctx.say(format!(
        "Comptes liés : **{links}**\nBrouillons en attente : **{drafts}**\n{incident}\nFlag `discord` : **{}**\nSalons et rôles : {setup}\nWebhook GitHub : {}",
        if flag { "activé" } else { "coupé (liaison fermée)" },
        if data.config.github_secret.is_some() { "configuré" } else { "non configuré" },
    ))
    .await?;
    Ok(())
}

pub fn all() -> Vec<poise::Command<super::Shared, Error>> {
    vec![lier(), delier(), moncompte(), ticket(), fermer(), avertir(), exclure(), expulser(), bannir(), debannir(), sanctions(), signaler(), etat(), super::setup::setup()]
}
