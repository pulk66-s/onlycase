//! Demo creators (`src/server/demo-creators.ts`, development only): absurd creators whose collections exercise every
//! screen (several collections, several drops, custom rarities), with pictures from Wikimedia Commons captioned like
//! trading cards, and their free/paid subscriptions and streak goals.

use std::collections::{HashMap, HashSet};

use catalog::creator::case_issues;
use catalog::creator_rules::{plan_issue, price_error, PlanTerms};
use catalog::rarity::{shard_config_from_tiers, tier_key, SHARD_LADDER, TIER_PALETTE};
use catalog::storage::{delete_image, save_image, Kind};
use draw_engine::config::{DrawConfig, PityConfig, PITY_DISABLED};
use draw_engine::Tier;
use engagement::rules::streak::{goal_issue, GoalTerms};
use image::DynamicImage;
use platform::db::new_id;
use platform::text::js_number_string as num;
use platform::{AppState, Error, Locale, Platform, Result};
use sha1::{Digest, Sha1};

use crate::data::{data, CaseSpec, CreatorSpec, Perks, SeriesSpec};
use crate::demo_media::download;
use crate::BOT_PREFIX;

pub fn demo_creators() -> &'static [CreatorSpec] {
    &data().creators
}

pub fn demo_perks(handle: &str) -> Option<&'static Perks> {
    data().perks.get(handle)
}

/// Every handle with perks.
pub fn demo_perks_all() -> impl Iterator<Item = (&'static String, &'static Perks)> {
    data().perks.iter()
}

/// `ratesFor`: odds for n rarities, each tier `steep` times as frequent as the previous one (times `boost`), in per-mille
/// so every tier gets ≥ 0.1% and the sum is exactly 1.
pub fn rates_for(n: usize, boost: f64, steep: f64) -> Vec<f64> {
    let w: Vec<f64> = (0..n).map(|i| (steep * boost).powi(i as i32)).collect();
    let total = w.iter().fold(0.0, |a, b| a + b);
    let mut permille: Vec<f64> = w.iter().map(|x| catalog::util::js_round((x / total) * 1000.0).max(1.0)).collect();
    let sum = permille.iter().fold(0.0, |a, b| a + b);
    permille[0] += 1000.0 - sum;
    permille.iter().map(|p| p / 1000.0).collect()
}

/// `drawConfigFor(n, case, steep)`: the drop's odds and pity, validated like `drawConfigSchema.parse` (an invalid
/// configuration is an internal error, as the thrown ZodError).
pub fn draw_config_for(n: usize, c: &CaseSpec, steep: Option<f64>) -> Result<DrawConfig> {
    let (soft_start, hard, rare_every) = if c.no_pity == Some(true) {
        (PITY_DISABLED - 2, PITY_DISABLED, PITY_DISABLED)
    } else {
        (c.soft_start.unwrap_or(60), c.hard.unwrap_or(80), c.rare_every.unwrap_or(10))
    };
    // Math.min(2, n - 2) || 1
    let rare_from = match (n as i64 - 2).min(2) {
        0 => 1,
        v => v,
    };
    let cfg = DrawConfig {
        rates: rates_for(n, c.boost.unwrap_or(1.0), steep.unwrap_or(0.4)),
        pity: PityConfig { soft_start, soft_step: 0.06, hard, rare_every, rare_from: Some(rare_from.max(0) as usize) },
    };
    if rare_from < 0 {
        return Err(Error::internal("pity.rareFrom must be at least 1"));
    }
    cfg.validate()?;
    Ok(cfg)
}

/// `tiersOf(spec)`: the collection's rarities (palette colors and shard ladder by position).
pub fn tiers_of(spec: &SeriesSpec) -> Result<Vec<Tier>> {
    if spec.photos.len() != spec.tiers.len() {
        return Err(Error::internal(format!("{}: one photo list per rarity is required.", spec.slug)));
    }
    if spec.extra.as_ref().map_or(0, Vec::len) > spec.tiers.len() {
        return Err(Error::internal(format!("{}: more extra photo lists than rarities.", spec.slug)));
    }
    let mut tiers: Vec<Tier> = Vec::new();
    for (i, label) in spec.tiers.iter().enumerate() {
        let taken: Vec<String> = tiers.iter().map(|t| t.key.clone()).collect();
        tiers.push(Tier { key: tier_key(label, &taken), label: label.clone(), color: TIER_PALETTE[i].to_string(), shards: SHARD_LADDER[i] });
    }
    Ok(tiers)
}

