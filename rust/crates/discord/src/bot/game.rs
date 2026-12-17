//! `/play` (`/jouer` in French): the OnlyCase game on Discord for linked members (flag `discordGame`). One private
//! message with buttons: home (level, points, rank), quests (claimed from here: the points count on the site), creator
//! streaks (checked in from here), collections, the beta leaderboard. The rules and the texts are in `crate::game`;
//! every action goes through the site's own functions (`engagement`), with their checks (age, self-exclusion, flags).
//!
//! With `discordCases` too: a « Cases » screen to open the cases the member already holds (streak rewards, subscription
//! cases, referral credits; `crate::cases`), their client seed typed in a form, and links to buy on the site.

use catalog::creator::list_my_collections;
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
use super::commands::lang_of;
use super::setup::Chan;
use super::{post, Context, Data, Error};
use crate::cases::{self, Source};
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
const CASES: &str = "game:cases";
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

/// The navigation under every screen (5 buttons a row at most).
fn nav(live: &Live, lang: Lang, current: &str) -> Vec<CreateActionRow> {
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
    if live.cases {
        b.push(button(CASES, "Cases", "Cases", '📦', lang, current));
    }
    b.chunks(5).map(|c| CreateActionRow::Buttons(c.to_vec())).collect()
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
    if live.cases {
        let n: i32 = cases::openable(p, &l.user_id).await?.iter().map(|c| c.credits).sum::<i32>() + cases::referral_credits(p, &l.user_id).await?;
        e = e.field(lang.pick("📦 Cases", "📦 Cases"), lang.pick(format!("{n} to open"), format!("{n} à ouvrir")), true);
    }
    let mut all = nav(live, lang, HOME);
    all.append(&mut rows);
    let rows = all;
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
    let mut rows = nav(live, lang, QUESTS);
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
        let n = s.rewards.len();
        desc.push_str(&match (live.cases, lang) {
            (true, Lang::En) => format!("\n\n🎁 {n} streak reward(s) waiting: open them in **📦 Cases**."),
            (true, Lang::Fr) => format!("\n\n🎁 {n} récompense(s) de série en attente : ouvre-les dans **📦 Cases**."),
            (false, Lang::En) => format!("\n\n🎁 {n} streak reward(s) waiting: open them on the site."),
            (false, Lang::Fr) => format!("\n\n🎁 {n} récompense(s) de série en attente : ouvre-les sur le site."),
        });
    }
    let e = card(data, l, brand::WARN).title(lang.pick("🔥 Streaks", "🔥 Séries")).description(desc);
    let mut rows = nav(live, lang, STREAKS);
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
    Ok((e, nav(live, lang, COLLECTION)))
}

async fn top(data: &Data, l: &Linked, lang: Lang, live: &Live) -> Result<Screen, Error> {
    let s = beta_scoreboard(&data.platform, &l.user_id).await?;
    let e = card(data, l, brand::GOLD)
        .title(lang.pick(format!("🏆 Beta leaderboard · {} testers", s.participants), format!("🏆 Classement bêta · {} testeurs", s.participants)))
        .description(game::leaderboard_lines(&s, lang).join("\n"));
    Ok((e, nav(live, lang, TOP)))
}

/// After an opening (or a refusal): what to say above the cases, and the colour of the best draw.
struct Banner {
    text: String,
    colour: Option<u32>,
    /// The member must type their client seed first.
    seed: bool,
}

