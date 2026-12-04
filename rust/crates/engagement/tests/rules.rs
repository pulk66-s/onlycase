//! # Feature: the rules of streaks and quests, as the member sees them
//!
//! Port of `src/lib/streak.test.ts` and `src/lib/quests.test.ts`: days flip at midnight in Paris; a streak counts
//! consecutive days and breaks after a missed one; a goal is reached once (or at every multiple when repeating); the
//! quests of a period are the same for everyone, never two of the same kind, only for features that are on; levels ask a
//! bit more each time; the quest tree only requires earlier eras and pays more further in.
//!
//! ## What is tested
//! `rules::streak` and `rules::quests` (pure functions).
//!
//! ## How
//! The same inputs and expectations as the TypeScript tests; the translation check reads the French dictionary exported
//! from the TS (`platform::i18n`).

use engagement::rules::quests::*;
use engagement::rules::referral::{is_referral_code, new_referral_code};
use engagement::rules::streak::*;
use platform::i18n::{translate, Locale};
use platform::time::iso;
use platform::Vars;

fn day(s: &str) -> i32 {
    streak_day(iso::parse(s).unwrap())
}

const ALL_ON: fn(platform::Flag) -> bool = |_| true;

/// 23:30 UTC on 14 October is already the 15th in Paris (summer time); winter time is UTC+1.
#[test]
fn streak_day_follows_the_paris_calendar_not_utc() {
    assert_eq!(day("2026-10-14T23:30:00Z"), day("2026-10-15T10:00:00Z"));
    assert_eq!(day("2026-10-15T21:59:00Z") + 1, day("2026-10-15T22:01:00Z"));
    assert_eq!(day("2026-12-31T23:30:00Z"), day("2027-01-01T12:00:00Z"));
}

/// Starts, continues, ignores a second check-in the same day, restarts after a missed day.
#[test]
fn check_in_starts_continues_and_restarts() {
    let mut s = check_in(None, 100);
    assert_eq!(s, StreakState { current: 1, best: 1, last_day: 100, run_start_day: 100 });
    s = check_in(Some(&s), 101);
    s = check_in(Some(&s), 102);
    assert_eq!(s, StreakState { current: 3, best: 3, last_day: 102, run_start_day: 100 });
    assert_eq!(check_in(Some(&s), 102), s);
    s = check_in(Some(&s), 104);
    assert_eq!(s, StreakState { current: 1, best: 3, last_day: 104, run_start_day: 104 });
}

/// A broken streak shows as 0 until the next check-in; not checked in yet today: still alive.
#[test]
fn a_broken_streak_shows_as_zero() {
    let s = StreakState { current: 5, best: 5, last_day: 100, run_start_day: 96 };
    assert_eq!(live_streak(Some(&s), 100), 5);
    assert_eq!(live_streak(Some(&s), 101), 5);
    assert_eq!(live_streak(Some(&s), 102), 0);
    assert_eq!(live_streak(None, 102), 0);
}

const ONCE: GoalTerms = GoalTerms { days: 7, reward_cases: 1, repeat: false };
const EVERY: GoalTerms = GoalTerms { days: 7, reward_cases: 1, repeat: true };

/// Reached once, or at every multiple when repeating.
#[test]
fn goals_are_reached_once_or_at_every_multiple() {
    assert_eq!(reached_milestone(ONCE, 6), None);
    assert_eq!(reached_milestone(ONCE, 7), Some(7));
    assert_eq!(reached_milestone(ONCE, 20), Some(7));
    assert_eq!(reached_milestone(EVERY, 13), Some(7));
    assert_eq!(reached_milestone(EVERY, 14), Some(14));
}

/// Check-ins left before the next reward.
#[test]
fn goals_count_the_check_ins_left() {
    assert_eq!(days_to_goal(ONCE, 0), Some(7));
    assert_eq!(days_to_goal(ONCE, 5), Some(2));
    assert_eq!(days_to_goal(ONCE, 7), None);
    assert_eq!(days_to_goal(EVERY, 7), Some(7));
    assert_eq!(days_to_goal(EVERY, 9), Some(5));
}

/// 2 to 365 days, 1 to 10 cases.
#[test]
fn goals_have_bounded_terms() {
    assert!(goal_issue(ONCE).is_none());
    assert!(goal_issue(GoalTerms { days: 1, ..ONCE }).is_some());
    assert!(goal_issue(GoalTerms { days: 366, ..ONCE }).is_some());
    assert!(goal_issue(GoalTerms { reward_cases: 0, ..ONCE }).is_some());
    assert!(goal_issue(GoalTerms { reward_cases: 11, ..ONCE }).is_some());
}

