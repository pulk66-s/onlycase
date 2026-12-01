//! # Feature: the catalogue's pure rules compute exactly what the TypeScript code computes
//!
//! Default odds, suggested odds, the odds built from what a creator types, the problems that block a drop, price and
//! plan rules, opening effects (validation and defaults), dashboard curves, recommendation scores, placeholder art,
//! `toFixed` and the image sizes sharp produces: any difference would change what creators and members see.
//!
//! ## What is tested
//! `rarity::{default_rates, tier_key}`, `creator::{suggested_config, build_draw_config, case_issues}`,
//! `creator_rules::{price_error, plan_issue}`, `opening_fx::{read_opening_fx, is_default_fx, customized_steps,
//! empty_opening_fx}`, `dashboard::{fill_days, trend}`, `recommendations::{score_candidate, pick_recommendations}`,
//! `placeholder_art::{placeholder_svg, cover_hue}`, `util::js_to_fixed`, `storage::fit_inside`.
//!
//! ## How
//! `golden.json` is produced by running the TypeScript code itself (`npx tsx rust/tools/catalog-golden.ts`, which
//! imports `src/lib/*` and `src/server/creator.ts`, and asks sharp for real output sizes); nothing is hand-written.
//! Numbers are compared exactly (`float_roundtrip`), errors by code, English template and values.

use std::collections::HashMap;

use catalog::creator::{build_draw_config, case_issues, suggested_config, Market, MarketCreator, MarketSeries, PityInput};
use catalog::creator_rules::{plan_issue, price_error, PlanTerms};
use catalog::dashboard::{fill_days, trend};
use catalog::opening_fx::{customized_steps, empty_opening_fx, is_default_fx, read_opening_fx};
use catalog::placeholder_art::{cover_hue, placeholder_svg};
use catalog::rarity::{default_rates, tier_key};
use catalog::recommendations::{pick_recommendations, score_candidate, RecoCandidate};
use catalog::storage::fit_inside;
use catalog::util::{draw_config_json, js_to_fixed};
use draw_engine::rarity::Tier;
use platform::time::iso;
use platform::{Error, Locale, Vars};
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).unwrap()
}

/// Structural equality with numbers compared as f64 (JavaScript has a single number type).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn tiers_of(n: usize) -> Vec<Tier> {
    (0..n).map(|i| Tier { key: format!("T{i}"), label: format!("T{i}"), color: "#000000".into(), shards: i as i32 + 1 }).collect()
}

fn counts(v: &Value) -> HashMap<String, i64> {
    v.as_object().unwrap().iter().map(|(k, n)| (k.clone(), n.as_i64().unwrap())).collect()
}

/// The vars of a TS error as strings (`String(value)`).
fn vars_json(v: &Vars) -> Value {
    Value::Object(v.0.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect())
}

fn js_vars(v: &Value) -> Value {
    Value::Object(
        v.as_object()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), Value::String(match v { Value::String(s) => s.clone(), Value::Number(n) => catalog::util::js_string(n.as_f64().unwrap()), o => o.to_string() })))
            .collect(),
    )
}

/// `defaultRates(n)` for 1 to 8 rarities, to the last bit.
#[test]
fn default_rates_match() {
    for v in golden()["rates"].as_array().unwrap() {
        let n = v["n"].as_u64().unwrap() as usize;
        let expected: Vec<f64> = v["rates"].as_array().unwrap().iter().map(|r| r.as_f64().unwrap()).collect();
        assert_eq!(default_rates(n), expected, "n = {n}");
    }
}

/// `tierKey(label, taken)` for accented, spaced, empty, long, non-Latin labels and taken keys.
#[test]
fn tier_keys_match() {
    for v in golden()["tierKeys"].as_array().unwrap() {
        let taken: Vec<String> = v["taken"].as_array().unwrap().iter().map(|t| t.as_str().unwrap().to_string()).collect();
        assert_eq!(tier_key(v["label"].as_str().unwrap(), &taken), v["key"].as_str().unwrap(), "{v}");
    }
}

/// `suggestedConfig` for every presence pattern of 2 to 7 rarities (252 cases).
#[test]
fn suggested_configs_match() {
    for v in golden()["suggested"].as_array().unwrap() {
        let n = v["n"].as_u64().unwrap() as usize;
        let cfg = suggested_config(&tiers_of(n), &counts(&v["counts"]));
        assert!(same(&draw_config_json(&cfg), &v["config"]), "{v}\n{:?}", draw_config_json(&cfg));
    }
}

