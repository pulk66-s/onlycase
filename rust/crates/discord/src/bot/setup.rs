//! `/setup`: puts the server in shape — roles, categories and channels (names, topics, order, permissions), the
//! server's own settings and AutoMod when the bot may change them, then the panels. Safe to run again: it creates what
//! is missing and brings back what drifted, and remembers the ids in `DiscordState` ("setup").
//!
//! It also runs by itself when the bot reaches the server and the layout changed since the last run
//! (`LAYOUT_VERSION`), so a deploy is enough to apply a new layout.

use std::collections::BTreeMap;

use poise::serenity_prelude as serenity;
use serde::{Deserialize, Serialize};
use serenity::{
    ChannelType, CreateChannel, EditChannel, EditGuild, EditRole, ExplicitContentFilter,
    PermissionOverwrite, PermissionOverwriteType, Permissions, RoleId, SystemChannelFlags, UserId,
    VerificationLevel,
};

use super::brand::{self, Tone};
use super::{panels, Context, Data, Error};
use crate::roles::ManagedRole;
use crate::store;

/// Bump when the layout below changes: the bot then applies it by itself at its next start.
pub const LAYOUT_VERSION: u32 = 2;
const LAYOUT_KEY: &str = "layout";
/// Bump when `guild_settings` changes; applied once the bot may (« Gérer le serveur »), even if granted later.
pub const SETTINGS_VERSION: u32 = 1;
const SETTINGS_KEY: &str = "guild-settings";

/// The channels of the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Chan {
    PublicCategory,
    CommunityCategory,
    StaffCategory,
    Welcome,
    Rules,
    Announcements,
    Devlog,
    Status,
    Faq,
    General,
    Support,
    Voice,
    Staff,
    ModLog,
    Console,
}

/// Who sees and writes in a channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Access {
    /// Everyone reads, only the bot (and the admins) write.
    ReadOnly,
    /// Linked members read and write.
    Members,
    /// Everyone reads; one writes only in one's own private thread (tickets the bot opens).
    Support,
    /// Linked members talk.
    Voice,
    /// The staff only.
    Staff,
    /// The server's owner and the bot only.
    Owner,
}

struct Spec {
    name: &'static str,
    /// Name of the first layout, to adopt a channel made by it.
    legacy: Option<&'static str>,
    parent: Option<Chan>,
    access: Access,
    topic: &'static str,
}

impl Chan {
    /// In display order: categories first, then the channels of each category in order.
    pub const ALL: [Chan; 15] = [
        Chan::PublicCategory,
        Chan::CommunityCategory,
        Chan::StaffCategory,
        Chan::Welcome,
        Chan::Rules,
        Chan::Announcements,
        Chan::Devlog,
        Chan::Status,
        Chan::Faq,
        Chan::General,
        Chan::Support,
        Chan::Voice,
        Chan::Staff,
        Chan::ModLog,
        Chan::Console,
    ];

