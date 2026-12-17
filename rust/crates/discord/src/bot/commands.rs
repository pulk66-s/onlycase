//! Slash commands and the « Report to staff » message menu. Every answer about a member is ephemeral (only they see
//! it), in their own Discord language (`Lang`), and shown as an embed in the site's colours (`brand`).
//!
//! The commands have English names and French ones for French clients (Discord shows each member their own):
//! /link is /lier, /account is /moncompte…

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
use crate::guard::parse_duration;
use crate::lang::{self, both, Lang};
use crate::link_token;
use crate::roles::{self, ManagedRole};
use crate::store::{self, SanctionKind};

fn now_s(data: &Data) -> i64 {
    data.platform.clock.now().and_utc().timestamp()
}

/// The language of the member who typed the command.
pub fn lang_of(ctx: &Context<'_>) -> Lang {
    Lang::from_locale(ctx.locale().unwrap_or(""))
}

async fn tell(ctx: &Context<'_>, tone: Tone, text: impl AsRef<str>) -> Result<(), Error> {
    ctx.send(brand::reply(tone, text)).await?;
    Ok(())
}

/* ---------- Linking ---------- */

/// The answer to /link and to the « Link my account » button.
pub async fn link_answer(
    data: &Data,
    me: &User,
    lang: Lang,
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
                lang.pick(
                    "Account linking isn't open yet: it's coming very soon!",
                    "La liaison des comptes n'est pas encore ouverte : elle arrive très bientôt !",
                ),
            ),
            vec![],
        ));
    }
    if let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? {
        let text = match lang {
            Lang::En => format!("Your Discord account is already linked to the OnlyCase account **{}**. To change it, type **/unlink** first.", l.username),
            Lang::Fr => format!("Ton compte Discord est déjà lié au compte OnlyCase **{}**. Pour changer, tape d'abord **/delier**.", l.username),
        };
        return Ok((brand::note(Tone::Info, text), vec![]));
    }
    let token = link_token::sign(
        &data.config.link_secret,
        &me.id.to_string(),
        &me.name,
        now_s(data),
    );
    let e = CreateEmbed::new()
        .colour(brand::ACCENT)
        .title(lang.pick("🔗 Link your OnlyCase account", "🔗 Relier ton compte OnlyCase"))
        .description(lang.pick(
            "**1.** Click the button\n**2.** Sign in to OnlyCase if needed\n**3.** Confirm: your roles arrive right away",
            "**1.** Clique sur le bouton\n**2.** Connecte-toi à OnlyCase si besoin\n**3.** Confirme : tes rôles arrivent aussitôt",
        ))
        .field(
            lang.pick("⏳ Valid for 15 minutes", "⏳ Valable 15 minutes"),
            lang.pick("This link only works for you: don't share it.", "Ce lien ne marche que pour toi : ne le partage pas."),
            false,
        );
    Ok((
        e,
        vec![CreateActionRow::Buttons(vec![CreateButton::new_link(
            data.config.link_url(&token, lang),
        )
        .label(lang.pick("Link my OnlyCase account", "Lier mon compte OnlyCase"))
        .emoji('🔗')])],
    ))
}

/// Link your OnlyCase account to your Discord account.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    name_localized("fr", "lier"),
    description_localized("fr", "Relie ton compte OnlyCase à ton compte Discord.")
)]
pub async fn link(ctx: Context<'_>) -> Result<(), Error> {
    let (e, rows) = link_answer(ctx.data(), ctx.author(), lang_of(&ctx)).await?;
    ctx.send(
        CreateReply::default()
            .embed(e)
            .components(rows)
            .ephemeral(true),
    )
    .await?;
    Ok(())
}

