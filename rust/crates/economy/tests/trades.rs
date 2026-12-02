//! # Feature: trading spare copies between members
//!
//! Members swap duplicates, photos for photos, never money or shards. Only spare copies move (everyone keeps at least
//! one copy of each photo), both sides give something (at most 5 photos each), bonus photos, photos taken down and
//! collections that are not public can't be traded. Both members must have turned trading on, be verified adults
//! (while the `ageVerification` flag is on), not be banned or deleted, and not have blocked each other. An offer
//! expires after 7 days, a member can't have more than 10 offers waiting, and everything is checked again atomically
//! when the offer is accepted: either every copy changes hands or none does (the offer is then closed as
//! UNAVAILABLE). A received photo can complete a collection. With `shardsOnDecraftOnly` on, a foil whose shards were
//! credited at draw time carries that credit (`InventoryItem.creditedCopies`) to its new owner, so decrafting never
//! pays it a second time, however often it changes hands.
//!
//! ## What is tested
//! `set_trading_opt_in`, `close_open_trades`, `find_partners`, `create_offer`, `accept_offer`, `close_offer`,
//! `list_trades`, `pending_trade_count` and `locale_compare` (src/trades.rs): the 11 tests of
//! `src/server/trades.test.ts` that belong to trading (the data export one is identity's), then every refusal and
//! every field of the listings.
//!
//! ## How
//! The demo collection, members created in SQL with a verified age, copies given in SQL (`give`). A ban and an account
//! deletion are reproduced the way the moderation and identity services do them for trades (set `bannedAt` /
//! `deletedAt` and call `close_open_trades` in the same transaction). Races use real concurrent tasks.

mod common;

use common::{code, setup, Ctx};
use economy::decraft::DecraftItem;
use economy::trades::*;
use economy::ErrorCode;
use platform::Platform;
use serde_json::json;
use test_support::{create_user, NewUser};

struct T {
    ctx: Ctx,
    p: Vec<String>,
    alice: String,
    bob: String,
}

