//! `/play`: the OnlyCase game on Discord for linked members (flag `discordGame`). One private
//! message with buttons: home (level, points, rank), quests (claimed from here: the points count on the site), creator
//! streaks (checked in from here), collections, the beta leaderboard. The rules and the texts are in `crate::game`;
//! every action goes through the site's own functions (`engagement`), with their checks (age, self-exclusion, flags).
//!
//! `/showcase` (and « Show the others » under the collection): the member's collection posted in #games, which only
//! members (verified adults) read: titles and progress as text, never a photo, at most once every 10 minutes.
//!
//! With `discordCases` too: a « Cases » screen to open the cases the member already holds (streak rewards, subscription
//! cases, referral credits; `crate::cases`), their client seed typed in a form, and links to buy on the site.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use engagement::beta_score::beta_scoreboard;
use engagement::quests::{claim_all_quests, quest_board};
use engagement::rules::quests::level_of;
use engagement::referrals::get_my_referrals;
use engagement::streaks::{check_in_streak, list_my_streaks};
use platform::Flag;
use poise::serenity_prelude as serenity;
use poise::CreateReply;
use serenity::{
    ButtonStyle, ComponentInteraction, ComponentInteractionDataKind, CreateActionRow, CreateButton, CreateEmbed, CreateEmbedAuthor, CreateInputText,
    CreateInteractionResponse, CreateMessage, CreateModal, CreateSelectMenu, CreateSelectMenuKind, CreateSelectMenuOption, EditInteractionResponse, InputTextStyle,
    Mentionable, ModalInteraction, User,
};

use super::brand::{self, Tone};
use super::setup::Chan;
use super::{post, Context, Data, Error};
use crate::cases::{self, Source};
use crate::game;
use crate::store::{self, Linked};

const PREFIX: &str = "game:";
const HOME: &str = "game:home";
const QUESTS: &str = "game:quests";
const CLAIM: &str = "game:claim";
const STREAKS: &str = "game:streaks";
const CHECK_IN: &str = "game:checkin:";
const COLLECTION: &str = "game:collection";
const TOP: &str = "game:top";
const CASES: &str = "game:cases";
const SHOW: &str = "game:show";
/// + `Source::code()`.
const OPEN: &str = "game:open:";
/// The menu of cases on sale, for a referral credit (value: the case's slug).
const REFERRAL: &str = "game:referral";
const SEED: &str = "game:seed";
const SEED_FORM: &str = "game:seedform";

type Screen = (CreateEmbed, Vec<CreateActionRow>);

/// Which parts of the game are live, from the site's flags.
struct Live {
    game: bool,
    beta: bool,
    quests: bool,
    streaks: bool,
    cases: bool,
    referrals: bool,
}

async fn live(data: &Data) -> Result<Live, Error> {
    let f = &data.platform.flags;
    let beta = f.is_enabled(Flag::BetaScore).await?;
    let game = f.is_enabled(Flag::DiscordGame).await?;
    Ok(Live {
        game,
        beta,
        quests: beta && f.is_enabled(Flag::Quests).await?,
        streaks: f.is_enabled(Flag::Streaks).await?,
        cases: game && f.is_enabled(Flag::DiscordCases).await?,
        referrals: f.is_enabled(Flag::Referrals).await?,
    })
}

/// The member's linked account if they may play, or the screen that says why not.
async fn player(data: &Data, user: &User, live: &Live) -> Result<Result<Linked, CreateEmbed>, Error> {
    if !live.game {
        return Ok(Err(brand::note(Tone::Info, "The OnlyCase game isn't open yet: it's coming soon!")));
    }
    let linked = store::linked_by_discord(&data.platform, &user.id.to_string()).await?;
    let rules = store::role_rules(&data.platform).await?;
    Ok(match game::blocked(linked.as_ref().map(|l| &l.state), rules) {
        Some(b) => Err(brand::note(Tone::No, b.text())),
        None => Ok(linked.expect("checked by blocked")),
    })
}

fn button(id: &str, label: &str, emoji: char, current: &str) -> CreateButton {
    let style = if id == current { ButtonStyle::Primary } else { ButtonStyle::Secondary };
    CreateButton::new(id).label(label).emoji(emoji).style(style)
}