/// Unlink your Discord account from your OnlyCase account.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    name_localized("fr", "delier"),
    description_localized("fr", "Défait la liaison entre ton compte Discord et ton compte OnlyCase.")
)]
pub async fn unlink(ctx: Context<'_>) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    let id = ctx.author().id.to_string();
    let removed = store::unlink(&ctx.data().platform, &id).await?;
    sync::sync_one(ctx.serenity_context(), ctx.data(), &id).await?;
    if removed {
        tell(
            &ctx,
            Tone::Ok,
            lang.pick(
                "Done: your accounts are no longer linked and the OnlyCase roles were removed.",
                "C'est fait : tes comptes ne sont plus liés et les rôles OnlyCase ont été retirés.",
            ),
        )
        .await
    } else {
        tell(
            &ctx,
            Tone::Info,
            lang.pick(
                "Your Discord account wasn't linked to any OnlyCase account.",
                "Ton compte Discord n'était lié à aucun compte OnlyCase.",
            ),
        )
        .await
    }
}

/// The answer to /account and to the « My account » button.
pub async fn account_answer(data: &Data, me: &User, lang: Lang) -> Result<CreateEmbed, Error> {
    let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? else {
        return Ok(brand::note(
            Tone::Info,
            lang.pick(
                "No OnlyCase account is linked. Click « Link my account » or type **/link**.",
                "Aucun compte OnlyCase n'est lié. Clique sur « Relier mon compte » ou tape **/lier**.",
            ),
        ));
    };
    let rules = store::role_rules(&data.platform).await?;
    let wanted = roles::desired(&l.state, rules);
    let list = if wanted.is_empty() {
        lang.pick("none yet", "aucun pour l'instant").to_string()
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
        .title(lang.pick("👤 Your account", "👤 Ton compte"))
        .field(lang.pick("OnlyCase account", "Compte OnlyCase"), format!("**{}**", l.username), true)
        .field(lang.pick("Roles", "Rôles"), list, true);
    if !roles::in_good_standing(&l.state, rules) && !l.state.banned && !l.state.deleted {
        e = e.field(
            lang.pick("🔓 One more step", "🔓 Encore une étape"),
            lang.pick(
                "The members' channels open once your age is verified on OnlyCase (Profile → Verify my age).",
                "Les salons des membres s'ouvriront quand ton âge sera vérifié sur OnlyCase (Profil → Vérifier mon âge).",
            ),
            false,
        );
    }
    Ok(e)
}

/// Your linked OnlyCase account and the roles it gives you.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    name_localized("fr", "moncompte"),
    description_localized("fr", "Ton compte OnlyCase lié et les rôles qu'il te donne.")
)]
pub async fn account(ctx: Context<'_>) -> Result<(), Error> {
    let e = account_answer(ctx.data(), ctx.author(), lang_of(&ctx)).await?;
    ctx.send(CreateReply::default().embed(e).ephemeral(true))
        .await?;
    Ok(())
}

