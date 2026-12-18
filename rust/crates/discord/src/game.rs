//! The OnlyCase game on Discord (`/play`, flag `discordGame`): what a linked member sees and does of the site's game
//! (beta level and points, quests, creator streaks, collections, the beta leaderboard), written for Discord. The rules
//! here have no Discord in them; `bot::game` reads the site's data, shows these screens and runs the actions.
//!
//! Never a photo, a purchase or a craft: those stay on the site. Opening the cases a member already holds is in
//! `crate::cases` (flag `discordCases`).

use std::collections::BTreeMap;
use std::sync::OnceLock;

use engagement::beta_score::Scoreboard;
use engagement::quests::{QuestBoard, QuestState};
use engagement::rules::quests::{level_of, Level};
use engagement::streaks::MyStreaks;

use platform::{Platform, Result};

use crate::lang::Lang;
use crate::roles::{in_good_standing, AccountState, RoleRules};

static QUESTS_FR: &str = include_str!("../assets/quests-fr.json");

fn fr_dict() -> &'static BTreeMap<String, String> {
    static DICT: OnceLock<BTreeMap<String, String>> = OnceLock::new();
    DICT.get_or_init(|| serde_json::from_str(QUESTS_FR).expect("assets/quests-fr.json"))
}

/// A title of the site's quests or levels (English in the code) in the member's language.
pub fn tr(en: &str, lang: Lang) -> String {
    match lang {
        Lang::En => en.to_string(),
        Lang::Fr => fr_dict().get(en).cloned().unwrap_or_else(|| en.to_string()),
    }
}

/// A quest title with its target: "Open {n} cases" → "Open 3 cases".
pub fn quest_title(q: &QuestState, lang: Lang) -> String {
    tr(q.title, lang).replace("{n}", &q.target.to_string())
}

/// A progress bar: `filled` out of `width` blocks.
pub fn bar(done: i64, total: i64, width: usize) -> String {
    let filled = if total <= 0 { width } else { ((done.clamp(0, total) as f64 / total as f64) * width as f64).round() as usize };
    "▰".repeat(filled) + &"▱".repeat(width - filled)
}

/// Why someone can't play (or `None`: they can). The game is for those who hold the Member role.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blocked {
    NotLinked,
    /// Linked, but not (or no longer) an adult in good standing on the site.
    NotMember,
}

impl Blocked {
    pub fn text(self, lang: Lang) -> &'static str {
        match self {
            Blocked::NotLinked => lang.pick(
                "Link your OnlyCase account first with **/link**: the game uses your real collection, quests and points.",
                "Relie d'abord ton compte OnlyCase avec **/lier** : le jeu utilise ta vraie collection, tes quêtes et tes points.",
            ),
            Blocked::NotMember => lang.pick(
                "The game is for members whose account is fully set up (verified e-mail, 18+ box, verified age). **/account** says what's missing.",
                "Le jeu est réservé aux membres dont le compte est complet (e-mail vérifié, case 18 ans, âge vérifié). **/moncompte** te dit ce qui manque.",
            ),
        }
    }
}

pub fn blocked(account: Option<&AccountState>, rules: RoleRules) -> Option<Blocked> {
    match account {
        None => Some(Blocked::NotLinked),
        Some(a) if !in_good_standing(a, rules) => Some(Blocked::NotMember),
        Some(_) => None,
    }
}

/// The level reached when `before` points become `after`, if it is a new one.
pub fn level_up(before: i64, after: i64) -> Option<Level> {
    let (b, a) = (level_of(before.max(0)), level_of(after.max(0)));
    (a.level > b.level).then_some(a)
}

/// "Level 4 · Bug hunter" in the member's language.
pub fn level_line(l: &Level, lang: Lang) -> String {
    format!("{} {} · {}", lang.pick("Level", "Niveau"), l.level, tr(l.title, lang))
}

/// Points to the next level, with its bar.
pub fn level_progress(l: &Level, lang: Lang) -> String {
    let span = (l.to - l.from).max(1);
    let left = (l.to - l.points).max(0);
    format!("{} `{} / {}`\n{}", bar(l.points - l.from, span, 12), l.points, l.to, lang.pick(format!("{left} pts to level {}", l.level + 1), format!("Encore {left} pts pour le niveau {}", l.level + 1)))
}