/// The navigation under every screen (5 buttons a row at most).
fn nav(live: &Live, current: &str) -> Vec<CreateActionRow> {
    let mut b = vec![button(HOME, "Home", '🎮', current)];
    if live.quests {
        b.push(button(QUESTS, "Quests", '🎯', current));
    }
    if live.streaks {
        b.push(button(STREAKS, "Streaks", '🔥', current));
    }
    b.push(button(COLLECTION, "Collection", '🗂', current));
    if live.beta {
        b.push(button(TOP, "Leaderboard", '🏆', current));
    }
    if live.cases {
        b.push(button(CASES, "Cases", '📦', current));
    }
    b.chunks(5).map(|c| CreateActionRow::Buttons(c.to_vec())).collect()
}

fn card(data: &Data, l: &Linked, colour: u32) -> CreateEmbed {
    brand::card(data, colour).author(CreateEmbedAuthor::new(format!("{} · OnlyCase", l.username)).icon_url(format!("{}/icon", data.config.app_url)))
}

async fn home(data: &Data, l: &Linked, live: &Live, banner: Option<String>) -> Result<Screen, Error> {
    let p = &data.platform;
    let level = level_of(l.state.beta_points.max(0));
    let mut e = card(data, l, brand::EPIC).title(format!("🎮 {}", game::level_line(&level)));
    let mut desc = banner.map(|b| format!("{b}\n\n")).unwrap_or_default();
    if live.beta {
        desc.push_str(&game::level_progress(&level));
    }
    e = e.description(desc);
    let mut rows = vec![];
    if live.quests {
        let b = quest_board(p, &l.user_id).await?;
        let pts = game::claimable_points(&b);
        let rank = b.rank.map_or_else(|| "—".to_string(), |r| format!("#{r} / {}", b.participants));
        e = e
            .field("🏆 Rank", rank, true)
            .field("📅 Quest streak", format!("{} days", b.streak.days), true)
            .field(
                "🎯 Quests",
                if b.claimable > 0 {
                    format!("**{} to claim** (+{pts} pts)", b.claimable)
                } else {
                    "Nothing to claim right now".to_string()
                },
                true,
            );
        if b.claimable > 0 {
            rows.push(CreateActionRow::Buttons(vec![CreateButton::new(CLAIM).label(format!("Claim all (+{pts} pts)")).emoji('🎁').style(ButtonStyle::Success)]));
        }
    }
    if live.streaks {
        let s = list_my_streaks(p, &l.user_id).await?;
        let today = s.streaks.iter().filter(|x| x.checked_in_today).count();
        let text = if s.streaks.is_empty() {
            "None yet: start one on a creator's page".to_string()
        } else {
            format!("{} active · {today} checked in today", s.streaks.len())
        };
        e = e.field("🔥 Streaks", text, true);
    }
    let cs = game::my_collections(p, &l.user_id).await?;
    let (done, started) = game::completed(&cs);
    let shards: i64 = cs.iter().map(|c| i64::from(c.shard_balance)).sum();
    e = e.field(
        "🗂 Collections",
        format!("{done} complete out of {started} · ✦ {shards} shards"),
        true,
    );
    if live.cases {
        let n: i32 = cases::openable(p, &l.user_id).await?.iter().map(|c| c.credits).sum::<i32>() + cases::referral_credits(p, &l.user_id).await?;
        e = e.field("📦 Cases", format!("{n} to open"), true);
    }
    let mut all = nav(live, HOME);
    all.append(&mut rows);
    let rows = all;
    Ok((e, rows))
}

async fn quests(data: &Data, l: &Linked, live: &Live) -> Result<Screen, Error> {
    let b = quest_board(&data.platform, &l.user_id).await?;
    let pts = game::claimable_points(&b);
    let lines = |qs: &[engagement::quests::QuestState]| qs.iter().map(game::quest_line).collect::<Vec<_>>().join("\n");
    let ends = |iso: &str| chrono::DateTime::parse_from_rfc3339(iso).map(|d| format!(" · <t:{}:R>", d.timestamp())).unwrap_or_default();
    let e = card(data, l, brand::GOLD)
        .title("🎯 Quests")
        .description("Finish them on the site, claim them here: the points count in the beta leaderboard and level up your Discord role.")
        .field(format!("{}{}", "Today", ends(&b.daily.ends_at)), lines(&b.daily.quests), false)
        .field(format!("{}{}", "This week", ends(&b.weekly.ends_at)), lines(&b.weekly.quests), false);
    let mut rows = nav(live, QUESTS);
    if b.claimable > 0 {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new(CLAIM).label(format!("Claim all (+{pts} pts)")).emoji('🎁').style(ButtonStyle::Success)]));
    }
    Ok((e, rows))
}