/// `caseSlug(seriesSlug, caseName)`.
pub fn case_slug(series_slug: &str, case_name: &str) -> String {
    format!("{series_slug}-{}", tier_key(case_name, &[]).to_lowercase().replace('_', "-"))
}

/* ---------- Pictures: Wikimedia Commons search results, with a caption (gradient when offline) ---------- */

const COMMONS_API: &str = "https://commons.wikimedia.org/w/api.php";
const WIKIMEDIA_HEADERS: [(&str, &str); 1] = [("User-Agent", "OnlyCaseDevSeed/1.0 (local development seed data)")];

/// The Commons search URL of a query (`URLSearchParams` encoding, same parameter order).
pub fn commons_search_url(p: &Platform, query: &str) -> String {
    let api = p.settings.var("DEMO_COMMONS_API").unwrap_or(COMMONS_API);
    let params = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("action", "query")
        .append_pair("format", "json")
        .append_pair("generator", "search")
        .append_pair("gsrnamespace", "6")
        .append_pair("gsrlimit", "12")
        .append_pair("prop", "imageinfo")
        .append_pair("iiprop", "url|mime")
        .append_pair("iiurlwidth", "960")
        .append_pair("gsrsearch", &format!("{query} filetype:bitmap"))
        .finish();
    format!("{api}?{params}")
}

/// Thumbnail URLs of a Commons search response, best match first (`commonsSearch` after the download).
pub fn commons_results(body: &[u8]) -> Vec<String> {
    let Ok(data) = serde_json::from_slice::<serde_json::Value>(body) else { return Vec::new() };
    let Some(pages) = data.get("query").and_then(|q| q.get("pages")).and_then(|p| p.as_object()) else { return Vec::new() };
    // Object.values: integer-like keys in ascending order first, then the others in insertion order.
    let mut entries: Vec<(&String, &serde_json::Value)> = pages.iter().collect();
    entries.sort_by_key(|(k, _)| k.parse::<u32>().ok().map_or((1, 0), |n| (0, n)));
    let mut pages: Vec<&serde_json::Value> = entries.into_iter().map(|(_, v)| v).collect();
    pages.sort_by(|a, b| {
        let index = |p: &serde_json::Value| p.get("index").and_then(|i| i.as_f64()).unwrap_or(f64::NAN);
        index(a).partial_cmp(&index(b)).unwrap_or(std::cmp::Ordering::Equal)
    });
    pages
        .into_iter()
        .filter_map(|p| p.get("imageinfo")?.get(0))
        .filter(|i| {
            let mime = i.get("mime").and_then(|m| m.as_str()).unwrap_or("");
            i.get("thumburl").and_then(|t| t.as_str()).is_some_and(|t| !t.is_empty()) && matches!(mime, "image/jpeg" | "image/png" | "image/webp")
        })
        .map(|i| i["thumburl"].as_str().unwrap_or("").split('?').next().unwrap_or("").to_string())
        .collect()
}

async fn commons_search(p: &Platform, query: &str) -> Vec<String> {
    match download(p, &commons_search_url(p, query), &WIKIMEDIA_HEADERS).await {
        Ok(body) => commons_results(&body),
        Err(_) => Vec::new(),
    }
}

/// Picks pictures for one collection without ever using the same file twice (`picturePicker`).
pub struct PicturePicker {
    fallback_query: String,
    used: HashSet<String>,
}

impl PicturePicker {
    pub fn new(fallback_query: &str) -> Self {
        Self { fallback_query: fallback_query.to_string(), used: HashSet::new() }
    }

    pub async fn pick(&mut self, p: &Platform, query: &str) -> Option<Vec<u8>> {
        for q in [query.to_string(), self.fallback_query.clone()] {
            for url in commons_search(p, &q).await {
                if self.used.contains(&url) {
                    continue;
                }
                if let Ok(buf) = download(p, &url, &WIKIMEDIA_HEADERS).await {
                    self.used.insert(url);
                    return Some(buf);
                }
            }
        }
        None
    }
}

/// `esc`: `<>&"'` as numeric character references.
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '<' | '>' | '&' | '"' | '\'' => out.push_str(&format!("&#{};", c as u32)),
            _ => out.push(c),
        }
    }
    out
}

/// `hueOf`: the first two bytes of the SHA-1 of the text, modulo 360.
pub fn hue_of(s: &str) -> u32 {
    let d = Sha1::digest(s.as_bytes());
    u32::from(u16::from_be_bytes([d[0], d[1]])) % 360
}