/// The cases screen: what the member can open now, how to get more, and buying on the site.
async fn cases_screen(data: &Data, l: &Linked, lang: Lang, live: &Live, banner: Option<Banner>) -> Result<Screen, Error> {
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
        desc.push_str(lang.pick("No case to open right now.", "Aucune case à ouvrir pour l'instant."));
    } else {
        for c in &held {
            let from = match c.source {
                Source::Streak(_) => lang.pick("🔥 streak reward", "🔥 récompense de série"),
                _ => lang.pick("🔁 subscription", "🔁 abonnement"),
            };
            desc.push_str(&format!("📦 **{}** · {} · ×{} · {from}\n", c.case_name, c.creator_name, c.credits));
        }
        if referral > 0 {
            desc.push_str(&lang.pick(
                format!("🎟 **{referral}** referral credit(s): open any case from the menu below\n"),
                format!("🎟 **{referral}** crédit(s) de parrainage : ouvre la case de ton choix dans le menu ci-dessous\n"),
            ));
        }
    }
    let mut more = vec![];
    if live.streaks {
        more.push(lang.pick(
            "🔥 Keep a streak going with a creator: their goals give free cases (check in from **Streaks**).".to_string(),
            "🔥 Tiens une série chez un créateur : ses objectifs donnent des cases gratuites (pointe depuis **Séries**).".to_string(),
        ));
    }
    if live.referrals {
        let r = get_my_referrals(p, &l.user_id).await?;
        more.push(lang.pick(
            format!("🎟 Invite friends: +{} credit for each verified account made with your link {}", r.credits_per_referral, r.link),
            format!("🎟 Invite des amis : +{} crédit par compte vérifié créé avec ton lien {}", r.credits_per_referral, r.link),
        ));
    }
    more.push(lang.pick(
        "💳 Buy cases on the site: payment, limits and receipts stay there.".to_string(),
        "💳 Achète des cases sur le site : le paiement, les limites et les reçus restent là-bas.".to_string(),
    ));
    let e = card(data, l, colour)
        .title(lang.pick("📦 Cases", "📦 Cases"))
        .description(clip(&desc, 4000))
        .field(lang.pick("Get more cases", "Avoir plus de cases"), clip(&more.join("\n"), 1024), false)
        .footer(serenity::CreateEmbedFooter::new(lang.pick(
            "Draws are provably fair, with your own client seed: check them on the site (Fairness).",
            "Tirages vérifiables, avec ta propre graine client : vérifie-les sur le site (Équité).",
        )));
    let mut rows = nav(live, lang, CASES);
    if seed {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new(SEED).label(lang.pick("Choose my client seed", "Choisir ma graine client")).emoji('🌱').style(ButtonStyle::Success)]));
    }
    let open: Vec<CreateButton> = held
        .iter()
        .take(5)
        .map(|c| CreateButton::new(format!("{OPEN}{}", c.source.code())).label(clip(&format!("{} {}", lang.pick("Open", "Ouvrir"), c.case_name), 80)).emoji('📦').style(ButtonStyle::Success))
        .collect();
    if !open.is_empty() {
        rows.push(CreateActionRow::Buttons(open));
    }
    if referral > 0 {
        let sale = cases::on_sale(p, &l.user_id).await?;
        if !sale.is_empty() {
            let options = sale.iter().map(|c| CreateSelectMenuOption::new(clip(&c.name, 100), c.slug.clone()).description(clip(&c.creator_name, 100))).collect();
            rows.push(CreateActionRow::SelectMenu(
                CreateSelectMenu::new(REFERRAL, CreateSelectMenuKind::String { options }).placeholder(lang.pick("Open a case with a referral credit…", "Ouvrir une case avec un crédit de parrainage…")),
            ));
        }
    }
    if rows.len() < 5 {
        rows.push(CreateActionRow::Buttons(vec![CreateButton::new_link(format!("{}{}", data.config.app_url, lang.pick("/", "/fr"))).label(lang.pick("Buy on OnlyCase", "Acheter sur OnlyCase")).emoji('💳')]));
    }
    rows.truncate(5);
    Ok((e, rows))
}

/// Opens one case and says what came out (or why not).
async fn open_case(data: &Data, l: &Linked, source: &Source, interaction_id: u64, lang: Lang) -> Banner {
    match cases::open(&data.platform, &l.user_id, source, &cases::key_of(interaction_id)).await {
        Ok(r) => Banner { text: cases::draw_lines(&r, lang).join("\n"), colour: cases::best_colour(&r), seed: false },
        Err(e) if cases::needs_seed(&e) => Banner {
            text: lang
                .pick(
                    "🌱 Before your first opening, choose your **client seed**: any word you like. It's mixed into every draw, so nobody (not even OnlyCase) can know your draws in advance.",
                    "🌱 Avant ta première ouverture, choisis ta **graine client** : le mot que tu veux. Elle entre dans chaque tirage : personne (pas même OnlyCase) ne peut connaître tes tirages à l'avance.",
                )
                .to_string(),
            colour: None,
            seed: true,
        },
        Err(e) => Banner {
            text: format!("⚠️ {}", cases::error_text(&e, lang).unwrap_or_else(|| lang.pick("Something went wrong: try again in a moment.", "Un souci est survenu : réessaie dans un instant.").to_string())),
            colour: Some(brand::WARN),
            seed: false,
        },
    }
}