async fn streaks(data: &Data, l: &Linked, live: &Live, banner: Option<String>) -> Result<Screen, Error> {
    let s = list_my_streaks(&data.platform, &l.user_id).await?;
    let mut desc = banner.map(|b| format!("{b}\n\n")).unwrap_or_default();
    let lines = game::streak_lines(&s);
    if lines.is_empty() {
        desc.push_str("No streak yet. Check in on a creator's page on the site to start one: then you can keep it going from here, every day.");
    } else {
        desc.push_str(&lines.join("\n"));
    }
    if !s.rewards.is_empty() {
        let n = s.rewards.len();
        desc.push_str(&match live.cases {
            true => format!("\n\n🎁 {n} streak reward(s) waiting: open them in **📦 Cases**."),
            false => format!("\n\n🎁 {n} streak reward(s) waiting: open them on the site."),
        });
    }
    let e = card(data, l, brand::WARN).title("🔥 Streaks").description(desc);
    let mut rows = nav(live, STREAKS);
    let todo: Vec<CreateButton> = s
        .streaks
        .iter()
        .filter(|x| !x.checked_in_today)
        .take(5)
        .map(|x| CreateButton::new(format!("{CHECK_IN}{}", x.creator.handle)).label(clip(&format!("{} {}", "Check in:", x.creator.display_name), 80)).emoji('🔥').style(ButtonStyle::Success))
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

async fn collection(data: &Data, l: &Linked, live: &Live, banner: Option<String>) -> Result<Screen, Error> {
    let cs = game::my_collections(&data.platform, &l.user_id).await?;
    let (done, started) = game::completed(&cs);
    let lines = game::collection_lines(&cs);
    let mut desc = banner.map(|b| format!("{b}\n\n")).unwrap_or_default();
    if lines.is_empty() {
        desc.push_str("Your collection is empty for now.");
    } else {
        let more = if cs.len() > lines.len() { format!("\n\n…and {} more on the site.", cs.len() - lines.len()) } else { String::new() };
        desc.push_str(&format!("{}{more}", lines.join("\n\n")));
    }
    let e = card(data, l, brand::ACCENT)
        .title(format!("🗂 Collections · {done}/{started} complete"))
        .description(clip(&desc, 4000));
    let mut rows = nav(live, COLLECTION);
    if !cs.is_empty() {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new(SHOW).label("Show the others").emoji('📣').style(ButtonStyle::Success)]));
    }
    Ok((e, rows))
}

/// When each member last showed their collection (unix seconds), to keep #games readable. In memory: a restart only
/// lets someone show it again a little early.
fn last_shown() -> &'static Mutex<HashMap<u64, i64>> {
    static LAST: OnceLock<Mutex<HashMap<u64, i64>>> = OnceLock::new();
    LAST.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Posts the member's collection in #games, a channel only members (verified adults) read: text only, at their own
/// request, mentioning nobody. Returns what to tell them.
async fn show_collection(ctx: &serenity::Context, data: &Data, l: &Linked, user: &User, live: &Live) -> Result<(Tone, String), Error> {
    let now = data.platform.clock.now().and_utc().timestamp();
    let last = last_shown().lock().expect("showcase lock").get(&user.id.get()).copied();
    if let Some(left) = game::showcase_wait(last, now) {
        return Ok((Tone::Info, format!("You've just shown your collection: again in {}.", crate::text::minutes((left + 59) / 60))));
    }
    let Some(channel) = data.setup.read().await.channel(Chan::Games) else {
        return Ok((Tone::No, "The games channel isn't set up yet.".to_string()));
    };
    let cs = game::my_collections(&data.platform, &l.user_id).await?;
    if cs.is_empty() {
        return Ok((Tone::Info, "Nothing to show yet: open your first case on the site!".to_string()));
    }
    let (done, started) = game::completed(&cs);
    let lines = game::showcase_lines(&cs);
    let more = if cs.len() > lines.len() { format!("\n\n…and {} more.", cs.len() - lines.len()) } else { String::new() };
    let mut e = brand::card(data, brand::ACCENT)
        .author(CreateEmbedAuthor::new(user.display_name()).icon_url(user.face()))
        .title("🗂 My OnlyCase collection")
        .description(clip(&format!("{}\n\n{}{more}", user.id.mention(), lines.join("\n\n")), 4000))
        .field("🏅 Complete", format!("{done} / {started}"), true)
        .field("🖼 Photos", game::owned_total(&cs).to_string(), true);
    if live.beta {
        e = e.field("🎮 Level", game::level_line(&level_of(l.state.beta_points.max(0))), true);
    }
    let e = e.footer(serenity::CreateEmbedFooter::new("/showcase to show yours · /play to play"));
    channel.send_message(&ctx.http, CreateMessage::new().embed(e).allowed_mentions(serenity::CreateAllowedMentions::new())).await?;
    last_shown().lock().expect("showcase lock").insert(user.id.get(), now);
    Ok((Tone::Ok, format!("📣 Your collection is up in {}: only members see it.", channel.mention())))
}