/// `wrap(text, max)`: words joined on lines of at most `max` characters (a longer word gets its own line).
pub fn wrap(text: &str, max: usize) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for word in text.split(' ') {
        match lines.last_mut() {
            Some(last) if platform::text::js_len(&format!("{last} {word}")) <= max => {
                last.push(' ');
                last.push_str(word);
            }
            _ => lines.push(word.to_string()),
        }
    }
    lines
}

/// `gradient(seed, w, h)`: the SVG background used when no picture was found (offline).
pub fn gradient(seed: &str, w: u32, h: u32) -> String {
    let hue = hue_of(seed);
    let (w, h) = (f64::from(w), f64::from(h));
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\"><defs><linearGradient id=\"g\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\">\
         <stop offset=\"0\" stop-color=\"hsl({hue},70%,55%)\"/><stop offset=\"1\" stop-color=\"hsl({},60%,25%)\"/></linearGradient></defs>\
         <rect width=\"100%\" height=\"100%\" fill=\"url(#g)\"/><circle cx=\"{}\" cy=\"{}\" r=\"{}\" fill=\"#fff\" opacity=\".12\"/></svg>",
        (hue + 70) % 360,
        num(w * 0.7),
        num(h * 0.3),
        num(w * 0.35),
        w = num(w),
        h = num(h),
    )
}

pub struct Badge<'a> {
    pub label: &'a str,
    pub color: &'a str,
}

pub struct Artwork<'a> {
    pub picture: Option<Vec<u8>>,
    pub w: u32,
    pub h: u32,
    pub title: &'a str,
    pub subtitle: &'a str,
    pub badge: Option<Badge<'a>>,
    pub corner: Option<String>,
}

/// The caption laid over a card: shades, corner number, rarity badge, title lines and subtitle (`artwork`'s SVG).
pub fn caption_svg(o: &Artwork) -> String {
    let (w, h) = (f64::from(o.w), f64::from(o.h));
    let size = catalog::util::js_round(w / 13.0);
    let lines = wrap(o.title, 18);
    let top = h - 90.0 - lines.len() as f64 * size * 1.15;
    let mut svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" font-family=\"DejaVu Sans, Arial, sans-serif\">\
         <defs><linearGradient id=\"s\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\".45\" stop-color=\"#000\" stop-opacity=\"0\"/><stop offset=\"1\" stop-color=\"#000\" stop-opacity=\".85\"/></linearGradient>\
         <linearGradient id=\"t\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#000\" stop-opacity=\".5\"/><stop offset=\".15\" stop-color=\"#000\" stop-opacity=\"0\"/></linearGradient></defs>\
         <rect width=\"100%\" height=\"100%\" fill=\"url(#s)\"/><rect width=\"100%\" height=\"100%\" fill=\"url(#t)\"/>",
        num(w),
        num(h)
    );
    if let Some(corner) = &o.corner {
        svg += &format!("<text x=\"40\" y=\"{}\" fill=\"#fff\" font-size=\"{}\" font-weight=\"700\" opacity=\".9\">{}</text>", num(40.0 + size), num(size), esc(corner));
    }
    if let Some(b) = &o.badge {
        let label_len = platform::text::js_len(b.label) as f64;
        svg += &format!(
            "<rect x=\"40\" y=\"{}\" width=\"{}\" height=\"{}\" rx=\"{}\" fill=\"{}\"/><text x=\"60\" y=\"{}\" fill=\"#fff\" font-size=\"{}\" font-weight=\"700\">{}</text>",
            num(top - size * 1.6),
            num(label_len * size * 0.42 + 40.0),
            num(size * 0.8),
            num(size * 0.4),
            b.color,
            num(top - size * 1.6 + size * 0.56),
            num(size * 0.45),
            esc(&b.label.to_uppercase())
        );
    }
    for (i, l) in lines.iter().enumerate() {
        svg += &format!("<text x=\"40\" y=\"{}\" fill=\"#fff\" font-size=\"{}\" font-weight=\"700\">{}</text>", num(top + i as f64 * size * 1.15), num(size), esc(l));
    }
    svg += &format!(
        "<text x=\"40\" y=\"{}\" fill=\"#fff\" font-size=\"{}\" opacity=\".75\" letter-spacing=\"2\">{}</text></svg>",
        num(h - 50.0),
        num(size * 0.42),
        esc(&o.subtitle.to_uppercase())
    );
    svg
}

fn svg_options() -> &'static resvg::usvg::Options<'static> {
    static OPTIONS: std::sync::OnceLock<resvg::usvg::Options<'static>> = std::sync::OnceLock::new();
    OPTIONS.get_or_init(|| {
        let mut o = resvg::usvg::Options::default();
        o.fontdb_mut().load_system_fonts();
        o
    })
}

