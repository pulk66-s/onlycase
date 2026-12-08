//! Explorer search and favourites (port of `src/server/search.ts` and `src/server/favourites.ts`).
//!
//! The search lists creators, series and cases on sale, filtered on data that already exists (price of a case, put on sale
//! in the last 30 days, the member's collection, subscriptions, shards) and sorted on the server. Every filter applies to
//! cases; a series or a creator is listed when at least one of its cases passes them. The text matches, ignoring case and
//! accents: a case by its name, its series' title or its creator; a series by its title or its creator; a creator by its
//! name or handle. Without a text and without an explicit type, only cases are listed. In the Favoris tab
//! (`favourites`), the member's starred cases instead, those no longer on sale included (`onSale: false`).

use std::collections::{HashMap, HashSet};

use chrono::NaiveDateTime;
use draw_engine::rarity::parse_tiers;
use draw_engine::{case_craft_cost, DrawConfig, ShardConfig};
use platform::text::{js_len, js_slice, js_trim};
use platform::time::iso;
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;
use serde_json::Value;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use crate::creator::{CreatorHit, MarketCreator, MarketSeries, MarketTier};

/// « Nouveautés »: cases put on sale in the last 30 days.
pub const NEW_DAYS: i64 = 30;
pub const LIMIT_CREATORS: usize = 20;
pub const LIMIT_SERIES: usize = 24;
pub const LIMIT_CASES: usize = 60;
pub const LIMIT_FAVOURITES: usize = 500;
/// Searches per member and minute (`SEARCHES_PER_MINUTE`): every call reads the whole catalogue.
pub const SEARCHES_PER_MINUTE: i64 = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SearchType {
    #[default]
    All,
    Creators,
    Series,
    Cases,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Sort {
    Relevance,
    Newest,
    PriceAsc,
    PriceDesc,
    Name,
    Recent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CollectionFilter {
    Started,
    NotStarted,
    Complete,
}

/// The query string of `GET /api/search` (`SearchFilters` of the TS).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SearchFilters {
    pub q: String,
    pub kind: SearchType,
    pub min_cents: Option<i64>,
    pub max_cents: Option<i64>,
    pub new: bool,
    pub collection: Option<CollectionFilter>,
    pub subscribed: bool,
    pub craftable: bool,
    pub sort: Option<Sort>,
    pub favourites: bool,
}

/// `parseSearchParams`: the first value of each known parameter; an empty one counts as absent, unknown ones are ignored,
/// an invalid one is a 400 `INVALID_BODY` (zod).
pub fn parse_search_params(query: Option<&str>) -> Result<SearchFilters> {
    let mut seen: HashMap<String, String> = HashMap::new();
    for (k, v) in url::form_urlencoded::parse(query.unwrap_or("").as_bytes()) {
        seen.entry(k.into_owned()).or_insert_with(|| v.into_owned());
    }
    let get = |k: &str| seen.get(k).filter(|v| !v.is_empty()).map(String::as_str);
    let bad = |k: &str| Error::invalid(&[k], "Invalid option");
    let flag = |k: &str| match get(k) {
        None => Ok(false),
        Some("1") | Some("true") => Ok(true),
        Some(_) => Err(bad(k)),
    };
    let cents = |k: &str| -> Result<Option<i64>> {
        let Some(v) = get(k) else { return Ok(None) };
        // z.coerce.number().int().min(0).max(1_000_000)
        match js_trim(v).parse::<f64>() {
            Ok(n) if n.fract() == 0.0 && (0.0..=1_000_000.0).contains(&n) => Ok(Some(n as i64)),
            _ => Err(Error::invalid(&[k], "Invalid input: expected int")),
        }
    };
    let q = get("q").unwrap_or("").to_string();
    if js_len(&q) > 200 {
        return Err(Error::invalid(&["q"], "Too big: expected string to have <=200 characters"));
    }
    Ok(SearchFilters {
        q,
        kind: match get("type") {
            None | Some("all") => SearchType::All,
            Some("creators") => SearchType::Creators,
            Some("series") => SearchType::Series,
            Some("cases") => SearchType::Cases,
            Some(_) => return Err(bad("type")),
        },
        min_cents: cents("minCents")?,
        max_cents: cents("maxCents")?,
        new: flag("new")?,
        collection: match get("collection") {
            None => None,
            Some("started") => Some(CollectionFilter::Started),
            Some("not_started") => Some(CollectionFilter::NotStarted),
            Some("complete") => Some(CollectionFilter::Complete),
            Some(_) => return Err(bad("collection")),
        },
        subscribed: flag("subscribed")?,
        craftable: flag("craftable")?,
        sort: match get("sort") {
            None => None,
            Some("relevance") => Some(Sort::Relevance),
            Some("newest") => Some(Sort::Newest),
            Some("price_asc") => Some(Sort::PriceAsc),
            Some("price_desc") => Some(Sort::PriceDesc),
            Some("name") => Some(Sort::Name),
            Some("recent") => Some(Sort::Recent),
            Some(_) => return Err(bad("sort")),
        },
        favourites: flag("favourites")?,
    })
}

/// Lower case without accents: « Éclat » matches « eclat ».
pub fn fold(s: &str) -> String {
    s.nfd().filter(|c| !is_combining_mark(*c)).collect::<String>().to_lowercase()
}

/// Folded first, then as written.
fn by_name(a: &str, b: &str) -> std::cmp::Ordering {
    fold(a).cmp(&fold(b)).then_with(|| a.cmp(b))
}

/// 3 starts with the search, 2 contains it, 0 not at all.
fn match_score(text: &str, q: &str) -> f64 {
    let t = fold(text);
    if t.starts_with(q) {
        3.0
    } else if t.contains(q) {
        2.0
    } else {
        0.0
    }
}

/// `a && b` of the TS on scores: `b` when `a` is not 0.
fn and(a: f64, b: f64) -> f64 {
    if a != 0.0 {
        b
    } else {
        0.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub owned: i64,
    pub total: i64,
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseHit {
    pub slug: String,
    pub name: String,
    pub price_cents: i32,
    pub bundle_price_cents: i32,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub series: MarketSeries,
    pub creator: MarketCreator,
    pub tiers: Vec<MarketTier>,
    pub on_sale: bool,
    pub is_new: bool,
    pub favourite: bool,
    #[serde(with = "iso::option")]
    pub favourited_at: Option<NaiveDateTime>,
    pub collection: Progress,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesHit {
    pub slug: String,
    pub title: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub cover_url: Option<String>,
    pub creator: MarketCreator,
    pub photo_count: usize,
    pub case_count: usize,
    /// The case to open from this result: the cheapest one passing the filters.
    pub case_slug: String,
    pub from_price_cents: i32,
    pub collection: Progress,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Totals {
    pub creators: usize,
    pub series: usize,
    pub cases: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SearchResult {
    pub creators: Vec<CreatorHit>,
    pub series: Vec<SeriesHit>,
    pub cases: Vec<CaseHit>,
    /// Results before the caps.
    pub total: Totals,
    pub sort: Sort,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct Row {
    slug: String,
    name: String,
    price_cents: i32,
    bundle_price_cents: i32,
    active: bool,
    created_at: NaiveDateTime,
    draw_config: Value,
    favourited_at: Option<NaiveDateTime>,
    series_id: String,
    series_slug: String,
    series_title: String,
    cover_key: Option<String>,
    rarities: Value,
    shard_config: Value,
    series_status: String,
    series_created_at: NaiveDateTime,
    creator_id: String,
    creator_user_id: String,
    handle: String,
    display_name: String,
    verified: bool,
    creator_active: bool,
    creator_created_at: NaiveDateTime,
}

struct Item {
    row: Row,
    status: CollectionFilter,
    craftable: bool,
    hit: CaseHit,
}

/// `searchCatalog`.
pub async fn search_catalog(p: &Platform, user_id: &str, f: &SearchFilters) -> Result<SearchResult> {
    let trimmed = js_trim(&f.q);
    let trimmed = js_trim(trimmed.strip_prefix('@').unwrap_or(trimmed));
    let q = fold(js_slice(trimmed, 50));
    let favourites_only = f.favourites;
    let kind = if favourites_only { SearchType::Cases } else { f.kind };
    let sort = f.sort.unwrap_or(if favourites_only { Sort::Recent } else { Sort::Relevance });
    let now = p.now();

    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT c."slug", c."name", c."priceCents", c."bundlePriceCents", c."active", c."createdAt", c."drawConfig", f."createdAt" AS "favouritedAt",
                  s."id" AS "seriesId", s."slug" AS "seriesSlug", s."title" AS "seriesTitle", s."coverKey", s."rarities", s."shardConfig",
                  s."status"::text AS "seriesStatus", s."createdAt" AS "seriesCreatedAt",
                  cr."id" AS "creatorId", cr."userId" AS "creatorUserId", cr."handle", cr."displayName", cr."kycVerifiedAt" IS NOT NULL AS "verified",
                  cr."active" AS "creatorActive", cr."createdAt" AS "creatorCreatedAt"
           FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
           LEFT JOIN "Favourite" f ON f."caseId" = c."id" AND f."userId" = $1
           WHERE CASE WHEN $2 THEN f."userId" IS NOT NULL AND s."status" <> 'DRAFT' AND s."takenDownAt" IS NULL
                      ELSE c."active" = true AND s."status" = 'LIVE' AND cr."active" = true END"#,
    )
    .bind(user_id)
    .bind(favourites_only)
    .fetch_all(&p.pool)
    .await?;
    let mut series_ids: Vec<String> = rows.iter().map(|r| r.series_id.clone()).collect();
    series_ids.sort();
    series_ids.dedup();

    let photos: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "seriesId", "rarity" FROM "Photo" WHERE "seriesId" = ANY($1) AND "isBonus" = false AND "pendingAt" IS NULL"#)
            .bind(&series_ids)
            .fetch_all(&p.pool)
            .await?;
    let owned: Vec<(String, i64)> = sqlx::query_as(
        r#"SELECT p."seriesId", count(*) FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
           WHERE i."userId" = $1 AND p."isBonus" = false AND p."seriesId" = ANY($2) GROUP BY p."seriesId""#,
    )
    .bind(user_id)
    .bind(&series_ids)
    .fetch_all(&p.pool)
    .await?;
    let completed: HashSet<String> = sqlx::query_scalar(r#"SELECT "seriesId" FROM "SeriesCompletion" WHERE "userId" = $1 AND "seriesId" = ANY($2)"#)
        .bind(user_id)
        .bind(&series_ids)
        .fetch_all(&p.pool)
        .await?
        .into_iter()
        .collect();
    let balances: HashMap<String, i32> = sqlx::query_as(r#"SELECT "seriesId", "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = ANY($2)"#)
        .bind(user_id)
        .bind(&series_ids)
        .fetch_all(&p.pool)
        .await?
        .into_iter()
        .collect();
    let subscribed_to: HashSet<String> = sqlx::query_scalar(
        r#"SELECT pl."creatorId" FROM "Subscription" s JOIN "SubscriptionPlan" pl ON pl."id" = s."planId" WHERE s."userId" = $1 AND s."status" = 'ACTIVE'"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .collect();
    let owned_of: HashMap<String, i64> = owned.into_iter().collect();

    let mut items: Vec<Item> = Vec::with_capacity(rows.len());
    for r in rows {
        let series_photos: Vec<&str> = photos.iter().filter(|(s, _)| *s == r.series_id).map(|(_, k)| k.as_str()).collect();
        let total = series_photos.len() as i64;
        let mine = owned_of.get(&r.series_id).copied().unwrap_or(0);
        let complete = completed.contains(&r.series_id) || (total > 0 && mine >= total);
        let on_sale = r.active && r.series_status == "LIVE" && r.creator_active;
        // A case whose draw settings can't be read is simply not craftable (it must not break the whole search).
        let cost = DrawConfig::parse(&r.draw_config).ok().zip(ShardConfig::parse(&r.shard_config).ok()).map(|(d, s)| case_craft_cost(&d, &s));
        let craftable = on_sale && r.creator_user_id != user_id && cost.is_some_and(|c| balances.get(&r.series_id).copied().unwrap_or(0) >= c);
        let tiers = parse_tiers(&r.rarities)?
            .into_iter()
            .map(|t| MarketTier { count: series_photos.iter().filter(|k| **k == t.key).count(), label: t.label, color: t.color })
            .collect();
        let hit = CaseHit {
            slug: r.slug.clone(),
            name: r.name.clone(),
            price_cents: r.price_cents,
            bundle_price_cents: r.bundle_price_cents,
            created_at: r.created_at,
            series: MarketSeries {
                slug: r.series_slug.clone(),
                title: r.series_title.clone(),
                photo_count: series_photos.len(),
                cover_url: r.cover_key.as_ref().map(|_| platform::media_url::series_cover_url(&r.series_slug)),
            },
            creator: MarketCreator { handle: r.handle.clone(), display_name: r.display_name.clone() },
            tiers,
            on_sale,
            is_new: (now - r.created_at).num_milliseconds() < NEW_DAYS * 86_400_000,
            favourite: r.favourited_at.is_some(),
            favourited_at: r.favourited_at,
            collection: Progress { owned: mine, total, complete },
        };
        let status = if complete {
            CollectionFilter::Complete
        } else if mine > 0 {
            CollectionFilter::Started
        } else {
            CollectionFilter::NotStarted
        };
        items.push(Item { row: r, status, craftable, hit });
    }

    // The filters, on cases (the text aside).
    let passes: Vec<&Item> = items
        .iter()
        .filter(|it| {
            let price = i64::from(it.row.price_cents);
            !(f.min_cents.is_some_and(|m| price < m)
                || f.max_cents.is_some_and(|m| price > m)
                || (f.new && !it.hit.is_new)
                || f.collection.is_some_and(|c| it.status != c)
                || (f.subscribed && !subscribed_to.contains(&it.row.creator_id))
                || (f.craftable && !it.craftable))
        })
        .collect();
    let list_all = !q.is_empty() || kind != SearchType::All;
    let newest_first = |a: &NaiveDateTime, b: &NaiveDateTime| b.cmp(a);
    let order = |d: f64| d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);

    // Cases.
    let mut cases: Vec<(&Item, f64)> = if matches!(kind, SearchType::All | SearchType::Cases) {
        passes
            .iter()
            .map(|it| {
                let r = &it.row;
                let score = if q.is_empty() {
                    1.0
                } else {
                    let by_creator = { let s = match_score(&r.display_name, &q); if s != 0.0 { s } else { match_score(&r.handle, &q) } };
                    match_score(&r.name, &q).max(and(match_score(&r.series_title, &q), 1.5)).max(and(by_creator, 1.0))
                };
                (*it, score)
            })
            .filter(|x| x.1 > 0.0)
            .collect()
    } else {
        Vec::new()
    };
    cases.sort_by(|(a, sa), (b, sb)| {
        let (x, y) = (&a.hit, &b.hit);
        let d = match sort {
            Sort::Relevance => order(sb - sa),
            Sort::PriceAsc => x.price_cents.cmp(&y.price_cents),
            Sort::PriceDesc => y.price_cents.cmp(&x.price_cents),
            Sort::Name => by_name(&x.name, &y.name),
            Sort::Recent => newest_first(&x.favourited_at.unwrap_or_default(), &y.favourited_at.unwrap_or_default()),
            Sort::Newest => std::cmp::Ordering::Equal,
        };
        d.then_with(|| newest_first(&x.created_at, &y.created_at)).then_with(|| x.slug.cmp(&y.slug))
    });
    let cases: Vec<CaseHit> = cases.into_iter().map(|(it, _)| it.hit.clone()).collect();

    // Series: one entry per series with at least one case passing the filters (in order of first appearance).
    let mut series: Vec<(SeriesHit, f64)> = Vec::new();
    if (kind == SearchType::Series || (kind == SearchType::All && list_all)) && !favourites_only {
        let mut groups: Vec<(&str, Vec<&Item>)> = Vec::new();
        for it in &passes {
            match groups.iter_mut().find(|g| g.0 == it.row.series_id) {
                Some(g) => g.1.push(it),
                None => groups.push((&it.row.series_id, vec![it])),
            }
        }
        for (_, list) in groups {
            let r = &list[0].row;
            let cheapest = list.iter().min_by(|a, b| a.row.price_cents.cmp(&b.row.price_cents).then_with(|| a.row.slug.cmp(&b.row.slug))).expect("non-empty");
            let score = if q.is_empty() {
                1.0
            } else {
                let by_creator = { let s = match_score(&r.display_name, &q); if s != 0.0 { s } else { match_score(&r.handle, &q) } };
                match_score(&r.series_title, &q).max(and(by_creator, 1.0))
            };
            if score <= 0.0 {
                continue;
            }
            series.push((
                SeriesHit {
                    slug: r.series_slug.clone(),
                    title: r.series_title.clone(),
                    created_at: r.series_created_at,
                    cover_url: r.cover_key.as_ref().map(|_| platform::media_url::series_cover_url(&r.series_slug)),
                    creator: MarketCreator { handle: r.handle.clone(), display_name: r.display_name.clone() },
                    photo_count: list[0].hit.series.photo_count,
                    case_count: list.len(),
                    case_slug: cheapest.row.slug.clone(),
                    from_price_cents: cheapest.row.price_cents,
                    collection: cheapest.hit.collection.clone(),
                },
                score,
            ));
        }
    }
    series.sort_by(|(x, sa), (y, sb)| {
        let d = match sort {
            Sort::Relevance => order(sb - sa),
            Sort::PriceAsc => x.from_price_cents.cmp(&y.from_price_cents),
            Sort::PriceDesc => y.from_price_cents.cmp(&x.from_price_cents),
            Sort::Name => by_name(&x.title, &y.title),
            Sort::Newest | Sort::Recent => std::cmp::Ordering::Equal,
        };
        d.then_with(|| newest_first(&x.created_at, &y.created_at)).then_with(|| x.slug.cmp(&y.slug))
    });
    let series: Vec<SeriesHit> = series.into_iter().map(|x| x.0).collect();

    // Creators: those with at least one case passing the filters.
    let mut creators: Vec<(CreatorHit, f64, NaiveDateTime)> = Vec::new();
    if (kind == SearchType::Creators || (kind == SearchType::All && list_all)) && !favourites_only {
        let mut groups: Vec<(&str, Vec<&Item>)> = Vec::new();
        for it in &passes {
            match groups.iter_mut().find(|g| g.0 == it.row.creator_id) {
                Some(g) => g.1.push(it),
                None => groups.push((&it.row.creator_id, vec![it])),
            }
        }
        for (_, list) in groups {
            let r = &list[0].row;
            let score = if q.is_empty() { 1.0 } else { match_score(&r.display_name, &q).max(match_score(&r.handle, &q)) };
            if score <= 0.0 {
                continue;
            }
            let series_count = list.iter().map(|it| it.row.series_id.as_str()).collect::<HashSet<_>>().len() as i64;
            creators.push((CreatorHit { handle: r.handle.clone(), display_name: r.display_name.clone(), verified: r.verified, series_count }, score, r.creator_created_at));
        }
    }
    creators.sort_by(|(a, sa, ca), (b, sb, cb)| {
        let d = match sort {
            Sort::Relevance => order(sb - sa),
            Sort::Newest => newest_first(ca, cb),
            _ => std::cmp::Ordering::Equal,
        };
        d.then_with(|| by_name(&a.display_name, &b.display_name)).then_with(|| a.handle.cmp(&b.handle))
    });
    let creators: Vec<CreatorHit> = creators.into_iter().map(|x| x.0).collect();

    let total = Totals { creators: creators.len(), series: series.len(), cases: cases.len() };
    let case_limit = if favourites_only { LIMIT_FAVOURITES } else { LIMIT_CASES };
    Ok(SearchResult {
        creators: creators.into_iter().take(LIMIT_CREATORS).collect(),
        series: series.into_iter().take(LIMIT_SERIES).collect(),
        cases: cases.into_iter().take(case_limit).collect(),
        total,
        sort,
    })
}

/* ---------- favourites ---------- */

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FavouriteState {
    pub favourite: bool,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Favourites {
    pub cases: Vec<CaseHit>,
    pub count: usize,
    /// Every starred case, starred last first (the cards stop at 500).
    pub slugs: Vec<String>,
}

async fn count_of(p: &Platform, user_id: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(
        r#"SELECT count(*) FROM "Favourite" f JOIN "Case" c ON c."id" = f."caseId" JOIN "Series" s ON s."id" = c."seriesId"
           WHERE f."userId" = $1 AND s."status" <> 'DRAFT' AND s."takenDownAt" IS NULL"#,
    )
    .bind(user_id)
    .fetch_one(&p.pool)
    .await?)
}

/// `addFavourite`: stars a case whose page can be seen (not a draft; in review only by its creator); starring it again keeps
/// the first date.
pub async fn add_favourite(p: &Platform, user_id: &str, case_slug: &str) -> Result<FavouriteState> {
    let case_id: Option<(String, String, String)> = sqlx::query_as(
        r#"SELECT c."id", s."status"::text, cr."userId" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE c."slug" = $1 AND s."takenDownAt" IS NULL"#,
    )
    .bind(case_slug)
    .fetch_optional(&p.pool)
    .await?;
    let case_id = case_id
        .filter(|(_, status, creator)| status != "DRAFT" && !platform::auth::hidden_in_review_for(status, creator, user_id))
        .ok_or(Error::app(ErrorCode::NOT_FOUND))?
        .0;
    sqlx::query(r#"INSERT INTO "Favourite" ("userId", "caseId", "createdAt") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING"#)
        .bind(user_id)
        .bind(&case_id)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
    Ok(FavouriteState { favourite: true, count: count_of(p, user_id).await? })
}

/// `removeFavourite`: un-stars a case. Idempotent, and the same answer whatever the slug (unknown, draft, not starred).
pub async fn remove_favourite(p: &Platform, user_id: &str, case_slug: &str) -> Result<FavouriteState> {
    sqlx::query(r#"DELETE FROM "Favourite" WHERE "userId" = $1 AND "caseId" IN (SELECT "id" FROM "Case" WHERE "slug" = $2)"#)
        .bind(user_id)
        .bind(case_slug)
        .execute(&p.pool)
        .await?;
    Ok(FavouriteState { favourite: false, count: count_of(p, user_id).await? })
}

/// `listFavourites`: starred last first, with the search's card data.
pub async fn list_favourites(p: &Platform, user_id: &str) -> Result<Favourites> {
    let r = search_catalog(p, user_id, &SearchFilters { favourites: true, sort: Some(Sort::Recent), ..Default::default() }).await?;
    let slugs: Vec<String> = sqlx::query_scalar(
        r#"SELECT c."slug" FROM "Favourite" f JOIN "Case" c ON c."id" = f."caseId" JOIN "Series" s ON s."id" = c."seriesId"
           WHERE f."userId" = $1 AND s."status" <> 'DRAFT' AND s."takenDownAt" IS NULL ORDER BY f."createdAt" DESC, f."caseId" ASC"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(Favourites { count: r.total.cases, cases: r.cases, slugs })
}