/// `buildDrawConfig`: the same configuration, or the same error (code, template, values), for 370 inputs.
#[test]
fn built_draw_configs_match() {
    for v in golden()["builds"].as_array().unwrap() {
        let rates: Vec<f64> = v["rates"].as_array().unwrap().iter().map(|r| r.as_f64().unwrap()).collect();
        let p = &v["pity"];
        let pity = PityInput { top_hard: p["topHard"].as_f64(), guarantee_every: p["guaranteeEvery"].as_f64(), guarantee_from: p["guaranteeFrom"].as_f64().unwrap() };
        let result = build_draw_config(v["tiers"].as_u64().unwrap() as usize, &rates, pity);
        match (&result, v["result"].get("ok"), v["result"].get("err")) {
            (Ok(cfg), Some(ok), _) => assert!(same(&draw_config_json(cfg), ok), "{v}\n{:?}", draw_config_json(cfg)),
            (Err(Error::App { code, template, vars }), _, Some(err)) => {
                assert_eq!(code.as_str(), err["code"], "{v}");
                assert_eq!(template, err["template"].as_str().unwrap(), "{v}");
                assert_eq!(vars_json(vars), js_vars(&err["vars"]), "{v}");
            }
            _ => panic!("{v}\nRust: {result:?}"),
        }
    }
}

/// `caseIssues`: the same English sentences, in the same order.
#[test]
fn case_issues_match() {
    for v in golden()["issues"].as_array().unwrap() {
        let n = v["n"].as_u64().unwrap() as usize;
        let cfg = draw_engine::DrawConfig::parse(&v["config"]).unwrap();
        let expected: Vec<String> = v["issues"].as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect();
        assert_eq!(case_issues(&tiers_of(n), &counts(&v["counts"]), &cfg), expected, "{v}");
    }
}

/// `priceError`: bounds, bundle between 5 and 10 units, non-integer amounts.
#[test]
fn price_errors_match() {
    for v in golden()["prices"].as_array().unwrap() {
        let got = price_error(v["priceCents"].as_f64().unwrap(), v["bundlePriceCents"].as_f64().unwrap(), Locale::EN);
        assert_eq!(got.as_deref(), v["error"].as_str(), "{v}");
    }
}

/// `planIssue`: price (free or 0.99 to 199.99 €), frequency (1 to 90 days), cases per period (1 to 30), integers only.
#[test]
fn plan_issues_match() {
    for v in golden()["plans"].as_array().unwrap() {
        let terms = PlanTerms {
            price_cents: v["priceCents"].as_f64().unwrap(),
            interval_days: v["intervalDays"].as_f64().unwrap(),
            cases_per_interval: v["casesPerInterval"].as_f64().unwrap(),
        };
        match (plan_issue(terms), v["issue"].as_array()) {
            (None, None) => {}
            (Some((template, vars)), Some(issue)) => {
                assert_eq!(template, issue[0].as_str().unwrap(), "{v}");
                assert_eq!(vars_json(&vars), js_vars(&issue[1]), "{v}");
            }
            (got, _) => panic!("{v}\nRust: {got:?}"),
        }
    }
}

/// `readOpeningFx`, `isDefaultFx`, `customizedSteps` on 53 stored values: valid, invalid, partial, every theme.
#[test]
fn opening_effects_match() {
    for v in golden()["fx"].as_array().unwrap() {
        let input = &v["input"];
        let raw = if input == "__undefined__" { None } else { Some(input) };
        let fx = read_opening_fx(raw);
        let got = fx.as_ref().map(|f| f.to_json()).unwrap_or(Value::Null);
        assert!(same(&got, &v["output"]), "input {input}\nRust {got}\nTS {}", v["output"]);
        assert_eq!(fx.as_ref().map(is_default_fx), v["isDefault"].as_bool(), "{input}");
        assert_eq!(customized_steps(fx.as_ref()) as u64, v["customized"].as_u64().unwrap(), "{input}");
    }
    assert!(same(&empty_opening_fx().to_json(), &golden()["empty"]));
}

/// `fillDays` (UTC days, zero-filled, oldest first, leap day) and `trend`.
#[test]
fn dashboard_helpers_match() {
    let g = golden();
    for v in g["fills"].as_array().unwrap() {
        let rows: Vec<_> = v["rows"].as_array().unwrap().iter().map(|r| (iso::parse(r["day"].as_str().unwrap()).unwrap(), r["value"].as_f64().unwrap())).collect();
        let out = fill_days(&rows, v["days"].as_i64().unwrap(), iso::parse(v["now"].as_str().unwrap()).unwrap());
        assert!(same(&serde_json::to_value(&out).unwrap(), &v["out"]), "{v}");
    }
    for v in g["trends"].as_array().unwrap() {
        assert_eq!(trend(v["current"].as_f64().unwrap(), v["previous"].as_f64().unwrap()), v["trend"].as_f64(), "{v}");
    }
}