/// Draws an SVG over a pixmap (source-over).
fn draw_svg(svg: &str, pixmap: &mut resvg::tiny_skia::Pixmap) -> Result<()> {
    let tree = resvg::usvg::Tree::from_str(svg, svg_options()).map_err(|e| Error::internal(format!("svg: {e}")))?;
    resvg::render(&tree, resvg::tiny_skia::Transform::default(), &mut pixmap.as_mut());
    Ok(())
}

/// Decodes a picture, turned upright from its EXIF orientation (`sharp().rotate()`).
fn decode_upright(bytes: &[u8]) -> Option<DynamicImage> {
    use image::ImageDecoder;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok()?;
    let mut img = DynamicImage::from_decoder(decoder).ok()?;
    img.apply_orientation(orientation);
    Some(img)
}

/// `artwork(o)`: the picture (or the gradient) cropped to w×h, the caption laid over it, as a JPEG (quality 85).
pub fn render_artwork(o: &Artwork) -> Result<Vec<u8>> {
    let (w, h) = (o.w, o.h);
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w, h).ok_or_else(|| Error::internal("empty artwork"))?;
    let picture = o.picture.as_deref().and_then(decode_upright);
    match picture {
        Some(img) => {
            let img = img.resize_to_fill(w, h, image::imageops::FilterType::Lanczos3).to_rgba8();
            for (dst, src) in pixmap.data_mut().as_chunks_mut::<4>().0.iter_mut().zip(img.pixels()) {
                dst.copy_from_slice(&[src[0], src[1], src[2], 255]);
            }
        }
        None => {
            // An undecodable buffer makes sharp throw; no picture at all means the gradient.
            if o.picture.is_some() {
                return Err(Error::internal("Input buffer contains unsupported image format"));
            }
            draw_svg(&gradient(o.title, w, h), &mut pixmap)?;
        }
    }
    draw_svg(&caption_svg(o), &mut pixmap)?;
    let rgb: Vec<u8> = pixmap.data().as_chunks::<4>().0.iter().flat_map(|px| [px[0], px[1], px[2]]).collect();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85)
        .encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
        .map_err(|e| Error::internal(e.to_string()))?;
    Ok(out)
}

async fn artwork(o: Artwork<'_>) -> Result<Vec<u8>> {
    // Owned copies for the blocking task.
    let (picture, w, h, title, subtitle, corner) = (o.picture, o.w, o.h, o.title.to_string(), o.subtitle.to_string(), o.corner);
    let badge = o.badge.map(|b| (b.label.to_string(), b.color.to_string()));
    tokio::task::spawn_blocking(move || {
        render_artwork(&Artwork {
            picture,
            w,
            h,
            title: &title,
            subtitle: &subtitle,
            badge: badge.as_ref().map(|(label, color)| Badge { label, color }),
            corner,
        })
    })
    .await
    .map_err(|e| Error::internal(e.to_string()))?
}

/// Photo number → its stored picture (collectibles numbered from 1, the bonus is 99), plus the cover.
pub struct SeriesArt {
    pub photos: HashMap<i32, String>,
    pub cover: String,
}

/// Number of the bonus photo; the collectibles are numbered from 1 and must stay below it.
pub const BONUS_NUMBER: i32 = 99;

/// One collectible of a demo collection with its number (`NumberedPhoto`).
#[derive(Debug, Clone, PartialEq)]
pub struct NumberedPhoto<'a> {
    pub number: i32,
    pub title: &'a str,
    pub query: &'a str,
    pub tier: usize,
}

/// `numberedPhotos`: every collectible of a demo collection with its number, `photos` tier by tier, then `extra`.
pub fn numbered_photos(spec: &SeriesSpec) -> Result<Vec<NumberedPhoto<'_>>> {
    let mut out = Vec::new();
    for lists in [Some(&spec.photos), spec.extra.as_ref()].into_iter().flatten() {
        for (tier, list) in lists.iter().enumerate() {
            for (title, query) in list {
                out.push(NumberedPhoto { number: out.len() as i32 + 1, title, query, tier });
            }
        }
    }
    if out.len() as i32 >= BONUS_NUMBER {
        return Err(Error::internal(format!("{}: too many photos.", spec.slug)));
    }
    Ok(out)
}

