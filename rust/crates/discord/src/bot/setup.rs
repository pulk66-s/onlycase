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
use crate::lang::Lang;
use crate::roles::ManagedRole;
use crate::store;

/// Bump when the layout below changes: the bot then applies it by itself at its next start.
pub const LAYOUT_VERSION: u32 = 5;
const LAYOUT_KEY: &str = "layout";
/// Bump when `guild_settings` changes; applied once the bot may (« Gérer le serveur »), even if granted later.
pub const SETTINGS_VERSION: u32 = 4;
const SETTINGS_KEY: &str = "guild-settings";

/// The server's description (Community mode).
pub const DESCRIPTION: &str = "The official OnlyCase server: news, help and behind the scenes. 🇫🇷 Le serveur officiel d'OnlyCase.";
/// The welcome screen's description (140 characters at most).
const WELCOME_DESCRIPTION: &str = "The official OnlyCase server: news, help and behind the scenes. 🇫🇷 Nouveautés, entraide et coulisses du projet.";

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
    French,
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
    pub const ALL: [Chan; 27] = [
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
        Chan::French,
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
            CommunityCategory => s("💬 Community · Communauté", &["💬 Community", "💬 Communauté"], None, A::Support, ""),
            BotsCategory => s("🤖 Bots", &[], None, A::Commands, ""),
            VoiceCategory => s("🔊 Voice · Vocal", &["🔊 Voice", "🔊 Vocal"], None, A::Voice, ""),
            StaffCategory => s("🛡️ Staff", &["Staff OnlyCase"], None, A::Staff, ""),
            Welcome => s(
                "👋・welcome-bienvenue",
                &["👋・welcome", "👋・bienvenue", "bienvenue"],
                p,
                A::ReadOnly,
                "Welcome to the official OnlyCase server! Read the rules, then link your account. · 🇫🇷 Bienvenue ! Lis les règles, puis relie ton compte.",
            ),
            Rules => s("📜・rules-règles", &["📜・rules", "📜・règles", "règles"], p, A::ReadOnly, "The server rules: read them first. · 🇫🇷 Les règles du serveur : à lire avant tout."),
            RolesPicker => s(
                "🎭・roles-rôles",
                &["🎭・roles", "🎭・rôles"],
                p,
                A::ReadOnly,
                "Pick the notifications you want: one click on, one click off. · 🇫🇷 Choisis tes notifications : un clic active, un autre coupe.",
            ),
            Announcements => s(
                "📣・news-annonces",
                &["📣・announcements", "📣・annonces", "annonces"],
                p,
                A::ReadOnly,
                "What's new on OnlyCase, as soon as it's out. Click « Follow » to get it on your own server. · 🇫🇷 Les nouveautés d'OnlyCase, dès qu'elles sont disponibles.",
            ),
            Devlog => s("🛠️・devlog", &["devlog"], p, A::ReadOnly, "Behind the scenes: what just shipped (sometimes not switched on yet). · 🇫🇷 Les coulisses : ce qui vient d'être livré."),
            Status => s(
                "📡・status-statut",
                &["📡・status", "📡・statut", "statut"],
                p,
                A::ReadOnly,
                "Is the site up? Checked every minute: outages and recoveries. · 🇫🇷 Disponibilité du site, vérifiée chaque minute.",
            ),
            Faq => s("💡・faq", &[], p, A::ReadOnly, "Answers to the most common questions. · 🇫🇷 Les réponses aux questions fréquentes."),
            General => s(
                "💬・general",
                &["💬・général", "général"],
                c,
                A::Members,
                "Chat between members, in English. No photo or screenshot of the site here. · 🇫🇷 Pour parler français : #🇫🇷・français.",
            ),
            Introductions => s(
                "🙋・introductions-présentations",
                &["🙋・introductions", "🙋・présentations"],
                c,
                A::Members,
                "Introduce yourself: where you're from, what you collect, what brings you here. · 🇫🇷 Présente-toi, en anglais ou en français.",
            ),
            Suggestions => s(
                "💡・suggestions",
                &[],
                c,
                A::Members,
                "An idea for OnlyCase or for the server? One post per idea, with a clear title. Vote 👍 for the ones you like: the team reads them all and updates their tag. · 🇫🇷 Une idée ? Un post par idée, en anglais ou en français ; vote avec 👍.",
            ),
            Lounge => s("😄・off-topic-détente", &["😄・off-topic", "😄・détente"], c, A::Members, "Off-topic, jokes and good vibes. The rules apply here too. · 🇫🇷 Hors sujet et bonne humeur."),
            French => s(
                "🇫🇷・français",
                &[],
                c,
                A::Members,
                "Le coin des francophones : ici, on parle français. Mêmes règles que partout ailleurs. · French-speaking chat.",
            ),
            Support => s(
                "🛟・support",
                &["support"],
                c,
                A::Support,
                "Pick a topic in the menu: a private thread opens with the team. · 🇫🇷 Choisis un sujet : un fil privé s'ouvre avec l'équipe.",
            ),
            Commands => s(
                "🤖・commands-commandes",
                &["🤖・commands", "🤖・commandes"],
                b,
                A::Commands,
                "The OnlyCase bot's commands and the other bots': /link, /account, /ticket… · 🇫🇷 Les commandes : /lier, /moncompte, /ticket…",
            ),
            Games => s("🎲・games-jeux", &["🎲・games", "🎲・jeux"], b, A::Members, "The server bots' games. · 🇫🇷 Les jeux des bots du serveur."),
            Voice => s("🔊 Hangout · Discussion", &["🔊 Hangout", "🔊 Discussion", "🔊 Vocal"], v, A::Voice, ""),
            VoiceGames => s("🎮 Gaming · Jeux", &["🎮 Gaming", "🎮 Jeux"], v, A::Voice, ""),
            Stage => s("🎤 Stage · Scène", &["🎤 Stage", "🎤 Scène"], v, A::Stage, ""),
            Staff => s("🛡️・staff", &["staff"], st, A::Staff, "Drafts to publish, reports, alerts. · 🇫🇷 Brouillons à publier, signalements, alertes."),
            ModLog => s("📋・mod-log", &["mod-log"], st, A::Staff, "Sanctions, AutoMod alerts and suspicious arrivals. · 🇫🇷 Sanctions, alertes AutoMod et arrivées suspectes."),
            DiscordUpdates => s("🔔・discord", &[], st, A::Staff, "Discord's messages for the server's moderators (Community mode)."),
            Console => s(
                "🤖・console",
                &[],
                st,
                A::Owner,
                "Your private console with the bot: only you and it see this channel. Type / for the commands. · 🇫🇷 Ta console privée avec le bot.",
            ),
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
    /// « I speak English » / « je parle français »: shown on the profile, picked in #roles.
    English,
    French,
}