/* ---------- Tickets ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, poise::ChoiceParameter)]
pub enum Category {
    #[name = "My account"]
    #[name_localized("fr", "Mon compte")]
    Account,
    #[name = "A bug"]
    #[name_localized("fr", "Un bug")]
    Bug,
    #[name = "Creator"]
    #[name_localized("fr", "Créateur")]
    Creator,
    #[name = "Report someone"]
    #[name_localized("fr", "Signaler quelqu'un")]
    Report,
    #[name = "Something else"]
    #[name_localized("fr", "Autre chose")]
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

    pub fn label(self, lang: Lang) -> &'static str {
        match self {
            Category::Account => lang.pick("My account", "Mon compte"),
            Category::Bug => lang.pick("A bug", "Un bug"),
            Category::Creator => lang.pick("Creator", "Créateur"),
            Category::Report => lang.pick("Report someone", "Signaler quelqu'un"),
            Category::Other => lang.pick("Something else", "Autre chose"),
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

    pub fn hint(self, lang: Lang) -> &'static str {
        match self {
            Category::Account => lang.pick("Sign-in, linking, roles, age…", "Connexion, liaison, rôles, âge…"),
            Category::Bug => lang.pick("Something doesn't work as it should", "Quelque chose ne marche pas comme prévu"),
            Category::Creator => lang.pick("Becoming a creator, publishing a collection…", "Devenir créateur, publier une collection…"),
            Category::Report => lang.pick("A member breaks the rules", "Un membre enfreint les règles"),
            Category::Other => lang.pick("A question, an idea, a remark", "Une question, une idée, une remarque"),
        }
    }
}

const MAX_OPEN_TICKETS: i64 = 2;

/// Opens a private thread with the team in #support, in the member's language. `Err` holds the reason it can't be
/// opened.
pub async fn open_ticket(
    ctx: &serenity::Context,
    data: &Data,
    me: &User,
    cat: Category,
    subject: &str,
    lang: Lang,
) -> Result<Result<ChannelId, String>, Error> {
    if subject.chars().count() < 3 {
        return Ok(Err(lang.pick("Describe your issue in a few words.", "Décris ton souci en quelques mots.").into()));
    }
    if store::open_tickets_of(&data.platform, &me.id.to_string()).await? >= MAX_OPEN_TICKETS {
        return Ok(Err(lang
            .pick(
                "You already have open tickets: answer in those, or close them with **/close**.",
                "Tu as déjà des tickets ouverts : réponds dans ceux-là, ou ferme-les avec **/fermer**.",
            )
            .into()));
    }
    let (support, staff_role) = {
        let s = data.setup.read().await;
        (s.channel(Chan::Support), s.role(ManagedRole::Staff))
    };
    let Some(support) = support else {
        return Ok(Err(lang.pick("Support isn't set up yet.", "Le support n'est pas encore installé.").into()));
    };
    let name: String = format!("{} {} · {}", cat.emoji(), cat.label(lang), subject)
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
        .unwrap_or_else(|| lang.pick("The team", "L'équipe").into());
    let e = brand::card(data, brand::OK)
        .author(CreateEmbedAuthor::new(me.display_name()).icon_url(me.face()))
        .title(format!("{} {}", cat.emoji(), cat.label(lang)))
        .description(match lang {
            Lang::En => format!("> {subject}\n\n{staff} will answer here as soon as possible. Add every useful detail: what you were doing, what happened, since when."),
            Lang::Fr => format!("> {subject}\n\n{staff} te répond ici dès que possible. Ajoute tous les détails utiles : ce que tu faisais, ce qui s'est passé, depuis quand."),
        })
        .field(
            lang.pick("🔐 Safety", "🔐 Sécurité"),
            lang.pick(
                "Never send your password, a sign-in code or payment details, not even to the team. For a payment, use the site's help.",
                "N'envoie jamais ton mot de passe, un code de connexion ou des données de paiement, même à l'équipe. Pour un paiement, passe par l'aide du site.",
            ),
            false,
        )
        .field(
            lang.pick("✅ Solved?", "✅ Résolu ?"),
            lang.pick("Close the ticket with **/close**.", "Ferme le ticket avec **/fermer**."),
            false,
        )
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
    let server = super::assistant::server_map(&*data.setup.read().await);
    super::assistant::first_answer(ctx.clone(), data.assistant.clone(), server, thread.id, me.clone(), cat, subject.to_string(), lang);
    Ok(Ok(thread.id))
}

/// « Your ticket is open: <#…> ».
pub fn ticket_opened(thread: ChannelId, lang: Lang) -> String {
    match lang {
        Lang::En => format!("Your ticket is open: {}. The team will answer you there.", thread.mention()),
        Lang::Fr => format!("Ton ticket est ouvert : {}. L'équipe te répond là-bas.", thread.mention()),
    }
}

