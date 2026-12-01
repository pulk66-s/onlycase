//! # Feature: with `shardsOnDecraftOnly`, a duplicate pays its shards once, when it is decrafted
//!
//! A drawn duplicate used to credit its shards at draw time and also join the inventory, where decrafting it paid the
//! same value again. While the `shardsOnDecraftOnly` flag is on (off by default), the draw credits nothing for a
//! duplicate (no `DUPLICATE` line, `Opening.shardsGained` = 0), the copy still joins the inventory, the answer carries
//! the copy's `decraftValue`, and decrafting pays as before. The flag is read once per purchase, so a ×10 never mixes
//! both rules. While it is off, everything is exactly as before, down to the fields of the answer.
//!
//! ## What is tested
//! `fulfill_in_tx` (src/draw.rs) through `Ctx::buy_and_open`, `Economy::fulfill_purchase` (replay), `Economy::decraft`
//! and `Economy::rotate_seed` (the draw proof), with the flag off and on.
//!
//! ## How
//! The fan first owns one copy of every photo, so every draw is a duplicate. The flag is switched with `Ctx::set_flag`;
//! the shard ledger and the inventory are read in SQL. Same cases as the `shardsOnDecraftOnly` block of
//! `src/server/draw.test.ts`.

mod common;

use common::{setup, Ctx};
use economy::decraft::DecraftItem;

/// Default shards per duplicate, by rarity index.
const PER_DUPLICATE: [i32; 5] = [1, 3, 10, 30, 100];
const FLAG: &str = "shardsOnDecraftOnly";

/// The fan owns one copy of every photo: every draw is a duplicate.
async fn own_everything(ctx: &Ctx) {
    for (id, _) in ctx.photos().await {
        ctx.give(&id, 1, "DRAW").await;
    }
}

/// Copies of drawable photos (the bonus photo, granted once the series is complete, is left out).
async fn copies(ctx: &Ctx) -> i64 {
    sqlx::query_scalar(
        r#"SELECT COALESCE(SUM(i."quantity"), 0)::bigint FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId" WHERE i."userId" = $1 AND p."isBonus" = false"#,
    )
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap()
}

/// (reason, delta) of every shard ledger line of the fan.
async fn ledger(ctx: &Ctx) -> Vec<(String, i32)> {
    sqlx::query_as(r#"SELECT "reason"::text, "delta" FROM "ShardTransaction" WHERE "userId" = $1 ORDER BY "createdAt", "delta""#)
        .bind(&ctx.user)
        .fetch_all(ctx.pool())
        .await
        .unwrap()
}

/// Off (the default): each duplicate of a ×10 credits its value at draw time, with one DUPLICATE line each; the answer
/// keeps exactly its former fields (no `decraftValue`), and a replay returns it unchanged.
#[tokio::test]
async fn off_a_duplicate_credits_its_value_at_draw_time_as_before() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    let owned = copies(&ctx).await;
    let res = ctx.buy_and_open(10).await;
    for o in &res.openings {
        assert!(!o.is_new);
        assert_eq!(o.shards_gained, PER_DUPLICATE[o.tier.index]);
        assert_eq!(o.decraft_value, None);
        let json = serde_json::to_value(o).unwrap();
        let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["foil", "index", "isNew", "nonce", "photo", "rarity", "shardsGained", "tier"]);
    }
    let total: i32 = res.openings.iter().map(|o| o.shards_gained).sum();
    assert_eq!(res.shard_balance, total);
    let lines = ledger(&ctx).await;
    assert_eq!(lines.len(), 10);
    assert!(lines.iter().all(|(reason, _)| reason == "DUPLICATE"));
    assert_eq!(lines.iter().map(|(_, d)| d).sum::<i32>(), total);
    assert_eq!(copies(&ctx).await, owned + 10);
    assert_eq!(ctx.eco.fulfill_purchase(&res.purchase_id).await.unwrap().openings, res.openings);
}

