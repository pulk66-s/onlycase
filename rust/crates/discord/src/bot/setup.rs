//! `/setup`: puts the server in shape — roles, categories and channels (names, topics, order, permissions), the
//! server's own settings (Community mode, welcome screen, AutoMod) when the bot may change them, then the panels. Safe
//! to run again: it creates what is missing and brings back what drifted, and remembers the ids in `DiscordState`
//! ("setup").
//!
//! It also runs by itself when the bot reaches the server and the layout changed since the last run
//! (`LAYOUT_VERSION`), so a deploy is enough to apply a new layout.

use std::collections::BTreeMap;

use poise::serenity_prelude as serenity;
use serde::{Deserialize, Serialize};
use serenity::{
    ChannelType, CreateChannel, CreateForumTag, CreateGuildWelcomeChannel, EditChannel, EditGuild, EditGuildWelcomeScreen, EditRole, ExplicitContentFilter,
    ForumEmoji, GuildChannel, GuildWelcomeChannelEmoji, PermissionOverwrite, PermissionOverwriteType, Permissions, RoleId, SystemChannelFlags, UserId,
    VerificationLevel,
};

use super::brand::{self, Tone};
use super::{panels, Context, Data, Error};
use crate::roles::ManagedRole;
use crate::store;

/// Bump when the layout below changes: the bot then applies it by itself at its next start.
pub const LAYOUT_VERSION: u32 = 4;
const LAYOUT_KEY: &str = "layout";
/// Bump when `guild_settings` changes; applied once the bot may (« Gérer le serveur »), even if granted later.
pub const SETTINGS_VERSION: u32 = 2;
const SETTINGS_KEY: &str = "guild-settings";

/// The server's description (Community mode).
pub const DESCRIPTION: &str = "Le serveur officiel d'OnlyCase : nouveautés, entraide et coulisses du projet.";

/// The channels of the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Chan {
    PublicCategory,
    CommunityCategory,
    BotsCategory,
    VoiceCategory,
    StaffCategory,
    Welcome,
    Rules,
    RolesPicker,
    Announcements,
    Devlog,
    Status,
    Faq,
    General,
    Introductions,
    Suggestions,
    Lounge,
    Support,
    Commands,
    Games,
    Voice,
    VoiceGames,
    Stage,
    Staff,
    ModLog,
    DiscordUpdates,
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
    /// Everyone reads and uses the slash commands; linked members also write.
    Commands,
    /// Linked members talk.
    Voice,
    /// Linked members listen and ask to speak; the staff speaks.
    Stage,
    /// The staff only.
    Staff,
    /// The server's owner and the bot only.
    Owner,
}

struct Spec {
    name: &'static str,
    /// Names of earlier layouts, to adopt a channel made by them.
    legacy: &'static [&'static str],
    parent: Option<Chan>,
    access: Access,
    topic: &'static str,
}

impl Chan {
    /// In display order: categories first, then the channels of each category in order.
    pub const ALL: [Chan; 26] = [
        Chan::PublicCategory,
        Chan::CommunityCategory,
        Chan::BotsCategory,
        Chan::VoiceCategory,
        Chan::StaffCategory,
        Chan::Welcome,
        Chan::Rules,
        Chan::RolesPicker,
        Chan::Announcements,
        Chan::Devlog,
        Chan::Status,
        Chan::Faq,
        Chan::General,
        Chan::Introductions,
        Chan::Suggestions,
        Chan::Lounge,
        Chan::Support,
        Chan::Commands,
        Chan::Games,
        Chan::Voice,
        Chan::VoiceGames,
        Chan::Stage,
        Chan::Staff,
        Chan::ModLog,
        Chan::DiscordUpdates,
        Chan::Console,
    ];

