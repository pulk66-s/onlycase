//! `/play` (`/jouer` in French): the OnlyCase game on Discord for linked members (flag `discordGame`). One private
//! message with buttons: home (level, points, rank), quests (claimed from here: the points count on the site), creator
//! streaks (checked in from here), collections, the beta leaderboard. The rules and the texts are in `crate::game`;
//! every action goes through the site's own functions (`engagement`), with their checks (age, self-exclusion, flags).

use catalog::creator::list_my_collections;
use engagement::beta_score::beta_scoreboard;
use engagement::quests::{claim_all_quests, quest_board};
use engagement::rules::quests::level_of;
use engagement::streaks::{check_in_streak, list_my_streaks};
use platform::Flag;
use poise::serenity_prelude as serenity;
use poise::CreateReply;
use serenity::{
    ButtonStyle, ComponentInteraction, CreateActionRow, CreateButton, CreateEmbed, CreateEmbedAuthor, CreateInteractionResponse, CreateMessage, EditInteractionResponse,
    Mentionable, User,
};

use super::brand::{self, Tone};
use super::commands::lang_of;
use super::setup::Chan;
use super::{post, Context, Data, Error};
use crate::game;
use crate::lang::{both, Lang};
use crate::store::{self, Linked};

const PREFIX: &str = "game:";
const HOME: &str = "game:home";
const QUESTS: &str = "game:quests";
const CLAIM: &str = "game:claim";
const STREAKS: &str = "game:streaks";
const CHECK_IN: &str = "game:checkin:";
const COLLECTION: &str = "game:collection";
const TOP: &str = "game:top";

type Screen = (CreateEmbed, Vec<CreateActionRow>);

/// Which parts of the game are live, from the site's flags.
struct Live {
    game: bool,
    beta: bool,
    quests: bool,
    streaks: bool,
}

async fn live(data: &Data) -> Result<Live, Error> {
    let f = &data.platform.flags;
    let beta = f.is_enabled(Flag::BetaScore).await?;
    Ok(Live { game: f.is_enabled(Flag::DiscordGame).await?, beta, quests: beta && f.is_enabled(Flag::Quests).await?, streaks: f.is_enabled(Flag::Streaks).await? })
}

/// The member's linked account if they may play, or the screen that says why not.
async fn player(data: &Data, user: &User, lang: Lang, live: &Live) -> Result<Result<Linked, CreateEmbed>, Error> {
    if !live.game {
        return Ok(Err(brand::note(Tone::Info, lang.pick("The OnlyCase game isn't open yet: it's coming soon!", "Le jeu OnlyCase n'est pas encore ouvert : il arrive bientôt !"))));
    }
    let linked = store::linked_by_discord(&data.platform, &user.id.to_string()).await?;
    let rules = store::role_rules(&data.platform).await?;
    Ok(match game::blocked(linked.as_ref().map(|l| &l.state), rules) {
        Some(b) => Err(brand::note(Tone::No, b.text(lang))),
        None => Ok(linked.expect("checked by blocked")),
    })
}

fn button(id: &str, en: &str, fr: &str, emoji: char, lang: Lang, current: &str) -> CreateButton {
    let style = if id == current { ButtonStyle::Primary } else { ButtonStyle::Secondary };
    CreateButton::new(id).label(lang.pick(en, fr)).emoji(emoji).style(style)
}

/// The navigation row under every screen.
fn nav(live: &Live, lang: Lang, current: &str) -> CreateActionRow {
    let mut b = vec![button(HOME, "Home", "Accueil", '🎮', lang, current)];
    if live.quests {
        b.push(button(QUESTS, "Quests", "Quêtes", '🎯', lang, current));
    }
    if live.streaks {
        b.push(button(STREAKS, "Streaks", "Séries", '🔥', lang, current));
    }
    b.push(button(COLLECTION, "Collection", "Collection", '🗂', lang, current));
    if live.beta {
        b.push(button(TOP, "Leaderboard", "Classement", '🏆', lang, current));
    }
    CreateActionRow::Buttons(b)
}

fn card(data: &Data, l: &Linked, colour: u32) -> CreateEmbed {
    brand::card(data, colour).author(CreateEmbedAuthor::new(format!("{} · OnlyCase", l.username)).icon_url(format!("{}/icon", data.config.app_url)))
}