    fn spec(self) -> Spec {
        let s = |name, legacy, parent, access, topic| Spec {
            name,
            legacy,
            parent,
            access,
            topic,
        };
        use Access::*;
        match self {
            Chan::PublicCategory => s("✦ OnlyCase", Some("OnlyCase"), None, ReadOnly, ""),
            Chan::CommunityCategory => s("💬 Communauté", None, None, Support, ""),
            Chan::StaffCategory => s("🛡️ Staff", Some("Staff OnlyCase"), None, Staff, ""),
            Chan::Welcome => s("👋・bienvenue", Some("bienvenue"), Some(Chan::PublicCategory), ReadOnly, "Bienvenue sur le serveur officiel d'OnlyCase ! Commence par les règles, puis relie ton compte."),
            Chan::Rules => s("📜・règles", Some("règles"), Some(Chan::PublicCategory), ReadOnly, "Les règles du serveur : à lire avant tout."),
            Chan::Announcements => s("📣・annonces", Some("annonces"), Some(Chan::PublicCategory), ReadOnly, "Les nouveautés d'OnlyCase, dès qu'elles sont disponibles."),
            Chan::Devlog => s("🛠️・devlog", Some("devlog"), Some(Chan::PublicCategory), ReadOnly, "Les coulisses : ce qui vient d'être livré (parfois pas encore activé)."),
            Chan::Status => s("📡・statut", Some("statut"), Some(Chan::PublicCategory), ReadOnly, "Disponibilité du site, vérifiée chaque minute : pannes et retours à la normale."),
            Chan::Faq => s("💡・faq", None, Some(Chan::PublicCategory), ReadOnly, "Les réponses aux questions les plus fréquentes."),
            Chan::General => s("💬・général", Some("général"), Some(Chan::CommunityCategory), Members, "Discussion entre membres. Aucune photo ni capture du site ici."),
            Chan::Support => s("🛟・support", Some("support"), Some(Chan::CommunityCategory), Support, "Choisis un sujet dans le menu : un fil privé s'ouvre avec l'équipe."),
            Chan::Voice => s("🔊 Vocal", None, Some(Chan::CommunityCategory), Voice, ""),
            Chan::Staff => s("🛡️・staff", Some("staff"), Some(Chan::StaffCategory), Staff, "Brouillons à publier, signalements, alertes."),
            Chan::ModLog => s("📋・mod-log", Some("mod-log"), Some(Chan::StaffCategory), Staff, "Journal des sanctions et des arrivées suspectes."),
            Chan::Console => s("🤖・console", None, Some(Chan::StaffCategory), Owner, "Ta console privée avec le bot : seuls toi et lui voyez ce salon. Tape / pour les commandes."),
        }
    }

    fn kind(self) -> ChannelType {
        match self {
            Chan::PublicCategory | Chan::CommunityCategory | Chan::StaffCategory => {
                ChannelType::Category
            }
            Chan::Voice => ChannelType::Voice,
            _ => ChannelType::Text,
        }
    }

    /// Position among its siblings (the order of `ALL`).
    fn position(self) -> u16 {
        let parent = self.spec().parent;
        Chan::ALL
            .iter()
            .filter(|c| c.spec().parent == parent)
            .position(|c| *c == self)
            .unwrap_or(0) as u16
    }
}

/// Ids of what /setup created.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Setup {
    /// Role name (`ManagedRole::name`) → role id.
    pub roles: BTreeMap<String, u64>,
    pub channels: BTreeMap<Chan, u64>,
}

impl Setup {
    pub fn role(&self, r: ManagedRole) -> Option<RoleId> {
        self.roles.get(&r.name()).map(|id| RoleId::new(*id))
    }

    pub fn channel(&self, c: Chan) -> Option<serenity::ChannelId> {
        self.channels
            .get(&c)
            .map(|id| serenity::ChannelId::new(*id))
    }

    /// `<#id>` of a channel, or its plain name before /setup.
    pub fn mention(&self, c: Chan) -> String {
        match self.channel(c) {
            Some(id) => format!("<#{id}>"),
            None => format!("#{}", c.spec().name),
        }
    }

    /// Managed role of a role id, if the bot manages it.
    pub fn managed(&self, id: RoleId) -> Option<ManagedRole> {
        ManagedRole::all()
            .into_iter()
            .find(|r| self.role(*r) == Some(id))
    }

    pub fn complete(&self) -> bool {
        ManagedRole::all().iter().all(|r| self.role(*r).is_some())
            && Chan::ALL.iter().all(|c| self.channel(*c).is_some())
    }
}

pub const STATE_KEY: &str = "setup";

struct Who {
    everyone: RoleId,
    member: RoleId,
    staff: RoleId,
    bot: UserId,
    owner: UserId,
}