/// Open a private thread with the OnlyCase team.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    description_localized("fr", "Ouvre un fil privé avec l'équipe OnlyCase.")
)]
pub async fn ticket(
    ctx: Context<'_>,
    #[description = "What is it about?"]
    #[name_localized("fr", "categorie")]
    #[description_localized("fr", "De quoi s'agit-il ?")]
    category: Category,
    #[description = "In a few words"]
    #[name_localized("fr", "sujet")]
    #[description_localized("fr", "En quelques mots")]
    #[max_length = 90]
    subject: String,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    ctx.defer_ephemeral().await?;
    match open_ticket(
        ctx.serenity_context(),
        ctx.data(),
        ctx.author(),
        category,
        subject.trim(),
        lang,
    )
    .await?
    {
        Ok(thread) => tell(&ctx, Tone::Ok, ticket_opened(thread, lang)).await,
        Err(why) => tell(&ctx, Tone::No, why).await,
    }
}

/// Close the ticket you're writing in.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    name_localized("fr", "fermer"),
    description_localized("fr", "Ferme le ticket dans lequel tu écris.")
)]
pub async fn close(ctx: Context<'_>) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    let data = ctx.data();
    let channel = ctx.channel_id();
    let Some(t) = store::ticket_by_thread(&data.platform, &channel.to_string()).await? else {
        return tell(&ctx, Tone::No, lang.pick("Type this command inside a ticket.", "Cette commande se tape dans un ticket.")).await;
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
            lang.pick(
                "Only the ticket's author and the team can close it.",
                "Seuls l'auteur du ticket et l'équipe peuvent le fermer.",
            ),
        )
        .await;
    }
    if !store::close_ticket(&data.platform, &t.thread_id, &me.to_string()).await? {
        return tell(&ctx, Tone::Info, lang.pick("This ticket is already closed.", "Ce ticket est déjà fermé.")).await;
    }
    tell(&ctx, Tone::Ok, lang.pick("Ticket closed.", "Ticket fermé.")).await?;
    // The author and the team read it: both languages.
    let e = brand::card(data, brand::DEEP)
        .description(both(
            &format!("🔒 Ticket closed by {}. Thanks, and see you soon!", me.mention()),
            &format!("Ticket fermé par {}. Merci, et à bientôt !", me.mention()),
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

/// A private message from the server's moderation, as an embed. Both languages: the member's own is unknown here.
/// `false` if the member's DMs are closed.
async fn notify(ctx: &Context<'_>, user: &User, colour: u32, title: (&str, &str), reason: &str) -> bool {
    let e = brand::card(ctx.data(), colour)
        .title(title.0)
        .description(lang::french(title.1))
        .field("Reason · Raison", reason, false)
        .field(
            "A question? · Une question ?",
            both(
                "Answer calmly by opening a ticket in the server's support channel.",
                "Réponds calmement en ouvrant un ticket dans le salon support du serveur.",
            ),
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

/// One line of the moderation log, as a card (staff channel: English).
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
        .field("Member", target.id.mention().to_string(), true)
        .field("By", ctx.author().id.mention().to_string(), true);
    if let Some(x) = extra {
        e = e.field("Length", x, true);
    }
    e = e.field("Reason", reason, false).timestamp(Timestamp::now());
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

fn refuse_target(ctx: &Context<'_>, user: &User, lang: Lang) -> Option<&'static str> {
    if user.bot {
        Some(lang.pick("A bot can't be sanctioned.", "Impossible de sanctionner un bot."))
    } else if user.id == ctx.author().id {
        Some(lang.pick("You can't sanction yourself.", "Tu ne peux pas te sanctionner toi-même."))
    } else {
        None
    }
}

fn dm_note(sent: bool, lang: Lang) -> &'static str {
    match (sent, lang) {
        (true, Lang::En) => " The member was told in a private message.",
        (true, Lang::Fr) => " Le membre a été prévenu en message privé.",
        (false, Lang::En) => " Their private messages are closed: they weren't told.",
        (false, Lang::Fr) => " Ses messages privés sont fermés : il n'a pas été prévenu.",
    }
}

/// Warn a member (private message and log).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS",
    name_localized("fr", "avertir"),
    description_localized("fr", "Avertit un membre (message privé et journal).")
)]
pub async fn warn(
    ctx: Context<'_>,
    #[description = "The member"]
    #[name_localized("fr", "membre")]
    #[description_localized("fr", "Le membre")]
    member: User,
    #[description = "Why"]
    #[name_localized("fr", "raison")]
    #[description_localized("fr", "Pourquoi")]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    if let Some(r) = refuse_target(&ctx, &member, lang) {
        return tell(&ctx, Tone::No, r).await;
    }
    store::add_sanction(
        &ctx.data().platform,
        &member.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Warn,
        &reason,
        None,
    )
    .await?;
    let dm = notify(
        &ctx,
        &member,
        brand::WARN,
        ("⚠️ Warning on the OnlyCase server", "Avertissement sur le serveur OnlyCase"),
        &reason,
    )
    .await;
    log(&ctx, brand::WARN, "⚠️ Warning", &member, &reason, None).await;
    tell(
        &ctx,
        Tone::Ok,
        format!("{}{}", lang.pick("Warning recorded.", "Avertissement enregistré."), dm_note(dm, lang)),
    )
    .await
}

/// Time a member out (they can no longer write or speak).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS",
    name_localized("fr", "exclure"),
    description_localized("fr", "Exclut un membre temporairement (il ne peut plus écrire ni parler).")
)]
pub async fn timeout(
    ctx: Context<'_>,
    #[description = "The member"]
    #[name_localized("fr", "membre")]
    #[description_localized("fr", "Le membre")]
    member: User,
    #[description = "Length: 10m, 2h, 1d, 1w (28 days at most)"]
    #[name_localized("fr", "duree")]
    #[description_localized("fr", "Durée : 10m, 2h, 1j, 1sem (28 jours au plus)")]
    length: String,
    #[description = "Why"]
    #[name_localized("fr", "raison")]
    #[description_localized("fr", "Pourquoi")]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    if let Some(r) = refuse_target(&ctx, &member, lang) {
        return tell(&ctx, Tone::No, r).await;
    }
    let Some(minutes) = parse_duration(&length) else {
        return tell(
            &ctx,
            Tone::No,
            lang.pick(
                "Invalid length: for example 10m, 2h, 1d or 1w (28 days at most).",
                "Durée invalide : par exemple 10m, 2h, 1j ou 1sem (28 jours au plus).",
            ),
        )
        .await;
    };
    let until = Timestamp::from_unix_timestamp(now_s(ctx.data()) + minutes * 60)?;
    guild(&ctx)
        .edit_member(
            ctx.http(),
            member.id,
            EditMember::new()
                .disable_communication_until_datetime(until)
                .audit_log_reason(&reason),
        )
        .await?;
    store::add_sanction(
        &ctx.data().platform,
        &member.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Timeout,
        &reason,
        Some(minutes),
    )
    .await?;
    let dm = notify(
        &ctx,
        &member,
        brand::WARN,
        (
            &format!("⏸️ Timed out of the OnlyCase server for {}", lang::minutes(minutes, Lang::En)),
            &format!("Exclu du serveur OnlyCase pour {}", lang::minutes(minutes, Lang::Fr)),
        ),
        &reason,
    )
    .await;
    log(&ctx, brand::WARN, "⏸️ Timeout", &member, &reason, Some(lang::minutes(minutes, Lang::En))).await;
    let done = match lang {
        Lang::En => format!("{} is timed out for {}.", member.name, lang::minutes(minutes, lang)),
        Lang::Fr => format!("{} est exclu pour {}.", member.name, lang::minutes(minutes, lang)),
    };
    tell(&ctx, Tone::Ok, format!("{done}{}", dm_note(dm, lang))).await
}

