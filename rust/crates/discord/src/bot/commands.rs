//! Slash commands and the « Report to staff » message menu, in English. Every answer about a member is ephemeral (only
//! they see it), and shown as an embed in the site's colours (`brand`).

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

/// The answer to /link and to the « Link my account » button.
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
                "Account linking isn't open yet: it's coming very soon!",
            ),
            vec![],
        ));
    }
    if let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? {
        let text = format!("Your Discord account is already linked to the OnlyCase account **{}**. To change it, type **/unlink** first.", l.username);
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
        .title("🔗 Link your OnlyCase account")
        .description("**1.** Click the button\n**2.** Sign in to OnlyCase if needed\n**3.** Confirm: your roles arrive right away")
        .field(
            "⏳ Valid for 15 minutes",
            "This link only works for you: don't share it.",
            false,
        );
    Ok((
        e,
        vec![CreateActionRow::Buttons(vec![CreateButton::new_link(
            data.config.link_url(&token),
        )
        .label("Link my OnlyCase account")
        .emoji('🔗')])],
    ))
}

/// Link your OnlyCase account to your Discord account.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral
)]
pub async fn link(ctx: Context<'_>) -> Result<(), Error> {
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

/// Unlink your Discord account from your OnlyCase account.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral
)]
pub async fn unlink(ctx: Context<'_>) -> Result<(), Error> {
    let id = ctx.author().id.to_string();
    let removed = store::unlink(&ctx.data().platform, &id).await?;
    sync::sync_one(ctx.serenity_context(), ctx.data(), &id).await?;
    if removed {
        tell(
            &ctx,
            Tone::Ok,
            "Done: your accounts are no longer linked and the OnlyCase roles were removed.",
        )
        .await
    } else {
        tell(
            &ctx,
            Tone::Info,
            "Your Discord account wasn't linked to any OnlyCase account.",
        )
        .await
    }
}

/// The answer to /account and to the « My account » button.
pub async fn account_answer(data: &Data, me: &User) -> Result<CreateEmbed, Error> {
    let Some(l) = store::linked_by_discord(&data.platform, &me.id.to_string()).await? else {
        return Ok(brand::note(
            Tone::Info,
            "No OnlyCase account is linked. Click « Link my account » or type **/link**.",
        ));
    };
    let rules = store::role_rules(&data.platform).await?;
    let wanted = roles::desired(&l.state, rules);
    let list = if wanted.is_empty() {
        "none yet".to_string()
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
        .title("👤 Your account")
        .field("OnlyCase account", format!("**{}**", l.username), true)
        .field("Roles", list, true);
    if !roles::in_good_standing(&l.state, rules) && !l.state.banned && !l.state.deleted {
        e = e.field(
            "🔓 One more step",
            "The members' channels open once your age is verified on OnlyCase (Profile → Verify my age).",
            false,
        );
    }
    Ok(e)
}

/// Your linked OnlyCase account and the roles it gives you.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral
)]
pub async fn account(ctx: Context<'_>) -> Result<(), Error> {
    let e = account_answer(ctx.data(), ctx.author()).await?;
    ctx.send(CreateReply::default().embed(e).ephemeral(true))
        .await?;
    Ok(())
}

/* ---------- Tickets ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, poise::ChoiceParameter)]
pub enum Category {
    #[name = "My account"]
    Account,
    #[name = "A bug"]
    Bug,
    #[name = "Creator"]
    Creator,
    #[name = "Report someone"]
    Report,
    #[name = "Something else"]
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
            Category::Account => "My account",
            Category::Bug => "A bug",
            Category::Creator => "Creator",
            Category::Report => "Report someone",
            Category::Other => "Something else",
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
            Category::Account => "Sign-in, linking, roles, age…",
            Category::Bug => "Something doesn't work as it should",
            Category::Creator => "Becoming a creator, publishing a collection…",
            Category::Report => "A member breaks the rules",
            Category::Other => "A question, an idea, a remark",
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
    ) -> Result<Result<ChannelId, String>, Error> {
    if subject.chars().count() < 3 {
        return Ok(Err("Describe your issue in a few words.".into()));
    }
    if store::open_tickets_of(&data.platform, &me.id.to_string()).await? >= MAX_OPEN_TICKETS {
        return Ok(Err("You already have open tickets: answer in those, or close them with **/close**."
            .into()));
    }
    let (support, staff_role) = {
        let s = data.setup.read().await;
        (s.channel(Chan::Support), s.role(ManagedRole::Staff))
    };
    let Some(support) = support else {
        return Ok(Err("Support isn't set up yet.".into()));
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
        .unwrap_or_else(|| "The team".into());
    let e = brand::card(data, brand::OK)
        .author(CreateEmbedAuthor::new(me.display_name()).icon_url(me.face()))
        .title(format!("{} {}", cat.emoji(), cat.label()))
        .description(format!("> {subject}\n\n{staff} will answer here as soon as possible. Add every useful detail: what you were doing, what happened, since when."))
        .field(
            "🔐 Safety",
            "Never send your password, a sign-in code or payment details, not even to the team. For a payment, use the site's help.",
            false,
        )
        .field(
            "✅ Solved?",
            "Close the ticket with **/close**.",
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
    Ok(Ok(thread.id))
}

/// « Your ticket is open: <#…> ».
pub fn ticket_opened(thread: ChannelId) -> String {
    format!("Your ticket is open: {}. The team will answer you there.", thread.mention())
}

/// Open a private thread with the OnlyCase team.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral
)]
pub async fn ticket(
    ctx: Context<'_>,
    #[description = "What is it about?"]
    category: Category,
    #[description = "In a few words"]
    #[max_length = 90]
    subject: String,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    match open_ticket(
        ctx.serenity_context(),
        ctx.data(),
        ctx.author(),
        category,
        subject.trim(),
    )
    .await?
    {
        Ok(thread) => tell(&ctx, Tone::Ok, ticket_opened(thread)).await,
        Err(why) => tell(&ctx, Tone::No, why).await,
    }
}