fn overwrites(access: Access, w: &Who) -> Vec<PermissionOverwrite> {
    let view = Permissions::VIEW_CHANNEL | Permissions::READ_MESSAGE_HISTORY;
    let write = Permissions::SEND_MESSAGES
        | Permissions::SEND_MESSAGES_IN_THREADS
        | Permissions::ADD_REACTIONS;
    let threads = Permissions::CREATE_PUBLIC_THREADS | Permissions::CREATE_PRIVATE_THREADS;
    let voice =
        Permissions::CONNECT | Permissions::SPEAK | Permissions::STREAM | Permissions::USE_VAD;
    let role = |id: RoleId, allow: Permissions, deny: Permissions| PermissionOverwrite {
        allow,
        deny,
        kind: PermissionOverwriteType::Role(id),
    };
    let user = |id: UserId, allow: Permissions| PermissionOverwrite {
        allow,
        deny: Permissions::empty(),
        kind: PermissionOverwriteType::Member(id),
    };
    let mut v = match access {
        Access::ReadOnly => vec![role(w.everyone, view, write | threads)],
        Access::Members => vec![
            role(w.everyone, Permissions::empty(), view),
            role(w.member, view | write, Permissions::empty()),
            role(w.staff, view | write, Permissions::empty()),
        ],
        // Anyone may ask for help, linked or not (a minor can't link, but may need the team). Writing happens only in
        // the private threads the bot opens: a private thread shows only to the people added to it.
        Access::Support => vec![
            role(
                w.everyone,
                view | Permissions::SEND_MESSAGES_IN_THREADS,
                Permissions::SEND_MESSAGES | threads | Permissions::ADD_REACTIONS,
            ),
            role(w.staff, view | write, Permissions::empty()),
        ],
        // Discord refuses an overwrite that grants or denies a permission the bot lacks: only what it has (see the test).
        Access::Voice => vec![
            role(
                w.everyone,
                Permissions::empty(),
                Permissions::VIEW_CHANNEL | Permissions::CONNECT,
            ),
            role(w.member, view | voice, Permissions::empty()),
            role(
                w.staff,
                view | voice,
                Permissions::empty(),
            ),
        ],
        Access::Staff => vec![
            role(w.everyone, Permissions::empty(), view),
            role(w.staff, view | write, Permissions::empty()),
        ],
        Access::Owner => vec![
            role(w.everyone, Permissions::empty(), view),
            user(
                w.owner,
                view | write | Permissions::ATTACH_FILES | Permissions::EMBED_LINKS,
            ),
        ],
    };
    // The bot always sees and writes everywhere it manages, whatever the server's own permissions.
    v.push(user(
        w.bot,
        view | write
            | threads
            | Permissions::EMBED_LINKS
            | Permissions::ATTACH_FILES
            | Permissions::MANAGE_THREADS
            | Permissions::MANAGE_MESSAGES,
    ));
    v
}

fn role_look(r: ManagedRole) -> (u32, Permissions, bool) {
    match r {
        ManagedRole::Member => (brand::ACCENT, Permissions::empty(), false),
        ManagedRole::Creator => (brand::GOLD, Permissions::empty(), true),
        ManagedRole::Staff => (
            0xff5d73,
            Permissions::KICK_MEMBERS
                | Permissions::BAN_MEMBERS
                | Permissions::MODERATE_MEMBERS
                | Permissions::MANAGE_MESSAGES
                | Permissions::MANAGE_THREADS,
            true,
        ),
        ManagedRole::Level(_) => (brand::CYAN, Permissions::empty(), false),
    }
}