/// `photoCounts`: collectibles per rarity key, `extra` included.
pub fn photo_counts(spec: &SeriesSpec, tiers: &[Tier]) -> Result<HashMap<String, i64>> {
    let mut counts: HashMap<String, i64> = tiers.iter().map(|t| (t.key.clone(), 0)).collect();
    for p in numbered_photos(spec)? {
        *counts.get_mut(&tiers[p.tier].key).expect("tier") += 1;
    }
    Ok(counts)
}

/// `seriesArt`: every card of a collection and its cover, stored through the regular upload pipeline. `only` draws just
/// those photo numbers, without bonus nor cover (an empty cover then), for pictures added to a collection already there.
async fn series_art(p: &AppState, handle: &str, spec: &SeriesSpec, tiers: &[Tier], only: Option<&HashSet<i32>>) -> Result<SeriesArt> {
    let mut picker = PicturePicker::new(&spec.query);
    let mut photos = HashMap::new();
    for NumberedPhoto { number: n, title, query, tier } in numbered_photos(spec)? {
        if only.is_some_and(|o| !o.contains(&n)) {
            continue;
        }
        let picture = picker.pick(p, query).await;
        let img = artwork(Artwork {
            picture,
            w: 900,
            h: 1200,
            title,
            subtitle: &spec.title,
            badge: Some(Badge { label: &tiers[tier].label, color: &tiers[tier].color }),
            corner: Some(format!("#{n:02}")),
        })
        .await?;
        photos.insert(n, save_image(p, img, Kind::Photo).await?);
    }
    if only.is_some() {
        return Ok(SeriesArt { photos, cover: String::new() });
    }
    if let Some((title, query)) = &spec.bonus {
        let top = tiers.last().expect("tiers");
        let picture = picker.pick(p, query).await;
        let img = artwork(Artwork {
            picture,
            w: 900,
            h: 1200,
            title,
            subtitle: &spec.title,
            badge: Some(Badge { label: &top.label, color: &top.color }),
            corner: Some("BONUS".into()),
        })
        .await?;
        photos.insert(BONUS_NUMBER, save_image(p, img, Kind::Photo).await?);
    }
    let picture = picker.pick(p, &spec.query).await;
    let cover = artwork(Artwork { picture, w: 1200, h: 1200, title: &spec.title, subtitle: &format!("@{handle}"), badge: None, corner: None }).await?;
    Ok(SeriesArt { photos, cover: save_image(p, cover, Kind::Cover).await? })
}

/* ---------- Seeding ---------- */

/// `seedPerks`: gives a demo creator their perks. Each plan (by name) and goal (by length) is created once, so running
/// the seed again adds only what is missing and never touches what members subscribed to or earned. Returns how many
/// were created.
pub async fn seed_perks(p: &AppState, creator_id: &str, handle: &str) -> Result<usize> {
    let Some(perks) = demo_perks(handle) else { return Ok(0) };
    let case_id = |series: String, case_name: String| async move {
        let id: Option<String> = sqlx::query_scalar(
            r#"SELECT c."id" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."slug" = $1 AND s."creatorId" = $2 ORDER BY c."id" LIMIT 1"#,
        )
        .bind(case_slug(&series, &case_name))
        .bind(creator_id)
        .fetch_optional(&p.pool)
        .await?;
        id.ok_or_else(|| Error::internal(format!("{handle}: no case {case_name} in {series}")))
    };
    let mut created = 0;
    for plan in &perks.plans {
        let terms = PlanTerms { price_cents: plan.price as f64, interval_days: plan.every as f64, cases_per_interval: plan.cases as f64 };
        if let Some((issue, _)) = plan_issue(terms) {
            return Err(Error::internal(format!("{handle} / {}: {issue}", plan.name)));
        }
        let exists: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "SubscriptionPlan" WHERE "creatorId" = $1 AND "name" = $2 LIMIT 1"#)
            .bind(creator_id)
            .bind(&plan.name)
            .fetch_optional(&p.pool)
            .await?;
        if exists.is_some() {
            continue;
        }
        let case = case_id(plan.series.clone(), plan.case_name.clone()).await?;
        sqlx::query(
            r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "description", "priceCents", "intervalDays", "casesPerInterval", "createdAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)"#,
        )
        .bind(new_id())
        .bind(creator_id)
        .bind(&case)
        .bind(&plan.name)
        .bind(&plan.description)
        .bind(plan.price as i32)
        .bind(plan.every as i32)
        .bind(plan.cases as i32)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
        created += 1;
    }
    for goal in &perks.goals {
        let terms = GoalTerms { days: goal.days, reward_cases: goal.cases, repeat: goal.repeat.unwrap_or(false) };
        if let Some((issue, _)) = goal_issue(terms) {
            return Err(Error::internal(format!("{handle} / {} days: {issue}", goal.days)));
        }
        let exists: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "StreakGoal" WHERE "creatorId" = $1 AND "days" = $2 LIMIT 1"#)
            .bind(creator_id)
            .bind(goal.days as i32)
            .fetch_optional(&p.pool)
            .await?;
        if exists.is_some() {
            continue;
        }
        let case = case_id(goal.series.clone(), goal.case_name.clone()).await?;
        sqlx::query(
            r#"INSERT INTO "StreakGoal" ("id", "creatorId", "caseId", "days", "rewardCases", "repeat", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7)"#,
        )
        .bind(new_id())
        .bind(creator_id)
        .bind(&case)
        .bind(goal.days as i32)
        .bind(goal.cases as i32)
        .bind(terms.repeat)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
        created += 1;
    }
    Ok(created)
}