/// Close the ticket you're writing in.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral
)]
pub async fn close(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let channel = ctx.channel_id();
    let Some(t) = store::ticket_by_thread(&data.platform, &channel.to_string()).await? else {
        return tell(&ctx, Tone::No, "Type this command inside a ticket.").await;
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
            "Only the ticket's author and the team can close it.",
        )
        .await;
    }
    if !store::close_ticket(&data.platform, &t.thread_id, &me.to_string()).await? {
        return tell(&ctx, Tone::Info, "This ticket is already closed.").await;
    }
    tell(&ctx, Tone::Ok, "Ticket closed.").await?;
    // The author and the team read it: both languages.
    let e = brand::card(data, brand::DEEP)
        .description(String::from(&format!("🔒 Ticket closed by {}. Thanks, and see you soon!", me.mention())))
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
        .field("Reason", reason, false)
        .field(
            "A question?",
            String::from("Answer calmly by opening a ticket in the server's support channel."),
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

fn refuse_target(ctx: &Context<'_>, user: &User) -> Option<&'static str> {
    if user.bot {
        Some("A bot can't be sanctioned.")
    } else if user.id == ctx.author().id {
        Some("You can't sanction yourself.")
    } else {
        None
    }
}

fn dm_note(sent: bool) -> &'static str {
    match sent {
        true => " The member was told in a private message.",
        false => " Their private messages are closed: they weren't told.",
    }
}

/// Warn a member (private message and log).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn warn(
    ctx: Context<'_>,
    #[description = "The member"]
    member: User,
    #[description = "Why"]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &member) {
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
        "⚠️ Warning on the OnlyCase server",
        &reason,
    )
    .await;
    log(&ctx, brand::WARN, "⚠️ Warning", &member, &reason, None).await;
    tell(
        &ctx,
        Tone::Ok,
        format!("{}{}", "Warning recorded.", dm_note(dm)),
    )
    .await
}

/// Time a member out (they can no longer write or speak).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn timeout(
    ctx: Context<'_>,
    #[description = "The member"]
    member: User,
    #[description = "Length: 10m, 2h, 1d, 1w (28 days at most)"]
    length: String,
    #[description = "Why"]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &member) {
        return tell(&ctx, Tone::No, r).await;
    }
    let Some(minutes) = parse_duration(&length) else {
        return tell(
            &ctx,
            Tone::No,
            "Invalid length: for example 10m, 2h, 1d or 1w (28 days at most).",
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
        &format!("⏸️ Timed out of the OnlyCase server for {}", crate::text::minutes(minutes)),
        &reason,
    )
    .await;
    log(&ctx, brand::WARN, "⏸️ Timeout", &member, &reason, Some(crate::text::minutes(minutes))).await;
    let done = format!("{} is timed out for {}.", member.name, crate::text::minutes(minutes));
    tell(&ctx, Tone::Ok, format!("{done}{}", dm_note(dm))).await
}

/// Kick a member from the server (they can come back).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "KICK_MEMBERS"
)]
pub async fn kick(
    ctx: Context<'_>,
    #[description = "The member"]
    member: User,
    #[description = "Why"]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &member) {
        return tell(&ctx, Tone::No, r).await;
    }
    let dm = notify(
        &ctx,
        &member,
        brand::ERR,
        "👢 Kicked from the OnlyCase server",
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
    let done = format!("{} is kicked.", member.name);
    tell(&ctx, Tone::Ok, format!("{done}{}", dm_note(dm))).await
}

/// Ban a member from the Discord server (not from the site).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "BAN_MEMBERS"
)]
pub async fn ban(
    ctx: Context<'_>,
    #[description = "The member"]
    member: User,
    #[description = "Why"]
    #[max_length = 500]
    reason: String,
    #[description = "Also delete their messages of the last 24 h"]
    delete_messages: Option<bool>,
) -> Result<(), Error> {
    if let Some(r) = refuse_target(&ctx, &member) {
        return tell(&ctx, Tone::No, r).await;
    }
    let dm = notify(
        &ctx,
        &member,
        brand::ERR,
        "🔨 Banned from the OnlyCase Discord server",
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
    let done = format!("{} is banned from the Discord server. Their OnlyCase account isn't touched.", member.name);
    tell(&ctx, Tone::Ok, format!("{done}{}", dm_note(dm))).await
}

/// Lift a member's Discord ban.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "BAN_MEMBERS"
)]
pub async fn unban(
    ctx: Context<'_>,
    #[description = "The account (its id or @mention)"]
    member: User,
    #[description = "Why"]
    #[max_length = 500]
    reason: String,
) -> Result<(), Error> {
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
    let done = format!("{} is no longer banned.", member.name);
    tell(&ctx, Tone::Ok, done).await
}

