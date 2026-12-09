//! # Feature: the demo catalogue is something a real creator could publish
//!
//! The demo creators exercise every screen, so their collections must pass the same rules as a creator's: unique
//! slugs and handles, a publishable number of photos, prices and odds the studio accepts, and perks (subscriptions,
//! streak goals) pointing at drops on sale of their own creator, with valid terms. Every demo creator offers a free
//! subscription and a streak goal; the steep collections make their top rarity a 0.2% draw or less.
//!
//! ## What is tested
//! The embedded specs (src/data.json) with the studio rules of `catalog` and `engagement`; `rates_for`, `wrap`, `esc`,
//! `hue_of`, `gradient`, `caption_svg` (src/demo_creators.rs).
//!
//! ## How
//! Pure checks, no database: the "demo perks" and "demo collections" tests of demo-creators.test.ts, plus the caption
//! helpers on hand-computed values.


use catalog::creator::case_issues;
use catalog::creator_rules::{is_free_plan, plan_issue, price_error, PlanTerms, MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH};
use demo::data::CaseSpec;
use demo::demo_creators::{caption_svg, demo_creators, demo_perks, demo_perks_all, draw_config_for, esc, gradient, hue_of, numbered_photos, photo_counts, rates_for, tiers_of, wrap, Artwork, Badge};
use engagement::rules::streak::{goal_issue, GoalTerms};
use platform::Locale;

fn live_case(handle: &str, series: &str, case_name: &str) -> bool {
    demo_creators()
        .iter()
        .find(|c| c.handle == handle)
        .and_then(|c| c.series.iter().find(|s| s.slug == series))
        .is_some_and(|s| s.status.as_deref().unwrap_or("LIVE") == "LIVE" && s.cases.iter().any(|c| c.name == case_name))
}

/// Every plan and goal points to a drop on sale of its own creator, with terms the studio accepts; goal lengths are
/// unique per creator and there are at most 5 goals.
#[test]
fn perks_point_to_drops_on_sale_of_their_own_creator_with_valid_terms() {
    for (handle, perks) in demo_perks_all() {
        for p in &perks.plans {
            assert!(live_case(handle, &p.series, &p.case_name), "{handle} / {}", p.name);
            assert!(plan_issue(PlanTerms { price_cents: p.price as f64, interval_days: p.every as f64, cases_per_interval: p.cases as f64 }).is_none());
        }
        for g in &perks.goals {
            assert!(live_case(handle, &g.series, &g.case_name), "{handle} / {}", g.days);
            assert!(goal_issue(GoalTerms { days: g.days, reward_cases: g.cases, repeat: g.repeat.unwrap_or(false) }).is_none());
        }
        let mut days: Vec<i64> = perks.goals.iter().map(|g| g.days).collect();
        days.sort();
        days.dedup();
        assert_eq!(days.len(), perks.goals.len());
        assert!(perks.goals.len() <= 5);
    }
}

/// Every demo creator has a free subscription and at least one streak goal.
#[test]
fn every_demo_creator_has_a_free_subscription_and_a_streak_goal() {
    for c in demo_creators() {
        let perks = demo_perks(&c.handle).unwrap_or_else(|| panic!("{}", c.handle));
        assert!(perks.plans.iter().any(|p| is_free_plan(p.price as f64)), "{}", c.handle);
        assert!(!perks.goals.is_empty(), "{}", c.handle);
    }
}

/// Collection slugs and creator handles are unique; each collection has 5 to 60 photos.
#[test]
fn collections_have_unique_slugs_and_publishable_photo_counts() {
    let all: Vec<_> = demo_creators().iter().flat_map(|c| &c.series).collect();
    let mut slugs: Vec<&str> = all.iter().map(|s| s.slug.as_str()).collect();
    slugs.sort();
    slugs.dedup();
    assert_eq!(slugs.len(), all.len());
    let mut handles: Vec<&str> = demo_creators().iter().map(|c| c.handle.as_str()).collect();
    handles.sort();
    handles.dedup();
    assert_eq!(handles.len(), demo_creators().len());
    for s in all {
        let n = s.photos.iter().map(Vec::len).sum::<usize>() as i64;
        assert!((MIN_PHOTOS_TO_PUBLISH..=MAX_PHOTOS_PER_SERIES).contains(&n), "{}", s.slug);
        assert!(numbered_photos(s).unwrap().len() as i64 <= MAX_PHOTOS_PER_SERIES, "{}", s.slug);
        let mut titles: Vec<&str> = numbered_photos(s).unwrap().iter().map(|p| p.title).collect();
        let total = titles.len();
        titles.sort();
        titles.dedup();
        assert_eq!(titles.len(), total, "{}: duplicate photo title", s.slug);
    }
}

