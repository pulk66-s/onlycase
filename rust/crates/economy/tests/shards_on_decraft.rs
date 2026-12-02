//! # Feature: with `shardsOnDecraftOnly`, a duplicate pays its shards once, when it is decrafted
//!
//! A drawn duplicate used to credit its shards at draw time and also join the inventory, where decrafting it paid the
//! same value again. While the `shardsOnDecraftOnly` and `decraft` flags are both on, the draw credits nothing for a
//! duplicate that decraft can take (no `DUPLICATE` line, `Opening.shardsGained` = 0), the copy still joins the
//! inventory, the answer carries the copy's `decraftValue`, and decrafting pays as before. A copy decraft can never take
//! (a foil duplicate when a foil is already held) still credits at once, and so does every duplicate while decrafting is
//! off. The flags are read once per purchase, so a ×10 never mixes both rules. While `shardsOnDecraftOnly` is off,
//! everything is exactly as before, down to the fields of the answer.
//!
//! ## What is tested
//! `fulfill_in_tx` (src/draw.rs) through `Ctx::buy_and_open`, `Economy::fulfill_purchase` (replay), `Economy::decraft`
//! and `Economy::rotate_seed` (the draw proof), with the flag off and on, with decrafting off, with a foil already held, and `adds_spare_copy` (the rule shared with decraft).
//! The foils credited at once are counted in `InventoryItem.creditedCopies` (what happens to them in a trade: trades.rs).
//!
//! ## How
//! The fan first owns one copy of every photo, so every draw is a duplicate. The flag is switched with `Ctx::set_flag`;
//! the shard ledger and the inventory are read in SQL. Same cases as the `shardsOnDecraftOnly` block of
//! `src/server/draw.test.ts`.

mod common;

use common::{setup, Ctx};
use std::collections::{BTreeMap, HashMap};

use economy::decraft::DecraftItem;
use economy::draw::{adds_spare_copy, DrawResult};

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
    // Nothing counted as credited while the flag is off: decraft keeps paying every copy, as today.
    assert_eq!(ctx.count("InventoryItem", r#""creditedCopies" > 0"#).await, 0);
    assert_eq!(ctx.eco.fulfill_purchase(&res.purchase_id).await.unwrap().openings, res.openings);
}

/// Copies credited at draw time although `shardsOnDecraftOnly` is on, by photo.
async fn credited(ctx: &Ctx) -> Vec<(String, i32)> {
    sqlx::query_as(r#"SELECT "photoId", "creditedCopies" FROM "InventoryItem" WHERE "userId" = $1"#)
        .bind(&ctx.user)
        .fetch_all(ctx.pool())
        .await
        .unwrap()
}

/// What the draw should do for each opening, replaying the rule (`adds_spare_copy`) from one copy of every photo held.
async fn expected_paid_on_decraft(ctx: &Ctx, openings: &[DrawResult], foils: i32) -> Vec<bool> {
    let mut held: HashMap<String, (i32, i32)> = ctx.photos().await.into_iter().map(|(id, _)| (id, (1, foils))).collect();
    openings.iter().map(|o| adds_spare_copy(&mut held, &o.photo.id, o.foil)).collect()
}

/// On: a ×10 of duplicates credits nothing (shardsGained 0 in the answer and in the draw log, no ledger line) and
/// carries the decraft values, but a second foil of the same photo in the ×10 (decraft can never take it), which
/// credits at once; the 10 copies join the inventory, and a replay after the flag is switched off gives back the same
/// answer.
#[tokio::test]
async fn on_a_duplicate_credits_nothing_and_carries_its_decraft_value() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    let owned = copies(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    let res = ctx.buy_and_open(10).await;
    ctx.set_flag(FLAG, false).await;
    let paid = expected_paid_on_decraft(&ctx, &res.openings, 0).await;
    for (o, paid) in res.openings.iter().zip(paid) {
        assert!(!o.is_new);
        let value = PER_DUPLICATE[o.tier.index];
        if paid {
            assert_eq!((o.shards_gained, o.decraft_value), (0, Some(value)));
        } else {
            assert!(o.foil);
            assert_eq!((o.shards_gained, o.decraft_value), (value, None));
        }
    }
    let credited: i32 = res.openings.iter().map(|o| o.shards_gained).sum();
    assert_eq!(res.shard_balance, credited);
    assert_eq!(ledger(&ctx).await.iter().map(|(_, d)| d).sum::<i32>(), credited);
    assert_eq!(copies(&ctx).await, owned + 10);
    assert_eq!(ctx.eco.fulfill_purchase(&res.purchase_id).await.unwrap().openings, res.openings);
}

/// On: decrafting the copies paid on decraft (foils included: decraft takes the regular copy they made spare) pays the
/// sum of their decraft values, once, in DECRAFT lines.
#[tokio::test]
async fn on_decrafting_pays_what_the_opening_announced() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    let res = ctx.buy_and_open(10).await;
    let paid: Vec<_> = res.openings.iter().filter(|o| o.decraft_value.is_some()).collect();
    let items: Vec<DecraftItem> = paid.iter().map(|o| DecraftItem { photo_id: o.photo.id.clone(), count: 1 }).collect();
    let out = ctx.eco.decraft(&ctx.user, &items).await.unwrap();
    let announced: i32 = paid.iter().map(|o| o.decraft_value.unwrap()).sum();
    let credited: i32 = res.openings.iter().map(|o| o.shards_gained).sum();
    assert_eq!(out.gained, i64::from(announced));
    assert_eq!(ctx.balance().await, announced + credited);
    let decrafted: i32 = ledger(&ctx).await.iter().filter(|(reason, _)| reason == "DECRAFT").map(|(_, d)| d).sum();
    assert_eq!(decrafted, announced);
}

/// On, but decrafting off: duplicates credit at draw time as before (nothing would ever pay them).
#[tokio::test]
async fn on_with_decrafting_off_credits_at_draw_time() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    ctx.set_flag("decraft", false).await;
    let res = ctx.buy_and_open(10).await;
    for o in &res.openings {
        assert_eq!((o.shards_gained, o.decraft_value), (PER_DUPLICATE[o.tier.index], None));
    }
    let lines = ledger(&ctx).await;
    assert_eq!(lines.len(), 10);
    assert!(lines.iter().all(|(reason, _)| reason == "DUPLICATE"));
}