async fn home(data: &Data, l: &Linked, lang: Lang, live: &Live, banner: Option<String>) -> Result<Screen, Error> {
    let p = &data.platform;
    let level = level_of(l.state.beta_points.max(0));
    let mut e = card(data, l, brand::EPIC).title(format!("🎮 {}", game::level_line(&level, lang)));
    let mut desc = banner.map(|b| format!("{b}\n\n")).unwrap_or_default();
    if live.beta {
        desc.push_str(&game::level_progress(&level, lang));
    }
    e = e.description(desc);
    let mut rows = vec![];
    if live.quests {
        let b = quest_board(p, &l.user_id).await?;
        let pts = game::claimable_points(&b);
        let rank = b.rank.map_or_else(|| "—".to_string(), |r| format!("#{r} / {}", b.participants));
        e = e
            .field(lang.pick("🏆 Rank", "🏆 Rang"), rank, true)
            .field(lang.pick("📅 Quest streak", "📅 Série de quêtes"), lang.pick(format!("{} days", b.streak.days), format!("{} jours", b.streak.days)), true)
            .field(
                lang.pick("🎯 Quests", "🎯 Quêtes"),
                if b.claimable > 0 {
                    lang.pick(format!("**{} to claim** (+{pts} pts)", b.claimable), format!("**{} à réclamer** (+{pts} pts)", b.claimable))
                } else {
                    lang.pick("Nothing to claim right now".to_string(), "Rien à réclamer pour l'instant".to_string())
                },
                true,
            );
        if b.claimable > 0 {
            rows.push(CreateActionRow::Buttons(vec![CreateButton::new(CLAIM).label(lang.pick(format!("Claim all (+{pts} pts)"), format!("Tout réclamer (+{pts} pts)"))).emoji('🎁').style(ButtonStyle::Success)]));
        }
    }
    if live.streaks {
        let s = list_my_streaks(p, &l.user_id).await?;
        let today = s.streaks.iter().filter(|x| x.checked_in_today).count();
        let text = if s.streaks.is_empty() {
            lang.pick("None yet: start one on a creator's page".to_string(), "Aucune : commence-en une sur la page d'un créateur".to_string())
        } else {
            lang.pick(format!("{} active · {today} checked in today", s.streaks.len()), format!("{} en cours · {today} pointées aujourd'hui", s.streaks.len()))
        };
        e = e.field(lang.pick("🔥 Streaks", "🔥 Séries"), text, true);
    }
    let cs = list_my_collections(p, &l.user_id).await?;
    let (done, started) = game::completed(&cs);
    let shards: i64 = cs.iter().map(|c| i64::from(c.shard_balance)).sum();
    e = e.field(
        lang.pick("🗂 Collections", "🗂 Collections"),
        lang.pick(format!("{done} complete out of {started} · ✦ {shards} shards"), format!("{done} complètes sur {started} · ✦ {shards} éclats")),
        true,
    );
    rows.insert(0, nav(live, lang, HOME));
    Ok((e, rows))
}

async fn quests(data: &Data, l: &Linked, lang: Lang, live: &Live) -> Result<Screen, Error> {
    let b = quest_board(&data.platform, &l.user_id).await?;
    let pts = game::claimable_points(&b);
    let lines = |qs: &[engagement::quests::QuestState]| qs.iter().map(|q| game::quest_line(q, lang)).collect::<Vec<_>>().join("\n");
    let ends = |iso: &str| chrono::DateTime::parse_from_rfc3339(iso).map(|d| format!(" · <t:{}:R>", d.timestamp())).unwrap_or_default();
    let e = card(data, l, brand::GOLD)
        .title(lang.pick("🎯 Quests", "🎯 Quêtes"))
        .description(lang.pick(
            "Finish them on the site, claim them here: the points count in the beta leaderboard and level up your Discord role.",
            "Termine-les sur le site, réclame-les ici : les points comptent dans le classement bêta et font monter ton rôle Discord.",
        ))
        .field(format!("{}{}", lang.pick("Today", "Aujourd'hui"), ends(&b.daily.ends_at)), lines(&b.daily.quests), false)
        .field(format!("{}{}", lang.pick("This week", "Cette semaine"), ends(&b.weekly.ends_at)), lines(&b.weekly.quests), false);
    let mut rows = vec![nav(live, lang, QUESTS)];
    if b.claimable > 0 {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new(CLAIM).label(lang.pick(format!("Claim all (+{pts} pts)"), format!("Tout réclamer (+{pts} pts)"))).emoji('🎁').style(ButtonStyle::Success)]));
    }
    Ok((e, rows))
}