/// Every drop has a valid price and odds the studio reports no issue for.
#[test]
fn every_drop_is_one_a_creator_could_publish() {
    for s in demo_creators().iter().flat_map(|c| &c.series) {
        let tiers = tiers_of(s).unwrap();
        let counts = photo_counts(s, &tiers).unwrap();
        for c in &s.cases {
            assert_eq!(price_error(c.price as f64, c.bundle.unwrap_or(c.price * 9) as f64, Locale::EN), None, "{} / {}", s.slug, c.name);
            let cfg = draw_config_for(tiers.len(), c, s.steep).unwrap();
            assert_eq!(case_issues(&tiers, &counts, &cfg), Vec::<String>::new(), "{} / {}", s.slug, c.name);
        }
    }
}

/// In the steep collections with 6+ rarities, the top rarity is a 0.2% draw or less.
#[test]
fn steep_collections_make_the_top_rarity_a_0_2_percent_draw_or_less() {
    for s in demo_creators().iter().flat_map(|c| &c.series).filter(|s| s.steep.is_some() && s.tiers.len() >= 6) {
        let cfg = draw_config_for(s.tiers.len(), &CaseSpec::named("x", 199), s.steep).unwrap();
        assert!(*cfg.rates.last().unwrap() <= 0.002, "{}", s.slug);
    }
}

/// A collection whose photo lists do not match its rarities is refused.
#[test]
fn a_spec_without_one_photo_list_per_rarity_is_refused() {
    let mut spec = demo_creators()[0].series[0].clone();
    spec.photos.pop();
    assert!(tiers_of(&spec).unwrap_err().to_string().contains("one photo list per rarity is required."));
}

/// Per-mille odds: each tier ≥ 0.1%, the remainder on the most common, the sum exactly 1.
#[test]
fn rates_are_per_mille_with_a_floor_and_an_exact_sum() {
    assert_eq!(rates_for(2, 1.0, 0.4), vec![0.714, 0.286]);
    let steep = rates_for(7, 1.0, 0.2);
    assert!(steep.iter().all(|r| *r >= 0.001));
    assert_eq!(steep.iter().map(|r| (r * 1000.0).round() as i64).sum::<i64>(), 1000);
}

/// Title lines of at most 18 characters, a longer word on its own line; HTML-sensitive characters escaped; the
/// gradient hue from the SHA-1 of the title.
#[test]
fn caption_helpers() {
    assert_eq!(wrap("La chaise vide (version director's cut)", 18), vec!["La chaise vide", "(version", "director's cut)"]);
    assert_eq!(wrap("Anticonstitutionnellement", 18), vec!["Anticonstitutionnellement"]);
    assert_eq!(esc(r#"<a href="x">Tom & Jerry's</a>"#), "&#60;a href=&#34;x&#34;&#62;Tom &#38; Jerry&#39;s&#60;/a&#62;");
    // sha1("abc") = a9993e36…: 0xa999 = 43417, % 360 = 217.
    assert_eq!(hue_of("abc"), 217);
    let g = gradient("abc", 900, 1200);
    assert!(g.contains("hsl(217,70%,55%)") && g.contains("hsl(287,60%,25%)") && g.contains(r#"cx="630" cy="360" r="315""#), "{g}");
}

/// The caption: corner number, badge (label uppercased and escaped, width from its length), wrapped title, subtitle in
/// capitals; sizes follow the card width (900 → 69 px).
#[test]
fn the_caption_svg_lays_out_the_card() {
    let svg = caption_svg(&Artwork {
        picture: None,
        w: 900,
        h: 1200,
        title: "Chaise de cuisine",
        subtitle: "Chaises de caractère",
        badge: Some(Badge { label: "Tabouret & co", color: "#9aa5b1" }),
        corner: Some("#01".into()),
    });
    assert!(svg.contains(r##"<text x="40" y="109" fill="#fff" font-size="69" font-weight="700" opacity=".9">#01</text>"##), "{svg}");
    assert!(svg.contains("TABOURET &#38; CO"));
    assert!(svg.contains(r##"fill="#9aa5b1""##));
    assert!(svg.contains(">Chaise de cuisine</text>"));
    assert!(svg.contains(">CHAISES DE CARACTÈRE</text>"));
    // top = 1200 - 90 - 1 × 69 × 1.15
    assert!(svg.contains(r#"y="1030.65""#), "{svg}");
}