    fn spec(self) -> Spec {
        let s = |name, legacy, parent, access, topic| Spec { name, legacy, parent, access, topic };
        use Access as A;
        use Chan::*;
        let (p, c, b, v, st) = (Some(PublicCategory), Some(CommunityCategory), Some(BotsCategory), Some(VoiceCategory), Some(StaffCategory));
        match self {
            PublicCategory => s("✦ OnlyCase", &["OnlyCase"], None, A::ReadOnly, ""),
            CommunityCategory => s("💬 Communauté", &[], None, A::Support, ""),
            BotsCategory => s("🤖 Bots", &[], None, A::Commands, ""),
            VoiceCategory => s("🔊 Vocal", &[], None, A::Voice, ""),
            StaffCategory => s("🛡️ Staff", &["Staff OnlyCase"], None, A::Staff, ""),
            Welcome => s("👋・bienvenue", &["bienvenue"], p, A::ReadOnly, "Bienvenue sur le serveur officiel d'OnlyCase ! Commence par les règles, puis relie ton compte."),
            Rules => s("📜・règles", &["règles"], p, A::ReadOnly, "Les règles du serveur : à lire avant tout."),
            RolesPicker => s("🎭・rôles", &[], p, A::ReadOnly, "Choisis les notifications que tu veux recevoir : un clic pour activer, un autre pour couper."),
            Announcements => s("📣・annonces", &["annonces"], p, A::ReadOnly, "Les nouveautés d'OnlyCase, dès qu'elles sont disponibles. Clique sur « Suivre » pour les recevoir sur ton serveur."),
            Devlog => s("🛠️・devlog", &["devlog"], p, A::ReadOnly, "Les coulisses : ce qui vient d'être livré (parfois pas encore activé)."),
            Status => s("📡・statut", &["statut"], p, A::ReadOnly, "Disponibilité du site, vérifiée chaque minute : pannes et retours à la normale."),
            Faq => s("💡・faq", &[], p, A::ReadOnly, "Les réponses aux questions les plus fréquentes."),
            General => s("💬・général", &["général"], c, A::Members, "Discussion entre membres. Aucune photo ni capture du site ici."),
            Introductions => s("🙋・présentations", &[], c, A::Members, "Présente-toi : d'où tu viens, ce que tu collectionnes, ce qui t'amène ici."),
            Suggestions => s(
                "💡・suggestions",
                &[],
                c,
                A::Members,
                "Une idée pour OnlyCase ou pour le serveur ? Un post par idée, avec un titre clair. Vote avec 👍 pour celles que tu aimes : l'équipe les lit toutes et met à jour leur étiquette.",
            ),
            Lounge => s("😄・détente", &[], c, A::Members, "Hors sujet, blagues et bonne humeur. Les règles valent ici aussi."),
            Support => s("🛟・support", &["support"], c, A::Support, "Choisis un sujet dans le menu : un fil privé s'ouvre avec l'équipe."),
            Commands => s("🤖・commandes", &[], b, A::Commands, "Les commandes du bot OnlyCase et des autres bots : /lier, /moncompte, /ticket…"),
            Games => s("🎲・jeux", &[], b, A::Members, "Les jeux des bots du serveur."),
            Voice => s("🔊 Discussion", &["🔊 Vocal"], v, A::Voice, ""),
            VoiceGames => s("🎮 Jeux", &[], v, A::Voice, ""),
            Stage => s("🎤 Scène", &[], v, A::Stage, "Événements, sessions questions-réponses et annonces en direct."),
            Staff => s("🛡️・staff", &["staff"], st, A::Staff, "Brouillons à publier, signalements, alertes."),
            ModLog => s("📋・mod-log", &["mod-log"], st, A::Staff, "Journal des sanctions, des alertes AutoMod et des arrivées suspectes."),
            DiscordUpdates => s("🔔・discord", &[], st, A::Staff, "Les messages de Discord pour les modérateurs du serveur (mode Communauté)."),
            Console => s("🤖・console", &[], st, A::Owner, "Ta console privée avec le bot : seuls toi et lui voyez ce salon. Tape / pour les commandes."),
        }
    }

    /// The channel's type. Announcement channels, forums and stages need the Community mode: before it, #annonces is a
    /// plain text channel and the others wait.
    fn kind(self, community: bool) -> Option<ChannelType> {
        use Chan::*;
        Some(match self {
            PublicCategory | CommunityCategory | BotsCategory | VoiceCategory | StaffCategory => ChannelType::Category,
            Voice | VoiceGames => ChannelType::Voice,
            Announcements if community => ChannelType::News,
            Suggestions if community => ChannelType::Forum,
            Stage if community => ChannelType::Stage,
            Suggestions | Stage => return None,
            _ => ChannelType::Text,
        })
    }

    /// Position among its siblings (the order of `ALL`).
    fn position(self) -> u16 {
        let parent = self.spec().parent;
        Chan::ALL.iter().filter(|c| c.spec().parent == parent).position(|c| *c == self).unwrap_or(0) as u16
    }
}

/// Roles the bot manages besides those that follow the OnlyCase account: notifications members choose, and the bots'
/// own section of the member list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Extra {
    Announcements,
    Devlog,
    Status,
    Events,
    Bots,
}

impl Extra {
    pub const ALL: [Extra; 5] = [Extra::Announcements, Extra::Devlog, Extra::Status, Extra::Events, Extra::Bots];
    /// The roles members pick in #rôles.
    pub const NOTIFICATIONS: [Extra; 4] = [Extra::Announcements, Extra::Devlog, Extra::Status, Extra::Events];

    pub fn name(self) -> &'static str {
        match self {
            Extra::Announcements => "🔔 Annonces",
            Extra::Devlog => "🛠️ Devlog",
            Extra::Status => "📡 Statut",
            Extra::Events => "🎉 Événements",
            Extra::Bots => "🤖 Bots",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Extra::Announcements => "announcements",
            Extra::Devlog => "devlog",
            Extra::Status => "status",
            Extra::Events => "events",
            Extra::Bots => "bots",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        Self::NOTIFICATIONS.into_iter().find(|e| e.key() == key)
    }

