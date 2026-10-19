//! Beta quests (`src/lib/quests.ts`): daily and weekly goals that earn beta points, the quest tree, and the levels the beta
//! score climbs through. Days are Europe/Paris calendar days (as for streaks), weeks start on Monday.

use chrono::NaiveDateTime;
use draw_engine::js::JsNum;
use platform::time::{from_millis, millis};
use platform::Flag;
use serde::Serialize;

use super::streak::streak_day;

const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum QuestPeriod {
    Daily,
    Weekly,
}

impl QuestPeriod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekly => "weekly",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "daily" => Some(Self::Daily),
            "weekly" => Some(Self::Weekly),
            _ => None,
        }
    }
}

/// A quest of the day or the week. `metric` is what it counts (see `QuestMetric` in the TS).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestDef {
    pub key: &'static str,
    pub period: QuestPeriod,
    pub metric: &'static str,
    pub target: i64,
    pub points: i32,
    /// English title (translated in the UI); {n} is the target.
    pub title: &'static str,
    pub icon: &'static str,
    /// Only offered while this feature is on.
    pub flag: Option<Flag>,
}

#[allow(clippy::too_many_arguments)]
const fn q(key: &'static str, period: QuestPeriod, metric: &'static str, target: i64, points: i32, title: &'static str, icon: &'static str, flag: Option<Flag>) -> QuestDef {
    QuestDef { key, period, metric, target, points, title, icon, flag }
}

use QuestPeriod::{Daily, Weekly};

/// Always offered, every day / every week.
pub const FIXED: [QuestDef; 2] = [
    q("visit", Daily, "visit", 1, 1, "Come by today", "👋", None),
    q("regular", Weekly, "activeDays", 5, 10, "Claim a daily quest on {n} different days", "📅", None),
];

/// Daily pool: DAILY_PICKS of them are drawn each day, the same for everyone.
pub const DAILY_POOL: [QuestDef; 8] = [
    q("open3", Daily, "openings", 3, 2, "Open {n} cases", "📦", Some(Flag::Purchases)),
    q("open10", Daily, "openings", 10, 3, "Open {n} cases", "📦", Some(Flag::Purchases)),
    q("new2", Daily, "newPhotos", 2, 2, "Discover {n} new photos", "✨", Some(Flag::Purchases)),
    q("checkin", Daily, "checkIn", 1, 2, "Check in on a creator's page", "🔥", Some(Flag::Streaks)),
    q("decraft1", Daily, "decrafts", 1, 2, "Decraft a spare copy", "♻️", Some(Flag::Decraft)),
    q("craft1", Daily, "crafts", 1, 3, "Open a case with your shards", "✦", Some(Flag::Craft)),
    q("message1", Daily, "messages", 1, 2, "Send a message to a creator", "💬", Some(Flag::Messaging)),
    q("offer1", Daily, "tradeOffers", 1, 3, "Propose a trade", "🔁", Some(Flag::Trading)),
];

/// Weekly pool: WEEKLY_PICKS of them are drawn each week.
pub const WEEKLY_POOL: [QuestDef; 9] = [
    q("open50", Weekly, "openings", 50, 8, "Open {n} cases", "📦", Some(Flag::Purchases)),
    q("rare3", Weekly, "rarePulls", 3, 8, "Pull {n} Rare photos or better", "💎", Some(Flag::Purchases)),
    q("creators3", Weekly, "creators", 3, 8, "Open cases from {n} different creators", "🧭", Some(Flag::Purchases)),
    q("complete1", Weekly, "completions", 1, 15, "Complete a collection", "🏅", Some(Flag::Purchases)),
    q("streak5", Weekly, "streak5", 1, 10, "Reach a 5-day streak with a creator", "🔥", Some(Flag::Streaks)),
    q("decraft10", Weekly, "decrafts", 10, 6, "Decraft spare copies of {n} photos", "♻️", Some(Flag::Decraft)),
    q("trades2", Weekly, "tradesDone", 2, 10, "Complete {n} trades", "🤝", Some(Flag::Trading)),
    q("feedback1", Weekly, "feedback", 1, 5, "Send a bug report or an idea", "🐞", Some(Flag::Feedback)),
    q("feature1", Weekly, "featureRequests", 1, 5, "Suggest a feature on the board", "💡", Some(Flag::FeatureRequests)),
];