/// A drop of a demo collection, checked like a creator's (`priceError`, then `caseIssues`).
pub struct DemoCase {
    pub slug: String,
    pub name: String,
    pub price_cents: i64,
    pub bundle_price_cents: i64,
    pub draw_config: DrawConfig,
}

/// The drops of a collection, or the first problem a creator would be shown (`${slug} / ${name}: ${problem}`).
pub fn demo_cases(spec: &SeriesSpec, tiers: &[Tier]) -> Result<Vec<DemoCase>> {
    let counts = photo_counts(spec, tiers)?;
    spec.cases
        .iter()
        .map(|c| {
            let bundle = c.bundle.unwrap_or(c.price * 9);
            let cfg = draw_config_for(tiers.len(), c, spec.steep)?;
            let problem = price_error(c.price as f64, bundle as f64, Locale::EN).or_else(|| case_issues(tiers, &counts, &cfg).into_iter().next());
            if let Some(problem) = problem {
                return Err(Error::internal(format!("{} / {}: {problem}", spec.slug, c.name)));
            }
            Ok(DemoCase { slug: case_slug(&spec.slug, &c.name), name: format!("{} — {}", spec.title, c.name), price_cents: c.price, bundle_price_cents: bundle, draw_config: cfg })
        })
        .collect()
}