/// One quest: done or not, title, progress, points.
pub fn quest_line(q: &QuestState, lang: Lang) -> String {
    let mark = match (q.done, q.claimed) {
        (_, true) => "✅",
        (true, false) => "🎁",
        _ => "⬜",
    };
    let progress = if q.metric == "sweep" || q.target <= 1 { String::new() } else { format!(" · `{}/{}`", q.progress, q.target) };
    let state = if q.claimed {
        lang.pick(" · claimed", " · réclamée")
    } else if q.done {
        lang.pick(" · **to claim**", " · **à réclamer**")
    } else {
        ""
    };
    format!("{mark} {} {}{progress} · +{} pts{state}", q.icon, quest_title(q, lang), q.points)
}

/// Points waiting in the finished quests not claimed yet (the sweeps and the tree come on top when claimed).
pub fn claimable_points(b: &QuestBoard) -> i64 {
    b.daily.quests.iter().chain(b.weekly.quests.iter()).filter(|q| q.done && !q.claimed).map(|q| i64::from(q.points)).sum()
}

/// The streaks screen: one line per creator, with today's check-in.
pub fn streak_lines(s: &MyStreaks, lang: Lang) -> Vec<String> {
    s.streaks
        .iter()
        .take(15)
        .map(|st| {
            let today = if st.checked_in_today { lang.pick(" · ✅ today", " · ✅ aujourd'hui") } else { lang.pick(" · ⏳ not yet today", " · ⏳ pas encore aujourd'hui") };
            let days = lang.pick(if st.current == 1 { "day" } else { "days" }, if st.current == 1 { "jour" } else { "jours" });
            format!("🔥 **{}** · {} {days} ({} {}){today}", st.creator.display_name, st.current, lang.pick("best", "record"), st.best)
        })
        .collect()
}

/// One of the member's collections, as `/play` shows it: the numbers of the site's « my collections » without any
/// media address. `catalog::creator::list_my_collections` signs thumbnail addresses with SEED_MASTER_KEY, which the bot
/// doesn't hold (systemd hides the site's keys from it, docs/DISCORD.md), and the bot never shows images anyway.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Collection {
    pub title: String,
    pub creator_name: String,
    /// Photos owned (bonus excluded).
    pub owned: i64,
    /// Drawable photos of the collection (bonus and photos still pending excluded), like the site.
    pub total: i64,
    pub shard_balance: i32,
    /// Spare copies (bonus excluded).
    pub duplicates: i64,
    pub completed: bool,
}

/// The member's collections, most recently obtained first, collections taken down left out (same rules as
/// `list_my_collections`).
pub async fn my_collections(p: &Platform, user_id: &str) -> Result<Vec<Collection>> {
    let rows: Vec<(String, String, i64, i64, i64, i32, bool)> = sqlx::query_as(
        r#"SELECT s."title", cr."displayName", o."owned", o."spares",
                  (SELECT count(*) FROM "Photo" ph WHERE ph."seriesId" = s."id" AND ph."isBonus" = false AND ph."pendingAt" IS NULL),
                  COALESCE(b."balance", 0), sc."completedAt" IS NOT NULL
             FROM (SELECT p."seriesId", count(*) AS "owned", sum(i."quantity" - 1)::bigint AS "spares", max(i."firstObtainedAt") AS "last"
                     FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
                    WHERE i."userId" = $1 AND p."isBonus" = false GROUP BY p."seriesId") o
             JOIN "Series" s ON s."id" = o."seriesId" AND s."takenDownAt" IS NULL
             JOIN "Creator" cr ON cr."id" = s."creatorId"
             LEFT JOIN "ShardBalance" b ON b."userId" = $1 AND b."seriesId" = s."id"
             LEFT JOIN "SeriesCompletion" sc ON sc."userId" = $1 AND sc."seriesId" = s."id"
            ORDER BY o."last" DESC"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(title, creator_name, owned, duplicates, total, shard_balance, completed)| Collection { title, creator_name, owned, total, shard_balance, duplicates, completed })
        .collect())
}

/// The collections screen: progress of each collection, shards and spare copies. Titles only, never an image.
pub fn collection_lines(cs: &[Collection], lang: Lang) -> Vec<String> {
    cs.iter()
        .take(12)
        .map(|c| {
            let done = if c.completed { " 🏅" } else { "" };
            let shards = if c.shard_balance > 0 { format!(" · ✦ {}", c.shard_balance) } else { String::new() };
            let spares = if c.duplicates > 0 { format!(" · {} {}", c.duplicates, lang.pick("spare", "en double")) } else { String::new() };
            format!("**{}**{done} · {}\n{} `{}/{}`{shards}{spares}", c.title, c.creator_name, bar(c.owned, c.total, 10), c.owned, c.total)
        })
        .collect()
}

