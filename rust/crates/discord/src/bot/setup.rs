//! `/setup`: creates the roles and channels the bot needs (only those missing: running it again changes nothing) and
//! remembers their ids in `DiscordState` ("setup").

use std::collections::BTreeMap;

use poise::serenity_prelude as serenity;
use serde::{Deserialize, Serialize};
use serenity::{ChannelType, CreateChannel, EditRole, PermissionOverwrite, PermissionOverwriteType, Permissions, RoleId};

use super::{Context, Data, Error};
use crate::roles::ManagedRole;
use crate::store;

/// The channels of the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Chan {
    PublicCategory,
    StaffCategory,
    Welcome,
    Rules,
    Announcements,
    Devlog,
    Status,
    General,
    Support,
    Staff,
    ModLog,
}

/// Who sees and writes in a channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Access {
    /// Everyone reads, only the bot (and the admins) write.
    ReadOnly,
    /// Linked members read and write.
    Members,
    /// Linked members read and write in their private threads only (tickets).
    Tickets,
    /// The staff only.
    Staff,
}

impl Chan {
    pub const ALL: [Chan; 11] =
        [Chan::PublicCategory, Chan::StaffCategory, Chan::Welcome, Chan::Rules, Chan::Announcements, Chan::Devlog, Chan::Status, Chan::General, Chan::Support, Chan::Staff, Chan::ModLog];

    fn spec(self) -> (&'static str, Option<Chan>, Access, &'static str) {
        match self {
            Chan::PublicCategory => ("OnlyCase", None, Access::ReadOnly, ""),
            Chan::StaffCategory => ("Staff OnlyCase", None, Access::Staff, ""),
            Chan::Welcome => ("bienvenue", Some(Chan::PublicCategory), Access::ReadOnly, "Bienvenue ! Lis #règles puis tape /lier pour relier ton compte OnlyCase."),
            Chan::Rules => ("règles", Some(Chan::PublicCategory), Access::ReadOnly, "Les règles du serveur."),
            Chan::Announcements => ("annonces", Some(Chan::PublicCategory), Access::ReadOnly, "Les nouveautés d'OnlyCase, dès qu'elles sont activées."),
            Chan::Devlog => ("devlog", Some(Chan::PublicCategory), Access::ReadOnly, "Ce qui vient d'être livré (parfois pas encore activé)."),
            Chan::Status => ("statut", Some(Chan::PublicCategory), Access::ReadOnly, "Disponibilité du site : pannes et retours à la normale, automatiquement."),
            Chan::General => ("général", Some(Chan::PublicCategory), Access::Members, "Discussion entre membres. Pas de photo du site ici."),
            Chan::Support => ("support", Some(Chan::PublicCategory), Access::Tickets, "Tape /ticket pour ouvrir un fil privé avec l'équipe."),
            Chan::Staff => ("staff", Some(Chan::StaffCategory), Access::Staff, "Brouillons à publier, signalements, alertes."),
            Chan::ModLog => ("mod-log", Some(Chan::StaffCategory), Access::Staff, "Journal des sanctions et des arrivées suspectes."),
        }
    }

    fn is_category(self) -> bool {
        matches!(self, Chan::PublicCategory | Chan::StaffCategory)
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
        self.channels.get(&c).map(|id| serenity::ChannelId::new(*id))
    }

    /// Managed role of a role id, if the bot manages it.
    pub fn managed(&self, id: RoleId) -> Option<ManagedRole> {
        ManagedRole::all().into_iter().find(|r| self.role(*r) == Some(id))
    }

    pub fn complete(&self) -> bool {
        ManagedRole::all().iter().all(|r| self.role(*r).is_some()) && Chan::ALL.iter().all(|c| self.channel(*c).is_some())
    }
}

pub const STATE_KEY: &str = "setup";

fn overwrites(access: Access, everyone: RoleId, member: RoleId, staff: RoleId, bot: serenity::UserId) -> Vec<PermissionOverwrite> {
    let view = Permissions::VIEW_CHANNEL | Permissions::READ_MESSAGE_HISTORY;
    let write = Permissions::SEND_MESSAGES | Permissions::SEND_MESSAGES_IN_THREADS | Permissions::ADD_REACTIONS;
    let threads = Permissions::CREATE_PUBLIC_THREADS | Permissions::CREATE_PRIVATE_THREADS;
    let role = |id: RoleId, allow: Permissions, deny: Permissions| PermissionOverwrite { allow, deny, kind: PermissionOverwriteType::Role(id) };
    // The bot always sees and writes everywhere it created, whatever the server's own permissions.
    let bot = PermissionOverwrite {
        allow: view | write | threads | Permissions::EMBED_LINKS | Permissions::MANAGE_THREADS | Permissions::MANAGE_MESSAGES,
        deny: Permissions::empty(),
        kind: PermissionOverwriteType::Member(bot),
    };
    let mut v = match access {
        Access::ReadOnly => vec![role(everyone, view, write | threads)],
        Access::Members => vec![role(everyone, Permissions::empty(), view), role(member, view | write, Permissions::empty()), role(staff, view | write, Permissions::empty())],
        Access::Tickets => vec![
            role(everyone, Permissions::empty(), view | write | threads),
            role(member, view | Permissions::SEND_MESSAGES_IN_THREADS, Permissions::SEND_MESSAGES | threads),
            role(staff, view | write, Permissions::empty()),
        ],
        Access::Staff => vec![role(everyone, Permissions::empty(), view), role(staff, view | write, Permissions::empty())],
    };
    v.push(bot);
    v
}