/// Paid on top once every other quest of the period is claimed.
pub const SWEEPS: [QuestDef; 2] = [
    q("sweep", Daily, "sweep", 0, 3, "Claim all of today's quests", "🎯", None),
    q("sweep", Weekly, "sweep", 0, 10, "Claim all of this week's quests", "🏆", None),
];

pub const DAILY_PICKS: usize = 3;
pub const WEEKLY_PICKS: usize = 3;

/// A period: its key (stored with the claims), its Paris-day bounds and the instant it ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Period {
    pub period: QuestPeriod,
    pub key: String,
    pub first_day: i32,
    pub last_day: i32,
    pub ends_at: NaiveDateTime,
}

/// `weekStart`: the Monday (Paris day number) of the week of `day`. 1970-01-01, day 0, was a Thursday.
pub fn week_start(day: i32) -> i32 {
    day - ((day + 3) % 7)
}

/// `parisDayStart`: the instant a Paris calendar day starts (midnight in Paris: 22:00 or 23:00 UTC the day before).
pub fn paris_day_start(day: i32) -> NaiveDateTime {
    for hours in [1i64, 2] {
        let at = from_millis(i64::from(day) * DAY_MS - hours * 3_600_000);
        if streak_day(at) == day && streak_day(from_millis(millis(&at) - 1)) == day - 1 {
            return at;
        }
    }
    from_millis(i64::from(day) * DAY_MS)
}

pub fn current_period(period: QuestPeriod, now: NaiveDateTime) -> Period {
    let today = streak_day(now);
    let first_day = if period == Daily { today } else { week_start(today) };
    let last_day = if period == Daily { today } else { first_day + 6 };
    Period {
        period,
        key: format!("{}{first_day}", if period == Daily { "d" } else { "w" }),
        first_day,
        last_day,
        ends_at: paris_day_start(last_day + 1),
    }
}

/// `seeded`: a small deterministic generator, so the day's quests are the same for every member and every instance.
fn seeded(seed: i64) -> impl FnMut() -> f64 {
    // `seed >>> 0 || 1`
    let mut s = (seed.rem_euclid(1 << 32)) as u32;
    if s == 0 {
        s = 1;
    }
    move || {
        s = (s ^ (s >> 15)).wrapping_mul(0x2c1b3c6d).wrapping_add(0x9e3779b9);
        f64::from(s) / 4294967296.0
    }
}

/// `questsFor`: the fixed quest, a draw from the pool (among the features that are on), then the sweep bonus whose
/// target is the number of quests before it.
pub fn quests_for(period: QuestPeriod, first_day: i32, enabled: impl Fn(Flag) -> bool) -> Vec<QuestDef> {
    let pool: Vec<QuestDef> = if period == Daily { DAILY_POOL.to_vec() } else { WEEKLY_POOL.to_vec() };
    let pool: Vec<QuestDef> = pool.into_iter().filter(|q| q.flag.is_none_or(&enabled)).collect();
    let mut rand = seeded(i64::from(first_day) * 7919 + if period == Daily { 1 } else { 2 });
    let mut shuffled = pool;
    for i in (1..shuffled.len()).rev() {
        let j = (rand() * (i as f64 + 1.0)).floor() as usize;
        shuffled.swap(i, j);
    }
    let picks = if period == Daily { DAILY_PICKS } else { WEEKLY_PICKS };
    let mut picked: Vec<QuestDef> = Vec::new();
    for q in shuffled {
        if picked.len() >= picks {
            break;
        }
        if !picked.iter().any(|x| x.metric == q.metric) {
            picked.push(q);
        }
    }
    let mut quests: Vec<QuestDef> = FIXED.iter().filter(|q| q.period == period).cloned().collect();
    quests.extend(picked);
    let mut sweep = SWEEPS.iter().find(|q| q.period == period).expect("sweep").clone();
    sweep.target = quests.len() as i64;
    quests.push(sweep);
    quests
}