    /// What the role brings, for the #rôles panel.
    pub fn hint(self) -> &'static str {
        match self {
            Extra::Announcements => "une mention à chaque nouveauté d'OnlyCase",
            Extra::Devlog => "une mention à chaque livraison du devlog",
            Extra::Status => "une mention quand le site tombe et quand il revient",
            Extra::Events => "une mention pour les événements et les sessions en direct",
            Extra::Bots => "",
        }
    }

    pub fn emoji(self) -> char {
        match self {
            Extra::Announcements => '🔔',
            Extra::Devlog => '🛠',
            Extra::Status => '📡',
            Extra::Events => '🎉',
            Extra::Bots => '🤖',
        }
    }

    /// (colour, shown apart in the member list). Notification roles have no colour: they must not repaint names.
    fn look(self) -> (u32, bool) {
        match self {
            Extra::Bots => (0x99aab5, true),
            _ => (0, false),
        }
    }
}

/// Ids of what /setup created.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Setup {
    /// Role name (`ManagedRole::name`, `Extra::name`) → role id.
    pub roles: BTreeMap<String, u64>,
    pub channels: BTreeMap<Chan, u64>,
}

impl Setup {
    pub fn role(&self, r: ManagedRole) -> Option<RoleId> {
        self.roles.get(&r.name()).map(|id| RoleId::new(*id))
    }

    pub fn extra(&self, e: Extra) -> Option<RoleId> {
        self.roles.get(e.name()).map(|id| RoleId::new(*id))
    }

    pub fn channel(&self, c: Chan) -> Option<serenity::ChannelId> {
        self.channels.get(&c).map(|id| serenity::ChannelId::new(*id))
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
        ManagedRole::all().into_iter().find(|r| self.role(*r) == Some(id))
    }