impl Extra {
    pub const ALL: [Extra; 7] = [Extra::Announcements, Extra::Devlog, Extra::Status, Extra::Events, Extra::Bots, Extra::English, Extra::French];
    /// The notifications members pick in #roles.
    pub const NOTIFICATIONS: [Extra; 4] = [Extra::Announcements, Extra::Devlog, Extra::Status, Extra::Events];
    /// The languages members say they speak, in #roles (one, the other or both).
    pub const LANGUAGES: [Extra; 2] = [Extra::English, Extra::French];

    pub fn name(self) -> &'static str {
        match self {
            Extra::Announcements => "🔔 Announcements · Annonces",
            Extra::Devlog => "🛠️ Devlog",
            Extra::Status => "📡 Status · Statut",
            Extra::Events => "🎉 Events · Événements",
            Extra::Bots => "🤖 Bots",
            Extra::English => "🇬🇧 English",
            Extra::French => "🇫🇷 Français",
        }
    }

    /// Names of earlier layouts: /setup finds the role by them and renames it, so members keep it.
    pub fn legacy_names(self) -> &'static [&'static str] {
        match self {
            Extra::Announcements => &["🔔 Announcements", "🔔 Annonces"],
            Extra::Status => &["📡 Status", "📡 Statut"],
            Extra::Events => &["🎉 Events", "🎉 Événements"],
            Extra::Devlog | Extra::Bots | Extra::English | Extra::French => &[],
        }
    }

    /// The button's label in #roles.
    pub fn label(self, lang: Lang) -> &'static str {
        match self {
            Extra::Announcements => lang.pick("Announcements", "Annonces"),
            Extra::Devlog => "Devlog",
            Extra::Status => lang.pick("Status", "Statut"),
            Extra::Events => lang.pick("Events", "Événements"),
            Extra::Bots => "Bots",
            Extra::English => "English",
            Extra::French => "Français",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Extra::Announcements => "announcements",
            Extra::Devlog => "devlog",
            Extra::Status => "status",
            Extra::Events => "events",
            Extra::Bots => "bots",
            Extra::English => "lang-en",
            Extra::French => "lang-fr",
        }
    }

    /// A role members pick in #roles, by its key (never the bots' role).
    pub fn from_key(key: &str) -> Option<Self> {
        Self::NOTIFICATIONS.into_iter().chain(Self::LANGUAGES).find(|e| e.key() == key)
    }

    /// What the role brings, for the #roles panel.
    pub fn hint(self, lang: Lang) -> &'static str {
        match self {
            Extra::Announcements => lang.pick("a mention for every new OnlyCase feature", "une mention à chaque nouveauté d'OnlyCase"),
            Extra::Devlog => lang.pick("a mention for every devlog update", "une mention à chaque livraison du devlog"),
            Extra::Status => lang.pick("a mention when the site goes down and when it's back", "une mention quand le site tombe et quand il revient"),
            Extra::Events => lang.pick("a mention for events and live sessions", "une mention pour les événements et les sessions en direct"),
            Extra::English => lang.pick("shows the others you speak English", "montre aux autres que tu parles anglais"),
            Extra::French => lang.pick("shows the others you speak French", "montre aux autres que tu parles français"),
            Extra::Bots => "",
        }
    }

    pub fn emoji(self) -> &'static str {
        match self {
            Extra::Announcements => "🔔",
            Extra::Devlog => "🛠",
            Extra::Status => "📡",
            Extra::Events => "🎉",
            Extra::Bots => "🤖",
            Extra::English => "🇬🇧",
            Extra::French => "🇫🇷",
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
    /// By its name, or by an earlier name until /setup renames it.
    pub fn role(&self, r: ManagedRole) -> Option<RoleId> {
        std::iter::once(r.name()).chain(r.legacy_names()).find_map(|n| self.roles.get(&n)).map(|id| RoleId::new(*id))
    }

    pub fn extra(&self, e: Extra) -> Option<RoleId> {
        std::iter::once(e.name()).chain(e.legacy_names().iter().copied()).find_map(|n| self.roles.get(n)).map(|id| RoleId::new(*id))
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
            && ManagedRole::all().iter().all(|r| self.roles.contains_key(&r.name()))
            && Extra::ALL.iter().all(|e| self.roles.contains_key(e.name()))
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

/// The forum's tags (name, name of an earlier layout, emoji, set by the staff only): members pick the first two, the
/// staff sets the others. 20 characters at most.
const SUGGESTION_TAGS: [(&str, &str, char, bool); 5] = [
    ("Idea · Idée", "Idée", '💡', false),
    ("Bug", "Bug", '🐞', false),
    ("Doing · En cours", "En cours", '🛠', true),
    ("Accepted · Adoptée", "Adoptée", '✅', true),
    ("Declined · Refusée", "Refusée", '❌', true),
];

fn suggestion_tags() -> Vec<CreateForumTag> {
    SUGGESTION_TAGS.into_iter().map(|(name, _, emoji, moderated)| CreateForumTag::new(name).emoji(emoji).moderated(moderated)).collect()
}

/// The forum's tags renamed in place, keeping their ids (posts keep their tag); `None` if they are already right.
/// serenity's builder has no tag id: the caller sends this JSON itself.
fn renamed_tags(current: &[serenity::ForumTag]) -> Option<serde_json::Value> {
    if SUGGESTION_TAGS.iter().all(|(name, ..)| current.iter().any(|t| t.name == *name)) {
        return None;
    }
    let mut tags: Vec<serde_json::Value> = SUGGESTION_TAGS
        .iter()
        .map(|(name, legacy, emoji, moderated)| {
            let mut t = serde_json::json!({ "name": name, "emoji_name": emoji.to_string(), "moderated": moderated });
            if let Some(old) = current.iter().find(|t| t.name == *name || t.name == *legacy) {
                t["id"] = old.id.get().to_string().into();
            }
            t
        })
        .collect();
    // Tags the staff added by hand stay.
    for t in current {
        if !SUGGESTION_TAGS.iter().any(|(name, legacy, ..)| t.name == *name || t.name == *legacy) {
            tags.push(serde_json::to_value(t).ok()?);
        }
    }
    Some(serde_json::json!({ "available_tags": tags }))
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
    // (name, earlier names, colour, permissions, shown apart, mentionable)
    let wanted: Vec<(String, Vec<String>, u32, Permissions, bool, bool)> = ManagedRole::all()
        .into_iter()
        .map(|r| {
            let (colour, perms, hoist) = role_look(r);
            (r.name(), r.legacy_names(), colour, perms, hoist, r == ManagedRole::Staff)
        })
        .chain(Extra::ALL.into_iter().map(|e| {
            let (colour, hoist) = e.look();
            (e.name().to_string(), e.legacy_names().iter().map(|n| n.to_string()).collect(), colour, Permissions::empty(), hoist, false)
        }))
        .collect();
    for (name, legacy, colour, perms, hoist, mentionable) in wanted {
        let look = || EditRole::new().name(&name).colour(colour).permissions(perms).hoist(hoist).mentionable(mentionable);
        let names = || std::iter::once(&name).chain(legacy.iter());
        let current = names()
            .find_map(|n| setup.roles.get(n))
            .map(|id| RoleId::new(*id))
            .and_then(|id| existing_roles.get(&id))
            .or_else(|| names().find_map(|n| existing_roles.values().find(|role| role.name == *n)));
        let id = match current {
            Some(role) => {
                if role.name != name || role.colour.0 != colour || role.hoist != hoist || role.permissions != perms {
                    guild.edit_role(&ctx.http, role.id, look()).await?;
                    done.push(if role.name != name { format!("role {} renamed {name}", role.name) } else { format!("role {name} restyled") });
                }
                role.id
            }
            None => {
                let role = guild.create_role(&ctx.http, look()).await?;
                done.push(format!("role {name} created"));
                role.id
            }
        };
        for old in &legacy {
            setup.roles.remove(old);
        }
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
                } else if kind == ChannelType::Forum {
                    if let Some(tags) = renamed_tags(&ch.available_tags) {
                        match ctx.http.edit_channel(ch.id, &tags, None).await {
                            Ok(_) => done.push(format!("{} tags renamed", spec.name)),
                            Err(e) => tracing::warn!("forum tags: {e}"),
                        }
                    }
                }
                kept = Some(ch.id);
                if changed {
                    match ch.id.edit(&ctx.http, edit).await {
                        Ok(_) => done.push(if ch.name != spec.name { format!("{} renamed {}", ch.name, spec.name) } else { format!("{} put back in order", spec.name) }),
                        // A channel the bot no longer reaches (made by an earlier layout that locked it out): make a
                        // new one rather than stop the whole layout; the old one is for a human to delete.
                        Err(e) if is_missing_access(&e) => {
                            tracing::warn!("{} ({}) unreachable: {e}", ch.name, ch.id);
                            done.push(format!("« {} » is out of the bot's reach: replaced, delete the old one by hand", ch.name));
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
                done.push(format!("{} created", spec.name));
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
                    Ok(()) => done.push(format!("{} moved to the bots", m.user.name)),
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
        None => vec!["the bot lacks « Manage Server »: Community mode, icon, security and AutoMod not applied (they will be as soon as it has it)".into()],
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
        // English first: Discord shows the server's language in discovery and uses it for its own messages.
        .preferred_locale(Some("en-US".into()))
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
            done.push("Community mode on".to_string());
            community = true;
        }
        if community {
            edit = edit.rules_channel_id(Some(rules)).public_updates_channel_id(Some(updates));
        } else {
            done.push(format!(
                "Community mode: for the owner to switch on (Server Settings → Enable Community, rules: {}, updates: {}); the bot does the rest afterwards",
                Chan::Rules.spec().name,
                Chan::DiscordUpdates.spec().name
            ));
        }
    }
    // The owner's own icon, if any, stays.
    if partial.icon.is_none() {
        edit = edit.icon(Some(&icon));
        done.push("server icon".to_string());
    }
    guild.edit(&ctx.http, edit).await?;
    done.push("security: medium verification, explicit content filtered, notifications on mention; server in English".into());

    // The welcome screen of the Community mode: five channels to start with (Discord's maximum).
    let welcome: Vec<CreateGuildWelcomeChannel> = WELCOME_CHANNELS
    .into_iter()
    .filter_map(|(c, text, emoji)| s.channel(c).map(|id| CreateGuildWelcomeChannel::new(id, text.into()).emoji(GuildWelcomeChannelEmoji::Unicode(emoji.into()))))
    .collect();
    let mut welcome_ok = false;
    let welcome_screen = if !community {
        Ok(None)
    } else {
        guild.edit_welcome_screen(&ctx.http, EditGuildWelcomeScreen::new().enabled(true).description(WELCOME_DESCRIPTION).set_welcome_channels(welcome)).await.map(Some)
    };
    match welcome_screen {
        Ok(Some(_)) => {
            welcome_ok = true;
            done.push("welcome screen".into())
        }
        Ok(None) => {}
        // Not marked as done: tried again at the next start.
        Err(e) => {
            tracing::warn!("welcome screen: {e}");
            done.push(format!("welcome screen refused by Discord: {e}"));
        }
    }

    // AutoMod: one rule of each kind Discord allows, only if the server has none of that kind yet.
    use serenity::automod::{Action, EventType, Trigger};
    let (modlog, staff_role) = (s.channel(Chan::ModLog), s.role(ManagedRole::Staff));
    let rules = guild.automod_rules(&ctx.http).await?;
    let actions = |msg: &str| {
        let mut a = vec![Action::BlockMessage { custom_message: Some(msg.to_string()) }];
        if let Some(c) = modlog {
            a.push(Action::Alert(c));
        }
        a
    };
    for (name, legacy, trigger, message) in automod_rules() {
        let same_kind = |t: &Trigger| std::mem::discriminant(t) == std::mem::discriminant(&trigger);
        // One of ours from an earlier layout: renamed, with the bilingual message. Someone else's of that kind: left alone.
        if let Some(old) = rules.iter().find(|r| (r.name == legacy || r.name == name) && same_kind(&r.trigger)) {
            let shown = old.actions.iter().find_map(|a| match a {
                Action::BlockMessage { custom_message } => custom_message.as_deref(),
                _ => None,
            });
            if old.name != name || shown != Some(message) {
                let b = serenity::EditAutoModRule::new().name(name).actions(actions(message));
                match guild.edit_automod_rule(&ctx.http, old.id, b).await {
                    Ok(_) => done.push(format!("AutoMod « {name} » updated")),
                    Err(e) => tracing::warn!("automod {name}: {e}"),
                }
            }
            continue;
        }
        if rules.iter().any(|r| same_kind(&r.trigger)) {
            continue;
        }
        let b = serenity::EditAutoModRule::new().name(name).event_type(EventType::MessageSend).trigger(trigger).actions(actions(message)).enabled(true).exempt_roles(staff_role);
        match guild.create_automod_rule(&ctx.http, b).await {
            Ok(_) => done.push(format!("AutoMod « {name} »")),
            Err(e) => tracing::warn!("automod {name}: {e}"),
        }
    }
    Ok(Some((done, community && welcome_ok)))
}

/// The welcome screen's channels: (channel, description of 42 characters at most, emoji). Discord refuses a channel
/// that everyone can't read (see the test): never a members' channel such as #🇫🇷・français.
const WELCOME_CHANNELS: [(Chan, &str, &str); 5] = [
    (Chan::Rules, "Read first · À lire en premier", "📜"),
    (Chan::Announcements, "What's new · Les nouveautés", "📣"),
    (Chan::Commands, "/link your account · /lier ton compte", "🤖"),
    (Chan::Support, "Need help? · Besoin d'aide ?", "🛟"),
    (Chan::RolesPicker, "Languages, notifs · Langues, notifs", "🎭"),
];

/// AutoMod: (name, name of an earlier layout, trigger, message shown to the author: 150 characters at most).
fn automod_rules() -> Vec<(&'static str, &'static str, serenity::automod::Trigger, &'static str)> {
    use serenity::automod::{KeywordPresetType, Trigger};
    vec![
        ("OnlyCase · spam", "OnlyCase · spam", Trigger::Spam, "Blocked: this looks like spam. · Bloqué : ça ressemble à du spam."),
        (
            "OnlyCase · mass mentions",
            "OnlyCase · mentions en masse",
            Trigger::MentionSpam { mention_total_limit: 5 },
            "Too many mentions in one message. · Trop de mentions dans un seul message.",
        ),
        (
            "OnlyCase · banned content",
            "OnlyCase · contenu interdit",
            Trigger::KeywordPreset { presets: vec![KeywordPresetType::SexualContent, KeywordPresetType::Slurs], allow_list: vec![] },
            "This server is open to all ages: message blocked. · Ce serveur est tout public : message bloqué.",
        ),
    ]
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

/// Puts the server in order: roles, channels, settings, panels. Safe to run again.
#[poise::command(
    slash_command,
    guild_only,
    default_member_permissions = "ADMINISTRATOR",
    ephemeral,
    description_localized("fr", "Met le serveur en ordre : rôles, salons, réglages, panneaux. Sans danger à relancer.")
)]
pub async fn setup(ctx: Context<'_>) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let lang = Lang::from_locale(ctx.locale().unwrap_or(""));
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
            return lang.pick("nothing to change", "rien à changer").to_string();
        }
        let all = v.iter().map(|s| format!("• {s}")).collect::<Vec<_>>().join("\n");
        if all.chars().count() <= 1000 {
            all
        } else {
            format!("{}…\n({} {})", all.chars().take(960).collect::<String>(), v.len(), lang.pick("changes in all", "changements en tout"))
        }
    };
    let e = brand::note(Tone::Ok, lang.pick("The server is in order.", "Le serveur est en ordre."))
        .field(lang.pick("Roles and channels", "Rôles et salons"), list(&done), false)
        .field(lang.pick("Server settings", "Réglages du serveur"), list(&settings), false)
        .field(lang.pick("Panels", "Panneaux"), list(&panels), false);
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
            assert!(!e.hint(Lang::En).is_empty() && !e.hint(Lang::Fr).is_empty());
        }
        for e in Extra::LANGUAGES {
            assert_eq!(Extra::from_key(e.key()), Some(e));
        }
        // Earlier names never collide with the current ones.
        for r in ManagedRole::all() {
            assert!(r.legacy_names().iter().all(|n| !names.contains(n)), "{r:?}");
        }
        for e in Extra::ALL {
            assert!(e.legacy_names().iter().all(|n| !names.contains(*n)), "{e:?}");
        }
        // The bots' role is given by the bot, never picked.
        assert_eq!(Extra::from_key(Extra::Bots.key()), None);
    }

    /// Discord's limits for what /setup sends: a refused value would fail the whole settings step.
    #[test]
    fn settings_fit_in_discord_limits() {
        assert!(DESCRIPTION.chars().count() <= 120, "{}", DESCRIPTION.chars().count());
        assert!(WELCOME_DESCRIPTION.chars().count() <= 140);
        for (c, text, _) in WELCOME_CHANNELS {
            assert!(text.chars().count() <= 42, "{text}");
            // « Welcome channels must be readable by everyone » (refused in prod on 17/12/2026 for #🇫🇷・français).
            assert!(matches!(c.spec().access, Access::ReadOnly | Access::Support | Access::Commands), "{c:?} isn't readable by everyone");
        }
        for (name, _, _, message) in automod_rules() {
            assert!(name.chars().count() <= 100 && message.chars().count() <= 150, "{name}");
        }
        for (name, legacy, ..) in SUGGESTION_TAGS {
            assert!(name.chars().count() <= 20 && legacy.chars().count() <= 20, "{name}");
        }
    }

    #[test]
    fn forum_tags_are_renamed_in_place() {
        let tag = |id: u64, name: &str| serde_json::from_value::<serenity::ForumTag>(serde_json::json!({ "id": id.to_string(), "name": name, "moderated": false, "emoji_id": null, "emoji_name": "💡" })).unwrap();
        let old = [tag(1, "Idée"), tag(2, "Bug"), tag(3, "En cours"), tag(4, "Adoptée"), tag(5, "Refusée"), tag(6, "Mine")];
        let v = renamed_tags(&old).expect("French tags change");
        let tags = v["available_tags"].as_array().unwrap();
        assert_eq!(tags.len(), 6);
        assert_eq!((tags[0]["id"].as_str(), tags[0]["name"].as_str()), (Some("1"), Some("Idea · Idée")));
        assert_eq!((tags[4]["id"].as_str(), tags[4]["name"].as_str()), (Some("5"), Some("Declined · Refusée")));
        assert_eq!(tags[5]["name"], "Mine");
        let new: Vec<_> = SUGGESTION_TAGS.iter().enumerate().map(|(i, (n, ..))| tag(i as u64 + 1, n)).collect();
        assert!(renamed_tags(&new).is_none());
    }

    #[test]
    fn earlier_channel_names_still_find_the_channels() {
        // The French layout (until 17/12/2026): every text channel is found again by its old name, and renamed.
        // The channel names: English and French where the words differ (within Discord's 100 characters).
        for c in Chan::ALL {
            assert!(c.spec().name.chars().count() <= 100, "{c:?}");
        }
        assert_eq!(Chan::Rules.spec().name, "📜・rules-règles");
        for (c, old) in [(Chan::Welcome, "👋・bienvenue"), (Chan::Rules, "📜・règles"), (Chan::RolesPicker, "🎭・rôles"), (Chan::Announcements, "📣・annonces"), (Chan::Status, "📡・statut"), (Chan::General, "💬・général"), (Chan::Introductions, "🙋・présentations"), (Chan::Lounge, "😄・détente"), (Chan::Commands, "🤖・commandes"), (Chan::Games, "🎲・jeux"), (Chan::CommunityCategory, "💬 Communauté"), (Chan::VoiceCategory, "🔊 Vocal"), (Chan::Voice, "🔊 Discussion"), (Chan::VoiceGames, "🎮 Jeux"), (Chan::Stage, "🎤 Scène")] {
            assert!(c.spec().legacy.contains(&old), "{c:?}");
        }
        // A role from the French layout is still found before /setup renames it.
        let mut s = Setup::default();
        s.roles.insert("OnlyCase · Membre".into(), 9);
        s.roles.insert("🔔 Annonces".into(), 8);
        assert_eq!(s.role(ManagedRole::Member), Some(RoleId::new(9)));
        assert_eq!(s.extra(Extra::Announcements), Some(RoleId::new(8)));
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