impl T {
    fn pf(&self) -> &Platform {
        self.ctx.eco.platform()
    }
    async fn user(&self, name: &str) -> String {
        new_user(&self.ctx, name).await
    }
    async fn give(&self, user: &str, photo: &str, quantity: i32) {
        give(&self.ctx, user, photo, quantity).await
    }
    async fn qty(&self, user: &str, photo: &str) -> i32 {
        sqlx::query_scalar::<_, i32>(r#"SELECT "quantity" FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = $2"#)
            .bind(user)
            .bind(photo)
            .fetch_optional(self.ctx.pool())
            .await
            .unwrap()
            .unwrap_or(0)
    }
    fn offer(&self, to: &str, give: &[&String], take: &[&String]) -> OfferInput {
        OfferInput { to: to.into(), give: give.iter().map(|s| s.to_string()).collect(), take: take.iter().map(|s| s.to_string()).collect() }
    }
    async fn status(&self, id: &str) -> String {
        sqlx::query_scalar(r#"SELECT "status"::text FROM "TradeOffer" WHERE "id" = $1"#).bind(id).fetch_one(self.ctx.pool()).await.unwrap()
    }
    /// What `banUser` / `deleteAccount` do for trading: the account is closed and its open offers withdrawn.
    async fn close_account(&self, user: &str, column: &str) {
        let mut tx = self.ctx.pool().begin().await.unwrap();
        sqlx::query(&format!(r#"UPDATE "User" SET "{column}" = now() WHERE "id" = $1"#)).bind(user).execute(&mut *tx).await.unwrap();
        close_open_trades(&mut tx, user, self.pf().now()).await.unwrap();
        tx.commit().await.unwrap();
    }
}

async fn new_user(ctx: &Ctx, name: &str) -> String {
    let email = format!("{name}@test.local");
    create_user(ctx.pool(), NewUser { email: &email, username: name, age_verified: true, email_verified: true, ..Default::default() }).await
}

async fn give(ctx: &Ctx, user: &str, photo: &str, quantity: i32) {
    sqlx::query(
        r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ($1, $2, $3, 'DRAW')
           ON CONFLICT ("userId", "photoId") DO UPDATE SET "quantity" = $3"#,
    )
    .bind(user)
    .bind(photo)
    .bind(quantity)
    .execute(ctx.pool())
    .await
    .unwrap();
}

/// The `beforeEach` of trades.test.ts: Alice has 3 copies of photo 0, Bob 2 copies of photo 1, each owns one copy of
/// photo 2, both trade.
async fn t() -> T {
    let ctx = setup().await;
    let p: Vec<String> = ctx.photos().await.into_iter().map(|(id, _)| id).collect();
    let alice = new_user(&ctx, "alice").await;
    let bob = new_user(&ctx, "bob").await;
    let t = T { ctx, p, alice, bob };
    set_trading_opt_in(t.pf(), &t.alice, true).await.unwrap();
    set_trading_opt_in(t.pf(), &t.bob, true).await.unwrap();
    t.give(&t.alice, &t.p[0], 3).await;
    t.give(&t.bob, &t.p[1], 2).await;
    t.give(&t.alice, &t.p[2], 1).await;
    t.give(&t.bob, &t.p[2], 1).await;
    t
}

/* ---------- Ported from trades.test.ts ---------- */

/// Alice offers her spare photo 0 for Bob's spare photo 1 (recipient typed "BOB"): Bob sees it waiting, available,
/// from his point of view (he gives photo 1, gets photo 0 which is new to him, without its image since he doesn't own
/// it). Accepting moves both copies (2, 1, 1, 1), Bob's new copy comes from TRADE, Alice's history shows it ACCEPTED,
/// and it can't be accepted twice.
#[tokio::test]
async fn swaps_spare_copies_both_ways_in_one_go() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let created = create_offer(pf, &t.alice, &t.offer("BOB", &[&p[0]], &[&p[1]])).await.unwrap();
    assert_eq!(pending_trade_count(pf, &t.bob).await.unwrap(), 1);
    let as_bob = serde_json::to_value(list_trades(pf, &t.bob).await.unwrap()).unwrap();
    let r = &as_bob["received"][0];
    assert_eq!((r["with"].clone(), r["available"].clone()), (json!("alice"), json!(true)));
    assert_eq!(r["give"][0]["id"], json!(p[1]));
    assert_eq!((r["get"][0]["id"].clone(), r["get"][0]["isNew"].clone()), (json!(p[0]), json!(true)));
    assert_eq!((r["get"][0]["thumbUrl"].clone(), r["get"][0]["imageUrl"].clone()), (json!(null), json!(null)));

    accept_offer(pf, &t.bob, &created.id).await.unwrap();
    assert_eq!([t.qty(&t.alice, &p[0]).await, t.qty(&t.alice, &p[1]).await, t.qty(&t.bob, &p[0]).await, t.qty(&t.bob, &p[1]).await], [2, 1, 1, 1]);
    let source: String = sqlx::query_scalar(r#"SELECT "source"::text FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = $2"#)
        .bind(&t.bob)
        .bind(&p[0])
        .fetch_one(t.ctx.pool())
        .await
        .unwrap();
    assert_eq!(source, "TRADE");
    let history = &list_trades(pf, &t.alice).await.unwrap().history[0];
    assert_eq!((history.status.as_str(), history.sent), ("ACCEPTED", true));
    assert_eq!(code(accept_offer(pf, &t.bob, &created.id).await), ErrorCode::NOT_FOUND);
}

/// Her only copy, his only copy: TRADE_UNAVAILABLE. Nothing taken, the same photo on both sides, 6 photos on a side:
/// INVALID_INPUT. An offer to oneself: NOT_FOUND.
#[tokio::test]
async fn only_moves_spare_copies_needs_something_on_both_sides_and_caps_each_side() {
    let t = t().await;
    let (p, pf, a) = (&t.p, t.pf(), &t.alice);
    assert_eq!(code(create_offer(pf, a, &t.offer("bob", &[&p[2]], &[&p[1]])).await), ErrorCode::TRADE_UNAVAILABLE);
    assert_eq!(code(create_offer(pf, a, &t.offer("bob", &[&p[0]], &[&p[2]])).await), ErrorCode::TRADE_UNAVAILABLE);
    assert_eq!(code(create_offer(pf, a, &t.offer("bob", &[&p[0]], &[])).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(create_offer(pf, a, &t.offer("bob", &[&p[0]], &[&p[0]])).await), ErrorCode::INVALID_INPUT);
    let six: Vec<&String> = p[..6].iter().collect();
    let err = create_offer(pf, a, &t.offer("bob", &six, &[&p[1]])).await.unwrap_err();
    assert_eq!(err.message(), "At most 5 photos on each side.");
    assert_eq!(code(create_offer(pf, a, &t.offer("alice", &[&p[0]], &[&p[1]])).await), ErrorCode::NOT_FOUND);
}

/// Bob's single spare of photo 1 is asked for by Alice and Carol, accepted twice at the same time: exactly one trade
/// goes through, Bob keeps his last copy, the other offer is UNAVAILABLE and moved nothing.
#[tokio::test]
async fn never_takes_a_members_last_copy_even_when_two_offers_race_for_the_same_spare() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let carol = t.user("carol").await;
    set_trading_opt_in(pf, &carol, true).await.unwrap();
    t.give(&carol, &p[3], 2).await;
    let a = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    let c = create_offer(pf, &carol, &t.offer("bob", &[&p[3]], &[&p[1]])).await.unwrap();
    let (ra, rc) = tokio::join!(accept_offer(pf, &t.bob, &a.id), accept_offer(pf, &t.bob, &c.id));
    assert_eq!([ra.is_ok(), rc.is_ok()].iter().filter(|ok| **ok).count(), 1);
    assert_eq!(t.qty(&t.bob, &p[1]).await, 1);
    let mut statuses = vec![t.status(&a.id).await, t.status(&c.id).await];
    statuses.sort();
    assert_eq!(statuses, vec!["ACCEPTED", "UNAVAILABLE"]);
    assert_eq!(t.qty(&carol, &p[3]).await + t.qty(&t.bob, &p[3]).await, 2);
}

/// Dave hasn't turned trading on: he can't send (TRADING_OPT_IN_REQUIRED) nor receive (NOT_FOUND). Alice turning
/// trading off withdraws her open offer: Bob no longer has it waiting and sees it CANCELLED.
#[tokio::test]
async fn requires_both_members_to_opt_in_and_opting_out_withdraws_open_offers() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let dave = t.user("dave").await;
    t.give(&dave, &p[4], 2).await;
    assert_eq!(code(create_offer(pf, &dave, &t.offer("bob", &[&p[4]], &[&p[1]])).await), ErrorCode::TRADING_OPT_IN_REQUIRED);
    assert_eq!(code(create_offer(pf, &t.alice, &t.offer("dave", &[&p[0]], &[&p[4]])).await), ErrorCode::NOT_FOUND);
    create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    set_trading_opt_in(pf, &t.alice, false).await.unwrap();
    assert_eq!(pending_trade_count(pf, &t.bob).await.unwrap(), 0);
    assert_eq!(list_trades(pf, &t.bob).await.unwrap().history[0].status, "CANCELLED");
}

/// A block (either way) hides the member (NOT_FOUND); a ban withdraws the banned member's offers (accepting is then
/// NOT_FOUND); an account deletion withdraws them too.
#[tokio::test]
async fn refuses_members_who_blocked_each_other_and_closes_offers_on_a_ban_or_an_account_deletion() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.ctx.exec(&format!(r#"INSERT INTO "UserBlock" ("blockerId", "blockedId") VALUES ('{}', '{}')"#, t.bob, t.alice)).await;
    assert_eq!(code(create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await), ErrorCode::NOT_FOUND);
    t.ctx.exec(r#"DELETE FROM "UserBlock""#).await;

    let first = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.close_account(&t.alice, "bannedAt").await;
    assert_eq!(code(accept_offer(pf, &t.bob, &first.id).await), ErrorCode::NOT_FOUND);

    let erin = t.user("erin").await;
    set_trading_opt_in(pf, &erin, true).await.unwrap();
    t.give(&erin, &p[5], 2).await;
    create_offer(pf, &erin, &t.offer("bob", &[&p[5]], &[&p[1]])).await.unwrap();
    t.close_account(&erin, "deletedAt").await;
    assert_eq!(pending_trade_count(pf, &t.bob).await.unwrap(), 0);
}

/// Bob can't cancel Alice's offer, Alice can't decline nor accept her own; Bob declines it and Alice sees DECLINED.
#[tokio::test]
async fn lets_the_sender_cancel_and_the_recipient_decline_nobody_else() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    assert_eq!(code(close_offer(pf, &t.bob, &o.id, "cancel").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(close_offer(pf, &t.alice, &o.id, "decline").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(accept_offer(pf, &t.alice, &o.id).await), ErrorCode::NOT_FOUND);
    close_offer(pf, &t.bob, &o.id, "decline").await.unwrap();
    assert_eq!(list_trades(pf, &t.alice).await.unwrap().history[0].status, "DECLINED");
}

/// Past its date, an offer can't be accepted, shows as EXPIRED in the history and no longer counts as waiting.
#[tokio::test]
async fn treats_an_offer_past_its_date_as_expired() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(&format!(r#"UPDATE "TradeOffer" SET "expiresAt" = now() - interval '1 second' WHERE "id" = '{}'"#, o.id)).await;
    assert_eq!(code(accept_offer(pf, &t.bob, &o.id).await), ErrorCode::NOT_FOUND);
    assert_eq!(list_trades(pf, &t.bob).await.unwrap().history[0].status, "EXPIRED");
    assert_eq!(pending_trade_count(pf, &t.bob).await.unwrap(), 0);
}

/// A photo of the offer taken down meanwhile: the offer shows as not available, accepting fails with TRADE_UNAVAILABLE,
/// nothing moved, and the offer is closed as UNAVAILABLE.
#[tokio::test]
async fn closes_the_offer_as_unavailable_when_a_photo_was_taken_down_meanwhile() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, p[0])).await;
    assert!(!list_trades(pf, &t.bob).await.unwrap().received[0].available);
    assert_eq!(code(accept_offer(pf, &t.bob, &o.id).await), ErrorCode::TRADE_UNAVAILABLE);
    assert_eq!(t.qty(&t.alice, &p[0]).await, 3);
    assert_eq!(t.status(&o.id).await, "UNAVAILABLE");
}

/// A photo waiting for a moderator (added after publication) can't change hands: an offer with it is refused ("One of
/// these photos can't be traded."), and it is not among the spares the partners search shows.
#[tokio::test]
async fn a_photo_waiting_for_review_is_not_tradable() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.ctx.exec(&format!(r#"UPDATE "Photo" SET "pendingAt" = now() WHERE "id" = '{}'"#, p[0])).await;
    let err = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::TRADE_UNAVAILABLE), "One of these photos can't be traded.".to_string()));
    let partners = serde_json::to_string(&find_partners(pf, &t.bob, &t.ctx.demo.series_slug).await.unwrap()).unwrap();
    assert!(!partners.contains(&p[0]), "{partners}");
}

/// 10 offers waiting is the maximum: the 11th is INVALID_INPUT.
#[tokio::test]
async fn limits_how_many_offers_can_wait_for_an_answer() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.give(&t.alice, &p[0], 2 + MAX_PENDING_SENT as i32).await;
    t.give(&t.bob, &p[1], 2 + MAX_PENDING_SENT as i32).await;
    for _ in 0..MAX_PENDING_SENT {
        create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    }
    let err = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "You already have 10 offers waiting for an answer.".to_string()));
}