/// Kick a member from the server (they can come back).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "KICK_MEMBERS",
    name_localized("fr", "expulser"),
    description_localized("fr", "Expulse un membre du serveur (il peut revenir).")
)]
pub async fn kick(
    ctx: Context<'_>,
    #[description = "The member"]
    #[name_localized("fr", "membre")]
    #[description_localized("fr", "Le membre")]
    member: User,
    #[description = "Why"]
    #[name_localized("fr", "raison")]
    #[description_localized("fr", "Pourquoi")]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    if let Some(r) = refuse_target(&ctx, &member, lang) {
        return tell(&ctx, Tone::No, r).await;
    }
    let dm = notify(
        &ctx,
        &member,
        brand::ERR,
        ("👢 Kicked from the OnlyCase server", "Expulsé du serveur OnlyCase"),
        &reason,
    )
    .await;
    guild(&ctx)
        .kick_with_reason(ctx.http(), member.id, &reason)
        .await?;
    store::add_sanction(
        &ctx.data().platform,
        &member.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Kick,
        &reason,
        None,
    )
    .await?;
    log(&ctx, brand::ERR, "👢 Kick", &member, &reason, None).await;
    let done = match lang {
        Lang::En => format!("{} is kicked.", member.name),
        Lang::Fr => format!("{} est expulsé.", member.name),
    };
    tell(&ctx, Tone::Ok, format!("{done}{}", dm_note(dm, lang))).await
}