fn market(v: &Value) -> Market {
    Market {
        slug: v["slug"].as_str().unwrap().into(),
        name: v["name"].as_str().unwrap().into(),
        price_cents: 100,
        bundle_price_cents: 900,
        series: MarketSeries { slug: v["series"]["slug"].as_str().unwrap().into(), title: v["series"]["title"].as_str().unwrap().into(), photo_count: 10, cover_url: None },
        creator: MarketCreator { handle: v["creator"]["handle"].as_str().unwrap().into(), display_name: v["creator"]["displayName"].as_str().unwrap().into() },
        tiers: Vec::new(),
    }
}

fn candidate(v: &Value) -> RecoCandidate {
    RecoCandidate {
        market: market(&v["market"]),
        age_days: v["ageDays"].as_f64().unwrap(),
        creator_openings: v["creatorOpenings"].as_i64().unwrap(),
        recent_openings: v["recentOpenings"].as_i64().unwrap(),
        owned: v["owned"].as_i64().unwrap(),
        total: v["total"].as_i64().unwrap(),
    }
}

/// `scoreCandidate` (score to the last bit and reason) and `pickRecommendations` (order, per-creator cap, limit).
#[test]
fn recommendation_scores_and_picks_match() {
    let g = golden();
    let cands: Vec<RecoCandidate> = g["scores"].as_array().unwrap().iter().map(|s| candidate(&s["candidate"])).collect();
    for (c, s) in cands.iter().zip(g["scores"].as_array().unwrap()) {
        match (score_candidate(c), s["score"].as_object()) {
            (None, None) => {}
            (Some((score, reason)), Some(exp)) => {
                assert_eq!(score, exp["score"].as_f64().unwrap(), "{s}");
                assert!(same(&serde_json::to_value(&reason).unwrap(), &exp["reason"]), "{s}");
            }
            (got, _) => panic!("{s}\nRust: {got:?}"),
        }
    }
    for p in g["picks"].as_array().unwrap() {
        let picked: Vec<Value> = pick_recommendations(&cands, p["limit"].as_u64().unwrap() as usize)
            .into_iter()
            .map(|(m, r)| serde_json::json!({ "slug": m.slug, "reason": r }))
            .collect();
        assert!(same(&Value::Array(picked.clone()), &p["picked"]), "limit {}\nRust {picked:?}", p["limit"]);
    }
}

/// Placeholder photo art (40 numbers × legendary or not) and the cover hue of a slug.
#[test]
fn placeholders_match() {
    let g = golden();
    for v in g["placeholders"].as_array().unwrap() {
        assert_eq!(placeholder_svg(v["i"].as_i64().unwrap(), v["legendary"].as_bool().unwrap()), v["svg"].as_str().unwrap());
    }
    for v in g["hues"].as_array().unwrap() {
        assert_eq!(cover_hue(v["slug"].as_str().unwrap()), v["hue"].as_i64().unwrap(), "{v}");
    }
}

/// `x.toFixed(d)`, exact ties included (0.125 → "0.13", 1.005 → "1.00").
#[test]
fn to_fixed_matches() {
    for v in golden()["fixed"].as_array().unwrap() {
        assert_eq!(js_to_fixed(v["x"].as_f64().unwrap(), v["digits"].as_u64().unwrap() as usize), v["out"].as_str().unwrap(), "{v}");
    }
}

/// The size sharp gives a photo, cover, thumbnail, teaser and attachment (fit inside, never enlarged).
#[test]
fn resized_dimensions_match_sharp() {
    for v in golden()["dims"].as_array().unwrap() {
        let box_ = match v["box"].as_str().unwrap() {
            "photo" => (1600, 2400),
            "cover" => (1400, 1400),
            "thumb" => (420, 560),
            "preview" => (360, 480),
            _ => (2400, 2400),
        };
        let got = fit_inside(v["width"].as_u64().unwrap() as u32, v["height"].as_u64().unwrap() as u32, box_);
        assert_eq!(got, (v["outWidth"].as_u64().unwrap() as u32, v["outHeight"].as_u64().unwrap() as u32), "{v}");
    }
}
