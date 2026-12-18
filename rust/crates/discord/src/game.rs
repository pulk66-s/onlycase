//! The OnlyCase game on Discord (`/play`, flag `discordGame`): what a linked member sees and does of the site's game
//! (beta level and points, quests, creator streaks, collections, the beta leaderboard), written for Discord. The rules
//! here have no Discord in them; `bot::game` reads the site's data, shows these screens and runs the actions.
//!
//! Never a photo, a purchase or a craft: those stay on the site. Opening the cases a member already holds is in
//! `crate::cases` (flag `discordCases`).


use engagement::beta_score::Scoreboard;
use engagement::quests::{QuestBoard, QuestState};
use engagement::rules::quests::{level_of, Level};
use engagement::streaks::MyStreaks;

use platform::{Platform, Result};

use crate::roles::{in_good_standing, AccountState, RoleRules};

/// A quest title with its target: "Open {n} cases" → "Open 3 cases".
pub fn quest_title(q: &QuestState) -> String {
    q.title.replace("{n}", &q.target.to_string())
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
    pub fn text(self) -> &'static str {
        match self {
            Blocked::NotLinked => "Link your OnlyCase account first with **/link**: the game uses your real collection, quests and points.",
            Blocked::NotMember => "The game is for members whose account is fully set up (verified e-mail, 18+ box, verified age). **/account** says what's missing.",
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
pub fn level_line(l: &Level) -> String {
    format!("Level {} · {}", l.level, l.title)
}

/// Points to the next level, with its bar.
pub fn level_progress(l: &Level) -> String {
    let span = (l.to - l.from).max(1);
    let left = (l.to - l.points).max(0);
    format!("{} `{} / {}`\n{left} pts to level {}", bar(l.points - l.from, span, 12), l.points, l.to, l.level + 1)
}

/// One quest: done or not, title, progress, points.
pub fn quest_line(q: &QuestState) -> String {
    let mark = match (q.done, q.claimed) {
        (_, true) => "✅",
        (true, false) => "🎁",
        _ => "⬜",
    };
    let progress = if q.metric == "sweep" || q.target <= 1 { String::new() } else { format!(" · `{}/{}`", q.progress, q.target) };
    let state = if q.claimed {
        " · claimed"
    } else if q.done {
        " · **to claim**"
    } else {
        ""
    };
    format!("{mark} {} {}{progress} · +{} pts{state}", q.icon, quest_title(q), q.points)
}

/// Points waiting in the finished quests not claimed yet (the sweeps and the tree come on top when claimed).
pub fn claimable_points(b: &QuestBoard) -> i64 {
    b.daily.quests.iter().chain(b.weekly.quests.iter()).filter(|q| q.done && !q.claimed).map(|q| i64::from(q.points)).sum()
}

/// The streaks screen: one line per creator, with today's check-in.
pub fn streak_lines(s: &MyStreaks) -> Vec<String> {
    s.streaks
        .iter()
        .take(15)
        .map(|st| {
            let today = if st.checked_in_today { " · ✅ today" } else { " · ⏳ not yet today" };
            let days = if st.current == 1 { "day" } else { "days" };
            format!("🔥 **{}** · {} {days} ({} {}){today}", st.creator.display_name, st.current, "best", st.best)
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
pub fn collection_lines(cs: &[Collection]) -> Vec<String> {
    cs.iter()
        .take(12)
        .map(|c| {
            let done = if c.completed { " 🏅" } else { "" };
            let shards = if c.shard_balance > 0 { format!(" · ✦ {}", c.shard_balance) } else { String::new() };
            let spares = if c.duplicates > 0 { format!(" · {} {}", c.duplicates, "spare") } else { String::new() };
            format!("**{}**{done} · {}\n{} `{}/{}`{shards}{spares}", c.title, c.creator_name, bar(c.owned, c.total, 10), c.owned, c.total)
        })
        .collect()
}

/// How often a member may show their collection in #games: once every 10 minutes.
pub const SHOWCASE_COOLDOWN_S: i64 = 10 * 60;

/// Seconds left before the member may show their collection again, from when they last did.
pub fn showcase_wait(last: Option<i64>, now: i64) -> Option<i64> {
    last.map(|t| t + SHOWCASE_COOLDOWN_S - now).filter(|left| *left > 0)
}

/// What the other members see of a collection in #games: titles, creators and progress only. Never a photo (the
/// server is open from 13), never the shards or spares (the member's own business). The most complete first.
pub fn showcase_lines(cs: &[Collection]) -> Vec<String> {
    let mut sorted: Vec<&Collection> = cs.iter().collect();
    sorted.sort_by(|a, b| {
        let ratio = |c: &Collection| if c.total > 0 { c.owned as f64 / c.total as f64 } else { 0.0 };
        b.completed.cmp(&a.completed).then(ratio(b).total_cmp(&ratio(a))).then(b.owned.cmp(&a.owned))
    });
    sorted
        .into_iter()
        .take(8)
        .map(|c| {
            let done = if c.completed { " 🏅" } else { "" };
            format!("**{}**{done} · {}\n{} `{}/{}`", c.title, c.creator_name, bar(c.owned, c.total, 10), c.owned, c.total)
        })
        .collect()
}

/// Photos owned across every collection.
pub fn owned_total(cs: &[Collection]) -> i64 {
    cs.iter().map(|c| c.owned).sum()
}

/// Collections completed out of those started.
pub fn completed(cs: &[Collection]) -> (usize, usize) {
    (cs.iter().filter(|c| c.completed).count(), cs.len())
}

/// The leaderboard screen: the top of the beta contest, the member's own line under it when they are not in it.
pub fn leaderboard_lines(s: &Scoreboard) -> Vec<String> {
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
            let me = if r.me { " ← you" } else { "" };
            format!("{} **{}** · {} pts{me}", medal(r.rank), r.username, r.points)
        })
        .collect();
    if !s.leaderboard.iter().take(10).any(|r| r.me) {
        lines.push(match s.me.rank {
            Some(r) => format!("…\n`{r:>2}` **you** · {} pts", s.me.points),
            None => "…\nYou're not on the board yet: claim a quest to enter.".to_string(),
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
    fn titles() {
        assert_eq!(quest_title(&quest("Open {n} cases", 3, 0, false)), "Open 3 cases");
        assert_eq!(quest_title(&quest("Come by today", 1, 0, false)), "Come by today");
    }

    #[test]
    fn quest_lines() {
        let todo = quest_line(&quest("Open {n} cases", 3, 1, false));
        assert!(todo.starts_with("⬜") && todo.contains("`1/3`") && todo.contains("+3 pts"));
        let ready = quest_line(&quest("Open {n} cases", 3, 3, false));
        assert!(ready.starts_with("🎁") && ready.contains("to claim"));
        assert!(quest_line(&quest("Come by today", 1, 1, true)).starts_with("✅"));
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
        assert!(level_line(&level_of(next)).starts_with(&format!("Level {}", first.level + 1)));
    }

    fn coll(title: &str, owned: i64, total: i64, completed: bool) -> Collection {
        Collection { title: title.into(), creator_name: "Ana".into(), owned, total, shard_balance: 40, duplicates: 3, completed }
    }

    #[test]
    fn showcase() {
        assert_eq!(showcase_wait(None, 1000), None);
        assert_eq!(showcase_wait(Some(1000), 1000 + 60), Some(SHOWCASE_COOLDOWN_S - 60));
        assert_eq!(showcase_wait(Some(1000), 1000 + SHOWCASE_COOLDOWN_S), None);
        let cs = [coll("Half", 5, 10, false), coll("Done", 4, 4, true), coll("Most", 9, 10, false)];
        let lines = showcase_lines(&cs);
        assert!(lines[0].starts_with("**Done** 🏅") && lines[1].starts_with("**Most**") && lines[2].starts_with("**Half**"), "{lines:?}");
        // Neither shards nor spares in public.
        assert!(lines.iter().all(|l| !l.contains('✦') && !l.contains("spare")));
        assert_eq!(owned_total(&cs), 18);
        let many: Vec<Collection> = (0..20).map(|i| coll(&format!("C{i}"), 1, 10, false)).collect();
        assert_eq!(showcase_lines(&many).len(), 8);
    }

    #[test]
    fn who_can_play() {
        let rules = RoleRules { age_verification: true, beta_levels: true };
        let ok = AccountState { email_verified: true, adult_declared: true, age_verified: true, banned: false, deleted: false, admin: false, verified_creator: false, beta_points: 0 };
        assert_eq!(blocked(None, rules), Some(Blocked::NotLinked));
        assert_eq!(blocked(Some(&ok), rules), None);
        assert_eq!(blocked(Some(&AccountState { age_verified: false, ..ok.clone() }), rules), Some(Blocked::NotMember));
        assert_eq!(blocked(Some(&AccountState { banned: true, ..ok.clone() }), rules), Some(Blocked::NotMember));
        assert!(Blocked::NotLinked.text().contains("/link"));
    }
}