/// Roles and channels: creates what is missing, brings back what drifted. Returns a French summary of the changes.
pub async fn run_setup(ctx: &serenity::Context, data: &Data) -> Result<Vec<String>, Error> {
    let guild = serenity::GuildId::new(data.config.guild_id);
    let mut setup = data.setup.read().await.clone();
    let mut done = Vec::new();

    // Roles: keep the stored id while the role still exists, else find it by name, else create it; then its look.
    let existing_roles = guild.roles(&ctx.http).await?;
    for r in ManagedRole::all() {
        let name = r.name();
        let (colour, perms, hoist) = role_look(r);
        let look = || {
            EditRole::new()
                .name(&name)
                .colour(colour)
                .permissions(perms)
                .hoist(hoist)
                .mentionable(r == ManagedRole::Staff)
        };
        let current = setup
            .role(r)
            .and_then(|id| existing_roles.get(&id))
            .or_else(|| existing_roles.values().find(|role| role.name == name));
        let id = match current {
            Some(role) => {
                if role.colour.0 != colour || role.hoist != hoist || role.permissions != perms {
                    guild.edit_role(&ctx.http, role.id, look()).await?;
                    done.push(format!("rôle {name} remis en forme"));
                }
                role.id
            }
            None => {
                let role = guild.create_role(&ctx.http, look()).await?;
                done.push(format!("rôle {name} créé"));
                role.id
            }
        };
        setup.roles.insert(name, id.get());
    }

    let partial = guild.to_partial_guild(&ctx.http).await?;
    let who = Who {
        everyone: RoleId::new(guild.get()),
        member: setup.role(ManagedRole::Member).expect("created above"),
        staff: setup.role(ManagedRole::Staff).expect("created above"),
        bot: ctx.cache.current_user().id,
        owner: partial.owner_id,
    };

    let existing = guild.channels(&ctx.http).await?;
    for c in Chan::ALL {
        let spec = c.spec();
        let kind = c.kind();
        let parent_id = spec.parent.and_then(|p| setup.channel(p));
        let found = setup
            .channel(c)
            .and_then(|id| existing.get(&id))
            .or_else(|| {
                existing.values().find(|ch| {
                    ch.kind == kind
                        && (ch.name == spec.name || Some(ch.name.as_str()) == spec.legacy)
                        && (kind == ChannelType::Category || ch.parent_id == parent_id)
                })
            });
        let perms = overwrites(spec.access, &who);
        let id = match found {
            Some(ch) => {
                let mut edit = EditChannel::new();
                let mut changed = false;
                if ch.name != spec.name {
                    edit = edit.name(spec.name);
                    changed = true;
                }
                if kind == ChannelType::Text && ch.topic.as_deref().unwrap_or("") != spec.topic {
                    edit = edit.topic(spec.topic);
                    changed = true;
                }
                if kind != ChannelType::Category && ch.parent_id != parent_id {
                    edit = edit.category(parent_id);
                    changed = true;
                }
                if ch.position != c.position() {
                    edit = edit.position(c.position());
                    changed = true;
                }
                if !same_overwrites(&ch.permission_overwrites, &perms) {
                    edit = edit.permissions(perms);
                    changed = true;
                }
                if changed {
                    ch.id.edit(&ctx.http, edit).await?;
                    done.push(format!("{} remis en ordre", spec.name));
                }
                ch.id
            }
            None => {
                let mut b = CreateChannel::new(spec.name)
                    .kind(kind)
                    .permissions(perms)
                    .position(c.position());
                if let Some(p) = parent_id {
                    b = b.category(p);
                }
                if !spec.topic.is_empty() && kind == ChannelType::Text {
                    b = b.topic(spec.topic);
                }
                let ch = guild.create_channel(&ctx.http, b).await?;
                done.push(format!("{} créé", spec.name));
                ch.id
            }
        };
        setup.channels.insert(c, id.get());
    }

    store::put_state(&data.platform, STATE_KEY, &setup).await?;
    *data.setup.write().await = setup;
    Ok(done)
}

fn same_overwrites(a: &[PermissionOverwrite], b: &[PermissionOverwrite]) -> bool {
    let key = |o: &PermissionOverwrite| {
        let id = match o.kind {
            PermissionOverwriteType::Role(r) => r.get(),
            PermissionOverwriteType::Member(m) => m.get(),
            _ => 0,
        };
        (id, o.allow.bits(), o.deny.bits())
    };
    let mut a: Vec<_> = a.iter().map(key).collect();
    let mut b: Vec<_> = b.iter().map(key).collect();
    a.sort_unstable();
    b.sort_unstable();
    a == b
}