/// A member's sanction history, and their OnlyCase account if they linked one.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn sanctions(
    ctx: Context<'_>,
    #[description = "The member"]
    member: User,
) -> Result<(), Error> {
    let p = &ctx.data().platform;
    let list = store::sanctions(p, &member.id.to_string(), 15).await?;
    let account = match store::linked_by_discord(p, &member.id.to_string()).await? {
        Some(l) => format!(
            "**{}**{}",
            l.username,
            if l.state.banned {
                " · banned on the site"
            } else {
                ""
            }
        ),
        None => "no linked account".into(),
    };
    let history = if list.is_empty() {
        "No sanction.".to_string()
    } else {
        list.iter()
            .map(|s| {
                let by = s
                    .moderator_id
                    .as_ref()
                    .map(|m| format!("<@{m}>"))
                    .unwrap_or_else(|| "the bot".into());
                let length = s
                    .duration_minutes
                    .map(|m| format!(" ({})", crate::text::minutes(m as i64)))
                    .unwrap_or_default();
                format!(
                    "• <t:{}:d> **{}**{length} {} {by}: {}",
                    s.created_at.and_utc().timestamp(),
                    store::SanctionKind::label(&s.kind),
                    "by",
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
        .field("OnlyCase account", account, false)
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
    ephemeral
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
    tell(&ctx, Tone::Ok, "Thanks, the team has been told.").await
}

/// The bot's state: linked accounts, pending drafts, incident, flag.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    default_member_permissions = "MODERATE_MEMBERS"
)]
pub async fn status(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    let p = &data.platform;
    let links = store::count_links(p).await?;
    let drafts = store::count_pending_drafts(p).await?;
    let flag = p.flags.is_enabled(platform::Flag::Discord).await?;
    let health: Option<crate::health::Health> =
        store::get_state(p, super::panels::HEALTH_KEY).await?;
    let (colour, site) = match health.and_then(|h| h.incident_since) {
        Some(since) => (brand::ERR, format!("🔴 {} <t:{since}:R>", "down since")),
        None => (brand::OK, "🟢 up".into()),
    };
    let setup = if data.setup.read().await.complete() {
        "✅ in place"
    } else {
        "⚠️ incomplete: run /setup"
    };
    let e = CreateEmbed::new()
        .colour(colour)
        .title("🩺 Bot status")
        .field("Site", site, true)
        .field("Linked accounts", format!("**{links}**"), true)
        .field("Pending drafts", format!("**{drafts}**"), true)
        .field(
            "Flag `discord`",
            if flag {
                "🟢 on"
            } else {
                "⚪ off (linking closed)"
            },
            true,
        )
        .field("Channels and roles", setup, true)
        .field(
            "GitHub webhook",
            if data.config.github_secret.is_some() {
                "✅ set up"
            } else {
                "⚪ not set up"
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
        super::game::play(),
        super::game::showcase(),
        close(),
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
            assert!(c.hint().chars().count() <= 100 && c.label().chars().count() <= 100);
        }
        assert_eq!(Category::from_code("nope"), None);
    }

    /// Discord refuses the whole registration if one name or description breaks its rules: names lowercase (slash
    /// commands), 1–32 characters, descriptions 1–100. English only: no command has another language's name.
    #[test]
    fn commands_are_english_and_valid() {
        let ok_name = |n: &str| (1..=32).contains(&n.chars().count()) && n.chars().all(|c| c.is_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
        let ok_desc = |d: &str| (1..=100).contains(&d.chars().count());
        for c in all() {
            assert!(c.name_localizations.is_empty() && c.description_localizations.is_empty(), "{}: localized", c.name);
            if c.context_menu_action.is_some() {
                continue;
            }
            assert!(ok_name(&c.name), "{}", c.name);
            assert!(ok_desc(c.description.as_deref().unwrap_or("")), "{}", c.name);
            for p in &c.parameters {
                assert!(ok_name(&p.name), "{}", p.name);
                assert!(ok_desc(p.description.as_deref().unwrap_or("")), "{}.{}", c.name, p.name);
                assert!(p.description_localizations.is_empty() && p.choices.iter().all(|ch| ch.localizations.is_empty()), "{}.{}: localized", c.name, p.name);
            }
        }
        let names: Vec<_> = all().into_iter().map(|c| c.name.to_string()).collect();
        for n in ["link", "unlink", "account", "ticket", "close", "status", "setup", "play", "showcase"] {
            assert!(names.contains(&n.to_string()), "{n}");
        }
    }
}