async fn top(data: &Data, l: &Linked, live: &Live) -> Result<Screen, Error> {
    let s = beta_scoreboard(&data.platform, &l.user_id).await?;
    let e = card(data, l, brand::GOLD)
        .title(format!("🏆 Beta leaderboard · {} testers", s.participants))
        .description(game::leaderboard_lines(&s).join("\n"));
    Ok((e, nav(live, TOP)))
}

/// After an opening (or a refusal): what to say above the cases, and the colour of the best draw.
struct Banner {
    text: String,
    colour: Option<u32>,
    /// The member must type their client seed first.
    seed: bool,
}

/// The cases screen: what the member can open now, how to get more, and buying on the site.
async fn cases_screen(data: &Data, l: &Linked, live: &Live, banner: Option<Banner>) -> Result<Screen, Error> {
    let p = &data.platform;
    let held = cases::openable(p, &l.user_id).await?;
    let referral = if live.referrals { cases::referral_credits(p, &l.user_id).await? } else { 0 };
    let mut desc = String::new();
    let mut colour = brand::ACCENT;
    let mut seed = false;
    if let Some(b) = banner {
        desc.push_str(&b.text);
        desc.push_str("\n\n");
        colour = b.colour.unwrap_or(colour);
        seed = b.seed;
    }
    if held.is_empty() && referral == 0 {
        desc.push_str("No case to open right now.");
    } else {
        for c in &held {
            let from = match c.source {
                Source::Streak(_) => "🔥 streak reward",
                _ => "🔁 subscription",
            };
            desc.push_str(&format!("📦 **{}** · {} · ×{} · {from}\n", c.case_name, c.creator_name, c.credits));
        }
        if referral > 0 {
            desc.push_str(&format!("🎟 **{referral}** referral credit(s): open any case from the menu below\n"));
        }
    }
    let mut more = vec![];
    if live.streaks {
        more.push("🔥 Keep a streak going with a creator: their goals give free cases (check in from **Streaks**).".to_string());
    }
    if live.referrals {
        let r = get_my_referrals(p, &l.user_id).await?;
        more.push(format!("🎟 Invite friends: +{} credit for each verified account made with your link {}", r.credits_per_referral, r.link));
    }
    more.push("💳 Buy cases on the site: payment, limits and receipts stay there.".to_string());
    let e = card(data, l, colour)
        .title("📦 Cases")
        .description(clip(&desc, 4000))
        .field("Get more cases", clip(&more.join("\n"), 1024), false)
        .footer(serenity::CreateEmbedFooter::new("Draws are provably fair, with your own client seed: check them on the site (Fairness)."));
    let mut rows = nav(live, CASES);
    if seed {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new(SEED).label("Choose my client seed").emoji('🌱').style(ButtonStyle::Success)]));
    }
    let open: Vec<CreateButton> = held
        .iter()
        .take(5)
        .map(|c| CreateButton::new(format!("{OPEN}{}", c.source.code())).label(clip(&format!("{} {}", "Open", c.case_name), 80)).emoji('📦').style(ButtonStyle::Success))
        .collect();
    if !open.is_empty() {
        rows.push(CreateActionRow::Buttons(open));
    }
    if referral > 0 {
        let sale = cases::on_sale(p, &l.user_id).await?;
        if !sale.is_empty() {
            let options = sale.iter().map(|c| CreateSelectMenuOption::new(clip(&c.name, 100), c.slug.clone()).description(clip(&c.creator_name, 100))).collect();
            rows.push(CreateActionRow::SelectMenu(
                CreateSelectMenu::new(REFERRAL, CreateSelectMenuKind::String { options }).placeholder("Open a case with a referral credit…"),
            ));
        }
    }
    if rows.len() < 5 {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new_link(format!("{}{}", data.config.app_url, "/")).label("Buy on OnlyCase").emoji('💳')]));
    }
    rows.truncate(5);
    Ok((e, rows))
}