/// `QUEST_CATALOG`: every quest that can be offered.
pub fn quest_catalog() -> Vec<QuestDef> {
    FIXED.iter().chain(DAILY_POOL.iter()).chain(WEEKLY_POOL.iter()).chain(SWEEPS.iter()).cloned().collect()
}

/// `questSourceId`: a claim's ledger source, unique per member, period and quest.
pub fn quest_source_id(user_id: &str, period_key: &str, quest_key: &str) -> String {
    format!("{user_id}:{period_key}:{quest_key}")
}

fn is_word(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestSource {
    pub period: QuestPeriod,
    pub day: i64,
    pub key: String,
}

/// `parseQuestSource`: `/:([dw])(\d+):(\w+)$/`.
pub fn parse_quest_source(source_id: &str) -> Option<QuestSource> {
    let parts: Vec<&str> = source_id.split(':').collect();
    if parts.len() < 3 {
        return None;
    }
    let key = parts[parts.len() - 1];
    let middle = parts[parts.len() - 2];
    if !is_word(key) {
        return None;
    }
    let kind = middle.chars().next()?;
    let digits = &middle[kind.len_utf8()..];
    if !(kind == 'd' || kind == 'w') || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // Number("…") of a long run of digits: a float, here saturated.
    let day = digits.parse::<i64>().unwrap_or(i64::MAX);
    Some(QuestSource { period: if kind == 'd' { Daily } else { Weekly }, day, key: key.to_string() })
}

/* ---------- Levels ---------- */

/// Beta points needed to reach each level (level 1 = 0 points), then +LEVEL_STEP_AFTER per level past the list.
pub const LEVEL_THRESHOLDS: [i64; 12] = [0, 20, 50, 100, 170, 260, 380, 530, 720, 950, 1220, 1530];
pub const LEVEL_STEP_AFTER: i64 = 350;
pub const LEVEL_TITLES: [&str; 12] = ["Newcomer", "Explorer", "Tester", "Bug hunter", "Sharp eye", "Pathfinder", "Veteran", "Expert", "Elite", "Master", "Legend", "Mythic"];

pub fn level_threshold(level: i64) -> i64 {
    let n = LEVEL_THRESHOLDS.len() as i64;
    if level <= n {
        LEVEL_THRESHOLDS[(level - 1) as usize]
    } else {
        LEVEL_THRESHOLDS[LEVEL_THRESHOLDS.len() - 1] + (level - n) * LEVEL_STEP_AFTER
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Level {
    pub level: i64,
    pub title: &'static str,
    pub points: i64,
    pub from: i64,
    pub to: i64,
    pub progress: JsNum,
}

/// `levelOf`: where a score stands: its level, that level's title, and how far it is to the next one (0 to 1).
pub fn level_of(points: i64) -> Level {
    let mut level = 1;
    while points >= level_threshold(level + 1) {
        level += 1;
    }
    let (from, to) = (level_threshold(level), level_threshold(level + 1));
    Level {
        level,
        title: LEVEL_TITLES[(level.min(LEVEL_TITLES.len() as i64) - 1) as usize],
        points,
        from,
        to,
        progress: JsNum((points - from) as f64 / (to - from) as f64),
    }
}

/* ---------- Quest tree ---------- */

pub const QUEST_ERAS: [&str; 6] = ["First steps", "Collector", "Artisan", "Trader", "Legend", "Master"];

/// A one-time quest of the tree, unlocked once the quests it requires are claimed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TreeQuest {
    pub key: &'static str,
    pub era: i32,
    pub row: i32,
    pub icon: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub metric: &'static str,
    pub target: i64,
    pub points: i32,
    pub requires: &'static [&'static str],
}

#[allow(clippy::too_many_arguments)]
const fn t(key: &'static str, era: i32, row: i32, icon: &'static str, title: &'static str, description: &'static str, metric: &'static str, target: i64, points: i32, requires: &'static [&'static str]) -> TreeQuest {
    TreeQuest { key, era, row, icon, title, description, metric, target, points, requires }
}

pub const QUEST_TREE: [TreeQuest; 21] = [
    t("first_case", 0, 0, "📦", "First opening", "Open your first case.", "openings", 1, 3, &[]),
    t("first_feedback", 0, 3, "🐞", "Tester", "Report a bug or send an idea from the beta space.", "feedback", 1, 3, &[]),
    t("openings_10", 1, 0, "🎁", "Getting the hang of it", "Open {n} cases.", "openings", 10, 5, &["first_case"]),
    t("rare_pull", 1, 1, "💎", "Lucky hand", "Pull a Rare photo or better (the middle of its collection's rarities).", "bestRarity", 2, 5, &["first_case"]),
    t("first_message", 1, 2, "💬", "Hello there", "Send a message to a creator.", "messages", 1, 5, &["first_case"]),
    t("first_idea", 1, 3, "💡", "Visionary", "Suggest a feature on the feature board.", "featureRequests", 1, 5, &["first_feedback"]),
    t("openings_50", 2, 0, "🔥", "Regular", "Open {n} cases.", "openings", 50, 8, &["openings_10"]),
    t("decraft", 2, 1, "♻️", "Recycler", "Turn a spare copy back into shards.", "decrafts", 1, 8, &["openings_10"]),
    t("epic_pull", 2, 2, "🔮", "Epic find", "Pull a photo of one of the two rarest rarities of its collection.", "bestRarity", 3, 8, &["rare_pull"]),
    t("streak_3", 2, 3, "📅", "Faithful", "Check in on a creator's page {n} days in a row.", "bestStreak", 3, 8, &["first_message"]),
    t("rated_report", 2, 4, "🏅", "Sharp eye", "Get one of your reports rated by the team.", "ratedFeedback", 1, 8, &["first_feedback"]),
    t("photos_25", 3, 0, "🖼️", "Gallery", "Own {n} different photos.", "photos", 25, 12, &["openings_50"]),
    t("craft", 3, 1, "✦", "Craftsman", "Open a case with your shards.", "crafts", 1, 12, &["decraft"]),
    t("trade", 3, 2, "🤝", "Deal!", "Complete a trade with another member.", "tradesDone", 1, 12, &["decraft"]),
    t("subscribe", 3, 3, "⭐", "Supporter", "Subscribe to a creator.", "subscriptions", 1, 12, &["streak_3"]),
    t("referral", 3, 4, "📣", "Ambassador", "Bring a friend who creates an account with your referral link.", "referrals", 1, 12, &["first_idea", "rated_report"]),
    t("legendary_pull", 4, 0, "👑", "Legendary", "Pull a photo of the rarest rarity of its collection.", "bestRarity", 4, 20, &["openings_50", "epic_pull"]),
    t("complete_series", 4, 1, "🏆", "Full collection", "Complete a whole collection.", "completions", 1, 20, &["photos_25", "craft"]),
    t("trades_5", 4, 2, "⚖️", "Merchant", "Complete {n} trades.", "tradesDone", 5, 20, &["trade"]),
    t("feature_accepted", 4, 4, "🚀", "Architect", "Get one of your feature requests accepted.", "acceptedFeatures", 1, 20, &["first_idea", "rated_report"]),
    t("master", 5, 2, "🌟", "OnlyCase master", "Finish the whole tree.", "unlocked", 1, 40, &["legendary_pull", "complete_series", "trades_5", "feature_accepted", "subscribe", "referral"]),
];

/// `TREE_TOTAL`: what the whole tree is worth.
pub fn tree_total() -> i32 {
    QUEST_TREE.iter().map(|q| q.points).sum()
}

/// `treeSourceId`: a tree quest's ledger source, unique per member and quest.
pub fn tree_source_id(user_id: &str, key: &str) -> String {
    format!("{user_id}:t:{key}")
}

/// `parseTreeSource`: `/:t:(\w+)$/`.
pub fn parse_tree_source(source_id: &str) -> Option<String> {
    let parts: Vec<&str> = source_id.split(':').collect();
    if parts.len() < 3 || parts[parts.len() - 2] != "t" || !is_word(parts[parts.len() - 1]) {
        return None;
    }
    Some(parts[parts.len() - 1].to_string())
}