/// Creates what is missing; returns a French summary of what was created.
pub async fn run_setup(ctx: &serenity::Context, data: &Data) -> Result<Vec<String>, Error> {
    let guild = serenity::GuildId::new(data.config.guild_id);
    let mut setup = data.setup.read().await.clone();
    let mut created = Vec::new();

    // Roles: keep the stored id while the role still exists, else find it by name, else create it.
    let existing_roles = guild.roles(&ctx.http).await?;
    for r in ManagedRole::all() {
        let name = r.name();
        if setup.role(r).is_some_and(|id| existing_roles.contains_key(&id)) {
            continue;
        }
        let id = match existing_roles.values().find(|role| role.name == name) {
            Some(role) => role.id,
            None => {
                let (colour, perms, hoist) = match r {
                    ManagedRole::Member => (0x5865f2, Permissions::empty(), false),
                    ManagedRole::Creator => (0xf1c40f, Permissions::empty(), true),
                    ManagedRole::Staff => (
                        0xe74c3c,
                        Permissions::KICK_MEMBERS | Permissions::BAN_MEMBERS | Permissions::MODERATE_MEMBERS | Permissions::MANAGE_MESSAGES | Permissions::MANAGE_THREADS,
                        true,
                    ),
                    ManagedRole::Level(_) => (0x2ecc71, Permissions::empty(), false),
                };
                let role = guild.create_role(&ctx.http, EditRole::new().name(&name).colour(colour).permissions(perms).hoist(hoist).mentionable(r == ManagedRole::Staff)).await?;
                created.push(format!("rôle {name}"));
                role.id
            }
        };
        setup.roles.insert(name, id.get());
    }

    let everyone = RoleId::new(guild.get());
    let member = setup.role(ManagedRole::Member).expect("created above");
    let staff = setup.role(ManagedRole::Staff).expect("created above");
    let bot = ctx.cache.current_user().id;

    let existing_channels = guild.channels(&ctx.http).await?;
    for c in Chan::ALL {
        if setup.channel(c).is_some_and(|id| existing_channels.contains_key(&id)) {
            continue;
        }
        let (name, parent, access, topic) = c.spec();
        let kind = if c.is_category() { ChannelType::Category } else { ChannelType::Text };
        let parent_id = parent.and_then(|p| setup.channel(p));
        let found = existing_channels.values().find(|ch| ch.name == name && ch.kind == kind && (c.is_category() || ch.parent_id == parent_id));
        let id = match found {
            Some(ch) => ch.id,
            None => {
                let mut b = CreateChannel::new(name).kind(kind).permissions(overwrites(access, everyone, member, staff, bot));
                if let Some(p) = parent_id {
                    b = b.category(p);
                }
                if !topic.is_empty() {
                    b = b.topic(topic);
                }
                let ch = guild.create_channel(&ctx.http, b).await?;
                created.push(format!("salon #{name}"));
                ch.id
            }
        };
        setup.channels.insert(c, id.get());
    }

    store::put_state(&data.platform, STATE_KEY, &setup).await?;
    *data.setup.write().await = setup;
    Ok(created)
}

/// Crée (ou retrouve) les rôles et les salons du bot. Sans danger à relancer.
#[poise::command(slash_command, guild_only, default_member_permissions = "ADMINISTRATOR", ephemeral)]
pub async fn setup(ctx: Context<'_>) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let created = run_setup(ctx.serenity_context(), ctx.data()).await?;
    let msg = if created.is_empty() {
        "Tout est déjà en place : rien à créer.".to_string()
    } else {
        format!(
            "Créé : {}.\n\nÀ faire à la main : placer le rôle du bot **au-dessus** des rôles « OnlyCase · … » et « Bêta · … » (Paramètres du serveur → Rôles), sinon il ne pourra pas les donner. Écrire les règles dans #règles.",
            created.join(", ")
        )
    };
    ctx.say(msg).await?;
    Ok(())
}