/// The server's own settings (icon, security, welcome messages) and AutoMod. Needs « Gérer le serveur »: without it,
/// says what is left to do instead of failing.
pub async fn guild_settings(ctx: &serenity::Context, data: &Data) -> Result<Vec<String>, Error> {
    let done = match apply_guild_settings(ctx, data).await? {
        Some(done) => {
            store::put_state(&data.platform, SETTINGS_KEY, &SETTINGS_VERSION).await?;
            done
        }
        None => vec!["il manque au bot la permission « Gérer le serveur » : icône, sécurité et AutoMod non appliqués (ils le seront dès qu'il l'aura)".into()],
    };
    Ok(done)
}

/// `None` if the bot may not change the server's settings.
async fn apply_guild_settings(ctx: &serenity::Context, data: &Data) -> Result<Option<Vec<String>>, Error> {
    let guild = serenity::GuildId::new(data.config.guild_id);
    let bot_id = ctx.cache.current_user().id;
    let me = guild.member(&ctx.http, bot_id).await?;
    let roles = guild.roles(&ctx.http).await?;
    let everyone = roles
        .get(&RoleId::new(guild.get()))
        .map(|r| r.permissions)
        .unwrap_or_default();
    let can = me
        .roles
        .iter()
        .filter_map(|r| roles.get(r))
        .fold(everyone, |p, r| p | r.permissions);
    if !can.contains(Permissions::MANAGE_GUILD) && !can.administrator() {
        return Ok(None);
    }
    let (welcome, modlog, staff_role) = {
        let s = data.setup.read().await;
        (
            s.channel(Chan::Welcome),
            s.channel(Chan::ModLog),
            s.role(ManagedRole::Staff),
        )
    };
    let mut done = Vec::new();
    let partial = guild.to_partial_guild(&ctx.http).await?;
    let icon = brand::AVATAR.attachment();
    let mut edit = EditGuild::new()
        .verification_level(VerificationLevel::Medium)
        .explicit_content_filter(Some(ExplicitContentFilter::All))
        .default_message_notifications(Some(serenity::DefaultMessageNotificationLevel::Mentions))
        // Discord's own « X joined » lines would double the bot's welcome card.
        .system_channel_id(welcome)
        .system_channel_flags(
            SystemChannelFlags::SUPPRESS_JOIN_NOTIFICATIONS
                | SystemChannelFlags::SUPPRESS_JOIN_NOTIFICATION_REPLIES
                | SystemChannelFlags::SUPPRESS_GUILD_REMINDER_NOTIFICATIONS,
        );
    // The owner's own icon, if any, stays.
    if partial.icon.is_none() {
        edit = edit.icon(Some(&icon));
        done.push("icône du serveur".to_string());
    }
    guild.edit(&ctx.http, edit).await?;
    done.push(
        "sécurité : vérification moyenne, contenu explicite filtré, notifications sur mention"
            .into(),
    );

    // AutoMod: one rule of each kind Discord allows, only if the server has none of that kind yet.
    use serenity::automod::{Action, EventType, KeywordPresetType, Trigger};
    let rules = guild.automod_rules(&ctx.http).await?;
    let has = |f: fn(&Trigger) -> bool| rules.iter().any(|r| f(&r.trigger));
    let actions = |msg: &str| {
        let mut a = vec![Action::BlockMessage {
            custom_message: Some(msg.to_string()),
        }];
        if let Some(c) = modlog {
            a.push(Action::Alert(c));
        }
        a
    };
    let mut wanted: Vec<(&str, Trigger, Vec<Action>)> = Vec::new();
    if !has(|t| matches!(t, Trigger::Spam)) {
        wanted.push((
            "OnlyCase · spam",
            Trigger::Spam,
            actions("Message bloqué : il ressemble à du spam."),
        ));
    }
    if !has(|t| matches!(t, Trigger::MentionSpam { .. })) {
        wanted.push((
            "OnlyCase · mentions en masse",
            Trigger::MentionSpam {
                mention_total_limit: 5,
            },
            actions("Trop de mentions dans un seul message."),
        ));
    }
    if !has(|t| matches!(t, Trigger::KeywordPreset { .. })) {
        wanted.push((
            "OnlyCase · contenu interdit",
            Trigger::KeywordPreset {
                presets: vec![KeywordPresetType::SexualContent, KeywordPresetType::Slurs],
                allow_list: vec![],
            },
            actions("Ce serveur est tout public : message bloqué."),
        ));
    }
    for (name, trigger, actions) in wanted {
        let b = serenity::EditAutoModRule::new()
            .name(name)
            .event_type(EventType::MessageSend)
            .trigger(trigger)
            .actions(actions)
            .enabled(true)
            .exempt_roles(staff_role);
        match guild.create_automod_rule(&ctx.http, b).await {
            Ok(_) => done.push(format!("AutoMod « {name} »")),
            Err(e) => tracing::warn!("automod {name}: {e}"),
        }
    }
    Ok(Some(done))
}