/// Ban a member from the Discord server (not from the site).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "BAN_MEMBERS",
    name_localized("fr", "bannir"),
    description_localized("fr", "Bannit un membre du serveur Discord (pas du site).")
)]
pub async fn ban(
    ctx: Context<'_>,
    #[description = "The member"]
    #[name_localized("fr", "membre")]
    #[description_localized("fr", "Le membre")]
    member: User,
    #[description = "Why"]
    #[name_localized("fr", "raison")]
    #[description_localized("fr", "Pourquoi")]
    #[max_length = 500]
    reason: String,
    #[description = "Also delete their messages of the last 24 h"]
    #[name_localized("fr", "supprimer_messages")]
    #[description_localized("fr", "Supprimer aussi ses messages des dernières 24 h")]
    delete_messages: Option<bool>,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    if let Some(r) = refuse_target(&ctx, &member, lang) {
        return tell(&ctx, Tone::No, r).await;
    }
    let dm = notify(
        &ctx,
        &member,
        brand::ERR,
        ("🔨 Banned from the OnlyCase Discord server", "Banni du serveur Discord d'OnlyCase"),
        &reason,
    )
    .await;
    guild(&ctx)
        .ban_with_reason(
            ctx.http(),
            member.id,
            if delete_messages.unwrap_or(false) { 1 } else { 0 },
            &reason,
        )
        .await?;
    store::add_sanction(
        &ctx.data().platform,
        &member.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Ban,
        &reason,
        None,
    )
    .await?;
    log(&ctx, brand::ERR, "🔨 Ban", &member, &reason, None).await;
    let done = match lang {
        Lang::En => format!("{} is banned from the Discord server. Their OnlyCase account isn't touched.", member.name),
        Lang::Fr => format!("{} est banni du serveur Discord. Son compte OnlyCase n'est pas touché.", member.name),
    };
    tell(&ctx, Tone::Ok, format!("{done}{}", dm_note(dm, lang))).await
}

/// Lift a member's Discord ban.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "BAN_MEMBERS",
    name_localized("fr", "debannir"),
    description_localized("fr", "Lève le bannissement Discord d'un membre.")
)]
pub async fn unban(
    ctx: Context<'_>,
    #[description = "The account (its id or @mention)"]
    #[name_localized("fr", "membre")]
    #[description_localized("fr", "Le compte (son identifiant ou @mention)")]
    member: User,
    #[description = "Why"]
    #[name_localized("fr", "raison")]
    #[description_localized("fr", "Pourquoi")]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    guild(&ctx).unban(ctx.http(), member.id).await?;
    store::add_sanction(
        &ctx.data().platform,
        &member.id.to_string(),
        Some(&ctx.author().id.to_string()),
        SanctionKind::Unban,
        &reason,
        None,
    )
    .await?;
    log(&ctx, brand::OK, "🕊️ Unban", &member, &reason, None).await;
    let done = match lang {
        Lang::En => format!("{} is no longer banned.", member.name),
        Lang::Fr => format!("{} n'est plus banni.", member.name),
    };
    tell(&ctx, Tone::Ok, done).await
}