/// Bob only misses photo 0, Alice has spares of it: accepting completes Bob's collection (completedSeries 1) and records
/// the completion.
#[tokio::test]
async fn completes_a_collection_when_the_last_missing_photo_arrives_by_trade() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    for id in &p[2..] {
        t.give(&t.bob, id, 1).await;
    }
    t.give(&t.bob, &p[1], 2).await;
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    assert_eq!(accept_offer(pf, &t.bob, &o.id).await.unwrap(), Accepted { ok: true, completed_series: 1 });
    assert_eq!(t.ctx.count("SeriesCompletion", &format!(r#""userId" = '{}'"#, t.bob)).await, 1);
    let bonus = t.ctx.bonus_photo().await;
    assert_eq!(t.qty(&t.bob, &bonus).await, 1, "the bonus photo is granted");
}

/// Carol has spares but doesn't trade: only Bob is listed, with his spare photo 1 (missing for Alice) and Alice's spare
/// photo 0 (missing for him). Once Alice blocks Bob, nobody is listed; Carol can't search before opting in.
#[tokio::test]
async fn finds_partners_with_spares_of_what_i_miss_and_never_shows_blocked_or_non_trading_members() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let carol = t.user("carol").await;
    t.give(&carol, &p[1], 5).await;
    let res = find_partners(pf, &t.alice, &t.ctx.demo.series_slug).await.unwrap();
    assert_eq!(res.partners.iter().map(|x| x.username.as_str()).collect::<Vec<_>>(), vec!["bob"]);
    assert_eq!((res.partners[0].their_spares[0].photo.id.clone(), res.partners[0].their_spares[0].missing_for_me), (p[1].clone(), true));
    assert_eq!((res.partners[0].my_spares[0].photo.id.clone(), res.partners[0].my_spares[0].missing_for_them), (p[0].clone(), true));
    t.ctx.exec(&format!(r#"INSERT INTO "UserBlock" ("blockerId", "blockedId") VALUES ('{}', '{}')"#, t.alice, t.bob)).await;
    assert!(find_partners(pf, &t.alice, &t.ctx.demo.series_slug).await.unwrap().partners.is_empty());
    assert_eq!(code(find_partners(pf, &carol, &t.ctx.demo.series_slug).await), ErrorCode::TRADING_OPT_IN_REQUIRED);
}

/* ---------- Opt-in ---------- */

/// Turning trading on needs a verified age while the flag is on (not when it's off); turning it on twice keeps the
/// first date; turning it off when it's already off does nothing; an unknown member is an internal error.
#[tokio::test]
async fn opting_in_needs_a_verified_age_and_is_idempotent() {
    let t = t().await;
    let pf = t.pf();
    let minor = create_user(t.ctx.pool(), NewUser { email: "m@test.local", username: "m", ..Default::default() }).await;
    assert_eq!(code(set_trading_opt_in(pf, &minor, true).await), ErrorCode::AGE_NOT_VERIFIED);
    set_trading_opt_in(pf, &minor, false).await.unwrap();
    t.ctx.set_flag("ageVerification", false).await;
    set_trading_opt_in(pf, &minor, true).await.unwrap();

    let pool = t.ctx.pool().clone();
    let at = |u: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<chrono::NaiveDateTime>>(r#"SELECT "tradingOptInAt" FROM "User" WHERE "id" = $1"#).bind(u).fetch_one(&pool).await.unwrap()
        }
    };
    let first = at(t.alice.clone()).await;
    set_trading_opt_in(pf, &t.alice, true).await.unwrap();
    assert_eq!(at(t.alice.clone()).await, first);
    assert!(set_trading_opt_in(pf, "nobody", true).await.unwrap_err().code().is_none());
}

/// `close_open_trades` cancels every pending offer sent or received by the member, and leaves closed ones alone.
#[tokio::test]
async fn closing_open_trades_cancels_only_pending_offers_of_the_member() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.give(&t.alice, &p[0], 5).await;
    t.give(&t.bob, &p[1], 5).await;
    let declined = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    close_offer(pf, &t.bob, &declined.id, "decline").await.unwrap();
    let sent = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    let received = create_offer(pf, &t.bob, &t.offer("alice", &[&p[1]], &[&p[0]])).await.unwrap();
    let mut conn = t.ctx.pool().acquire().await.unwrap();
    close_open_trades(&mut conn, &t.alice, pf.now()).await.unwrap();
    assert_eq!((t.status(&sent.id).await, t.status(&received.id).await, t.status(&declined.id).await), ("CANCELLED".into(), "CANCELLED".into(), "DECLINED".into()));
    let closed: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "TradeOffer" WHERE "closedAt" IS NOT NULL"#).fetch_one(t.ctx.pool()).await.unwrap();
    assert_eq!(closed, 3);
}

/* ---------- Creating an offer ---------- */

/// The recipient is found case-insensitively and with spaces trimmed; unknown, banned, deleted, not opted-in or (flag
/// on) unverified members all answer the same NOT_FOUND "This member isn't trading."
#[tokio::test]
async fn the_recipient_must_be_an_active_trader() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.give(&t.alice, &p[0], 10).await;
    assert!(create_offer(pf, &t.alice, &t.offer("  Bob ", &[&p[0]], &[&p[1]])).await.is_ok());
    let err = create_offer(pf, &t.alice, &t.offer("nobody", &[&p[0]], &[&p[1]])).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::NOT_FOUND), "This member isn't trading.".to_string()));
    for (column, value) in [("bannedAt", "now()"), ("deletedAt", "now()"), ("tradingOptInAt", "NULL"), ("ageVerifiedAt", "NULL")] {
        t.ctx.exec(&format!(r#"UPDATE "User" SET "{column}" = {value} WHERE "id" = '{}'"#, t.bob)).await;
        assert_eq!(code(create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await), ErrorCode::NOT_FOUND, "{column}");
        let restore = if value == "NULL" { "now()" } else { "NULL" };
        t.ctx.exec(&format!(r#"UPDATE "User" SET "{column}" = {restore} WHERE "id" = '{}'"#, t.bob)).await;
    }
    // Without age verification, an unverified recipient can trade.
    t.ctx.exec(&format!(r#"UPDATE "User" SET "ageVerifiedAt" = NULL WHERE "id" = '{}'"#, t.bob)).await;
    t.ctx.set_flag("ageVerification", false).await;
    assert!(create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.is_ok());
}

/// Bonus photos, photos taken down and photos of a suspended collection can't be offered ("One of these photos can't
/// be traded."); an archived collection can.
#[tokio::test]
async fn only_tradable_photos_can_be_offered() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let bonus = t.ctx.bonus_photo().await;
    t.give(&t.alice, &bonus, 3).await;
    let err = create_offer(pf, &t.alice, &t.offer("bob", &[&bonus], &[&p[1]])).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::TRADE_UNAVAILABLE), "One of these photos can't be traded.".to_string()));
    t.ctx.exec(r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    assert_eq!(code(create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await), ErrorCode::TRADE_UNAVAILABLE);
    t.ctx.exec(r#"UPDATE "Series" SET "status" = 'ARCHIVED'"#).await;
    assert!(create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.is_ok());
}

/// The same photo listed twice on a side counts once: the offer holds two items, not three.
#[tokio::test]
async fn repeated_photos_count_once() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0], &p[0]], &[&p[1]])).await.unwrap();
    assert_eq!(t.ctx.count("TradeItem", &format!(r#""tradeId" = '{}'"#, o.id)).await, 2);
}

/// The messages of the spare checks: "You can only trade your spare copies." / "This member no longer has a spare copy
/// of one of these photos."
#[tokio::test]
async fn spare_checks_say_which_side_is_missing() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    assert_eq!(create_offer(pf, &t.alice, &t.offer("bob", &[&p[2]], &[&p[1]])).await.unwrap_err().message(), "You can only trade your spare copies.");
    assert_eq!(
        create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[2]])).await.unwrap_err().message(),
        "This member no longer has a spare copy of one of these photos."
    );
}

