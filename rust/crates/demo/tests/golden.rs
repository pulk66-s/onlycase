//! # Feature: the demo drops have exactly the odds the TypeScript seed gives them
//!
//! Every demo collection gets its rarities from its spec (palette color and shard value by position, key derived from
//! the name) and every drop its odds and pity from `drawConfigFor` (per-mille rates, ≥ 0.1% each, exact sum of 1,
//! pity defaults, guarantee from the third tier). The Rust seed must create the same rows as the TypeScript one.
//!
//! ## What is tested
//! `tiers_of`, `case_slug`, `draw_config_for` (src/demo_creators.rs) for every demo collection and drop, plus
//! `draw_config_for` on 72 extra combinations (2 to 7 tiers, boosts, no pity, steepness), invalid ones included.
//!
//! ## How
//! `golden.json` is produced by the TypeScript code itself (`npx tsx rust/tools/demo-golden.ts`); floats are compared
//! exactly (`float_roundtrip`).

use demo::data::CaseSpec;
use demo::demo_creators::{case_slug, demo_creators, draw_config_for, tiers_of};
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).unwrap()
}

/// Same rarities (key, label, color, shards) for every demo collection.
#[test]
fn every_collection_has_the_typescript_rarities() {
    let g = golden();
    let specs: Vec<_> = demo_creators().iter().flat_map(|c| &c.series).collect();
    assert_eq!(specs.len(), g["series"].as_array().unwrap().len());
    for (spec, expected) in specs.iter().zip(g["series"].as_array().unwrap()) {
        assert_eq!(spec.slug, expected["slug"]);
        assert_eq!(serde_json::to_value(tiers_of(spec).unwrap()).unwrap(), expected["tiers"], "{}", spec.slug);
    }
}

/// Same slug and same odds/pity (as stored JSON) for every demo drop.
#[test]
fn every_drop_has_the_typescript_slug_and_odds() {
    let g = golden();
    let specs: Vec<_> = demo_creators().iter().flat_map(|c| &c.series).collect();
    for (spec, expected) in specs.iter().zip(g["series"].as_array().unwrap()) {
        for (c, e) in spec.cases.iter().zip(expected["cases"].as_array().unwrap()) {
            assert_eq!(case_slug(&spec.slug, &c.name), e["slug"]);
            let cfg = draw_config_for(spec.tiers.len(), c, spec.steep).unwrap();
            assert_eq!(catalog::util::draw_config_json(&cfg), e["drawConfig"], "{} / {}", spec.slug, c.name);
        }
    }
}

/// On 72 extra combinations, the same configuration, or an error where zod refuses (2 tiers: no tier for the guarantee).
#[test]
fn draw_config_for_matches_on_edge_cases() {
    for e in golden()["extra"].as_array().unwrap() {
        let spec: CaseSpec = serde_json::from_value(e["spec"].clone()).unwrap();
        let n = e["n"].as_u64().unwrap() as usize;
        let got = draw_config_for(n, &spec, e["steep"].as_f64());
        match e.get("drawConfig") {
            Some(cfg) => assert_eq!(&catalog::util::draw_config_json(&got.unwrap()), cfg, "{e}"),
            None => assert!(got.is_err(), "{e}"),
        }
    }
}

/// Drop slugs: the collection slug plus the drop name as a key, lowercased with dashes (accents dropped).
#[test]
fn case_slugs_match() {
    for e in golden()["slugs"].as_array().unwrap() {
        assert_eq!(case_slug(e["series"].as_str().unwrap(), e["name"].as_str().unwrap()), e["slug"]);
    }
}