/// A member's sanction history, and their OnlyCase account if they linked one.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS",
    description_localized("fr", "L'historique des sanctions d'un membre, et son compte OnlyCase s'il en a lié un.")
)]
pub async fn sanctions(
    ctx: Context<'_>,
    #[description = "The member"]
    #[name_localized("fr", "membre")]
    #[description_localized("fr", "Le membre")]
    member: User,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    let p = &ctx.data().platform;
    let list = store::sanctions(p, &member.id.to_string(), 15).await?;
    let account = match store::linked_by_discord(p, &member.id.to_string()).await? {
        Some(l) => format!(
            "**{}**{}",
            l.username,
            if l.state.banned {
                lang.pick(" · banned on the site", " · banni sur le site")
            } else {
                ""
            }
        ),
        None => lang.pick("no linked account", "aucun compte lié").into(),
    };
    let history = if list.is_empty() {
        lang.pick("No sanction.", "Aucune sanction.").to_string()
    } else {
        list.iter()
            .map(|s| {
                let by = s
                    .moderator_id
                    .as_ref()
                    .map(|m| format!("<@{m}>"))
                    .unwrap_or_else(|| lang.pick("the bot", "le bot").into());
                let length = s
                    .duration_minutes
                    .map(|m| format!(" ({})", lang::minutes(m as i64, lang)))
                    .unwrap_or_default();
                format!(
                    "• <t:{}:d> **{}**{length} {} {by}: {}",
                    s.created_at.and_utc().timestamp(),
                    store::SanctionKind::label(&s.kind, lang),
                    lang.pick("by", "par"),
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
        .author(CreateEmbedAuthor::new(member.name.clone()).icon_url(member.face()))
        .title("📋 Sanctions")
        .field(lang.pick("OnlyCase account", "Compte OnlyCase"), account, false)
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

/// Report this message to the team.
#[poise::command(
    context_menu_command = "Report to staff",
    guild_only,
    ephemeral,
    name_localized("fr", "Signaler au staff")
)]
pub async fn report(ctx: Context<'_>, message: serenity::Message) -> Result<(), Error> {
    let excerpt: String = message.content.chars().take(400).collect();
    let e = brand::card(ctx.data(), brand::ERR)
        .author(CreateEmbedAuthor::new(message.author.name.clone()).icon_url(message.author.face()))
        .title("🚩 Message reported")
        .description(if excerpt.is_empty() {
            "*(no text)*".to_string()
        } else {
            format!("> {}", excerpt.replace('\n', "\n> "))
        })
        .field("Author", message.author.id.mention().to_string(), true)
        .field("Reported by", ctx.author().id.mention().to_string(), true)
        .field("Channel", message.channel_id.mention().to_string(), true)
        .timestamp(Timestamp::now());
    let rows = vec![CreateActionRow::Buttons(vec![CreateButton::new_link(
        message.link(),
    )
    .label("See the message")
    .emoji('🔎')])];
    post(
        ctx.serenity_context(),
        ctx.data(),
        Chan::Staff,
        CreateMessage::new().embed(e).components(rows),
    )
    .await;
    tell(&ctx, Tone::Ok, lang_of(&ctx).pick("Thanks, the team has been told.", "Merci, l'équipe a été prévenue.")).await
}

/// The bot's state: linked accounts, pending drafts, incident, flag.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS",
    name_localized("fr", "etat"),
    description_localized("fr", "État du bot : comptes liés, brouillons en attente, incident, flag.")
)]
pub async fn status(ctx: Context<'_>) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    let data = ctx.data();
    let p = &data.platform;
    let links = store::count_links(p).await?;
    let drafts = store::count_pending_drafts(p).await?;
    let flag = p.flags.is_enabled(platform::Flag::Discord).await?;
    let health: Option<crate::health::Health> =
        store::get_state(p, super::panels::HEALTH_KEY).await?;
    let (colour, site) = match health.and_then(|h| h.incident_since) {
        Some(since) => (brand::ERR, format!("🔴 {} <t:{since}:R>", lang.pick("down since", "inaccessible depuis"))),
        None => (brand::OK, lang.pick("🟢 up", "🟢 accessible").into()),
    };
    let setup = if data.setup.read().await.complete() {
        lang.pick("✅ in place", "✅ en place")
    } else {
        lang.pick("⚠️ incomplete: run /setup", "⚠️ incomplet : lance /setup")
    };
    let e = CreateEmbed::new()
        .colour(colour)
        .title(lang.pick("🩺 Bot status", "🩺 État du bot"))
        .field("Site", site, true)
        .field(lang.pick("Linked accounts", "Comptes liés"), format!("**{links}**"), true)
        .field(lang.pick("Pending drafts", "Brouillons en attente"), format!("**{drafts}**"), true)
        .field(
            "Flag `discord`",
            if flag {
                lang.pick("🟢 on", "🟢 activé")
            } else {
                lang.pick("⚪ off (linking closed)", "⚪ coupé (liaison fermée)")
            },
            true,
        )
        .field(lang.pick("Channels and roles", "Salons et rôles"), setup, true)
        .field(
            lang.pick("GitHub webhook", "Webhook GitHub"),
            if data.config.github_secret.is_some() {
                lang.pick("✅ set up", "✅ configuré")
            } else {
                lang.pick("⚪ not set up", "⚪ non configuré")
            },
            true,
        );
    ctx.send(CreateReply::default().embed(e).ephemeral(true))
        .await?;
    Ok(())
}

pub fn all() -> Vec<poise::Command<super::Shared, Error>> {
    vec![
        link(),
        unlink(),
        account(),
        ticket(),
        close(),
        super::assistant::ask(),
        warn(),
        timeout(),
        kick(),
        ban(),
        unban(),
        sanctions(),
        report(),
        status(),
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
            for lang in [Lang::En, Lang::Fr] {
                assert!(c.hint(lang).chars().count() <= 100 && c.label(lang).chars().count() <= 100);
            }
        }
        assert_eq!(Category::from_code("nope"), None);
    }

    /// Discord refuses the whole registration if one name or description breaks its rules: names lowercase (slash
    /// commands), 1–32 characters, descriptions 1–100, in both languages; and every command has its French name.
    #[test]
    fn commands_are_bilingual_and_valid() {
        let ok_name = |n: &str| (1..=32).contains(&n.chars().count()) && n.chars().all(|c| c.is_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
        let ok_desc = |d: &str| (1..=100).contains(&d.chars().count());
        let fr = |v: &[(std::borrow::Cow<'static, str>, std::borrow::Cow<'static, str>)]| v.iter().find(|(l, _)| l == "fr").map(|(_, t)| t.to_string());
        for c in all() {
            if c.context_menu_action.is_some() {
                assert!(fr(&c.name_localizations).is_some(), "{}", c.name);
                continue;
            }
            assert!(ok_name(&c.name), "{}", c.name);
            if let Some(n) = fr(&c.name_localizations) {
                assert!(ok_name(&n), "{n}");
            }
            assert!(ok_desc(c.description.as_deref().unwrap_or("")), "{}", c.name);
            assert!(fr(&c.description_localizations).is_some_and(|d| ok_desc(&d)), "{}: French description", c.name);
            for p in &c.parameters {
                assert!(ok_name(&p.name), "{}", p.name);
                assert!(ok_desc(p.description.as_deref().unwrap_or("")), "{}.{}", c.name, p.name);
                assert!(fr(&p.description_localizations).is_some_and(|d| ok_desc(&d)), "{}.{}: French description", c.name, p.name);
            }
        }
        let names: Vec<_> = all().into_iter().map(|c| c.name.to_string()).collect();
        for n in ["link", "unlink", "account", "ticket", "close", "status", "setup"] {
            assert!(names.contains(&n.to_string()), "{n}");
        }
    }
}