/// 30 offers an hour at most per sender (RATE_LIMITED), counted after the other checks; 50 accepts a day per member.
#[tokio::test]
async fn offers_and_accepts_are_rate_limited() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let hits = |key: String, n: i32| format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT '{key}', now() FROM generate_series(1, {n})"#);
    t.ctx.exec(&hits(format!("trade-offer:{}", t.alice), 30)).await;
    assert_eq!(code(create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await), ErrorCode::RATE_LIMITED);
    assert_eq!(code(create_offer(pf, &t.alice, &t.offer("bob", &[&p[2]], &[&p[1]])).await), ErrorCode::TRADE_UNAVAILABLE, "checked before the limit");
    let o = create_offer(pf, &t.bob, &t.offer("alice", &[&p[1]], &[&p[0]])).await.unwrap();
    t.ctx.exec(&hits(format!("trade-accept:{}", t.alice), 50)).await;
    assert_eq!(code(accept_offer(pf, &t.alice, &o.id).await), ErrorCode::RATE_LIMITED);
}

/* ---------- Accepting ---------- */

/// When the sender stopped being able to trade (age no longer verified) or the two blocked each other after the offer,
/// accepting fails with "This member isn't trading anymore." and closes the offer as UNAVAILABLE.
#[tokio::test]
async fn accepting_checks_the_sender_again() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.give(&t.alice, &p[0], 5).await;
    t.give(&t.bob, &p[1], 5).await;
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(&format!(r#"UPDATE "User" SET "ageVerifiedAt" = NULL WHERE "id" = '{}'"#, t.alice)).await;
    let err = accept_offer(pf, &t.bob, &o.id).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::TRADE_UNAVAILABLE), "This member isn't trading anymore.".to_string()));
    assert_eq!(t.status(&o.id).await, "UNAVAILABLE");

    t.ctx.exec(&format!(r#"UPDATE "User" SET "ageVerifiedAt" = now() WHERE "id" = '{}'"#, t.alice)).await;
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(&format!(r#"INSERT INTO "UserBlock" ("blockerId", "blockedId") VALUES ('{}', '{}')"#, t.alice, t.bob)).await;
    assert_eq!(code(accept_offer(pf, &t.bob, &o.id).await), ErrorCode::TRADE_UNAVAILABLE);
    assert_eq!(t.status(&o.id).await, "UNAVAILABLE");
}

/// A collection suspended after the offer: "One of these photos can't be traded anymore."; a spare that is gone (the
/// sender is down to one copy): "A spare copy in this offer is no longer available." Both close the offer, move nothing.
#[tokio::test]
async fn accepting_checks_the_photos_and_the_spares_again() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    assert_eq!(accept_offer(pf, &t.bob, &o.id).await.unwrap_err().message(), "One of these photos can't be traded anymore.");
    t.ctx.exec(r#"UPDATE "Series" SET "status" = 'LIVE'"#).await;

    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.give(&t.alice, &p[0], 1).await;
    assert!(!list_trades(pf, &t.bob).await.unwrap().received[0].available);
    assert_eq!(accept_offer(pf, &t.bob, &o.id).await.unwrap_err().message(), "A spare copy in this offer is no longer available.");
    assert_eq!(t.status(&o.id).await, "UNAVAILABLE");
    assert_eq!((t.qty(&t.alice, &p[0]).await, t.qty(&t.bob, &p[1]).await), (1, 2));
}

/// A recipient who is not a trader (opted out meanwhile) gets TRADING_OPT_IN_REQUIRED; an unknown member UNAUTHENTICATED.
#[tokio::test]
async fn only_a_trader_can_accept() {
    let t = t().await;
    let pf = t.pf();
    t.ctx.exec(&format!(r#"UPDATE "User" SET "tradingOptInAt" = NULL WHERE "id" = '{}'"#, t.bob)).await;
    assert_eq!(code(accept_offer(pf, &t.bob, "x").await), ErrorCode::TRADING_OPT_IN_REQUIRED);
    assert_eq!(code(accept_offer(pf, "nobody", "x").await), ErrorCode::UNAUTHENTICATED);
}

/// The completion counted is the recipient's: Alice completing her collection with Bob's photo doesn't count for Bob.
#[tokio::test]
async fn completion_is_counted_for_the_recipient_only() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    for id in &p[2..] {
        t.give(&t.alice, id, 1).await;
    }
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    assert_eq!(accept_offer(pf, &t.bob, &o.id).await.unwrap().completed_series, 0);
    assert_eq!(t.ctx.count("SeriesCompletion", &format!(r#""userId" = '{}'"#, t.alice)).await, 1);
}

/* ---------- Closing ---------- */

/// A pending offer past its date can still be declined (only acceptance checks the date); a closed one can't.
#[tokio::test]
async fn an_expired_offer_can_still_be_declined_but_not_twice() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(&format!(r#"UPDATE "TradeOffer" SET "expiresAt" = now() - interval '1 day' WHERE "id" = '{}'"#, o.id)).await;
    close_offer(pf, &t.bob, &o.id, "decline").await.unwrap();
    let err = close_offer(pf, &t.bob, &o.id, "decline").await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::NOT_FOUND), "This offer is no longer open.".to_string()));
    close_offer(pf, &t.alice, "unknown", "cancel").await.unwrap_err();
}

/* ---------- Listing ---------- */

/// The sender's view: the offer is in `sent` (not `received`), dates are ISO with a 7-day expiry, give = what she
/// gives (with her images since she owns it), get = what she gets; `optedIn` and `canTrade` are true.
#[tokio::test]
async fn the_trading_page_shows_offers_from_my_point_of_view() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    let page = serde_json::to_value(list_trades(pf, &t.alice).await.unwrap()).unwrap();
    assert_eq!((page["optedIn"].clone(), page["canTrade"].clone(), page["received"].clone()), (json!(true), json!(true), json!([])));
    let s = &page["sent"][0];
    assert_eq!((s["sent"].clone(), s["with"].clone(), s["status"].clone()), (json!(true), json!("bob"), json!("PENDING")));
    let created = platform::time::iso::parse(s["createdAt"].as_str().unwrap()).unwrap();
    let expires = platform::time::iso::parse(s["expiresAt"].as_str().unwrap()).unwrap();
    assert_eq!(expires - created, chrono::Duration::days(7));
    let g = &s["give"][0];
    assert_eq!(g["id"], json!(p[0]));
    assert_eq!(g["imageUrl"], json!(format!("/api/photos/{}/image", p[0])));
    assert_eq!(g["thumbUrl"], json!(format!("/api/photos/{}/image?size=thumb", p[0])));
    assert_eq!(g["rarity"], json!({ "label": "Common", "color": "#9aa5b1" }));
    assert_eq!(g["series"], json!({ "slug": t.ctx.demo.series_slug, "title": "Golden Hour" }));
    assert_eq!((g["number"].clone(), g["kind"].clone()), (json!(1), json!("image")));
    assert_eq!((s["get"][0]["id"].clone(), s["get"][0]["isNew"].clone()), (json!(p[1]), json!(true)));
}

/// `canTrade` is false for an unverified member while the flag is on, true once it's off; `optedIn` follows the opt-in.
#[tokio::test]
async fn the_trading_page_says_whether_i_can_trade() {
    let t = t().await;
    let pf = t.pf();
    let minor = create_user(t.ctx.pool(), NewUser { email: "m@test.local", username: "m", ..Default::default() }).await;
    let page = list_trades(pf, &minor).await.unwrap();
    assert_eq!((page.opted_in, page.can_trade), (false, false));
    t.ctx.set_flag("ageVerification", false).await;
    assert!(list_trades(pf, &minor).await.unwrap().can_trade);
}

/// The history keeps the 30 most recent closed offers.
#[tokio::test]
async fn the_history_keeps_thirty_offers() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    t.give(&t.alice, &p[0], 50).await;
    t.give(&t.bob, &p[1], 50).await;
    for _ in 0..32 {
        let o = create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
        close_offer(pf, &t.alice, &o.id, "cancel").await.unwrap();
        t.ctx.exec(r#"DELETE FROM "RateLimitHit""#).await;
    }
    assert_eq!(list_trades(pf, &t.alice).await.unwrap().history.len(), 30);
}

/// Waiting offers from a banned or deleted sender don't count in the badge, even before being closed.
#[tokio::test]
async fn the_badge_ignores_offers_from_banned_or_deleted_senders() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    create_offer(pf, &t.alice, &t.offer("bob", &[&p[0]], &[&p[1]])).await.unwrap();
    t.ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, t.alice)).await;
    assert_eq!(pending_trade_count(pf, &t.bob).await.unwrap(), 0);
    t.ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = NULL, "deletedAt" = now() WHERE "id" = '{}'"#, t.alice)).await;
    assert_eq!(pending_trade_count(pf, &t.bob).await.unwrap(), 0);
}

/* ---------- Partners ---------- */

/// Partners come best match first (most spares of what I miss, then most of mine they miss, then by username), the
/// ones without any spare are left out, and the count of my spares is given.
#[tokio::test]
async fn partners_are_ranked_by_how_well_they_match() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let mut names = Vec::new();
    for (name, spares) in [("zoe", vec![3, 4]), ("carl", vec![3]), ("anna", vec![3]), ("nina", vec![])] {
        let u = t.user(name).await;
        set_trading_opt_in(pf, &u, true).await.unwrap();
        for i in &spares {
            t.give(&u, &p[*i], 2).await;
        }
        names.push((u, name));
    }
    // carl already has Alice's spare (photo 0): anna is a better match for her spares.
    t.give(&names[1].0, &p[0], 1).await;
    // nina has no spare at all: never listed.
    t.give(&names[3].0, &p[5], 1).await;
    let res = find_partners(pf, &t.alice, &t.ctx.demo.series_slug).await.unwrap();
    assert_eq!(res.my_spare_count, 1);
    assert_eq!(res.partners.iter().map(|x| x.username.as_str()).collect::<Vec<_>>(), vec!["zoe", "anna", "bob", "carl"]);
}