    pub fn complete(&self) -> bool {
        ManagedRole::all().iter().all(|r| self.role(*r).is_some())
            && Extra::ALL.iter().all(|e| self.extra(*e).is_some())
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
    let write = Permissions::SEND_MESSAGES | Permissions::SEND_MESSAGES_IN_THREADS | Permissions::ADD_REACTIONS;
    let threads = Permissions::CREATE_PUBLIC_THREADS | Permissions::CREATE_PRIVATE_THREADS;
    let voice = Permissions::CONNECT | Permissions::SPEAK | Permissions::STREAM | Permissions::USE_VAD;
    let none = Permissions::empty();
    let voice_mod = Permissions::MUTE_MEMBERS | Permissions::MOVE_MEMBERS;
    let role = |id: RoleId, allow: Permissions, deny: Permissions| PermissionOverwrite { allow, deny, kind: PermissionOverwriteType::Role(id) };
    let user = |id: UserId, allow: Permissions| PermissionOverwrite { allow, deny: Permissions::empty(), kind: PermissionOverwriteType::Member(id) };
    // Discord refuses an overwrite that grants or denies a permission the bot lacks: only what it has (see the test).
    let mut v = match access {
        Access::ReadOnly => vec![role(w.everyone, view, write | threads)],
        Access::Members => vec![role(w.everyone, none, view), role(w.member, view | write, none), role(w.staff, view | write, none)],
        // Anyone may ask for help, linked or not (a minor can't link, but may need the team). Writing happens only in
        // the private threads the bot opens: a private thread shows only to the people added to it.
        Access::Support => vec![
            role(w.everyone, view | Permissions::SEND_MESSAGES_IN_THREADS, Permissions::SEND_MESSAGES | threads | Permissions::ADD_REACTIONS),
            role(w.staff, view | write, none),
        ],
        // /lier must be reachable before linking: everyone uses the commands here, only members chat.
        Access::Commands => vec![
            role(w.everyone, view | Permissions::USE_APPLICATION_COMMANDS, Permissions::SEND_MESSAGES | threads),
            role(w.member, view | write, none),
            role(w.staff, view | write, none),
        ],
        // The staff moderates voice and the stage (mute, move, invite to speak): possible since the bot is Administrator.
        Access::Voice => vec![role(w.everyone, none, Permissions::VIEW_CHANNEL | Permissions::CONNECT), role(w.member, view | voice, none), role(w.staff, view | voice | voice_mod, none)],
        Access::Stage => vec![
            role(w.everyone, none, Permissions::VIEW_CHANNEL | Permissions::CONNECT),
            role(w.member, view | Permissions::CONNECT | Permissions::REQUEST_TO_SPEAK, none),
            role(w.staff, view | voice | voice_mod | Permissions::REQUEST_TO_SPEAK, none),
        ],
        Access::Staff => vec![role(w.everyone, none, view), role(w.staff, view | write, none)],
        Access::Owner => vec![role(w.everyone, none, view), user(w.owner, view | write | Permissions::ATTACH_FILES | Permissions::EMBED_LINKS)],
    };
    // The bot always sees and writes everywhere it manages, whatever the server's own permissions. Connect too: Discord
    // answers « Missing Access » to any change of a voice channel by someone who may not connect to it.
    v.push(user(
        w.bot,
        view | write | threads | Permissions::EMBED_LINKS | Permissions::ATTACH_FILES | Permissions::MANAGE_THREADS | Permissions::MANAGE_MESSAGES | Permissions::CONNECT,
    ));
    v
}

fn role_look(r: ManagedRole) -> (u32, Permissions, bool) {
    match r {
        ManagedRole::Member => (brand::ACCENT, Permissions::empty(), false),
        ManagedRole::Creator => (brand::GOLD, Permissions::empty(), true),
        ManagedRole::Staff => (
            0xff5d73,
            Permissions::KICK_MEMBERS | Permissions::BAN_MEMBERS | Permissions::MODERATE_MEMBERS | Permissions::MANAGE_MESSAGES | Permissions::MANAGE_THREADS,
            true,
        ),
        ManagedRole::Level(_) => (brand::CYAN, Permissions::empty(), false),
    }
}

/// The forum's tags: members pick the first two, the staff sets the others.
fn suggestion_tags() -> Vec<CreateForumTag> {
    [("Idée", '💡', false), ("Bug", '🐞', false), ("En cours", '🛠', true), ("Adoptée", '✅', true), ("Refusée", '❌', true)]
        .into_iter()
        .map(|(name, emoji, moderated)| CreateForumTag::new(name).emoji(emoji).moderated(moderated))
        .collect()
}

async fn has_community(ctx: &serenity::Context, guild: serenity::GuildId) -> Result<bool, Error> {
    Ok(guild.to_partial_guild(&ctx.http).await?.features.iter().any(|f| f == "COMMUNITY"))
}

/// Roles and channels: creates what is missing, brings back what drifted. Returns a French summary of the changes.
pub async fn run_setup(ctx: &serenity::Context, data: &Data) -> Result<Vec<String>, Error> {
    let guild = serenity::GuildId::new(data.config.guild_id);
    let mut setup = data.setup.read().await.clone();
    let mut done = Vec::new();

    // Roles: keep the stored id while the role still exists, else find it by name, else create it; then its look.
    let existing_roles = guild.roles(&ctx.http).await?;
    let wanted: Vec<(String, u32, Permissions, bool, bool)> = ManagedRole::all()
        .into_iter()
        .map(|r| {
            let (colour, perms, hoist) = role_look(r);
            (r.name(), colour, perms, hoist, r == ManagedRole::Staff)
        })
        .chain(Extra::ALL.into_iter().map(|e| {
            let (colour, hoist) = e.look();
            (e.name().to_string(), colour, Permissions::empty(), hoist, false)
        }))
        .collect();
    for (name, colour, perms, hoist, mentionable) in wanted {
        let look = || EditRole::new().name(&name).colour(colour).permissions(perms).hoist(hoist).mentionable(mentionable);
        let current =
            setup.roles.get(&name).map(|id| RoleId::new(*id)).and_then(|id| existing_roles.get(&id)).or_else(|| existing_roles.values().find(|role| role.name == name));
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
    let community = partial.features.iter().any(|f| f == "COMMUNITY");
    let bot = ctx.cache.current_user().id;
    let who = Who {
        everyone: RoleId::new(guild.get()),
        member: setup.role(ManagedRole::Member).expect("created above"),
        staff: setup.role(ManagedRole::Staff).expect("created above"),
        bot,
        owner: partial.owner_id,
    };

    let existing = guild.channels(&ctx.http).await?;
    // Text and announcement channels convert into each other: same channel, other type.
    let same_family = |a: ChannelType, b: ChannelType| a == b || matches!((a, b), (ChannelType::Text, ChannelType::News) | (ChannelType::News, ChannelType::Text));
    for c in Chan::ALL {
        let Some(kind) = c.kind(community) else { continue };
        let spec = c.spec();
        let parent_id = spec.parent.and_then(|p| setup.channel(p));
        let found: Option<&GuildChannel> = setup.channel(c).and_then(|id| existing.get(&id)).or_else(|| {
            existing.values().find(|ch| {
                same_family(ch.kind, kind)
                    && (ch.name == spec.name || spec.legacy.contains(&ch.name.as_str()))
                    && (kind == ChannelType::Category || spec.legacy.contains(&ch.name.as_str()) || ch.parent_id == parent_id)
            })
        });
        let perms = overwrites(spec.access, &who);
        let has_topic = matches!(kind, ChannelType::Text | ChannelType::News | ChannelType::Forum | ChannelType::Stage) && !spec.topic.is_empty();
        let mut kept = None;
        if let Some(ch) = found {
                let mut edit = EditChannel::new();
                let mut changed = false;
                if ch.name != spec.name {
                    edit = edit.name(spec.name);
                    changed = true;
                }
                if ch.kind != kind && same_family(ch.kind, kind) {
                    edit = edit.kind(kind);
                    changed = true;
                }
                if has_topic && kind != ChannelType::Stage && ch.topic.as_deref().unwrap_or("") != spec.topic {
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
                    edit = edit.permissions(perms.clone());
                    changed = true;
                }
                if kind == ChannelType::Forum && ch.available_tags.is_empty() {
                    edit = edit.available_tags(suggestion_tags()).default_reaction_emoji(Some(ForumEmoji::Name("👍".into())));
                    changed = true;
                }
                kept = Some(ch.id);
                if changed {
                    match ch.id.edit(&ctx.http, edit).await {
                        Ok(_) => done.push(format!("{} remis en ordre", spec.name)),
                        // A channel the bot no longer reaches (made by an earlier layout that locked it out): make a
                        // new one rather than stop the whole layout; the old one is for a human to delete.
                        Err(e) if is_missing_access(&e) => {
                            tracing::warn!("{} ({}) unreachable: {e}", ch.name, ch.id);
                            done.push(format!("« {} » est inaccessible au bot : remplacé, l'ancien est à supprimer à la main", ch.name));
                            kept = None;
                        }
                        Err(e) => return Err(e.into()),
                    }
                }
        }
        let id = match kept {
            Some(id) => id,
            None => {
                let mut b = CreateChannel::new(spec.name).kind(kind).permissions(perms).position(c.position());
                if let Some(p) = parent_id {
                    b = b.category(p);
                }
                if has_topic && kind != ChannelType::Stage {
                    b = b.topic(spec.topic);
                }
                let ch = guild.create_channel(&ctx.http, b).await?;
                // Forum tags take ids Discord gives: set them once the forum exists.
                if kind == ChannelType::Forum {
                    ch.id.edit(&ctx.http, EditChannel::new().available_tags(suggestion_tags()).default_reaction_emoji(Some(ForumEmoji::Name("👍".into())))).await?;
                }
                done.push(format!("{} créé", spec.name));
                ch.id
            }
        };
        setup.channels.insert(c, id.get());
    }

    // Every bot of the server in the « 🤖 Bots » section of the member list.
    if let Some(bots) = setup.extra(Extra::Bots) {
        for m in guild.members(&ctx.http, Some(1000), None).await? {
            if m.user.bot && !m.roles.contains(&bots) {
                match m.add_role(&ctx.http, bots).await {
                    Ok(()) => done.push(format!("{} rangé avec les bots", m.user.name)),
                    Err(e) => tracing::warn!("bots role for {}: {e}", m.user.name),
                }
            }
        }
    }

    store::put_state(&data.platform, STATE_KEY, &setup).await?;
    *data.setup.write().await = setup;
    Ok(done)
}

fn is_missing_access(e: &serenity::Error) -> bool {
    matches!(e, serenity::Error::Http(serenity::HttpError::UnsuccessfulRequest(r)) if r.error.code == 50001)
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

/// The server's own settings (Community mode, icon, security, welcome screen) and AutoMod. Needs « Gérer le serveur »:
/// without it, says what is left to do instead of failing.
pub async fn guild_settings(ctx: &serenity::Context, data: &Data) -> Result<Vec<String>, Error> {
    let done = match apply_guild_settings(ctx, data).await? {
        Some((done, complete)) => {
            // Without the Community mode, part of the settings waits: try again at the next start (or when it opens).
            if complete {
                store::put_state(&data.platform, SETTINGS_KEY, &SETTINGS_VERSION).await?;
            }
            done
        }
        None => vec!["il manque au bot la permission « Gérer le serveur » : mode Communauté, icône, sécurité et AutoMod non appliqués (ils le seront dès qu'il l'aura)".into()],
    };
    Ok(done)
}

/// `None` if the bot may not change the server's settings; else what it did, and whether all of it is done.
async fn apply_guild_settings(ctx: &serenity::Context, data: &Data) -> Result<Option<(Vec<String>, bool)>, Error> {
    let guild = serenity::GuildId::new(data.config.guild_id);
    let bot_id = ctx.cache.current_user().id;
    let me = guild.member(&ctx.http, bot_id).await?;
    let roles = guild.roles(&ctx.http).await?;
    let everyone = roles.get(&RoleId::new(guild.get())).map(|r| r.permissions).unwrap_or_default();
    let can = me.roles.iter().filter_map(|r| roles.get(r)).fold(everyone, |p, r| p | r.permissions);
    if !can.contains(Permissions::MANAGE_GUILD) && !can.administrator() {
        return Ok(None);
    }
    let s = data.setup.read().await.clone();
    let mut done = Vec::new();
    let partial = guild.to_partial_guild(&ctx.http).await?;
    let icon = brand::AVATAR.attachment();
    let mut features = partial.features.clone();
    let mut community = features.iter().any(|f| f == "COMMUNITY");
    let mut edit = EditGuild::new()
        .verification_level(VerificationLevel::Medium)
        .explicit_content_filter(Some(ExplicitContentFilter::All))
        .default_message_notifications(Some(serenity::DefaultMessageNotificationLevel::Mentions))
        .preferred_locale(Some("fr".into()))
        .description(DESCRIPTION)
        // Discord's own « X joined » lines would double the bot's welcome card.
        .system_channel_id(s.channel(Chan::Welcome))
        .system_channel_flags(
            SystemChannelFlags::SUPPRESS_JOIN_NOTIFICATIONS | SystemChannelFlags::SUPPRESS_JOIN_NOTIFICATION_REPLIES | SystemChannelFlags::SUPPRESS_GUILD_REMINDER_NOTIFICATIONS,
        );
    // Community mode: a rules channel and a channel for Discord's messages to the moderators are required.
    // Discord lets only an Administrator switch it on: the bot isn't one (on purpose), so the owner does it once
    // (Paramètres du serveur → Activer la Communauté) and the bot finishes the rest when it sees it (GuildUpdate).
    if let (Some(rules), Some(updates)) = (s.channel(Chan::Rules), s.channel(Chan::DiscordUpdates)) {
        if !community && can.administrator() {
            features.push("COMMUNITY".into());
            edit = edit.features(features);
            done.push("mode Communauté activé".to_string());
            community = true;
        }
        if community {
            edit = edit.rules_channel_id(Some(rules)).public_updates_channel_id(Some(updates));
        } else {
            done.push(format!(
                "mode Communauté : à activer par le propriétaire (Paramètres du serveur → Activer la Communauté, règles : {}, mises à jour : {}) ; le bot fait le reste ensuite",
                Chan::Rules.spec().name,
                Chan::DiscordUpdates.spec().name
            ));
        }
    }
    // The owner's own icon, if any, stays.
    if partial.icon.is_none() {
        edit = edit.icon(Some(&icon));
        done.push("icône du serveur".to_string());
    }
    guild.edit(&ctx.http, edit).await?;
    done.push("sécurité : vérification moyenne, contenu explicite filtré, notifications sur mention ; serveur en français".into());

    // The welcome screen of the Community mode: five channels to start with.
    let welcome: Vec<CreateGuildWelcomeChannel> = [
        (Chan::Rules, "Les règles, à lire en premier", "📜"),
        (Chan::RolesPicker, "Choisis tes notifications", "🎭"),
        (Chan::Announcements, "Les nouveautés d'OnlyCase", "📣"),
        (Chan::Commands, "Relie ton compte avec /lier", "🤖"),
        (Chan::Support, "Une question ? L'équipe t'aide", "🛟"),
    ]
    .into_iter()
    .filter_map(|(c, text, emoji)| s.channel(c).map(|id| CreateGuildWelcomeChannel::new(id, text.into()).emoji(GuildWelcomeChannelEmoji::Unicode(emoji.into()))))
    .collect();
    let welcome_screen = if !community {
        Ok(None)
    } else {
        guild.edit_welcome_screen(&ctx.http, EditGuildWelcomeScreen::new().enabled(true).description("Le serveur officiel d'OnlyCase : nouveautés, entraide et coulisses.").set_welcome_channels(welcome)).await.map(Some)
    };
    match welcome_screen {
        Ok(Some(_)) => done.push("écran d'accueil".into()),
        Ok(None) => {}
        Err(e) => tracing::warn!("welcome screen: {e}"),
    }

    // AutoMod: one rule of each kind Discord allows, only if the server has none of that kind yet.
    use serenity::automod::{Action, EventType, KeywordPresetType, Trigger};
    let (modlog, staff_role) = (s.channel(Chan::ModLog), s.role(ManagedRole::Staff));
    let rules = guild.automod_rules(&ctx.http).await?;
    let has = |f: fn(&Trigger) -> bool| rules.iter().any(|r| f(&r.trigger));
    let actions = |msg: &str| {
        let mut a = vec![Action::BlockMessage { custom_message: Some(msg.to_string()) }];
        if let Some(c) = modlog {
            a.push(Action::Alert(c));
        }
        a
    };
    let mut wanted: Vec<(&str, Trigger, Vec<Action>)> = Vec::new();
    if !has(|t| matches!(t, Trigger::Spam)) {
        wanted.push(("OnlyCase · spam", Trigger::Spam, actions("Message bloqué : il ressemble à du spam.")));
    }
    if !has(|t| matches!(t, Trigger::MentionSpam { .. })) {
        wanted.push(("OnlyCase · mentions en masse", Trigger::MentionSpam { mention_total_limit: 5 }, actions("Trop de mentions dans un seul message.")));
    }
    if !has(|t| matches!(t, Trigger::KeywordPreset { .. })) {
        wanted.push((
            "OnlyCase · contenu interdit",
            Trigger::KeywordPreset { presets: vec![KeywordPresetType::SexualContent, KeywordPresetType::Slurs], allow_list: vec![] },
            actions("Ce serveur est tout public : message bloqué."),
        ));
    }
    for (name, trigger, actions) in wanted {
        let b = serenity::EditAutoModRule::new().name(name).event_type(EventType::MessageSend).trigger(trigger).actions(actions).enabled(true).exempt_roles(staff_role);
        match guild.create_automod_rule(&ctx.http, b).await {
            Ok(_) => done.push(format!("AutoMod « {name} »")),
            Err(e) => tracing::warn!("automod {name}: {e}"),
        }
    }
    Ok(Some((done, community)))
}

/// Layout, then settings, then the layout again if the Community mode just opened the channels that need it.
async fn full_setup(ctx: &serenity::Context, data: &Data) -> Result<(Vec<String>, Vec<String>), Error> {
    let guild = serenity::GuildId::new(data.config.guild_id);
    let mut done = run_setup(ctx, data).await?;
    let settings = guild_settings(ctx, data).await?;
    if !data.setup.read().await.complete() && has_community(ctx, guild).await? {
        done.extend(run_setup(ctx, data).await?);
    }
    store::put_state(&data.platform, LAYOUT_KEY, &LAYOUT_VERSION).await?;
    Ok((done, settings))
}

/// Applies the layout once per `LAYOUT_VERSION` (and whenever something is missing), the settings once per
/// `SETTINGS_VERSION`, then the panels and the profile. Called when the bot reaches the server.
pub async fn ensure(ctx: &serenity::Context, data: &Data) -> Result<(), Error> {
    let _one_at_a_time = data.setup_lock.lock().await;
    let layout: Option<u32> = store::get_state(&data.platform, LAYOUT_KEY).await?;
    let settings: Option<u32> = store::get_state(&data.platform, SETTINGS_KEY).await?;
    if layout != Some(LAYOUT_VERSION) || settings != Some(SETTINGS_VERSION) || !data.setup.read().await.complete() {
        let (done, settings) = full_setup(ctx, data).await?;
        tracing::info!("layout v{LAYOUT_VERSION}: {}", done.join(", "));
        tracing::info!("server settings: {}", settings.join(", "));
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
#[poise::command(slash_command, guild_only, default_member_permissions = "ADMINISTRATOR", ephemeral)]
pub async fn setup(ctx: Context<'_>) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let data = ctx.data();
    let sctx = ctx.serenity_context();
    let (done, settings, panels) = {
        let _one_at_a_time = data.setup_lock.lock().await;
        let (done, settings) = full_setup(sctx, data).await?;
        let panels = panels::publish_all(sctx, data).await?;
        (done, settings, panels)
    };
    // An embed field holds 1024 characters at most.
    let list = |v: &[String]| {
        if v.is_empty() {
            return "rien à changer".to_string();
        }
        let all = v.iter().map(|s| format!("• {s}")).collect::<Vec<_>>().join("\n");
        if all.chars().count() <= 1000 {
            all
        } else {
            format!("{}…\n({} changements en tout)", all.chars().take(960).collect::<String>(), v.len())
        }
    };
    let e = brand::note(Tone::Ok, "Le serveur est en ordre.")
        .field("Rôles et salons", list(&done), false)
        .field("Réglages du serveur", list(&settings), false)
        .field("Panneaux", list(&panels), false);
    ctx.send(poise::CreateReply::default().embed(e).ephemeral(true)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn who() -> Who {
        Who { everyone: RoleId::new(1), member: RoleId::new(2), staff: RoleId::new(3), bot: UserId::new(4), owner: UserId::new(5) }
    }

    const ACCESSES: [Access; 8] = [Access::ReadOnly, Access::Members, Access::Support, Access::Commands, Access::Voice, Access::Stage, Access::Staff, Access::Owner];

    #[test]
    fn layout_is_consistent() {
        let names: std::collections::BTreeSet<_> = Chan::ALL.iter().map(|c| c.spec().name).collect();
        assert_eq!(names.len(), Chan::ALL.len(), "two channels share a name");
        for community in [false, true] {
            for c in Chan::ALL {
                let spec = c.spec();
                let Some(kind) = c.kind(community) else {
                    assert!(!community, "{c:?} has no type in Community mode");
                    continue;
                };
                // Discord lowercases text channel names and turns spaces into dashes: a name it would change would be
                // « fixed » again at every /setup.
                if matches!(kind, ChannelType::Text | ChannelType::News | ChannelType::Forum) {
                    assert_eq!(spec.name, spec.name.to_lowercase(), "{c:?}");
                    assert!(!spec.name.contains(' '), "{c:?}");
                }
                assert!(spec.topic.chars().count() <= 1024, "{c:?}");
                // Categories at the top level, everything else inside one.
                assert_eq!(spec.parent.is_none(), kind == ChannelType::Category, "{c:?}");
                if let Some(p) = spec.parent {
                    assert_eq!(p.kind(community), Some(ChannelType::Category));
                }
            }
        }
        let siblings = |c: Chan| Chan::ALL.iter().filter(|o| o.spec().parent == c.spec().parent && o.position() == c.position()).count();
        assert!(Chan::ALL.iter().all(|c| siblings(*c) == 1), "two siblings share a position");
    }

    #[test]
    fn roles_have_distinct_names_and_keys() {
        let names: std::collections::BTreeSet<String> = ManagedRole::all().iter().map(|r| r.name()).chain(Extra::ALL.iter().map(|e| e.name().to_string())).collect();
        assert_eq!(names.len(), ManagedRole::all().len() + Extra::ALL.len());
        for e in Extra::NOTIFICATIONS {
            assert_eq!(Extra::from_key(e.key()), Some(e));
            assert!(!e.hint().is_empty());
        }
        // The bots' role is given by the bot, never picked.
        assert_eq!(Extra::from_key(Extra::Bots.key()), None);
    }

    #[test]
    fn only_the_owner_and_the_bot_see_the_console() {
        let o = overwrites(Access::Owner, &who());
        let sees = |kind: PermissionOverwriteType| o.iter().any(|x| x.kind == kind && x.allow.contains(Permissions::VIEW_CHANNEL));
        assert!(sees(PermissionOverwriteType::Member(UserId::new(5))) && sees(PermissionOverwriteType::Member(UserId::new(4))));
        assert!(!sees(PermissionOverwriteType::Role(RoleId::new(3))) && !sees(PermissionOverwriteType::Role(RoleId::new(2))));
        assert!(o.iter().any(|x| x.kind == PermissionOverwriteType::Role(RoleId::new(1)) && x.deny.contains(Permissions::VIEW_CHANNEL)));
        assert!(same_overwrites(&o, &o.iter().rev().cloned().collect::<Vec<_>>()));
    }

    /// Discord answers « Missing Permissions » to an overwrite that grants or denies what the bot doesn't have itself.
    /// The bot is Administrator since 16/12 (Hugo's choice), but keep the layout within what it had before, plus « Gérer
    /// le serveur » and the voice moderation: losing Administrator must not break /setup more than the stage.
    #[test]
    fn overwrites_only_use_what_the_bot_has() {
        let has = Permissions::from_bits_truncate(2_249_590_425_775_703) | Permissions::MANAGE_GUILD | Permissions::MUTE_MEMBERS | Permissions::MOVE_MEMBERS;
        for access in ACCESSES {
            for o in overwrites(access, &who()) {
                assert!(has.contains(o.allow | o.deny), "{access:?}: {:?}", (o.allow | o.deny) - has);
            }
        }
        for r in ManagedRole::all() {
            assert!(has.contains(role_look(r).1), "{r:?}");
        }
    }

    #[test]
    fn support_is_open_to_all_but_written_only_in_threads() {
        let o = overwrites(Access::Support, &who());
        let everyone = o.iter().find(|x| x.kind == PermissionOverwriteType::Role(RoleId::new(1))).unwrap();
        assert!(everyone.allow.contains(Permissions::VIEW_CHANNEL | Permissions::SEND_MESSAGES_IN_THREADS));
        assert!(everyone.deny.contains(Permissions::SEND_MESSAGES | Permissions::CREATE_PUBLIC_THREADS | Permissions::CREATE_PRIVATE_THREADS));
    }

    #[test]
    fn commands_are_usable_before_linking() {
        let o = overwrites(Access::Commands, &who());
        let everyone = o.iter().find(|x| x.kind == PermissionOverwriteType::Role(RoleId::new(1))).unwrap();
        assert!(everyone.allow.contains(Permissions::VIEW_CHANNEL | Permissions::USE_APPLICATION_COMMANDS));
        assert!(everyone.deny.contains(Permissions::SEND_MESSAGES));
        let member = o.iter().find(|x| x.kind == PermissionOverwriteType::Role(RoleId::new(2))).unwrap();
        assert!(member.allow.contains(Permissions::SEND_MESSAGES));
    }
}