async fn streaks(data: &Data, l: &Linked, lang: Lang, live: &Live, banner: Option<String>) -> Result<Screen, Error> {
    let s = list_my_streaks(&data.platform, &l.user_id).await?;
    let mut desc = banner.map(|b| format!("{b}\n\n")).unwrap_or_default();
    let lines = game::streak_lines(&s, lang);
    if lines.is_empty() {
        desc.push_str(lang.pick(
            "No streak yet. Check in on a creator's page on the site to start one: then you can keep it going from here, every day.",
            "Pas encore de série. Pointe sur la page d'un créateur sur le site pour en commencer une : tu pourras ensuite la continuer d'ici, chaque jour.",
        ));
    } else {
        desc.push_str(&lines.join("\n"));
    }
    if !s.rewards.is_empty() {
        desc.push_str(&lang.pick(
            format!("\n\n🎁 {} streak reward(s) waiting: open them on the site.", s.rewards.len()),
            format!("\n\n🎁 {} récompense(s) de série en attente : ouvre-les sur le site.", s.rewards.len()),
        ));
    }
    let e = card(data, l, brand::WARN).title(lang.pick("🔥 Streaks", "🔥 Séries")).description(desc);
    let mut rows = vec![nav(live, lang, STREAKS)];
    let todo: Vec<CreateButton> = s
        .streaks
        .iter()
        .filter(|x| !x.checked_in_today)
        .take(5)
        .map(|x| CreateButton::new(format!("{CHECK_IN}{}", x.creator.handle)).label(clip(&format!("{} {}", lang.pick("Check in:", "Pointer :"), x.creator.display_name), 80)).emoji('🔥').style(ButtonStyle::Success))
        .collect();
    if !todo.is_empty() {
        rows.push(CreateActionRow::Buttons(todo));
    }
    Ok((e, rows))
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        s.chars().take(n - 1).collect::<String>() + "…"
    }
}

async fn collection(data: &Data, l: &Linked, lang: Lang, live: &Live) -> Result<Screen, Error> {
    let cs = list_my_collections(&data.platform, &l.user_id).await?;
    let (done, started) = game::completed(&cs);
    let lines = game::collection_lines(&cs, lang);
    let desc = if lines.is_empty() {
        lang.pick("Your collection is empty for now.".to_string(), "Ta collection est vide pour l'instant.".to_string())
    } else {
        let more = if cs.len() > lines.len() { lang.pick(format!("\n\n…and {} more on the site.", cs.len() - lines.len()), format!("\n\n…et {} de plus sur le site.", cs.len() - lines.len())) } else { String::new() };
        format!("{}{more}", lines.join("\n\n"))
    };
    let e = card(data, l, brand::ACCENT)
        .title(lang.pick(format!("🗂 Collections · {done}/{started} complete"), format!("🗂 Collections · {done}/{started} complètes")))
        .description(clip(&desc, 4000));
    Ok((e, vec![nav(live, lang, COLLECTION)]))
}

async fn top(data: &Data, l: &Linked, lang: Lang, live: &Live) -> Result<Screen, Error> {
    let s = beta_scoreboard(&data.platform, &l.user_id).await?;
    let e = card(data, l, brand::GOLD)
        .title(lang.pick(format!("🏆 Beta leaderboard · {} testers", s.participants), format!("🏆 Classement bêta · {} testeurs", s.participants)))
        .description(game::leaderboard_lines(&s, lang).join("\n"));
    Ok((e, vec![nav(live, lang, TOP)]))
}

