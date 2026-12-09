//! The case page (`GET /api/cases/[slug]`, src/app/api/cases/[slug]/route.ts): the drop, its collection, its odds (base
//! and consolidated with pity), the teaser photos, and for a signed-in viewer their pity and spending, a summary of their
//! collection, their subscriptions / streak rewards / referral credits that can open it.

use chrono::NaiveDateTime;
use draw_engine::js::JsNum;
use draw_engine::opening_fx::read_opening_fx;
use draw_engine::rarity::{parse_tiers, Tier};
use draw_engine::DrawConfig;
use economy::draw_pool::{draw_exclusions, empty_rarities};
use economy::stats::{consolidated, get_user_case_state};
use platform::time::iso;
use platform::users::User;
use platform::{Error, ErrorCode, Platform, Result};
use serde_json::{json, Map, Value};

use crate::streaks::streak_credits_for;
use crate::subscriptions::{list_public_plans, subscription_credits_for};
use crate::util::{case_available, cover_url, to_json};

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct CaseRow {
    id: String,
    slug: String,
    name: String,
    price_cents: i32,
    bundle_price_cents: i32,
    draw_config: Value,
    opening_fx: Option<Value>,
    active: bool,
    series_id: String,
    series_slug: String,
    series_title: String,
    series_description: Option<String>,
    series_status: String,
    cover_key: Option<String>,
    rarities: Value,
    creator_active: bool,
    creator_user_id: String,
    handle: String,
    display_name: String,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PhotoRow {
    id: String,
    title: String,
    rarity: String,
    is_bonus: bool,
    is_preview: bool,
    hidden_at: Option<NaiveDateTime>,
}

/// `tierRef`: the rarity of a key (the most common when unknown).
fn tier_ref(tiers: &[Tier], key: &str) -> Value {
    let t = tiers.iter().find(|x| x.key == key).unwrap_or(&tiers[0]);
    json!({ "key": t.key, "label": t.label, "color": t.color })
}

/// The JSON of `GET /api/cases/{slug}` for `viewer` (`getCurrentUser()`, possibly signed out).
pub async fn case_page(p: &Platform, slug: &str, viewer: Option<&User>) -> Result<Value> {
    let kase: Option<CaseRow> = sqlx::query_as(
        r#"SELECT c."id", c."slug", c."name", c."priceCents", c."bundlePriceCents", c."drawConfig", c."openingFx", c."active",
                  s."id" AS "seriesId", s."slug" AS "seriesSlug", s."title" AS "seriesTitle", s."description" AS "seriesDescription",
                  s."status"::text AS "seriesStatus", s."coverKey", s."rarities", cr."active" AS "creatorActive", cr."userId" AS "creatorUserId",
                  cr."handle", cr."displayName"
           FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE c."slug" = $1 AND s."takenDownAt" IS NULL"#,
    )
    .bind(slug)
    .fetch_optional(&p.pool)
    .await?;
    let kase = kase
        .filter(|k| k.series_status != "DRAFT" && !platform::auth::hidden_in_review(p, &k.series_status, &k.creator_user_id, viewer))
        .ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let photos: Vec<PhotoRow> = sqlx::query_as(
        r#"SELECT "id", "title", "rarity", "isBonus", "isPreview", "hiddenAt" FROM "Photo" WHERE "seriesId" = $1 AND "pendingAt" IS NULL ORDER BY "number" ASC"#,
    )
    .bind(&kase.series_id)
    .fetch_all(&p.pool)
    .await?;

    let cfg = DrawConfig::parse(&kase.draw_config)?;
    let tiers = parse_tiers(&kase.rarities)?;
    let sim = consolidated(&cfg);
    // While `excludeHiddenFromDraws` is on, the photos the draws leave out are not counted, and a rarity left without photos
    // closes the drop (economy::draw_pool); while it is off (None), everything is as before.
    let excluded = draw_exclusions(&mut *p.pool.acquire().await?, &p.flags, &kase.series_id).await?;
    let excluded_ids: Vec<String> = excluded.iter().flatten().cloned().collect();
    let drawable: Vec<&PhotoRow> = photos.iter().filter(|p| !p.is_bonus && !excluded_ids.contains(&p.id)).collect();
    let openable = excluded.is_none() || empty_rarities(&cfg, &tiers, drawable.iter().map(|p| (p.id.as_str(), p.rarity.as_str())), excluded.as_ref()).is_empty();

    let plans = list_public_plans(p, None, Some(&kase.id)).await?;
    let (subscriptions, streak_rewards) = match viewer {
        Some(u) => (to_json(&subscription_credits_for(p, &u.id, &kase.id).await?)?, to_json(&streak_credits_for(p, &u.id, &kase.id).await?)?),
        None => (json!([]), json!([])),
    };
    let (me, collection) = match viewer {
        Some(u) => {
            let me = to_json(&get_user_case_state(p, &u.id, &kase.id, &kase.draw_config).await?)?;
            let owned: i64 = sqlx::query_scalar(
                r#"SELECT count(*) FROM "InventoryItem" i JOIN "Photo" ph ON ph."id" = i."photoId"
                   WHERE i."userId" = $1 AND ph."seriesId" = $2 AND ph."isBonus" = false AND NOT (ph."id" = ANY($3))"#,
            )
            .bind(&u.id)
            .bind(&kase.series_id)
            .bind(&excluded_ids)
            .fetch_one(&p.pool)
            .await?;
            let balance: Option<i32> = sqlx::query_scalar(r#"SELECT "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = $2"#)
                .bind(&u.id)
                .bind(&kase.series_id)
                .fetch_optional(&p.pool)
                .await?;
            let completed_at: Option<NaiveDateTime> = sqlx::query_scalar(r#"SELECT "completedAt" FROM "SeriesCompletion" WHERE "userId" = $1 AND "seriesId" = $2"#)
                .bind(&u.id)
                .bind(&kase.series_id)
                .fetch_optional(&p.pool)
                .await?;
            let collection = json!({
                "series": { "id": kase.series_id, "slug": kase.series_slug, "title": kase.series_title },
                "owned": owned,
                "total": drawable.len(),
                "shardBalance": balance.unwrap_or(0),
                "completedAt": completed_at.map(|c| iso::format(&c)),
            });
            (me, collection)
        }
        None => (Value::Null, Value::Null),
    };

    let rare_from = cfg.rare_from();
    let mut pity = Map::new();
    pity.insert("softStart".into(), json!(cfg.pity.soft_start));
    pity.insert("softStep".into(), to_json(&JsNum(cfg.pity.soft_step))?);
    pity.insert("hard".into(), json!(cfg.pity.hard));
    pity.insert("rareEvery".into(), json!(cfg.pity.rare_every));
    pity.insert("rareFrom".into(), json!(rare_from));
    let top = &tiers[tiers.len() - 1];
    let guarantee = &tiers[rare_from.min(tiers.len() - 1)];
    let referral_credits = match viewer {
        Some(u) if kase.creator_user_id != u.id => u.referral_credits,
        _ => 0,
    };

    Ok(json!({
        "case": {
            "slug": kase.slug,
            "name": kase.name,
            "active": case_available(kase.active, &kase.series_status, kase.creator_active) && openable,
            "priceCents": kase.price_cents,
            "bundlePriceCents": kase.bundle_price_cents,
            "currency": "EUR",
            "openingFx": read_opening_fx(kase.opening_fx.as_ref()).map(|fx| fx.to_json()),
        },
        "series": {
            "slug": kase.series_slug, "title": kase.series_title, "description": kase.series_description, "photoCount": drawable.len(),
            "coverUrl": cover_url(&kase.series_slug, kase.cover_key.as_deref()),
            // The viewer may report the collection: on public view and not theirs (see reportSeries).
            "canReport": viewer.is_some_and(|u| kase.creator_user_id != u.id) && (kase.series_status == "LIVE" || kase.series_status == "ARCHIVED"),
        },
        "creator": { "handle": kase.handle, "displayName": kase.display_name },
        "rarities": tiers.iter().enumerate().map(|(i, t)| json!({
            "key": t.key, "label": t.label, "color": t.color,
            "baseRate": JsNum(cfg.rates[i]),
            "consolidatedRate": sim.consolidated_rates.get(i).map(|r| JsNum(*r)),
            "photoCount": drawable.iter().filter(|p| p.rarity == t.key).count(),
        })).collect::<Vec<_>>(),
        "previews": photos.iter().filter(|p| p.is_preview && p.hidden_at.is_none()).map(|p| json!({
            "id": p.id, "title": p.title, "rarity": tier_ref(&tiers, &p.rarity), "previewUrl": platform::media_url::photo_preview_url(&p.id),
        })).collect::<Vec<_>>(),
        "pity": pity,
        "topTier": { "label": top.label, "color": top.color },
        "guaranteeTier": { "label": guarantee.label, "color": guarantee.color },
        "me": me,
        "collection": collection,
        "plans": plans,
        "subscriptions": subscriptions,
        "streakRewards": streak_rewards,
        "referralCredits": referral_credits,
    }))
}