/// `createSeries`: a demo collection with its pictures and drops (one transaction for the rows, like Prisma's nested create).
async fn create_series(p: &AppState, creator_id: &str, handle: &str, spec: &SeriesSpec) -> Result<()> {
    let tiers = tiers_of(spec)?;
    let cases = demo_cases(spec, &tiers)?;
    let art = series_art(p, handle, spec, &tiers, None).await?;

    let status = spec.status.clone().unwrap_or_else(|| "LIVE".into());
    let now = p.now();
    let series_id = new_id();
    let mut tx = p.pool.begin().await?;
    sqlx::query(
        r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "description", "coverKey", "status", "rightsAttestedAt", "rarities", "shardConfig", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7::"SeriesStatus", $8, $9, $10, $11)"#,
    )
    .bind(&series_id)
    .bind(creator_id)
    .bind(&spec.slug)
    .bind(&spec.title)
    .bind(&spec.description)
    .bind(&art.cover)
    .bind(&status)
    .bind((status != "DRAFT").then_some(now))
    .bind(serde_json::to_value(&tiers).expect("json"))
    .bind(serde_json::to_value(shard_config_from_tiers(&tiers)).expect("json"))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    for photo in numbered_photos(spec)? {
        sqlx::query(
            r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isPreview", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
        )
        .bind(new_id())
        .bind(&series_id)
        .bind(photo.number)
        .bind(photo.title)
        .bind(&tiers[photo.tier].key)
        .bind(&art.photos[&photo.number])
        .bind(photo.number <= 3)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    if let Some((title, _)) = &spec.bonus {
        sqlx::query(
            r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isBonus", "createdAt") VALUES ($1, $2, 99, $3, $4, $5, true, $6)"#,
        )
        .bind(new_id())
        .bind(&series_id)
        .bind(title)
        .bind(&tiers.last().expect("tiers").key)
        .bind(&art.photos[&99])
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    for c in cases {
        sqlx::query(
            r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
        )
        .bind(new_id())
        .bind(&series_id)
        .bind(&c.slug)
        .bind(&c.name)
        .bind(c.price_cents as i32)
        .bind(c.bundle_price_cents as i32)
        .bind(catalog::util::draw_config_json(&c.draw_config))
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// `syncSeries`: brings a demo collection already in the database up to its spec without touching what is there. Adds
/// the photos whose number is missing (they enter the draw now, `releasedAt`, like a photo approved after publication)
/// and the drops whose slug is missing. A collection owned by someone else is left alone. Returns how many rows were added.
pub async fn sync_series(p: &AppState, creator_id: &str, handle: &str, spec: &SeriesSpec) -> Result<usize> {
    let series: Option<(String, String)> =
        sqlx::query_as(r#"SELECT "id", "creatorId" FROM "Series" WHERE "slug" = $1"#).bind(&spec.slug).fetch_optional(&p.pool).await?;
    let Some((series_id, owner)) = series else { return Ok(0) };
    if owner != creator_id {
        return Ok(0);
    }
    let tiers = tiers_of(spec)?;
    let numbers: HashSet<i32> =
        sqlx::query_scalar::<_, i32>(r#"SELECT "number" FROM "Photo" WHERE "seriesId" = $1"#).bind(&series_id).fetch_all(&p.pool).await?.into_iter().collect();
    let slugs: HashSet<String> =
        sqlx::query_scalar::<_, String>(r#"SELECT "slug" FROM "Case" WHERE "seriesId" = $1"#).bind(&series_id).fetch_all(&p.pool).await?.into_iter().collect();
    let cases: Vec<DemoCase> = demo_cases(spec, &tiers)?.into_iter().filter(|c| !slugs.contains(&c.slug)).collect();
    let missing: Vec<NumberedPhoto> = numbered_photos(spec)?.into_iter().filter(|ph| !numbers.contains(&ph.number)).collect();
    if missing.is_empty() && cases.is_empty() {
        return Ok(0);
    }
    let wanted: HashSet<i32> = missing.iter().map(|ph| ph.number).collect();
    let art = if missing.is_empty() { None } else { Some(series_art(p, handle, spec, &tiers, Some(&wanted)).await?) };
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    for photo in &missing {
        sqlx::query(
            r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "releasedAt", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $7)"#,
        )
        .bind(new_id())
        .bind(&series_id)
        .bind(photo.number)
        .bind(photo.title)
        .bind(&tiers[photo.tier].key)
        .bind(&art.as_ref().expect("art").photos[&photo.number])
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    for c in &cases {
        sqlx::query(
            r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
        )
        .bind(new_id())
        .bind(&series_id)
        .bind(&c.slug)
        .bind(&c.name)
        .bind(c.price_cents as i32)
        .bind(c.bundle_price_cents as i32)
        .bind(catalog::util::draw_config_json(&c.draw_config))
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(missing.len() + cases.len())
}

/// `refreshSeriesArt`: redraws the pictures of an existing demo collection in place (same photo rows, so inventories
/// and openings stay valid), deleting the old files.
async fn refresh_series_art(p: &AppState, handle: &str, spec: &SeriesSpec) -> Result<()> {
    let series: Option<(String, Option<String>)> =
        sqlx::query_as(r#"SELECT "id", "coverKey" FROM "Series" WHERE "slug" = $1"#).bind(&spec.slug).fetch_optional(&p.pool).await?;
    let Some((series_id, old_cover)) = series else { return Ok(()) };
    let art = series_art(p, handle, spec, &tiers_of(spec)?, None).await?;
    let photos: Vec<(String, i32, String)> = sqlx::query_as(r#"SELECT "id", "number", "storageKey" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "id""#)
        .bind(&series_id)
        .fetch_all(&p.pool)
        .await?;
    for (id, number, old_key) in photos {
        let Some(key) = art.photos.get(&number) else { continue };
        sqlx::query(r#"UPDATE "Photo" SET "storageKey" = $2 WHERE "id" = $1"#).bind(&id).bind(key).execute(&p.pool).await?;
        delete_image(p, Some(&old_key)).await;
    }
    sqlx::query(r#"UPDATE "Series" SET "coverKey" = $2 WHERE "id" = $1"#).bind(&series_id).bind(&art.cover).execute(&p.pool).await?;
    delete_image(p, old_cover.as_deref()).await;
    Ok(())
}

#[derive(Default)]
pub struct SeedOptions<'a> {
    /// Redraw the pictures of the creators already present.
    pub refresh_art: bool,
    pub log: Option<&'a (dyn Fn(&str) + Sync)>,
}

/// `seedDemoCreators(password, opts)` (development only): creates the demo creators (who can sign in with `password`)
/// with their collections, pictures and drops. Creators already present (same handle) only get what is missing
/// (collections, photos and drops of their collections, see [`sync_series`], and perks), and their pictures redrawn
/// with `refresh_art`; a real member who took a demo handle is never
/// touched. Returns the handles touched.
pub async fn seed_demo_creators(p: &AppState, password: &str, opts: SeedOptions<'_>) -> Result<Vec<String>> {
    seed_creators(p, demo_creators(), password, opts).await
}

/// [`seed_demo_creators`] for any list of creator specs (the tests seed small ones).
pub async fn seed_creators(p: &AppState, specs: &[CreatorSpec], password: &str, opts: SeedOptions<'_>) -> Result<Vec<String>> {
    if p.production() {
        return Err(Error::internal("Demo creators are reserved for development."));
    }
    let log = |m: &str| {
        if let Some(log) = opts.log {
            log(m);
        }
    };
    let password_hash = platform::password::hash_password(password).await;
    let mut touched: Vec<String> = Vec::new();
    let touch = |touched: &mut Vec<String>, handle: &str| {
        if !touched.iter().any(|h| h == handle) {
            touched.push(handle.to_string());
        }
    };
    for spec in specs {
        let existing: Option<(String, String, String)> = sqlx::query_as(
            r#"SELECT c."id", c."displayName", u."email" FROM "Creator" c JOIN "User" u ON u."id" = c."userId" WHERE c."handle" = $1"#,
        )
        .bind(&spec.handle)
        .fetch_optional(&p.pool)
        .await?;
        if let Some((creator_id, display_name, email)) = existing {
            // A real member who took the handle is never touched: demo creators all sign in with <handle>@onlycase.local.
            if email != format!("{}@onlycase.local", spec.handle) {
                log(&format!("{}: taken by a real member, skipped", spec.handle));
                continue;
            }
            if display_name != format!("{BOT_PREFIX}{}", spec.display_name) {
                sqlx::query(r#"UPDATE "Creator" SET "displayName" = $2 WHERE "id" = $1"#)
                    .bind(&creator_id)
                    .bind(format!("{BOT_PREFIX}{}", spec.display_name))
                    .execute(&p.pool)
                    .await?;
                touched.push(spec.handle.clone());
            }
            let mut created: HashSet<&str> = HashSet::new();
            for s in &spec.series {
                let found: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Series" WHERE "slug" = $1"#).bind(&s.slug).fetch_optional(&p.pool).await?;
                if found.is_some() {
                    let added = sync_series(p, &creator_id, &spec.handle, s).await?;
                    if added > 0 {
                        log(&format!("{} / {}: {added} added", spec.handle, s.title));
                        touch(&mut touched, &spec.handle);
                    }
                    continue;
                }
                log(&format!("{} / {} (new)…", spec.handle, s.title));
                create_series(p, &creator_id, &spec.handle, s).await?;
                created.insert(&s.slug);
                touch(&mut touched, &spec.handle);
            }
            if seed_perks(p, &creator_id, &spec.handle).await? > 0 {
                touch(&mut touched, &spec.handle);
            }
            if !opts.refresh_art {
                continue;
            }
            for s in spec.series.iter().filter(|x| !created.contains(x.slug.as_str())) {
                log(&format!("{} / {}…", spec.handle, s.title));
                refresh_series_art(p, &spec.handle, s).await?;
            }
            touch(&mut touched, &spec.handle);
            continue;
        }
        let now = p.now();
        let mut conn = p.pool.acquire().await?;
        let user = identity::create_user(
            p,
            &mut conn,
            identity::NewUser { email: &format!("{}@onlycase.local", spec.handle), username: &spec.handle, age_verified_at: Some(now), weekly_spend_limit_cents: None, withdrawal_waived_at: None },
        )
        .await?;
        sqlx::query(
            r#"UPDATE "User" SET "passwordHash" = $2, "role" = 'CREATOR', "emailVerifiedAt" = $3, "termsAcceptedAt" = $3, "termsVersion" = $4, "adultDeclaredAt" = $3 WHERE "id" = $1"#,
        )
        .bind(&user.id)
        .bind(&password_hash)
        .bind(now)
        .bind(economy::company::terms_version_for(&user.locale))
        .execute(&mut *conn)
        .await?;
        let creator_id = new_id();
        sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName", "bio", "kycVerifiedAt", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $6)"#)
            .bind(&creator_id)
            .bind(&user.id)
            .bind(&spec.handle)
            .bind(format!("{BOT_PREFIX}{}", spec.display_name))
            .bind(&spec.bio)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        drop(conn);
        for s in &spec.series {
            log(&format!("{} / {}…", spec.handle, s.title));
            create_series(p, &creator_id, &spec.handle, s).await?;
        }
        seed_perks(p, &creator_id, &spec.handle).await?;
        touched.push(spec.handle.clone());
    }
    Ok(touched)
}
