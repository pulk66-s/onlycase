//! Roles follow the OnlyCase account; an OnlyCase ban becomes a Discord ban. Run for one member right after a link,
//! when a linked member joins, and for everyone every few minutes.

use std::collections::{BTreeSet, HashSet};

use poise::serenity_prelude as serenity;
use serenity::{GuildId, Member, UserId};

use super::setup::{Chan, Setup};
use super::{brand, say_in, Data, Error};
use crate::lang::both;
use crate::roles::{self, ManagedRole, RoleRules};
use crate::store::{self, Linked, SanctionKind};

fn held(setup: &Setup, member: &Member) -> BTreeSet<ManagedRole> {
    member.roles.iter().filter_map(|id| setup.managed(*id)).collect()
}

/// Gives `member` exactly the managed roles `wanted`; never touches another role.
async fn apply(ctx: &serenity::Context, setup: &Setup, member: &Member, wanted: &BTreeSet<ManagedRole>) -> Result<(), Error> {
    let (add, remove) = roles::diff(&held(setup, member), wanted);
    let add: Vec<_> = add.into_iter().filter_map(|r| setup.role(r)).collect();
    let remove: Vec<_> = remove.into_iter().filter_map(|r| setup.role(r)).collect();
    if !add.is_empty() {
        member.add_roles(&ctx.http, &add).await?;
    }
    if !remove.is_empty() {
        member.remove_roles(&ctx.http, &remove).await?;
    }
    Ok(())
}

async fn member(ctx: &serenity::Context, guild: GuildId, id: UserId) -> Option<Member> {
    guild.member(&ctx.http, id).await.ok()
}

/// Mirrors an OnlyCase ban once (an automatic BAN recorded since the account was banned), even if the member left.
async fn mirror_ban(ctx: &serenity::Context, data: &Data, l: &Linked) -> Result<(), Error> {
    let Some(banned_at) = l.banned_at else { return Ok(()) };
    if store::ban_mirrored(&data.platform, &l.discord_id, banned_at).await? {
        return Ok(());
    }
    let Ok(id) = l.discord_id.parse::<u64>() else { return Ok(()) };
    let guild = GuildId::new(data.config.guild_id);
    guild.ban_with_reason(&ctx.http, UserId::new(id), 0, "Account banned on OnlyCase").await?;
    store::add_sanction(&data.platform, &l.discord_id, None, SanctionKind::Ban, "Account banned on OnlyCase", None).await?;
    let name = &l.username;
    say_in(
        ctx,
        data,
        Chan::ModLog,
        brand::ERR,
        both(
            &format!("🔨 <@{id}> banned automatically: their OnlyCase account **{name}** is banned on the site."),
            &format!("<@{id}> banni automatiquement : son compte OnlyCase **{name}** est banni sur le site."),
        ),
    )
    .await;
    Ok(())
}

/// One Discord account: roles from its link (none without a link), and the ban mirror.
pub async fn sync_one(ctx: &serenity::Context, data: &Data, discord_id: &str) -> Result<(), Error> {
    let setup = data.setup.read().await.clone();
    let rules = store::role_rules(&data.platform).await?;
    let linked = store::linked_by_discord(&data.platform, discord_id).await?;
    if let Some(l) = &linked {
        mirror_ban(ctx, data, l).await?;
    }
    let Ok(id) = discord_id.parse::<u64>() else { return Ok(()) };
    if let Some(m) = member(ctx, GuildId::new(data.config.guild_id), UserId::new(id)).await {
        let wanted = linked.map(|l| roles::desired(&l.state, rules)).unwrap_or_default();
        apply(ctx, &setup, &m, &wanted).await?;
    }
    Ok(())
}

/// Everyone: every link, then every member holding a managed role without a link (unlinked, account deleted).
pub async fn sync_all(ctx: &serenity::Context, data: &Data) -> Result<(), Error> {
    let setup = data.setup.read().await.clone();
    if !setup.complete() {
        return Ok(());
    }
    let rules: RoleRules = store::role_rules(&data.platform).await?;
    let links = store::all_linked(&data.platform).await?;
    let guild = GuildId::new(data.config.guild_id);
    let mut linked_ids = HashSet::new();
    for l in &links {
        linked_ids.insert(l.discord_id.clone());
        if let Err(e) = mirror_ban(ctx, data, l).await {
            tracing::warn!("ban mirror {}: {e}", l.discord_id);
        }
    }
    // Walk the member list (1000 at a time) once: cheaper than one request per link.
    let mut after: Option<UserId> = None;
    loop {
        let page = guild.members(&ctx.http, Some(1000), after).await?;
        let Some(last) = page.last() else { break };
        after = Some(last.user.id);
        for m in &page {
            if m.user.bot {
                continue;
            }
            let id = m.user.id.to_string();
            let wanted = match links.iter().find(|l| l.discord_id == id) {
                Some(l) => roles::desired(&l.state, rules),
                None => BTreeSet::new(),
            };
            if let Err(e) = apply(ctx, &setup, m, &wanted).await {
                tracing::warn!("roles of {id}: {e}");
            }
        }
        if page.len() < 1000 {
            break;
        }
    }
    Ok(())
}
