//! # Feature: the engagement rules behave exactly like the TypeScript ones
//!
//! Streak days, check-ins, goal milestones, the quests drawn each day and week, the Paris day boundaries, the levels and
//! the referral codes are shared with the front end: the Rust service must compute exactly the same values, otherwise a
//! member would see one thing on the page and be paid another.
//!
//! ## What is tested
//! `rules::streak`, `rules::quests`, `rules::referral` against `golden.json`.
//!
//! ## How
//! `golden.json` is produced by running the TypeScript code itself (`npx tsx rust/tools/engagement-golden.ts` from the
//! repository root), never written by hand: 20 instants around midnight and the DST changes, 840 quest draws (70 days ×
//! 2 periods × 6 sets of flags), 56 goals × 10 streak lengths, 16 scores, 20 ledger sources, 13 referral codes.

use engagement::rules::quests::{current_period, level_of, paris_day_start, parse_quest_source, parse_tree_source, quests_for, tree_total, week_start, QuestPeriod};
use engagement::rules::referral::{new_referral_code_from, normalize_referral_code};
use engagement::rules::streak::{check_in, days_to_goal, goal_issue, live_streak, reached_milestone, streak_day, GoalTerms, StreakState};
use platform::time::iso;
use platform::Flag;
use serde_json::{json, Value};

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).unwrap()
}

fn at(v: &Value) -> chrono::NaiveDateTime {
    iso::parse(v.as_str().unwrap()).unwrap()
}

fn state(v: &Value) -> Option<StreakState> {
    (!v.is_null()).then(|| StreakState {
        current: v["current"].as_i64().unwrap() as i32,
        best: v["best"].as_i64().unwrap() as i32,
        last_day: v["lastDay"].as_i64().unwrap() as i32,
        run_start_day: v["runStartDay"].as_i64().unwrap() as i32,
    })
}

fn state_json(s: &StreakState) -> Value {
    json!({ "current": s.current, "best": s.best, "lastDay": s.last_day, "runStartDay": s.run_start_day })
}

/// The Paris calendar day of each instant, across midnight and both DST changes.
#[test]
fn streak_days_follow_the_paris_calendar() {
    for v in golden()["streakDays"].as_array().unwrap() {
        assert_eq!(i64::from(streak_day(at(&v["at"]))), v["day"].as_i64().unwrap(), "{v}");
    }
}

/// Check-ins and live streaks from three states, on six days.
#[test]
fn check_ins_and_live_streaks_match() {
    let g = golden();
    for v in g["checkIns"].as_array().unwrap() {
        let next = check_in(state(&v["state"]).as_ref(), v["today"].as_i64().unwrap() as i32);
        assert_eq!(state_json(&next), v["next"], "{v}");
    }
    for v in g["lives"].as_array().unwrap() {
        assert_eq!(i64::from(live_streak(state(&v["state"]).as_ref(), v["today"].as_i64().unwrap() as i32)), v["live"].as_i64().unwrap(), "{v}");
    }
}

/// Goal terms (accepted or the same English template and values) and, for each streak length, milestone and days left.
#[test]
fn goals_match() {
    for v in golden()["goals"].as_array().unwrap() {
        let g = GoalTerms { days: v["goal"]["days"].as_i64().unwrap(), reward_cases: v["goal"]["rewardCases"].as_i64().unwrap(), repeat: v["goal"]["repeat"].as_bool().unwrap() };
        let issue = goal_issue(g).map(|(t, vars)| json!({ "template": t, "vars": vars.0.iter().map(|(k, v)| (k.clone(), json!(v.parse::<i64>().unwrap()))).collect::<serde_json::Map<_, _>>() }));
        assert_eq!(issue.unwrap_or(Value::Null), v["issue"], "{v}");
        for m in v["milestones"].as_array().unwrap() {
            let current = m["current"].as_i64().unwrap();
            assert_eq!(json!(reached_milestone(g, current)), m["milestone"], "{g:?} {current}");
            assert_eq!(json!(days_to_goal(g, current)), m["left"], "{g:?} {current}");
        }
    }
}

