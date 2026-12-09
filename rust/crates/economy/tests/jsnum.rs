//! # Feature: numbers in JSON are written like JavaScript writes them
//!
//! The Node routes answer with `JSON.stringify`: an integral number has no decimal part (`1`, `0`), `NaN` and
//! `Infinity` become `null`. The Rust routes must give the same bytes for the numbers they compute (rates, shares,
//! chances), so a client comparing or displaying them sees no difference.
//!
//! ## What is tested
//! `economy::jsnum` and its use in the case statistics and the member's case state.
//!
//! ## How
//! Serialization to a JSON string, compared as text.

mod common;

use common::setup;
use draw_engine::config::PityConfig;
use economy::jsnum::Js;
use economy::stats::{get_case_stats, get_user_case_state};

fn text<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap()
}

/// 1.0 → `1`, 0.0 and -0.0 → `0`, 0.25 → `0.25`, 1e21 → `1e+21` (beyond exact integers), NaN and ∞ → `null`.
#[test]
fn integral_numbers_have_no_decimal_part() {
    assert_eq!(text(&Js(1.0)), "1");
    assert_eq!(text(&Js(0.0)), "0");
    assert_eq!(text(&Js(-0.0)), "0");
    assert_eq!(text(&Js(0.25)), "0.25");
    assert_eq!(text(&Js(-3.0)), "-3");
    assert_eq!(text(&Js(f64::NAN)), "null");
    assert_eq!(text(&Js(f64::INFINITY)), "null");
    assert_eq!(text(&Js(1e21)), "1e+21", "as JSON.stringify(1e21)");
}

/// The pity configuration keeps its key order and writes `softStep` like JavaScript; `rareFrom` only when set.
#[test]
fn the_pity_configuration_is_written_like_zod_outputs_it() {
    #[derive(serde::Serialize)]
    struct W(#[serde(serialize_with = "economy::jsnum::pity")] PityConfig);
    let p = PityConfig { soft_start: 40, soft_step: 1.0, hard: 50, rare_every: 8, rare_from: Some(1) };
    assert_eq!(text(&W(p.clone())), r#"{"softStart":40,"softStep":1,"hard":50,"rareEvery":8,"rareFrom":1}"#);
    assert_eq!(text(&W(PityConfig { rare_from: None, soft_step: 0.06, ..p })), r#"{"softStart":40,"softStep":0.06,"hard":50,"rareEvery":8}"#);
}

/// At hard pity the next legendary chance is written `1`; a share of a whole histogram bucket `1`, empty ones `0`.
#[tokio::test]
async fn computed_numbers_of_the_case_pages_are_written_like_javascript() {
    let ctx = setup().await;
    ctx.set_pity(89, 0).await;
    let cfg: serde_json::Value = sqlx::query_scalar(r#"SELECT "drawConfig" FROM "Case""#).fetch_one(ctx.pool()).await.unwrap();
    let state = text(&get_user_case_state(ctx.eco.platform(), &ctx.user, &ctx.demo.case_id, &cfg).await.unwrap());
    assert!(state.contains(r#""nextLegendaryChance":1,"#), "{state}");
    ctx.buy_and_open(1).await;
    let stats = text(&get_case_stats(ctx.eco.platform(), &ctx.demo.case_slug, None).await.unwrap());
    assert!(stats.contains(r#"{"from":86,"to":90,"share":1}"#), "{stats}");
    assert!(stats.contains(r#"{"from":1,"to":5,"share":0}"#));
    assert!(stats.contains(r#""observedRate":1}"#) || stats.contains(r#""observedRate":1,"#));
    assert!(!stats.contains(".0,") && !stats.contains(".0}"), "{stats}");
}