/// Claims every finished quest, then cheers a new level in the games channel.
async fn claim(ctx: &serenity::Context, data: &Data, l: &Linked, user: &User, lang: Lang) -> Result<String, Error> {
    let before = l.state.beta_points;
    let got = claim_all_quests(&data.platform, &l.user_id).await?.points;
    if got <= 0 {
        return Ok(lang.pick("Nothing new to claim.", "Rien de nouveau à réclamer.").to_string());
    }
    let after = before + i64::from(got);
    let mut text = lang.pick(format!("🎁 **+{got} beta points!**"), format!("🎁 **+{got} points bêta !**"));
    if let Some(level) = game::level_up(before, after) {
        text.push_str(&format!("\n🎉 {}", game::level_line(&level, lang)));
        let en = format!("🎉 {} reaches **{}**!", user.id.mention(), game::level_line(&level, Lang::En));
        let fr = format!("{} passe **{}** !", user.id.mention(), game::level_line(&level, Lang::Fr));
        let e = brand::card(data, brand::EPIC).description(both(&en, &fr));
        post(ctx, data, Chan::Games, CreateMessage::new().embed(e)).await;
        // The role follows at once instead of at the next sync.
        super::sync::sync_one(ctx, data, &user.id.to_string()).await?;
    }
    Ok(text)
}

async fn check_in(data: &Data, l: &Linked, handle: &str, lang: Lang) -> String {
    match check_in_streak(&data.platform, &l.user_id, handle, None).await {
        Ok(r) if r.already_checked_in => lang.pick("Already checked in today.".to_string(), "Déjà pointé aujourd'hui.".to_string()),
        Ok(r) => {
            let mut t = lang.pick(format!("🔥 Checked in: **{} days** in a row.", r.current), format!("🔥 Pointé : **{} jours** d'affilée.", r.current));
            for g in r.rewards {
                t.push_str(&lang.pick(format!("\n🎁 Goal reached ({} days): open your reward on the site.", g.days), format!("\n🎁 Objectif atteint ({} jours) : ouvre ta récompense sur le site.", g.days)));
            }
            t
        }
        Err(e) => format!("⚠️ {}", e.message()),
    }
}

/// Play OnlyCase from Discord: your level, quests, streaks, collection and the leaderboard.
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    name_localized("fr", "jouer"),
    description_localized("fr", "Joue à OnlyCase depuis Discord : niveau, quêtes, séries, collection et classement.")
)]
pub async fn play(ctx: Context<'_>) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    let data = ctx.data();
    ctx.defer_ephemeral().await?;
    let live = live(data).await?;
    let l = match player(data, ctx.author(), lang, &live).await? {
        Ok(l) => l,
        Err(e) => {
            ctx.send(CreateReply::default().embed(e).ephemeral(true)).await?;
            return Ok(());
        }
    };
    let (e, rows) = home(data, &l, lang, &live, None).await?;
    ctx.send(CreateReply::default().embed(e).components(rows).ephemeral(true)).await?;
    Ok(())
}

/// The game's buttons. `false` when the button is not the game's.
pub async fn on_component(ctx: &serenity::Context, data: &Data, i: &ComponentInteraction) -> Result<bool, Error> {
    let id = i.data.custom_id.as_str();
    if !id.starts_with(PREFIX) {
        return Ok(false);
    }
    let lang = Lang::from_locale(&i.locale);
    // Answer at once, then edit: the screens read several tables.
    i.create_response(&ctx.http, CreateInteractionResponse::Acknowledge).await?;
    let live = live(data).await?;
    let l = match player(data, &i.user, lang, &live).await? {
        Ok(l) => l,
        Err(e) => {
            i.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(vec![])).await?;
            return Ok(true);
        }
    };
    let (e, rows) = match id {
        QUESTS if live.quests => quests(data, &l, lang, &live).await?,
        CLAIM if live.quests => {
            let banner = claim(ctx, data, &l, &i.user, lang).await?;
            // Read the account again: the points just changed.
            let l = store::linked_by_discord(&data.platform, &i.user.id.to_string()).await?.unwrap_or(l);
            home(data, &l, lang, &live, Some(banner)).await?
        }
        STREAKS if live.streaks => streaks(data, &l, lang, &live, None).await?,
        id if id.starts_with(CHECK_IN) && live.streaks => {
            let banner = check_in(data, &l, &id[CHECK_IN.len()..], lang).await;
            streaks(data, &l, lang, &live, Some(banner)).await?
        }
        COLLECTION => collection(data, &l, lang, &live).await?,
        TOP if live.beta => top(data, &l, lang, &live).await?,
        _ => home(data, &l, lang, &live, None).await?,
    };
    i.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(rows)).await?;
    Ok(true)
}