/// On, a foil already held of every photo: a foil duplicate (decraft never takes it) credits at draw time, a regular one
/// is paid on decraft; decraft then takes exactly the copies paid on decraft, photo by photo, and not one more.
#[tokio::test]
async fn on_a_foil_duplicate_decraft_can_never_take_credits_at_draw_time() {
    let ctx = setup().await;
    own_everything(&ctx).await;
    ctx.exec(&format!(r#"UPDATE "InventoryItem" SET "foils" = 1 WHERE "userId" = '{}'"#, ctx.user)).await;
    ctx.set_flag(FLAG, true).await;
    let mut openings = Vec::new();
    for _ in 0..3 {
        openings.extend(ctx.buy_and_open(10).await.openings);
    }
    for o in &openings {
        let value = PER_DUPLICATE[o.tier.index];
        let expected = if o.foil { (value, None) } else { (0, Some(value)) };
        assert_eq!((o.shards_gained, o.decraft_value), expected);
    }
    let mut per_photo: BTreeMap<String, i64> = BTreeMap::new();
    for o in openings.iter().filter(|o| o.decraft_value.is_some()) {
        *per_photo.entry(o.photo.id.clone()).or_default() += 1;
    }
    // Each foil credited at once is counted on its photo, so that decraft never pays it again (even once traded).
    let foils_of = |photo: &str| openings.iter().filter(|o| o.foil && o.photo.id == photo).count() as i32;
    for (photo, n) in credited(&ctx).await {
        assert_eq!(n, foils_of(&photo));
    }
    let (first, n) = per_photo.iter().next().map(|(id, n)| (id.clone(), *n)).unwrap();
    assert!(ctx.eco.decraft(&ctx.user, &[DecraftItem { photo_id: first, count: n + 1 }]).await.is_err());
    let items: Vec<DecraftItem> = per_photo.iter().map(|(id, n)| DecraftItem { photo_id: id.clone(), count: *n }).collect();
    let out = ctx.eco.decraft(&ctx.user, &items).await.unwrap();
    assert_eq!(out.gained, i64::from(openings.iter().filter_map(|o| o.decraft_value).sum::<i32>()));
    let duplicate_lines = ledger(&ctx).await.iter().filter(|(reason, _)| reason == "DUPLICATE").count();
    assert_eq!(duplicate_lines, openings.iter().filter(|o| o.foil).count());
    // Decrafting the copies paid on decraft leaves the credited ones counted.
    for (photo, n) in credited(&ctx).await {
        assert_eq!(n, foils_of(&photo));
    }
}

/// Which drawn copy decraft can take: a regular duplicate always, a foil only while no foil is held, a new photo never.
#[test]
fn which_drawn_copy_decraft_can_take() {
    let mut held: HashMap<String, (i32, i32)> = HashMap::from([("a".into(), (1, 0)), ("b".into(), (2, 1))]);
    assert!(!adds_spare_copy(&mut held, "new", false));
    assert!(adds_spare_copy(&mut held, "new", false));
    assert!(adds_spare_copy(&mut held, "a", true));
    assert!(!adds_spare_copy(&mut held, "a", true));
    assert!(adds_spare_copy(&mut held, "a", false));
    assert!(!adds_spare_copy(&mut held, "b", true));
    assert!(adds_spare_copy(&mut held, "b", false));
    assert_eq!(held["a"], (4, 2));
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