/// Opens one case and says what came out (or why not).
async fn open_case(data: &Data, l: &Linked, source: &Source, interaction_id: u64) -> Banner {
    match cases::open(&data.platform, &l.user_id, source, &cases::key_of(interaction_id)).await {
        Ok(r) => Banner { text: cases::draw_lines(&r).join("\n"), colour: cases::best_colour(&r), seed: false },
        Err(e) if cases::needs_seed(&e) => Banner {
            text: "🌱 Before your first opening, choose your **client seed**: any word you like. It's mixed into every draw, so nobody (not even OnlyCase) can know your draws in advance."
                .to_string(),
            colour: None,
            seed: true,
        },
        Err(e) => Banner {
            text: format!("⚠️ {}", cases::error_text(&e).unwrap_or_else(|| "Something went wrong: try again in a moment.".to_string())),
            colour: Some(brand::WARN),
            seed: false,
        },
    }
}

/// The client seed form (from the « Choose my client seed » button).
fn seed_form() -> CreateModal {
    CreateModal::new(SEED_FORM, "Your client seed").components(vec![CreateActionRow::InputText(
        CreateInputText::new(InputTextStyle::Short, "Any word (letters, digits, - and _)", "seed")
            .placeholder("e.g. sunflower-42")
            .min_length(1)
            .max_length(64)
            .required(true),
    )])
}

/// Claims every finished quest, then cheers a new level in the games channel.
async fn claim(ctx: &serenity::Context, data: &Data, l: &Linked, user: &User) -> Result<String, Error> {
    let before = l.state.beta_points;
    let got = claim_all_quests(&data.platform, &l.user_id).await?.points;
    if got <= 0 {
        return Ok("Nothing new to claim.".to_string());
    }
    let after = before + i64::from(got);
    let mut text = format!("🎁 **+{got} beta points!**");
    if let Some(level) = game::level_up(before, after) {
        text.push_str(&format!("\n🎉 {}", game::level_line(&level)));
        let e = brand::card(data, brand::EPIC).description(format!("🎉 {} reaches **{}**!", user.id.mention(), game::level_line(&level)));
        post(ctx, data, Chan::Games, CreateMessage::new().embed(e)).await;
        // The role follows at once instead of at the next sync.
        super::sync::sync_one(ctx, data, &user.id.to_string()).await?;
    }
    Ok(text)
}