/// Applies the layout once per `LAYOUT_VERSION` (and whenever something is missing), then the panels and the profile.
/// Called when the bot reaches the server.
pub async fn ensure(ctx: &serenity::Context, data: &Data) -> Result<(), Error> {
    let _one_at_a_time = data.setup_lock.lock().await;
    let applied: Option<u32> = store::get_state(&data.platform, LAYOUT_KEY).await?;
    if applied != Some(LAYOUT_VERSION) || !data.setup.read().await.complete() {
        let done = run_setup(ctx, data).await?;
        tracing::info!("layout v{LAYOUT_VERSION} applied: {}", done.join(", "));
        store::put_state(&data.platform, LAYOUT_KEY, &LAYOUT_VERSION).await?;
    }
    // Separately: the permission may come after the layout (a second invite), and nobody has to think of /setup then.
    let settings: Option<u32> = store::get_state(&data.platform, SETTINGS_KEY).await?;
    if settings != Some(SETTINGS_VERSION) {
        match guild_settings(ctx, data).await {
            Ok(done) => tracing::info!("server settings: {}", done.join(", ")),
            Err(e) => tracing::warn!("server settings: {e}"),
        }
    }
    let posted = panels::publish_all(ctx, data).await?;
    if !posted.is_empty() {
        tracing::info!("panels: {}", posted.join(", "));
    }
    match brand::sync_profile(ctx, data).await {
        Ok(true) => tracing::info!("profile updated"),
        Ok(false) => {}
        Err(e) => tracing::warn!("profile: {e}"),
    }
    Ok(())
}