/// The week starts on Monday (Paris).
#[test]
fn the_week_starts_on_monday() {
    let thursday = day("2026-10-15T12:00:00Z");
    let monday = day("2026-10-12T12:00:00Z");
    assert_eq!(week_start(thursday), monday);
    assert_eq!(week_start(monday), monday);
    assert_eq!(week_start(monday + 6), monday);
    assert_eq!(week_start(monday + 7), monday + 7);
}

/// A day starts at midnight in Paris, summer and winter time, including the night the clocks go back.
#[test]
fn days_flip_at_midnight_in_paris() {
    let start = |s: &str| iso::format(&paris_day_start(day(s)));
    assert_eq!(start("2026-07-01T12:00:00Z"), "2026-06-30T22:00:00.000Z");
    assert_eq!(start("2026-12-01T12:00:00Z"), "2026-11-30T23:00:00.000Z");
    assert_eq!(start("2026-10-25T12:00:00Z"), "2026-10-24T22:00:00.000Z");
    assert_eq!(start("2026-10-26T12:00:00Z"), "2026-10-25T23:00:00.000Z");
}

/// A day ends at the next Paris midnight, a week on Sunday night.
#[test]
fn periods_end_at_paris_midnight() {
    let t = iso::parse("2026-10-15T21:30:00Z").unwrap();
    assert_eq!(iso::format(&current_period(QuestPeriod::Daily, t).ends_at), "2026-10-15T22:00:00.000Z");
    assert_eq!(iso::format(&current_period(QuestPeriod::Weekly, t).ends_at), "2026-10-18T22:00:00.000Z");
    assert_ne!(current_period(QuestPeriod::Daily, iso::parse("2026-10-15T22:30:00Z").unwrap()).key, current_period(QuestPeriod::Daily, t).key);
    assert_eq!(current_period(QuestPeriod::Weekly, iso::parse("2026-10-18T21:59:00Z").unwrap()).key, current_period(QuestPeriod::Weekly, t).key);
}

/// Everyone gets the same quests for a period: the fixed one first, the sweep (target 4) last, no two of the same kind.
#[test]
fn everyone_gets_the_same_quests() {
    for d in 20_000..20_060 {
        for period in [QuestPeriod::Daily, QuestPeriod::Weekly] {
            let quests = quests_for(period, d, ALL_ON);
            assert_eq!(quests_for(period, d, ALL_ON), quests);
            assert_eq!(quests.len(), 5);
            assert_eq!(quests[0].key, if period == QuestPeriod::Daily { "visit" } else { "regular" });
            let last = quests.last().unwrap();
            assert_eq!((last.key, last.target), ("sweep", 4));
            let mut metrics: Vec<&str> = quests.iter().map(|q| q.metric).collect();
            metrics.sort();
            metrics.dedup();
            assert_eq!(metrics.len(), 5);
        }
    }
}

/// The daily quests change from day to day.
#[test]
fn daily_quests_rotate() {
    let mut keys: Vec<String> = (0..14).map(|i| quests_for(QuestPeriod::Daily, 20_000 + i, ALL_ON).iter().map(|q| q.key).collect::<Vec<_>>().join(",")).collect();
    keys.sort();
    keys.dedup();
    assert!(keys.len() > 5);
}

/// Only quests whose feature is on are offered.
#[test]
fn only_quests_whose_feature_is_on() {
    let keys = |period, on: &[&str]| quests_for(period, 20_000, |f| on.contains(&f.key())).iter().map(|q| q.key).collect::<Vec<_>>();
    assert_eq!(keys(QuestPeriod::Daily, &[]), vec!["visit", "sweep"]);
    assert_eq!(keys(QuestPeriod::Weekly, &["feedback"]), vec!["regular", "feedback1", "sweep"]);
    let quests = quests_for(QuestPeriod::Daily, 20_000, |f| f != platform::Flag::Trading);
    assert!(quests.iter().all(|q| q.flag != Some(platform::Flag::Trading)));
}

/// A claim is named by member, period and quest.
#[test]
fn a_claim_is_named_by_member_period_and_quest() {
    let id = quest_source_id("cuid123", &current_period(QuestPeriod::Weekly, iso::parse("2026-10-15T12:00:00Z").unwrap()).key, "open50");
    let q = parse_quest_source(&id).unwrap();
    assert_eq!((q.period, q.day, q.key.as_str()), (QuestPeriod::Weekly, i64::from(day("2026-10-12T12:00:00Z")), "open50"));
    assert!(parse_quest_source("feedback-id").is_none());
}