/// On: a ×10 of duplicates credits nothing (shardsGained 0 in the answer and in the draw log, balance 0, no ledger
/// line), every draw carries its decraft value (one rule for the whole ×10), the 10 copies join the inventory, and a
/// replay after the flag is switched off gives back the same answer.
#[tokio::test]
async fn on_a_duplicate_credits_nothing_and_carries_its_decraft_value() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    let owned = copies(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    let res = ctx.buy_and_open(10).await;
    ctx.set_flag(FLAG, false).await;
    for o in &res.openings {
        assert!(!o.is_new);
        assert_eq!(o.shards_gained, 0);
        assert_eq!(o.decraft_value, Some(PER_DUPLICATE[o.tier.index]));
    }
    assert_eq!(res.shard_balance, 0);
    assert_eq!(ledger(&ctx).await, vec![]);
    assert_eq!(ctx.count("Opening", r#""shardsGained" <> 0"#).await, 0);
    assert_eq!(copies(&ctx).await, owned + 10);
    assert_eq!(ctx.eco.fulfill_purchase(&res.purchase_id).await.unwrap().openings, res.openings);
}

/// On: decrafting the regular copies just drawn pays the sum of their decraft values, once (DECRAFT lines only).
#[tokio::test]
async fn on_decrafting_pays_what_the_opening_announced() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    let res = ctx.buy_and_open(10).await;
    let regular: Vec<_> = res.openings.iter().filter(|o| !o.foil).collect();
    let items: Vec<DecraftItem> = regular.iter().map(|o| DecraftItem { photo_id: o.photo.id.clone(), count: 1 }).collect();
    let out = ctx.eco.decraft(&ctx.user, &items).await.unwrap();
    let announced: i32 = regular.iter().map(|o| o.decraft_value.unwrap()).sum();
    assert_eq!(out.gained, i64::from(announced));
    assert_eq!(ctx.balance().await, announced);
    let lines = ledger(&ctx).await;
    assert!(lines.iter().all(|(reason, _)| reason == "DECRAFT"));
    assert_eq!(lines.iter().map(|(_, d)| d).sum::<i32>(), announced);
}

/// Off: decrafting a duplicate just drawn pays its value, as today.
#[tokio::test]
async fn off_decrafting_pays_as_today() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    let o = ctx.buy_and_open(1).await.openings.remove(0);
    let value = PER_DUPLICATE[o.tier.index];
    assert_eq!(o.shards_gained, value);
    let out = ctx.eco.decraft(&ctx.user, &[DecraftItem { photo_id: o.photo.id.clone(), count: 1 }]).await.unwrap();
    assert_eq!(out.gained, i64::from(value));
}

/// On: a new photo has no decraft value (absent from the answer); a ×1 duplicate has one.
#[tokio::test]
async fn on_a_new_photo_has_no_decraft_value() {
    let ctx = setup().await;
    ctx.set_flag(FLAG, true).await;
    let first = ctx.buy_and_open(1).await.openings.remove(0);
    assert!(first.is_new);
    assert_eq!((first.shards_gained, first.decraft_value), (0, None));
    assert!(serde_json::to_value(&first).unwrap().get("decraftValue").is_none());
    own_everything(&ctx).await;
    let dup = ctx.buy_and_open(1).await.openings.remove(0);
    assert!(!dup.is_new);
    assert_eq!((dup.shards_gained, dup.decraft_value), (0, Some(PER_DUPLICATE[dup.tier.index])));
}

/// On: the draws still verify once the seed is revealed: shards are not part of the draw proof.
#[tokio::test]
async fn on_the_draws_still_verify() {
    let ctx = setup().await;
    // Only drawn copies here: the proof replays the "owned" set from the draws themselves.
    ctx.set_flag(FLAG, true).await;
    let on = ctx.buy_and_open(10).await;
    ctx.set_flag(FLAG, false).await;
    let off = ctx.buy_and_open(10).await;
    assert!(on.openings.iter().chain(&off.openings).any(|o| !o.is_new));
    let report = ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    assert_eq!(report.checked, 20);
    assert!(report.mismatches.is_empty() && report.photo_mismatches.is_empty() && report.foil_mismatches.is_empty());
}