/// Met le serveur en ordre : rôles, salons, réglages, panneaux. Sans danger à relancer.
#[poise::command(
    slash_command,
    guild_only,
    default_member_permissions = "ADMINISTRATOR",
    ephemeral
)]
pub async fn setup(ctx: Context<'_>) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let data = ctx.data();
    let sctx = ctx.serenity_context();
    let (done, settings, panels) = {
        let _one_at_a_time = data.setup_lock.lock().await;
        let done = run_setup(sctx, data).await?;
        let settings = guild_settings(sctx, data).await?;
        store::put_state(&data.platform, LAYOUT_KEY, &LAYOUT_VERSION).await?;
        let panels = panels::publish_all(sctx, data).await?;
        (done, settings, panels)
    };
    // An embed field holds 1024 characters at most.
    let list = |v: &[String]| {
        if v.is_empty() {
            return "rien à changer".to_string();
        }
        let all = v
            .iter()
            .map(|s| format!("• {s}"))
            .collect::<Vec<_>>()
            .join("\n");
        if all.chars().count() <= 1000 {
            all
        } else {
            format!(
                "{}…\n({} changements en tout)",
                all.chars().take(960).collect::<String>(),
                v.len()
            )
        }
    };
    let e = brand::note(Tone::Ok, "Le serveur est en ordre.")
        .field("Rôles et salons", list(&done), false)
        .field("Réglages du serveur", list(&settings), false)
        .field("Panneaux", list(&panels), false);
    ctx.send(poise::CreateReply::default().embed(e).ephemeral(true))
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_is_consistent() {
        let names: std::collections::BTreeSet<_> =
            Chan::ALL.iter().map(|c| c.spec().name).collect();
        assert_eq!(names.len(), Chan::ALL.len(), "two channels share a name");
        for c in Chan::ALL {
            let spec = c.spec();
            // Discord lowercases text channel names and turns spaces into dashes: a name it would change would be
            // « fixed » again at every /setup.
            if c.kind() == ChannelType::Text {
                assert_eq!(spec.name, spec.name.to_lowercase(), "{c:?}");
                assert!(!spec.name.contains(' '), "{c:?}");
                assert!(spec.topic.chars().count() <= 1024, "{c:?}");
            }
            // Categories at the top level, everything else inside one.
            assert_eq!(
                spec.parent.is_none(),
                c.kind() == ChannelType::Category,
                "{c:?}"
            );
            if let Some(p) = spec.parent {
                assert_eq!(p.kind(), ChannelType::Category);
            }
        }
        let siblings = |c: Chan| {
            Chan::ALL
                .iter()
                .filter(|o| o.spec().parent == c.spec().parent && o.position() == c.position())
                .count()
        };
        assert!(
            Chan::ALL.iter().all(|c| siblings(*c) == 1),
            "two siblings share a position"
        );
    }

    #[test]
    fn only_the_owner_and_the_bot_see_the_console() {
        let w = Who {
            everyone: RoleId::new(1),
            member: RoleId::new(2),
            staff: RoleId::new(3),
            bot: UserId::new(4),
            owner: UserId::new(5),
        };
        let o = overwrites(Access::Owner, &w);
        let sees = |kind: PermissionOverwriteType| {
            o.iter()
                .any(|x| x.kind == kind && x.allow.contains(Permissions::VIEW_CHANNEL))
        };
        assert!(
            sees(PermissionOverwriteType::Member(UserId::new(5)))
                && sees(PermissionOverwriteType::Member(UserId::new(4)))
        );
        assert!(
            !sees(PermissionOverwriteType::Role(RoleId::new(3)))
                && !sees(PermissionOverwriteType::Role(RoleId::new(2)))
        );
        assert!(o
            .iter()
            .any(|x| x.kind == PermissionOverwriteType::Role(RoleId::new(1))
                && x.deny.contains(Permissions::VIEW_CHANNEL)));
        assert!(same_overwrites(
            &o,
            &o.iter().rev().cloned().collect::<Vec<_>>()
        ));
    }

    /// Discord answers « Missing Permissions » to an overwrite that grants or denies what the bot doesn't have itself
    /// (its role from the invite link, plus @everyone's defaults). What it has on the OnlyCase server, plus « Gérer le serveur ».
    #[test]
    fn overwrites_only_use_what_the_bot_has() {
        let has = Permissions::from_bits_truncate(2_249_590_425_775_703) | Permissions::MANAGE_GUILD;
        let w = Who { everyone: RoleId::new(1), member: RoleId::new(2), staff: RoleId::new(3), bot: UserId::new(4), owner: UserId::new(5) };
        for access in [Access::ReadOnly, Access::Members, Access::Support, Access::Voice, Access::Staff, Access::Owner] {
            for o in overwrites(access, &w) {
                assert!(has.contains(o.allow | o.deny), "{access:?}: {:?}", (o.allow | o.deny) - has);
            }
        }
        for r in ManagedRole::all() {
            assert!(has.contains(role_look(r).1), "{r:?}");
        }
    }

    #[test]
    fn support_is_open_to_all_but_written_only_in_threads() {
        let w = Who {
            everyone: RoleId::new(1),
            member: RoleId::new(2),
            staff: RoleId::new(3),
            bot: UserId::new(4),
            owner: UserId::new(5),
        };
        let o = overwrites(Access::Support, &w);
        let everyone = o
            .iter()
            .find(|x| x.kind == PermissionOverwriteType::Role(RoleId::new(1)))
            .unwrap();
        assert!(everyone
            .allow
            .contains(Permissions::VIEW_CHANNEL | Permissions::SEND_MESSAGES_IN_THREADS));
        assert!(everyone.deny.contains(
            Permissions::SEND_MESSAGES
                | Permissions::CREATE_PUBLIC_THREADS
                | Permissions::CREATE_PRIVATE_THREADS
        ));
    }
}