async fn check_in(data: &Data, l: &Linked, handle: &str) -> String {
    match check_in_streak(&data.platform, &l.user_id, handle, None).await {
        Ok(r) if r.already_checked_in => "Already checked in today.".to_string(),
        Ok(r) => {
            let mut t = format!("🔥 Checked in: **{} days** in a row.", r.current);
            for g in r.rewards {
                t.push_str(&format!("\n🎁 Goal reached ({} days): a reward to open is waiting for you.", g.days));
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
    ephemeral
)]
pub async fn play(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    ctx.defer_ephemeral().await?;
    let live = live(data).await?;
    let l = match player(data, ctx.author(), &live).await? {
        Ok(l) => l,
        Err(e) => {
            ctx.send(CreateReply::default().embed(e).ephemeral(true)).await?;
            return Ok(());
        }
    };
    let (e, rows) = home(data, &l, &live, None).await?;
    ctx.send(CreateReply::default().embed(e).components(rows).ephemeral(true)).await?;
    Ok(())
}

/// Show your OnlyCase collection to the other members, in the games channel.
#[poise::command(slash_command, guild_only, ephemeral)]
pub async fn showcase(ctx: Context<'_>) -> Result<(), Error> {
    let data = ctx.data();
    ctx.defer_ephemeral().await?;
    let live = live(data).await?;
    let e = match player(data, ctx.author(), &live).await? {
        Ok(l) => {
            let (tone, text) = show_collection(ctx.serenity_context(), data, &l, ctx.author(), &live).await?;
            brand::note(tone, text)
        }
        Err(e) => e,
    };
    ctx.send(CreateReply::default().embed(e).ephemeral(true)).await?;
    Ok(())
}

/// The game's buttons. `false` when the button is not the game's.
pub async fn on_component(ctx: &serenity::Context, data: &Data, i: &ComponentInteraction) -> Result<bool, Error> {
    let id = i.data.custom_id.as_str();
    if !id.starts_with(PREFIX) {
        return Ok(false);
    }
    if id == SEED {
        // A form must be the first answer; it is checked when sent.
        i.create_response(&ctx.http, CreateInteractionResponse::Modal(seed_form())).await?;
        return Ok(true);
    }
    // Answer at once, then edit: the screens read several tables.
    i.create_response(&ctx.http, CreateInteractionResponse::Acknowledge).await?;
    let live = live(data).await?;
    let l = match player(data, &i.user, &live).await? {
        Ok(l) => l,
        Err(e) => {
            i.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(vec![])).await?;
            return Ok(true);
        }
    };
    let (e, rows) = match id {
        QUESTS if live.quests => quests(data, &l, &live).await?,
        CLAIM if live.quests => {
            let banner = claim(ctx, data, &l, &i.user).await?;
            // Read the account again: the points just changed.
            let l = store::linked_by_discord(&data.platform, &i.user.id.to_string()).await?.unwrap_or(l);
            home(data, &l, &live, Some(banner)).await?
        }
        STREAKS if live.streaks => streaks(data, &l, &live, None).await?,
        id if id.starts_with(CHECK_IN) && live.streaks => {
            let banner = check_in(data, &l, &id[CHECK_IN.len()..]).await;
            streaks(data, &l, &live, Some(banner)).await?
        }
        COLLECTION => collection(data, &l, &live, None).await?,
        SHOW => {
            let (tone, text) = show_collection(ctx, data, &l, &i.user, &live).await?;
            let mark = match tone {
                Tone::Ok => "✅",
                Tone::No => "⛔",
                Tone::Info => "ℹ️",
            };
            collection(data, &l, &live, Some(format!("{mark} {text}"))).await?
        }
        TOP if live.beta => top(data, &l, &live).await?,
        CASES if live.cases => cases_screen(data, &l, &live, None).await?,
        id if id.starts_with(OPEN) && live.cases => {
            let banner = match Source::from_code(&id[OPEN.len()..]) {
                // Referral credits are spent from the menu only.
                Some(s) if !matches!(s, Source::Referral(_)) => Some(open_case(data, &l, &s, i.id.get()).await),
                _ => None,
            };
            cases_screen(data, &l, &live, banner).await?
        }
        REFERRAL if live.cases && live.referrals => {
            let slug = match &i.data.kind {
                ComponentInteractionDataKind::StringSelect { values } => values.first().cloned(),
                _ => None,
            };
            let banner = match slug {
                Some(slug) => Some(open_case(data, &l, &Source::Referral(slug), i.id.get()).await),
                None => None,
            };
            cases_screen(data, &l, &live, banner).await?
        }
        _ => home(data, &l, &live, None).await?,
    };
    i.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(rows)).await?;
    Ok(true)
}

/// The client seed form was sent. `false` when the form is not the game's.
pub async fn on_modal(ctx: &serenity::Context, data: &Data, m: &ModalInteraction) -> Result<bool, Error> {
    if m.data.custom_id != SEED_FORM {
        return Ok(false);
    }
    // The form came from the game's message: acknowledge, then edit that message.
    m.create_response(&ctx.http, CreateInteractionResponse::Acknowledge).await?;
    let live = live(data).await?;
    let l = match player(data, &m.user, &live).await? {
        Ok(l) if live.cases => l,
        Ok(_) => return Ok(true),
        Err(e) => {
            m.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(vec![])).await?;
            return Ok(true);
        }
    };
    let typed = m
        .data
        .components
        .iter()
        .flat_map(|row| row.components.iter())
        .find_map(|c| match c {
            serenity::ActionRowComponent::InputText(t) if t.custom_id == "seed" => t.value.clone(),
            _ => None,
        })
        .unwrap_or_default();
    let banner = match cases::clean_seed(&typed) {
        None => Banner {
            text: "⚠️ 1 to 64 letters (no accents), digits, - or _. Try again.".to_string(),
            colour: Some(brand::WARN),
            seed: true,
        },
        Some(seed) => match economy::Economy::new(data.platform.clone()).set_client_seed(&l.user_id, &seed).await {
            Ok(()) => Banner {
                text: format!("🌱 Client seed saved: `{seed}`. Open your case!"),
                colour: None,
                seed: false,
            },
            Err(e) => Banner { text: format!("⚠️ {}", cases::error_text(&e).unwrap_or_default()), colour: Some(brand::WARN), seed: true },
        },
    };
    let (e, rows) = cases_screen(data, &l, &live, Some(banner)).await?;
    m.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(rows)).await?;
    Ok(true)
}