fn placeholders(s: &str) -> Vec<String> {
    let mut out: Vec<String> = s.split('{').skip(1).filter_map(|p| p.split_once('}').map(|(n, _)| n.to_string())).filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).collect();
    out.sort();
    out
}

/// Every quest title, level, tree title and description, and era is translated, with the same placeholders.
#[test]
fn every_quest_text_is_translated_with_the_same_placeholders() {
    let mut texts: Vec<&str> = quest_catalog().iter().map(|q| q.title).collect();
    texts.extend(LEVEL_TITLES);
    texts.extend(QUEST_TREE.iter().flat_map(|q| [q.title, q.description]));
    texts.extend(QUEST_ERAS);
    // The dictionary the services use (exported from src/i18n/fr): every text must have an entry, even when it reads the same.
    let dictionary: serde_json::Map<String, serde_json::Value> = serde_json::from_str(include_str!("../../platform/src/i18n/fr.json")).unwrap();
    for en in texts {
        assert!(dictionary.contains_key(en), "{en} is not translated");
        let fr = translate(Locale::FR, en, &Vars::new());
        assert_eq!(placeholders(&fr), placeholders(en), "{en}");
    }
}

/// Levels climb with the beta score.
#[test]
fn levels_climb_with_the_score() {
    let l = level_of(0);
    assert_eq!((l.level, l.title, l.from, l.to, l.progress.0), (1, "Newcomer", 0, 20, 0.0));
    assert_eq!(level_of(19).level, 1);
    let l = level_of(20);
    assert_eq!((l.level, l.title, l.progress.0), (2, "Explorer", 0.0));
    assert!((level_of(35).progress.0 - 0.5).abs() < 1e-9);
    let l = level_of(1530);
    assert_eq!((l.level, l.title, l.to), (12, "Mythic", 1880));
    assert_eq!(level_of(5000).title, "Mythic");
}

/// Each level asks at least as much as the previous one.
#[test]
fn each_level_asks_a_bit_more() {
    let froms: Vec<i64> = (1..=LEVEL_TITLES.len() as i64).map(level_threshold).collect();
    let steps: Vec<i64> = froms.windows(2).map(|w| w[1] - w[0]).collect();
    for w in steps.windows(2) {
        assert!(w[1] >= w[0]);
    }
}

/// The tree only requires quests of earlier eras; every quest before the last era leads somewhere; the first era requires nothing.
#[test]
fn the_tree_only_requires_earlier_eras() {
    let by_key = |k: &str| QUEST_TREE.iter().find(|q| q.key == k);
    let mut keys: Vec<&str> = QUEST_TREE.iter().map(|q| q.key).collect();
    keys.sort();
    keys.dedup();
    assert_eq!(keys.len(), QUEST_TREE.len());
    for q in &QUEST_TREE {
        assert!((q.era as usize) < QUEST_ERAS.len());
        for r in q.requires {
            assert!(by_key(r).unwrap().era < q.era, "{} <- {r}", q.key);
        }
        if (q.era as usize) < QUEST_ERAS.len() - 1 {
            assert!(QUEST_TREE.iter().any(|x| x.requires.contains(&q.key)), "{}", q.key);
        }
    }
    assert!(QUEST_TREE.iter().filter(|q| q.era == 0).all(|q| q.requires.is_empty()));
}

/// Never two quests in the same spot of the tree.
#[test]
fn never_two_quests_in_the_same_spot() {
    let mut spots: Vec<(i32, i32)> = QUEST_TREE.iter().map(|q| (q.era, q.row)).collect();
    spots.sort();
    spots.dedup();
    assert_eq!(spots.len(), QUEST_TREE.len());
}

/// Further in pays more, and the whole tree stays small (at most 300 points).
#[test]
fn further_in_pays_more() {
    for q in &QUEST_TREE {
        for r in q.requires {
            assert!(q.points >= QUEST_TREE.iter().find(|x| x.key == *r).unwrap().points);
        }
    }
    assert!(tree_total() <= 300);
}

/// A tree claim is named apart from the day's and the week's.
#[test]
fn tree_claims_are_named_apart() {
    assert_eq!(parse_tree_source(&tree_source_id("cuid123", "first_case")).as_deref(), Some("first_case"));
    assert!(parse_quest_source(&tree_source_id("cuid123", "first_case")).is_none());
    assert!(parse_tree_source(&quest_source_id("cuid123", "d20377", "visit")).is_none());
}

/// A new referral code is 8 characters of the unambiguous alphabet.
#[test]
fn new_referral_codes_are_valid() {
    for _ in 0..50 {
        assert!(is_referral_code(&new_referral_code()));
    }
}