/// Only collections that are LIVE or ARCHIVED can be searched (unknown, draft or suspended: NOT_FOUND); bonus photos
/// and hidden photos are never offered as spares.
#[tokio::test]
async fn partners_only_cover_tradable_collections_and_photos() {
    let t = t().await;
    let (p, pf) = (&t.p, t.pf());
    let slug = t.ctx.demo.series_slug.clone();
    assert_eq!(code(find_partners(pf, &t.alice, "nope").await), ErrorCode::NOT_FOUND);
    for status in ["DRAFT", "SUSPENDED", "IN_REVIEW"] {
        t.ctx.exec(&format!(r#"UPDATE "Series" SET "status" = '{status}'"#)).await;
        assert_eq!(code(find_partners(pf, &t.alice, &slug).await), ErrorCode::NOT_FOUND, "{status}");
    }
    t.ctx.exec(r#"UPDATE "Series" SET "status" = 'ARCHIVED'"#).await;
    assert_eq!(find_partners(pf, &t.alice, &slug).await.unwrap().partners.len(), 1);

    let bonus = t.ctx.bonus_photo().await;
    t.give(&t.bob, &bonus, 4).await;
    t.ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, p[1])).await;
    assert!(find_partners(pf, &t.alice, &slug).await.unwrap().partners.is_empty(), "Bob's only spares are a bonus and a hidden photo");
}

/// Banned, deleted or (flag on) unverified members are not partners; with the flag off, unverified ones are.
#[tokio::test]
async fn partners_are_active_traders_only() {
    let t = t().await;
    let pf = t.pf();
    let slug = t.ctx.demo.series_slug.clone();
    for (column, value) in [("bannedAt", "now()"), ("deletedAt", "now()"), ("ageVerifiedAt", "NULL")] {
        t.ctx.exec(&format!(r#"UPDATE "User" SET "{column}" = {value} WHERE "id" = '{}'"#, t.bob)).await;
        assert!(find_partners(pf, &t.alice, &slug).await.unwrap().partners.is_empty(), "{column}");
        let restore = if value == "NULL" { "now()" } else { "NULL" };
        t.ctx.exec(&format!(r#"UPDATE "User" SET "{column}" = {restore} WHERE "id" = '{}'"#, t.bob)).await;
    }
    t.ctx.exec(&format!(r#"UPDATE "User" SET "ageVerifiedAt" = NULL WHERE "id" = '{}'"#, t.bob)).await;
    t.ctx.set_flag("ageVerification", false).await;
    assert_eq!(find_partners(pf, &t.alice, &slug).await.unwrap().partners.len(), 1);
}

/// Usernames sort like `localeCompare`: case-insensitively first, punctuation before digits before letters.
#[test]
fn usernames_sort_like_locale_compare() {
    let mut names = vec!["bob", "Anna", "_x", "9lives", "alice", "Bob"];
    names.sort_by(|a, b| locale_compare(a, b));
    assert_eq!(names, vec!["_x", "9lives", "alice", "Anna", "bob", "Bob"]);
}

/* ---------- shardsOnDecraftOnly: a copy credited at draw time is paid once, even traded ---------- */

impl T {
    /// Sets a holding: copies, foils, and copies already credited at draw time.
    async fn hold(&self, user: &str, photo: &str, quantity: i32, foils: i32, credited: i32) {
        sqlx::query(
            r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "foils", "creditedCopies", "source") VALUES ($1, $2, $3, $4, $5, 'DRAW')
               ON CONFLICT ("userId", "photoId") DO UPDATE SET "quantity" = $3, "foils" = $4, "creditedCopies" = $5"#,
        )
        .bind(user)
        .bind(photo)
        .bind(quantity)
        .bind(foils)
        .bind(credited)
        .execute(self.ctx.pool())
        .await
        .unwrap();
    }
    /// (copies, foils, credited copies) of a holding.
    async fn holding(&self, user: &str, photo: &str) -> (i32, i32, i32) {
        sqlx::query_as(r#"SELECT "quantity", "foils", "creditedCopies" FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = $2"#)
            .bind(user)
            .bind(photo)
            .fetch_one(self.ctx.pool())
            .await
            .unwrap()
    }
    /// What a duplicate of this photo is worth.
    async fn value_of(&self, photo: &str) -> i64 {
        let (rarity, rarities, shard_config): (String, serde_json::Value, serde_json::Value) = sqlx::query_as(
            r#"SELECT p."rarity", s."rarities", s."shardConfig" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."id" = $1"#,
        )
        .bind(photo)
        .fetch_one(self.ctx.pool())
        .await
        .unwrap();
        let tier = draw_engine::rarity::parse_tiers(&rarities).unwrap().iter().position(|t| t.key == rarity).unwrap();
        i64::from(draw_engine::ShardConfig::parse(&shard_config).unwrap().shards(tier))
    }
    /// What a draw writes for a foil duplicate credited at once (a foil already held): its value, in a DUPLICATE line.
    async fn credit_at_draw(&self, user: &str, delta: i64) {
        let series = &self.ctx.demo.series_id;
        self.ctx
            .exec(&format!(
                r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{user}', '{series}', {delta})
                   ON CONFLICT ("userId", "seriesId") DO UPDATE SET "balance" = "ShardBalance"."balance" + {delta}"#
            ))
            .await;
        self.ctx
            .exec(&format!(
                r#"INSERT INTO "ShardTransaction" ("id", "userId", "seriesId", "delta", "reason", "createdAt") VALUES ('dup-{user}', '{user}', '{series}', {delta}, 'DUPLICATE', now())"#
            ))
            .await;
    }
    /// Decrafts every spare copy of a photo; what it gave.
    async fn decraft_spares(&self, user: &str, photo: &str) -> i64 {
        let (quantity, foils, _) = self.holding(user, photo).await;
        let n = draw_engine::spare_regular(quantity, foils);
        if n == 0 {
            return 0;
        }
        self.ctx.eco.decraft(user, &[DecraftItem { photo_id: photo.into(), count: i64::from(n) }]).await.unwrap().gained
    }
    /// Shards ever paid for copies of a photo, at draw time (`credit_at_draw`) and on decraft, all members together.
    async fn paid_for(&self, photo: &str) -> i64 {
        sqlx::query_scalar(
            r#"SELECT COALESCE(SUM("delta"), 0)::bigint FROM "ShardTransaction" WHERE ("reason" = 'DECRAFT' AND "photoId" = $1) OR "reason" = 'DUPLICATE'"#,
        )
        .bind(photo)
        .fetch_one(self.ctx.pool())
        .await
        .unwrap()
    }
    async fn assert_ledger_is_balance(&self, user: &str) {
        let series = &self.ctx.demo.series_id;
        let sum: i64 = sqlx::query_scalar(r#"SELECT COALESCE(SUM("delta"), 0)::bigint FROM "ShardTransaction" WHERE "userId" = $1 AND "seriesId" = $2"#)
            .bind(user)
            .bind(series)
            .fetch_one(self.ctx.pool())
            .await
            .unwrap();
        let balance: Option<i32> = sqlx::query_scalar(r#"SELECT "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = $2"#)
            .bind(user)
            .bind(series)
            .fetch_optional(self.ctx.pool())
            .await
            .unwrap();
        assert_eq!(sum, i64::from(balance.unwrap_or(0)));
    }
    async fn trade(&self, from: &str, to: &str, to_name: &str, give: &str, take: &str) {
        let input = OfferInput { to: to_name.into(), give: vec![give.into()], take: vec![take.into()] };
        let created = create_offer(self.pf(), from, &input).await.unwrap();
        accept_offer(self.pf(), to, &created.id).await.unwrap();
    }
    /// The collection's JSON entry of a photo, as the member sees it.
    async fn photo_of(&self, user: &str, photo: &str) -> serde_json::Value {
        let coll = serde_json::to_value(self.ctx.eco.get_collection(user, &self.ctx.demo.series_slug).await.unwrap()).unwrap();
        coll["photos"].as_array().unwrap().iter().find(|p| p["id"] == json!(photo)).unwrap().clone()
    }
    /// Alice holds 2 foils of photo 3, one of them credited at draw time; Bob holds one regular copy of it.
    async fn credited_foil_scenario(&self) {
        self.hold(&self.alice, &self.p[3], 2, 2, 1).await;
        self.credit_at_draw(&self.alice, self.value_of(&self.p[3]).await).await;
        self.hold(&self.bob, &self.p[3], 1, 0, 0).await;
    }
}

const PAID_ON_DECRAFT: &str = "shardsOnDecraftOnly";

/// On: a credited foil given to a member holding no foil is paid exactly once across both members (Bob keeps the foil,
/// his regular copy turns spare, already paid: `paidSpares` 1, decrafting it gives nothing).
#[tokio::test]
async fn on_a_credited_foil_traded_to_a_member_without_a_foil_is_paid_once() {
    let t = t().await;
    let p = &t.p;
    t.credited_foil_scenario().await;
    let value = t.value_of(&p[3]).await;
    t.ctx.set_flag(PAID_ON_DECRAFT, true).await;
    t.trade(&t.alice, &t.bob, "bob", &format!("{}:foil", p[3]), &p[1]).await;
    assert_eq!(t.holding(&t.alice, &p[3]).await, (1, 1, 0));
    assert_eq!(t.holding(&t.bob, &p[3]).await, (2, 1, 1));
    assert_eq!(t.photo_of(&t.bob, &p[3]).await["paidSpares"], json!(1));
    assert_eq!(t.decraft_spares(&t.bob, &p[3]).await, 0);
    assert_eq!(t.decraft_spares(&t.alice, &p[3]).await, 0);
    assert_eq!(t.paid_for(&p[3]).await, value);
    assert_eq!(t.ctx.count("ShardTransaction", r#""reason" = 'DECRAFT'"#).await, 0);
    t.assert_ledger_is_balance(&t.alice).await;
    t.assert_ledger_is_balance(&t.bob).await;
}

/// Off: the same trade and decraft pay exactly as today (no `paidSpares`, Bob's decraft pays the value again).
#[tokio::test]
async fn off_the_same_trade_and_decraft_pay_as_today() {
    let t = t().await;
    let p = &t.p;
    t.credited_foil_scenario().await;
    let value = t.value_of(&p[3]).await;
    t.trade(&t.alice, &t.bob, "bob", &format!("{}:foil", p[3]), &p[1]).await;
    let (quantity, foils, _) = t.holding(&t.bob, &p[3]).await;
    assert_eq!((quantity, foils), (2, 1));
    assert!(t.photo_of(&t.bob, &p[3]).await.get("paidSpares").is_none());
    assert_eq!(t.decraft_spares(&t.bob, &p[3]).await, value);
    assert_eq!(t.paid_for(&p[3]).await, 2 * value);
    t.assert_ledger_is_balance(&t.alice).await;
    t.assert_ledger_is_balance(&t.bob).await;
}

/// On: a regular copy, and a foil never credited, keep paying on decraft once traded.
#[tokio::test]
async fn on_regular_copies_and_uncredited_foils_keep_paying_once_traded() {
    let t = t().await;
    let p = &t.p;
    let (v3, v4) = (t.value_of(&p[3]).await, t.value_of(&p[4]).await);
    t.hold(&t.alice, &p[3], 3, 2, 1).await; // one regular spare (paid on decraft) and one credited foil
    t.hold(&t.bob, &p[3], 1, 0, 0).await;
    t.hold(&t.bob, &p[4], 2, 1, 0).await; // a foil drawn while no foil was held: never credited
    t.hold(&t.alice, &p[4], 1, 0, 0).await;
    t.ctx.set_flag(PAID_ON_DECRAFT, true).await;
    t.trade(&t.alice, &t.bob, "bob", &p[3], &p[1]).await;
    assert_eq!(t.holding(&t.alice, &p[3]).await, (2, 2, 1));
    assert_eq!(t.holding(&t.bob, &p[3]).await, (2, 0, 0));
    assert!(t.photo_of(&t.bob, &p[3]).await.get("paidSpares").is_none());
    assert_eq!(t.decraft_spares(&t.bob, &p[3]).await, v3);
    t.trade(&t.alice, &t.bob, "bob", &p[0], &format!("{}:foil", p[4])).await;
    assert_eq!(t.holding(&t.alice, &p[4]).await, (2, 1, 0));
    assert_eq!(t.decraft_spares(&t.alice, &p[4]).await, v4);
    t.assert_ledger_is_balance(&t.alice).await;
    t.assert_ledger_is_balance(&t.bob).await;
}

/// On: trading a credited foil back and forth three times, then once more, never pays it again.
#[tokio::test]
async fn on_trading_a_credited_foil_back_and_forth_never_pays_it_again() {
    let t = t().await;
    let p = &t.p;
    t.credited_foil_scenario().await;
    t.hold(&t.alice, &p[0], 20, 0, 0).await;
    t.hold(&t.bob, &p[1], 20, 0, 0).await;
    let value = t.value_of(&p[3]).await;
    t.ctx.set_flag(PAID_ON_DECRAFT, true).await;
    let foil = format!("{}:foil", p[3]);
    for _ in 0..3 {
        t.trade(&t.alice, &t.bob, "bob", &foil, &p[1]).await;
        t.trade(&t.bob, &t.alice, "alice", &foil, &p[0]).await;
    }
    assert_eq!(t.holding(&t.alice, &p[3]).await, (2, 2, 1));
    assert_eq!(t.holding(&t.bob, &p[3]).await, (1, 0, 0));
    t.trade(&t.alice, &t.bob, "bob", &foil, &p[1]).await;
    assert_eq!(t.decraft_spares(&t.alice, &p[3]).await, 0);
    assert_eq!(t.decraft_spares(&t.bob, &p[3]).await, 0);
    assert_eq!(t.paid_for(&p[3]).await, value);
    t.assert_ledger_is_balance(&t.alice).await;
    t.assert_ledger_is_balance(&t.bob).await;
}

/// How the credited copies follow the copies that leave a holding (`credited_left`, `paid_spares`).
#[test]
fn how_the_credited_copies_follow_the_copies_that_leave_a_holding() {
    use draw_engine::{credited_left, paid_spares};
    assert_eq!(credited_left(1, 1, true), 0); // a traded foil takes a credited copy first
    assert_eq!(credited_left(0, 2, true), 0);
    assert_eq!(credited_left(1, 2, false), 1); // a regular copy leaving takes an unpaid one first…
    assert_eq!(credited_left(2, 2, false), 1); // …unless nothing unpaid is left
    assert_eq!(credited_left(3, 1, false), 0); // a single copy left is the kept one
    assert_eq!(paid_spares(2, 1, 1), 1);
    assert_eq!(paid_spares(3, 2, 1), 0); // the credited copy is the spare foil; the regular spare is unpaid
    assert_eq!(paid_spares(3, 1, 1), 1); // two regular spares, one already paid
    assert_eq!(paid_spares(3, 0, 0), 0);
}