/// Collections completed out of those started.
pub fn completed(cs: &[Collection]) -> (usize, usize) {
    (cs.iter().filter(|c| c.completed).count(), cs.len())
}

/// The leaderboard screen: the top of the beta contest, the member's own line under it when they are not in it.
pub fn leaderboard_lines(s: &Scoreboard, lang: Lang) -> Vec<String> {
    let medal = |r: usize| match r {
        1 => "🥇".to_string(),
        2 => "🥈".to_string(),
        3 => "🥉".to_string(),
        n => format!("`{n:>2}`"),
    };
    let mut lines: Vec<String> = s
        .leaderboard
        .iter()
        .take(10)
        .map(|r| {
            let me = if r.me { lang.pick(" ← you", " ← toi") } else { "" };
            format!("{} **{}** · {} pts{me}", medal(r.rank), r.username, r.points)
        })
        .collect();
    if !s.leaderboard.iter().take(10).any(|r| r.me) {
        lines.push(match s.me.rank {
            Some(r) => lang.pick(format!("…\n`{r:>2}` **you** · {} pts", s.me.points), format!("…\n`{r:>2}` **toi** · {} pts", s.me.points)),
            None => lang.pick("…\nYou're not on the board yet: claim a quest to enter.".to_string(), "…\nTu n'es pas encore classé : réclame une quête pour entrer.".to_string()),
        });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use engagement::rules::quests::QuestPeriod;

    fn quest(title: &'static str, target: i64, progress: i64, claimed: bool) -> QuestState {
        QuestState { key: "k", period: QuestPeriod::Daily, metric: "openings", title, icon: "📦", target, points: 3, progress, done: progress >= target, claimed }
    }

    #[test]
    fn titles_in_both_languages() {
        assert_eq!(quest_title(&quest("Open {n} cases", 3, 0, false), Lang::En), "Open 3 cases");
        assert_eq!(quest_title(&quest("Open {n} cases", 3, 0, false), Lang::Fr), "Ouvrir 3 cases");
        assert_eq!(tr("Bug hunter", Lang::Fr), "Chasseur de bugs");
        assert_eq!(tr("Not translated", Lang::Fr), "Not translated");
        // Every level has its French title.
        for t in engagement::rules::quests::LEVEL_TITLES {
            assert_ne!(tr(t, Lang::Fr), "", "{t}");
            assert!(fr_dict().contains_key(t), "{t}");
        }
    }

    #[test]
    fn quest_lines() {
        let todo = quest_line(&quest("Open {n} cases", 3, 1, false), Lang::En);
        assert!(todo.starts_with("⬜") && todo.contains("`1/3`") && todo.contains("+3 pts"));
        let ready = quest_line(&quest("Open {n} cases", 3, 3, false), Lang::Fr);
        assert!(ready.starts_with("🎁") && ready.contains("à réclamer"));
        assert!(quest_line(&quest("Come by today", 1, 1, true), Lang::En).starts_with("✅"));
    }

    #[test]
    fn bars_and_levels() {
        assert_eq!(bar(0, 10, 5), "▱▱▱▱▱");
        assert_eq!(bar(5, 10, 4), "▰▰▱▱");
        assert_eq!(bar(12, 10, 3), "▰▰▰");
        assert_eq!(bar(0, 0, 3), "▰▰▰");
        assert!(level_up(0, 0).is_none());
        let first = level_of(0);
        let next = engagement::rules::quests::level_threshold(first.level + 1);
        assert_eq!(level_up(next - 1, next).map(|l| l.level), Some(first.level + 1));
        assert!(level_up(next, next + 1).is_none());
        assert!(level_line(&level_of(next), Lang::Fr).starts_with(&format!("Niveau {}", first.level + 1)));
    }

    #[test]
    fn who_can_play() {
        let rules = RoleRules { age_verification: true, beta_levels: true };
        let ok = AccountState { email_verified: true, adult_declared: true, age_verified: true, banned: false, deleted: false, admin: false, verified_creator: false, beta_points: 0 };
        assert_eq!(blocked(None, rules), Some(Blocked::NotLinked));
        assert_eq!(blocked(Some(&ok), rules), None);
        assert_eq!(blocked(Some(&AccountState { age_verified: false, ..ok.clone() }), rules), Some(Blocked::NotMember));
        assert_eq!(blocked(Some(&AccountState { banned: true, ..ok.clone() }), rules), Some(Blocked::NotMember));
        assert!(Blocked::NotLinked.text(Lang::Fr).contains("/lier"));
    }
}