/// The same quests (keys and targets, in order) for every day, period and set of features switched on.
#[test]
fn quest_draws_match() {
    let all: Vec<&str> = Flag::ALL.iter().map(|f| f.key()).collect();
    let sets: Vec<(&str, Vec<&str>)> = vec![
        ("all", all.clone()),
        ("none", vec![]),
        ("feedback", vec!["feedback"]),
        ("purchases", vec!["purchases"]),
        ("noTrading", all.iter().copied().filter(|f| *f != "trading").collect()),
        ("feedbackFeatures", vec!["feedback", "featureRequests"]),
    ];
    for v in golden()["draws"].as_array().unwrap() {
        let on = &sets.iter().find(|(n, _)| *n == v["flags"].as_str().unwrap()).unwrap().1;
        let period = QuestPeriod::parse(v["period"].as_str().unwrap()).unwrap();
        let quests = quests_for(period, v["firstDay"].as_i64().unwrap() as i32, |f| on.contains(&f.key()));
        let got: Vec<Value> = quests.iter().map(|q| json!({ "key": q.key, "target": q.target })).collect();
        assert_eq!(Value::Array(got), v["quests"], "{} {} {}", v["flags"], v["period"], v["firstDay"]);
    }
}

/// Paris midnight of a day, the Monday of its week, and the periods (key, bounds, end) of 20 instants.
#[test]
fn days_weeks_and_periods_match() {
    let g = golden();
    for v in g["dayStarts"].as_array().unwrap() {
        let day = v["day"].as_i64().unwrap() as i32;
        assert_eq!(iso::format(&paris_day_start(day)), v["start"].as_str().unwrap(), "{v}");
        assert_eq!(i64::from(week_start(day)), v["weekStart"].as_i64().unwrap(), "{v}");
    }
    for v in g["periods"].as_array().unwrap() {
        let p = current_period(QuestPeriod::parse(v["period"].as_str().unwrap()).unwrap(), at(&v["at"]));
        assert_eq!(
            json!({ "key": p.key, "firstDay": p.first_day, "lastDay": p.last_day, "endsAt": iso::format(&p.ends_at) }),
            json!({ "key": v["key"], "firstDay": v["firstDay"], "lastDay": v["lastDay"], "endsAt": v["endsAt"] }),
            "{v}"
        );
    }
}

/// Levels (number, title, bounds, progress to the next) of 16 scores, and the value of the whole tree.
#[test]
fn levels_and_tree_total_match() {
    let g = golden();
    for v in g["levels"].as_array().unwrap() {
        assert_eq!(serde_json::to_value(level_of(v["points"].as_i64().unwrap())).unwrap(), v["level"], "{v}");
    }
    assert_eq!(i64::from(tree_total()), g["treeTotal"].as_i64().unwrap());
}

/// Ledger sources parsed the same way (`/:([dw])(\d+):(\w+)$/` and `/:t:(\w+)$/`), odd inputs included.
#[test]
fn ledger_sources_parse_the_same() {
    for v in golden()["sources"].as_array().unwrap() {
        let s = v["sourceId"].as_str().unwrap();
        let quest = parse_quest_source(s).map(|q| json!({ "period": q.period.as_str(), "day": q.day, "key": q.key })).unwrap_or(Value::Null);
        assert_eq!(quest, v["quest"], "{s}");
        assert_eq!(json!(parse_tree_source(s)), v["tree"], "{s}");
    }
}

/// Referral codes normalised the same way, and drawn the same from the same random bytes.
#[test]
fn referral_codes_match() {
    let g = golden();
    for v in g["codes"].as_array().unwrap() {
        assert_eq!(json!(normalize_referral_code(v["raw"].as_str())), v["code"], "{v}");
    }
    for v in g["newCodes"].as_array().unwrap() {
        let bytes: Vec<u8> = v["bytes"].as_array().unwrap().iter().map(|b| b.as_u64().unwrap() as u8).collect();
        assert_eq!(new_referral_code_from(&bytes), v["code"].as_str().unwrap());
    }
}