/// The client seed form (from the « Choose my client seed » button).
fn seed_form(lang: Lang) -> CreateModal {
    CreateModal::new(SEED_FORM, lang.pick("Your client seed", "Ta graine client")).components(vec![CreateActionRow::InputText(
        CreateInputText::new(InputTextStyle::Short, lang.pick("Any word (letters, digits, - and _)", "Le mot de ton choix (lettres, chiffres, - et _)"), "seed")
            .placeholder(lang.pick("e.g. sunflower-42", "ex. tournesol-42"))
            .min_length(1)
            .max_length(64)
            .required(true),
    )])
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
                t.push_str(&lang.pick(format!("\n🎁 Goal reached ({} days): a reward to open is waiting for you.", g.days), format!("\n🎁 Objectif atteint ({} jours) : une récompense à ouvrir t'attend.", g.days)));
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
    if id == SEED {
        // A form must be the first answer; it is checked when sent.
        i.create_response(&ctx.http, CreateInteractionResponse::Modal(seed_form(lang))).await?;
        return Ok(true);
    }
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
        CASES if live.cases => cases_screen(data, &l, lang, &live, None).await?,
        id if id.starts_with(OPEN) && live.cases => {
            let banner = match Source::from_code(&id[OPEN.len()..]) {
                // Referral credits are spent from the menu only.
                Some(s) if !matches!(s, Source::Referral(_)) => Some(open_case(data, &l, &s, i.id.get(), lang).await),
                _ => None,
            };
            cases_screen(data, &l, lang, &live, banner).await?
        }
        REFERRAL if live.cases && live.referrals => {
            let slug = match &i.data.kind {
                ComponentInteractionDataKind::StringSelect { values } => values.first().cloned(),
                _ => None,
            };
            let banner = match slug {
                Some(slug) => Some(open_case(data, &l, &Source::Referral(slug), i.id.get(), lang).await),
                None => None,
            };
            cases_screen(data, &l, lang, &live, banner).await?
        }
        _ => home(data, &l, lang, &live, None).await?,
    };
    i.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(rows)).await?;
    Ok(true)
}

/// The client seed form was sent. `false` when the form is not the game's.
pub async fn on_modal(ctx: &serenity::Context, data: &Data, m: &ModalInteraction) -> Result<bool, Error> {
    if m.data.custom_id != SEED_FORM {
        return Ok(false);
    }
    let lang = Lang::from_locale(&m.locale);
    // The form came from the game's message: acknowledge, then edit that message.
    m.create_response(&ctx.http, CreateInteractionResponse::Acknowledge).await?;
    let live = live(data).await?;
    let l = match player(data, &m.user, lang, &live).await? {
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
            text: lang.pick("⚠️ 1 to 64 letters (no accents), digits, - or _. Try again.", "⚠️ De 1 à 64 lettres (sans accents), chiffres, - ou _. Réessaie.").to_string(),
            colour: Some(brand::WARN),
            seed: true,
        },
        Some(seed) => match economy::Economy::new(data.platform.clone()).set_client_seed(&l.user_id, &seed).await {
            Ok(()) => Banner {
                text: lang.pick(format!("🌱 Client seed saved: `{seed}`. Open your case!"), format!("🌱 Graine client enregistrée : `{seed}`. Ouvre ta case !")),
                colour: None,
                seed: false,
            },
            Err(e) => Banner { text: format!("⚠️ {}", cases::error_text(&e, lang).unwrap_or_default()), colour: Some(brand::WARN), seed: true },
        },
    };
    let (e, rows) = cases_screen(data, &l, lang, &live, Some(banner)).await?;
    m.edit_response(&ctx.http, EditInteractionResponse::new().embed(e).components(rows)).await?;
    Ok(true)
}
