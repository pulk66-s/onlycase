//! Trading (`src/server/trades.ts`): members swap spare copies (duplicates) with each other, photos for photos.
//!
//! Guardrails, so trading stays a collecting feature and never becomes a market:
//! - only spare copies move: a member always keeps at least one copy of every photo, so a trade never undoes progress;
//!   a foil copy can be offered as such (it stays foil for its new owner);
//! - both sides give something (no gifts), at most MAX_PER_SIDE photos each, no money and no shards;
//! - bonus photos, photos taken down and collections that are not public can't be traded;
//! - both members must have opted in, be verified adults, not be banned and not have blocked each other;
//! - an offer expires after OFFER_DAYS; everything is checked again, atomically, when it is accepted.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::NaiveDateTime;
use draw_engine::foil::{credited_left, spare_foils, spare_regular};
use draw_engine::rarity::parse_tiers;
use platform::db::new_id;
use platform::error::{Error, ErrorCode, Result};
use platform::ratelimit::rate_limit;
use platform::time::iso;
use platform::{vars, Flag, Platform};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;

use crate::collection::{complete_series_if_done, media_kind};
use platform::media_url::MediaUrls;

pub const MAX_PER_SIDE: usize = 5;
pub const OFFER_DAYS: i64 = 7;
pub const MAX_PENDING_SENT: i64 = 10;
pub const PARTNER_LIMIT: usize = 20;
pub const HISTORY_LIMIT: i64 = 30;
/// Collections whose photos can change hands (a suspended, draft or in-review collection can't).
pub const TRADABLE_SERIES: [&str; 2] = ["LIVE", "ARCHIVED"];

/// `tradablePhoto` as SQL on a photo `ph` joined to its series `s`.
const TRADABLE_PHOTO: &str = r#"ph."isBonus" = false AND ph."hiddenAt" IS NULL AND ph."pendingAt" IS NULL AND s."status" IN ('LIVE', 'ARCHIVED')"#;

/// `activeTrader()` as SQL on a user `u`: opted in, not banned, not deleted, and a verified age while the
/// `ageVerification` flag is on.
async fn active_trader(p: &Platform) -> Result<&'static str> {
    Ok(if p.flags.is_enabled(Flag::AgeVerification).await? {
        r#"u."tradingOptInAt" IS NOT NULL AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL AND u."ageVerifiedAt" IS NOT NULL"#
    } else {
        r#"u."tradingOptInAt" IS NOT NULL AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL"#
    })
}

/// `String.prototype.localeCompare` as ICU's root collation orders usernames: case-insensitive first (punctuation,
/// then digits, then letters), lowercase before uppercase on a tie.
pub fn locale_compare(a: &str, b: &str) -> Ordering {
    fn key(s: &str) -> Vec<(u8, String)> {
        s.chars()
            .map(|c| {
                let class = if c.is_alphabetic() { 2 } else if c.is_numeric() { 1 } else { 0 };
                (class, c.to_lowercase().collect())
            })
            .collect()
    }
    key(a).cmp(&key(b)).then_with(|| {
        let tie = |s: &str| s.chars().map(|c| c.is_uppercase()).collect::<Vec<_>>();
        tie(a).cmp(&tie(b))
    })
}

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PhotoRow {
    id: String,
    number: i32,
    title: String,
    rarity: String,
    storage_key: String,
    series_slug: String,
    series_title: String,
    rarities: Value,
}

const PHOTO_COLUMNS: &str = r#"ph."id", ph."number", ph."title", ph."rarity", ph."storageKey", s."slug" AS "seriesSlug", s."title" AS "seriesTitle", s."rarities""#;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RarityLabel {
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SeriesLabel {
    pub slug: String,
    pub title: String,
}

/// What a member sees of a photo: its label, and its media (thumbnail and full size) only if they own it themselves.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradePhoto {
    pub id: String,
    /// The copy as the browser sends it back: the photo id, with ":foil" for a foil copy.
    pub key: String,
    pub foil: bool,
    pub number: i32,
    pub title: String,
    pub kind: &'static str,
    pub rarity: RarityLabel,
    pub series: SeriesLabel,
    pub thumb_url: Option<String>,
    pub image_url: Option<String>,
}

fn photo_view(urls: &MediaUrls, p: &PhotoRow, viewer_owns: bool, foil: bool) -> Result<TradePhoto> {
    let tier = parse_tiers(&p.rarities)?.into_iter().find(|t| t.key == p.rarity);
    let kind = media_kind(&p.storage_key);
    Ok(TradePhoto {
        id: p.id.clone(),
        key: copy_key(&CopyRef { photo_id: p.id.clone(), foil }),
        foil,
        number: p.number,
        title: p.title.clone(),
        kind,
        rarity: RarityLabel {
            label: tier.as_ref().map(|t| t.label.clone()).unwrap_or_else(|| p.rarity.clone()),
            color: tier.map(|t| t.color).unwrap_or_else(|| "#9aa5b1".into()),
        },
        series: SeriesLabel { slug: p.series_slug.clone(), title: p.series_title.clone() },
        thumb_url: (viewer_owns && kind == "image").then(|| urls.thumb(&p.id)),
        image_url: viewer_owns.then(|| urls.photo(&p.id)),
    })
}

/// One copy in an offer: a photo, regular or foil. Sent by the browser as its `key`: the photo id, with ":foil" for a
/// foil copy.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CopyRef {
    photo_id: String,
    foil: bool,
}

fn copy_key(c: &CopyRef) -> String {
    if c.foil { format!("{}:foil", c.photo_id) } else { c.photo_id.clone() }
}

fn parse_copy(key: &str) -> CopyRef {
    match key.strip_suffix(":foil") {
        Some(photo_id) => CopyRef { photo_id: photo_id.to_string(), foil: true },
        None => CopyRef { photo_id: key.to_string(), foil: false },
    }
}

/// What a member holds of a photo: their copies, and how many of them are foil.
#[derive(Debug, Clone, Copy)]
struct Holding {
    quantity: i32,
    foils: i32,
}

async fn quantities(conn: &mut PgConnection, user_id: &str, photo_ids: &[String]) -> Result<HashMap<String, Holding>> {
    Ok(sqlx::query_as::<_, (String, i32, i32)>(
        r#"SELECT "photoId", "quantity", "foils" FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = ANY($2)"#,
    )
    .bind(user_id)
    .bind(photo_ids)
    .fetch_all(conn)
    .await?
    .into_iter()
    .map(|(id, quantity, foils)| (id, Holding { quantity, foils }))
    .collect())
}

/// The spare copies of a member, regular and foil, one entry per kind they can give.
fn spare_copies<'a>(photos: &'a [PhotoRow], held: &HashMap<String, Holding>) -> Vec<(&'a PhotoRow, bool)> {
    photos
        .iter()
        .flat_map(|ph| {
            let h = held.get(&ph.id);
            let regular = h.is_some_and(|h| spare_regular(h.quantity, h.foils) > 0);
            let foil = h.is_some_and(|h| spare_foils(h.quantity, h.foils) > 0);
            [(regular, false), (foil, true)].into_iter().filter(|(ok, _)| *ok).map(move |(_, f)| (ph, f))
        })
        .collect()
}

/// Whether a member holding `h` can give away these copies of one photo and still keep one copy (and their other foils).
fn can_give(h: Option<&Holding>, copies: &[bool]) -> bool {
    let Some(h) = h else { return false };
    let foils = copies.iter().filter(|f| **f).count() as i32;
    let regular = copies.len() as i32 - foils;
    foils <= h.foils && h.quantity - regular - foils >= (h.foils - foils).max(1)
}

/// The copies of an offer side, grouped by photo (first appearance order), as their foil flags.
fn by_photo<'a>(copies: impl IntoIterator<Item = (&'a str, bool)>) -> Vec<(&'a str, Vec<bool>)> {
    let mut out: Vec<(&str, Vec<bool>)> = Vec::new();
    for (id, foil) in copies {
        match out.iter_mut().find(|(x, _)| *x == id) {
            Some((_, v)) => v.push(foil),
            None => out.push((id, vec![foil])),
        }
    }
    out
}

async fn blocked_between(p: &Platform, a: &str, b: &str) -> Result<bool> {
    let n: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM "UserBlock" WHERE ("blockerId" = $1 AND "blockedId" = $2) OR ("blockerId" = $2 AND "blockedId" = $1)"#,
    )
    .bind(a)
    .bind(b)
    .fetch_one(&p.pool)
    .await?;
    Ok(n > 0)
}

async fn require_trader(p: &Platform, user_id: &str) -> Result<()> {
    let u: Option<(Option<NaiveDateTime>, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "tradingOptInAt", "ageVerifiedAt" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let (opt_in, age) = u.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
    p.flags.assert_age_verified(age).await?;
    if opt_in.is_none() {
        return Err(Error::msg(ErrorCode::TRADING_OPT_IN_REQUIRED, "Turn trading on first."));
    }
    Ok(())
}

/* ---------- Opt-in ---------- */

/// `setTradingOptIn`: turning trading off withdraws every open offer, sent or received.
pub async fn set_trading_opt_in(p: &Platform, user_id: &str, on: bool) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let (opt_in, age): (Option<NaiveDateTime>, Option<NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "tradingOptInAt", "ageVerifiedAt" FROM "User" WHERE "id" = $1"#)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| Error::internal("No User found"))?;
    if on {
        p.flags.assert_age_verified(age).await?;
    }
    if on == opt_in.is_some() {
        return Ok(());
    }
    let now = p.now();
    sqlx::query(r#"UPDATE "User" SET "tradingOptInAt" = $2 WHERE "id" = $1"#).bind(user_id).bind(on.then_some(now)).execute(&mut *tx).await?;
    if !on {
        close_open_trades(&mut tx, user_id, now).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// `closeOpenTrades`: withdraws a member's open offers, sent and received (trading off, ban, account deletion), inside
/// the caller's transaction.
pub async fn close_open_trades(conn: &mut PgConnection, user_id: &str, now: NaiveDateTime) -> Result<()> {
    sqlx::query(
        r#"UPDATE "TradeOffer" SET "status" = 'CANCELLED', "closedAt" = $2 WHERE "status" = 'PENDING' AND ("senderId" = $1 OR "recipientId" = $1)"#,
    )
    .bind(user_id)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/* ---------- Finding a partner ---------- */

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TheirSpare {
    #[serde(flatten)]
    pub photo: TradePhoto,
    pub missing_for_me: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MySpare {
    #[serde(flatten)]
    pub photo: TradePhoto,
    pub missing_for_them: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Partner {
    pub username: String,
    pub their_spares: Vec<TheirSpare>,
    pub my_spares: Vec<MySpare>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Partners {
    pub my_spare_count: usize,
    pub partners: Vec<Partner>,
}

/// `findPartners`: members who can trade with me in a collection, best matches first: those with spare copies of
/// photos I'm missing, then those missing photos I have spares of. For each: their spares, and my spares.
pub async fn find_partners(p: &Platform, user_id: &str, series_slug: &str) -> Result<Partners> {
    require_trader(p, user_id).await?;
    let series: Option<(String, String)> =
        sqlx::query_as(r#"SELECT "id", "status"::text FROM "Series" WHERE "slug" = $1"#).bind(series_slug).fetch_optional(&p.pool).await?;
    let series_id = match series {
        Some((id, status)) if TRADABLE_SERIES.contains(&status.as_str()) => id,
        _ => return Err(Error::app(ErrorCode::NOT_FOUND)),
    };
    let photos: Vec<PhotoRow> = sqlx::query_as(&format!(
        r#"SELECT {PHOTO_COLUMNS} FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId" WHERE ph."seriesId" = $1 AND {TRADABLE_PHOTO} ORDER BY ph."number" ASC"#
    ))
    .bind(&series_id)
    .fetch_all(&p.pool)
    .await?;
    let photo_ids: Vec<String> = photos.iter().map(|ph| ph.id.clone()).collect();
    let mut conn = p.pool.acquire().await?;
    let mine = quantities(&mut conn, user_id, &photo_ids).await?;
    let my_spares = spare_copies(&photos, &mine);

    let blocks: Vec<(String, String)> = sqlx::query_as(r#"SELECT "blockerId", "blockedId" FROM "UserBlock" WHERE "blockerId" = $1 OR "blockedId" = $1"#)
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
    let mut excluded = vec![user_id.to_string()];
    excluded.extend(blocks.into_iter().map(|(blocker, blocked)| if blocker == user_id { blocked } else { blocker }));
    // Everything other traders own in this collection (their spares, and what they lack).
    let rows: Vec<(String, String, i32, i32, String)> = sqlx::query_as(&format!(
        r#"SELECT i."userId", i."photoId", i."quantity", i."foils", u."username" FROM "InventoryItem" i JOIN "User" u ON u."id" = i."userId"
           WHERE i."photoId" = ANY($1) AND NOT (i."userId" = ANY($2)) AND {}"#,
        active_trader(p).await?
    ))
    .bind(&photo_ids)
    .bind(&excluded)
    .fetch_all(&mut *conn)
    .await?;
    let mut order: Vec<String> = Vec::new();
    let mut by_user: HashMap<String, (String, HashMap<String, Holding>)> = HashMap::new();
    for (uid, photo_id, quantity, foils, username) in rows {
        let entry = by_user.entry(uid.clone()).or_insert_with(|| {
            order.push(uid.clone());
            (username, HashMap::new())
        });
        entry.1.insert(photo_id, Holding { quantity, foils });
    }

    let urls = MediaUrls::for_user(p, user_id).await?;
    let mut scored: Vec<((usize, usize), Partner)> = Vec::new();
    for uid in &order {
        let (username, qty) = &by_user[uid];
        let their_spares = spare_copies(&photos, qty);
        if their_spares.is_empty() {
            continue;
        }
        let for_them = my_spares.iter().filter(|(ph, _)| !qty.contains_key(&ph.id)).count();
        let for_me = their_spares.iter().filter(|(ph, _)| !mine.contains_key(&ph.id)).count();
        let partner = Partner {
            username: username.clone(),
            their_spares: their_spares
                .iter()
                .map(|(ph, foil)| Ok(TheirSpare { photo: photo_view(&urls, ph, mine.contains_key(&ph.id), *foil)?, missing_for_me: !mine.contains_key(&ph.id) }))
                .collect::<Result<_>>()?,
            my_spares: my_spares
                .iter()
                .map(|(ph, foil)| Ok(MySpare { photo: photo_view(&urls, ph, true, *foil)?, missing_for_them: !qty.contains_key(&ph.id) }))
                .collect::<Result<_>>()?,
        };
        scored.push(((for_me, for_them), partner));
    }
    scored.sort_by(|a, b| b.0 .0.cmp(&a.0 .0).then(b.0 .1.cmp(&a.0 .1)).then_with(|| locale_compare(&a.1.username, &b.1.username)));
    Ok(Partners { my_spare_count: my_spares.len(), partners: scored.into_iter().take(PARTNER_LIMIT).map(|(_, p)| p).collect() })
}

/* ---------- Offers ---------- */

fn uniq(ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.iter().filter(|id| seen.insert(id.as_str())).cloned().collect()
}

pub struct OfferInput {
    /// Username of the recipient.
    pub to: String,
    pub give: Vec<String>,
    pub take: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Created {
    pub id: String,
}

/// `createOffer`: my spare copies `give` for the recipient's spare copies `take`.
pub async fn create_offer(p: &Platform, sender_id: &str, input: &OfferInput) -> Result<Created> {
    require_trader(p, sender_id).await?;
    let give: Vec<CopyRef> = uniq(&input.give).iter().map(|k| parse_copy(k)).collect();
    let take: Vec<CopyRef> = uniq(&input.take).iter().map(|k| parse_copy(k)).collect();
    if give.is_empty() || take.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "A trade needs at least one photo on each side."));
    }
    if give.len() > MAX_PER_SIDE || take.len() > MAX_PER_SIDE {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} photos on each side.", vars! { "max" => MAX_PER_SIDE }));
    }
    if give.iter().any(|g| take.iter().any(|c| c.photo_id == g.photo_id)) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The same photo can't be on both sides."));
    }

    let recipient: Option<String> = sqlx::query_scalar(&format!(
        r#"SELECT u."id" FROM "User" u WHERE lower(u."username") = lower($1) AND {} LIMIT 1"#,
        active_trader(p).await?
    ))
    .bind(platform::text::js_trim(&input.to))
    .fetch_optional(&p.pool)
    .await?;
    // Same answer for an unknown member, one who doesn't trade and one who blocked me.
    let recipient = match recipient {
        Some(r) if r != sender_id && !blocked_between(p, sender_id, &r).await? => r,
        _ => return Err(Error::msg(ErrorCode::NOT_FOUND, "This member isn't trading.")),
    };

    let give_by_photo = by_photo(give.iter().map(|c| (c.photo_id.as_str(), c.foil)));
    let take_by_photo = by_photo(take.iter().map(|c| (c.photo_id.as_str(), c.foil)));
    let give_ids: Vec<String> = give_by_photo.iter().map(|(id, _)| id.to_string()).collect();
    let take_ids: Vec<String> = take_by_photo.iter().map(|(id, _)| id.to_string()).collect();
    let all: Vec<String> = give_ids.iter().chain(&take_ids).cloned().collect();
    let tradable: i64 = sqlx::query_scalar(&format!(
        r#"SELECT count(*) FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId" WHERE ph."id" = ANY($1) AND {TRADABLE_PHOTO}"#
    ))
    .bind(&all)
    .fetch_one(&p.pool)
    .await?;
    if tradable != all.len() as i64 {
        return Err(Error::msg(ErrorCode::TRADE_UNAVAILABLE, "One of these photos can't be traded."));
    }
    let mut conn = p.pool.acquire().await?;
    let mine = quantities(&mut conn, sender_id, &give_ids).await?;
    let theirs = quantities(&mut conn, &recipient, &take_ids).await?;
    drop(conn);
    if give_by_photo.iter().any(|(id, copies)| !can_give(mine.get(*id), copies)) {
        return Err(Error::msg(ErrorCode::TRADE_UNAVAILABLE, "You can only trade your spare copies."));
    }
    if take_by_photo.iter().any(|(id, copies)| !can_give(theirs.get(*id), copies)) {
        return Err(Error::msg(ErrorCode::TRADE_UNAVAILABLE, "This member no longer has a spare copy of one of these photos."));
    }

    let now = p.now();
    let pending: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "TradeOffer" WHERE "senderId" = $1 AND "status" = 'PENDING' AND "expiresAt" > $2"#)
        .bind(sender_id)
        .bind(now)
        .fetch_one(&p.pool)
        .await?;
    if pending >= MAX_PENDING_SENT {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "You already have {max} offers waiting for an answer.", vars! { "max" => MAX_PENDING_SENT }));
    }
    rate_limit(p, &format!("trade-offer:{sender_id}"), 30, Duration::from_secs(3600)).await?;

    let id = new_id();
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"INSERT INTO "TradeOffer" ("id", "senderId", "recipientId", "createdAt", "expiresAt") VALUES ($1, $2, $3, $4, $5)"#)
        .bind(&id)
        .bind(sender_id)
        .bind(&recipient)
        .bind(now)
        .bind(now + chrono::Duration::days(OFFER_DAYS))
        .execute(&mut *tx)
        .await?;
    for (copy, from_sender) in give.iter().map(|g| (g, true)).chain(take.iter().map(|t| (t, false))) {
        sqlx::query(r#"INSERT INTO "TradeItem" ("id", "tradeId", "photoId", "fromSender", "foil") VALUES ($1, $2, $3, $4, $5)"#)
            .bind(new_id())
            .bind(&id)
            .bind(&copy.photo_id)
            .bind(from_sender)
            .bind(copy.foil)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Created { id })
}

/// Moves one spare copy (a foil one when `foil`). Fails (rolling the whole trade back) if the giver no longer has a spare.
async fn move_copy(conn: &mut PgConnection, from_id: &str, to_id: &str, photo_id: &str, foil: bool, now: NaiveDateTime) -> Result<()> {
    let f = i32::from(foil);
    // The giver keeps one copy, and every foil they don't give (see `can_give`).
    let taken: Option<(i32, i32)> = sqlx::query_as(
        r#"UPDATE "InventoryItem" SET "quantity" = "quantity" - 1, "foils" = "foils" - $3
           WHERE "userId" = $1 AND "photoId" = $2 AND "foils" >= $3 AND "quantity" - 1 >= GREATEST(1, "foils" - $3)
           RETURNING "quantity", "creditedCopies""#,
    )
    .bind(from_id)
    .bind(photo_id)
    .bind(f)
    .fetch_optional(&mut *conn)
    .await?;
    let (quantity, credited) =
        taken.ok_or_else(|| Error::msg(ErrorCode::TRADE_UNAVAILABLE, "A spare copy in this offer is no longer available."))?;
    // A copy already paid at draw time stays paid in the receiver's hands, so it is never paid twice (`credited_left`).
    let left = credited_left(credited, quantity, foil);
    if left != credited {
        sqlx::query(r#"UPDATE "InventoryItem" SET "creditedCopies" = $3 WHERE "userId" = $1 AND "photoId" = $2"#)
            .bind(from_id)
            .bind(photo_id)
            .bind(left)
            .execute(&mut *conn)
            .await?;
    }
    // The receiver's first copy is kept for good, so what it carried is never paid again: a new holding starts at 0.
    sqlx::query(
        r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "foils", "source", "firstObtainedAt") VALUES ($1, $2, 1, $3, 'TRADE', $4)
           ON CONFLICT ("userId", "photoId") DO UPDATE SET "quantity" = "InventoryItem"."quantity" + 1, "foils" = "InventoryItem"."foils" + EXCLUDED."foils",
                                                           "creditedCopies" = "InventoryItem"."creditedCopies" + $5"#,
    )
    .bind(to_id)
    .bind(photo_id)
    .bind(f)
    .bind(now)
    .bind(credited - left)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Accepted {
    pub ok: bool,
    pub completed_series: usize,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct AcceptItem {
    photo_id: String,
    from_sender: bool,
    foil: bool,
    series_id: String,
    is_bonus: bool,
    hidden_at: Option<NaiveDateTime>,
    series_status: String,
}

/// `acceptOffer` (recipient only): everything is checked again and moved in one transaction, either every copy changes
/// hands or none does. If a copy is gone, the offer is closed as UNAVAILABLE.
pub async fn accept_offer(p: &Platform, user_id: &str, trade_id: &str) -> Result<Accepted> {
    require_trader(p, user_id).await?;
    rate_limit(p, &format!("trade-accept:{user_id}"), 50, Duration::from_secs(86_400)).await?;
    match accept_tx(p, user_id, trade_id).await {
        Err(e) if e.code() == Some(ErrorCode::TRADE_UNAVAILABLE) => {
            sqlx::query(r#"UPDATE "TradeOffer" SET "status" = 'UNAVAILABLE', "closedAt" = $3 WHERE "id" = $1 AND "recipientId" = $2 AND "status" = 'PENDING'"#)
                .bind(trade_id)
                .bind(user_id)
                .bind(p.now())
                .execute(&p.pool)
                .await?;
            Err(e)
        }
        other => other,
    }
}

async fn accept_tx(p: &Platform, user_id: &str, trade_id: &str) -> Result<Accepted> {
    let mut tx = p.pool.begin().await?;
    let now = p.now();
    // Claiming the offer first: two accepts of the same offer can't both go through.
    let claimed = sqlx::query(
        r#"UPDATE "TradeOffer" SET "status" = 'ACCEPTED', "closedAt" = $3 WHERE "id" = $1 AND "recipientId" = $2 AND "status" = 'PENDING' AND "expiresAt" > $3"#,
    )
    .bind(trade_id)
    .bind(user_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if claimed.rows_affected() != 1 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This offer is no longer open."));
    }
    let sender_id: String = sqlx::query_scalar(r#"SELECT "senderId" FROM "TradeOffer" WHERE "id" = $1"#).bind(trade_id).fetch_one(&mut *tx).await?;
    let items: Vec<AcceptItem> = sqlx::query_as(
        r#"SELECT ti."photoId", ti."fromSender", ti."foil", ph."seriesId", ph."isBonus", ph."hiddenAt", s."status"::text AS "seriesStatus"
           FROM "TradeItem" ti JOIN "Photo" ph ON ph."id" = ti."photoId" JOIN "Series" s ON s."id" = ph."seriesId" WHERE ti."tradeId" = $1"#,
    )
    .bind(trade_id)
    .fetch_all(&mut *tx)
    .await?;
    let sender: Option<String> = sqlx::query_scalar(&format!(r#"SELECT u."id" FROM "User" u WHERE u."id" = $1 AND {}"#, active_trader(p).await?))
        .bind(&sender_id)
        .fetch_optional(&mut *tx)
        .await?;
    if sender.is_none() || blocked_between(p, &sender_id, user_id).await? {
        return Err(Error::msg(ErrorCode::TRADE_UNAVAILABLE, "This member isn't trading anymore."));
    }
    for it in &items {
        if it.is_bonus || it.hidden_at.is_some() || !TRADABLE_SERIES.contains(&it.series_status.as_str()) {
            return Err(Error::msg(ErrorCode::TRADE_UNAVAILABLE, "One of these photos can't be traded anymore."));
        }
        if it.from_sender {
            move_copy(&mut tx, &sender_id, user_id, &it.photo_id, it.foil, now).await?;
        } else {
            move_copy(&mut tx, user_id, &sender_id, &it.photo_id, it.foil, now).await?;
        }
    }
    // A received photo can complete a collection (and unlock its bonus photos), for either member.
    let mut completed = 0;
    for (receiver, from_sender) in [(user_id, true), (sender_id.as_str(), false)] {
        let mut seen = HashSet::new();
        for it in items.iter().filter(|i| i.from_sender == from_sender) {
            if seen.insert(it.series_id.clone()) && complete_series_if_done(&mut tx, &p.flags, receiver, &it.series_id, now).await? && receiver == user_id {
                completed += 1;
            }
        }
    }
    tx.commit().await?;
    Ok(Accepted { ok: true, completed_series: completed })
}

/// `closeOffer`: declines (recipient, `"decline"`) or withdraws (sender, `"cancel"`) an open offer.
pub async fn close_offer(p: &Platform, user_id: &str, trade_id: &str, action: &str) -> Result<()> {
    let (column, status) = if action == "decline" { ("recipientId", "DECLINED") } else { ("senderId", "CANCELLED") };
    let done = sqlx::query(&format!(
        r#"UPDATE "TradeOffer" SET "status" = $3::"TradeStatus", "closedAt" = $4 WHERE "id" = $1 AND "status" = 'PENDING' AND "{column}" = $2"#
    ))
    .bind(trade_id)
    .bind(user_id)
    .bind(status)
    .bind(p.now())
    .execute(&p.pool)
    .await?;
    if done.rows_affected() != 1 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This offer is no longer open."));
    }
    Ok(())
}

/* ---------- Listing ---------- */

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetPhoto {
    #[serde(flatten)]
    pub photo: TradePhoto,
    pub is_new: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferView {
    pub id: String,
    pub sent: bool,
    pub with: String,
    /// PENDING, ACCEPTED, DECLINED, CANCELLED, UNAVAILABLE, or EXPIRED (pending past its date).
    pub status: String,
    pub created_at: String,
    pub expires_at: String,
    /// From my point of view: what I give and what I get.
    pub give: Vec<TradePhoto>,
    pub get: Vec<GetPhoto>,
    /// Still possible right now (spares still there, photos still tradable). Only meaningful while pending.
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradesPage {
    pub opted_in: bool,
    pub can_trade: bool,
    pub received: Vec<OfferView>,
    pub sent: Vec<OfferView>,
    pub history: Vec<OfferView>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct OfferRow {
    id: String,
    sender_id: String,
    recipient_id: String,
    status: String,
    created_at: NaiveDateTime,
    expires_at: NaiveDateTime,
    sender_name: String,
    recipient_name: String,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ItemRow {
    trade_id: String,
    from_sender: bool,
    foil: bool,
    is_bonus: bool,
    hidden_at: Option<NaiveDateTime>,
    series_status: String,
    #[sqlx(flatten)]
    photo: PhotoRow,
}

/// `listTrades`: my trading page: whether I trade, offers received and sent (with whether they can still go through),
/// recent history.
pub async fn list_trades(p: &Platform, user_id: &str) -> Result<TradesPage> {
    let (opt_in, age): (Option<NaiveDateTime>, Option<NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "tradingOptInAt", "ageVerifiedAt" FROM "User" WHERE "id" = $1"#)
            .bind(user_id)
            .fetch_optional(&p.pool)
            .await?
            .ok_or_else(|| Error::internal("No User found"))?;
    let now = p.now();
    let select = r#"SELECT o."id", o."senderId", o."recipientId", o."status"::text AS "status", o."createdAt", o."expiresAt",
                           us."username" AS "senderName", ur."username" AS "recipientName"
                    FROM "TradeOffer" o JOIN "User" us ON us."id" = o."senderId" JOIN "User" ur ON ur."id" = o."recipientId"
                    WHERE (o."senderId" = $1 OR o."recipientId" = $1)"#;
    let open: Vec<OfferRow> = sqlx::query_as(&format!(r#"{select} AND o."status" = 'PENDING' AND o."expiresAt" > $2 ORDER BY o."createdAt" DESC"#))
        .bind(user_id)
        .bind(now)
        .fetch_all(&p.pool)
        .await?;
    let closed: Vec<OfferRow> =
        sqlx::query_as(&format!(r#"{select} AND (o."status" <> 'PENDING' OR o."expiresAt" <= $2) ORDER BY o."createdAt" DESC LIMIT {HISTORY_LIMIT}"#))
            .bind(user_id)
            .bind(now)
            .fetch_all(&p.pool)
            .await?;
    let trade_ids: Vec<String> = open.iter().chain(&closed).map(|o| o.id.clone()).collect();
    let items: Vec<ItemRow> = sqlx::query_as(&format!(
        r#"SELECT ti."tradeId", ti."fromSender", ti."foil", ph."isBonus", ph."hiddenAt", s."status"::text AS "seriesStatus", {PHOTO_COLUMNS}
           FROM "TradeItem" ti JOIN "Photo" ph ON ph."id" = ti."photoId" JOIN "Series" s ON s."id" = ph."seriesId" WHERE ti."tradeId" = ANY($1)"#
    ))
    .bind(&trade_ids)
    .fetch_all(&p.pool)
    .await?;

    let photo_ids: Vec<String> = uniq(&items.iter().map(|i| i.photo.id.clone()).collect::<Vec<_>>());
    let mut user_ids = vec![user_id.to_string()];
    user_ids.extend(open.iter().flat_map(|o| [o.sender_id.clone(), o.recipient_id.clone()]));
    let user_ids = uniq(&user_ids);
    let inv: HashMap<(String, String), Holding> = sqlx::query_as::<_, (String, String, i32, i32)>(
        r#"SELECT "userId", "photoId", "quantity", "foils" FROM "InventoryItem" WHERE "userId" = ANY($1) AND "photoId" = ANY($2)"#,
    )
    .bind(&user_ids)
    .bind(&photo_ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .map(|(u, ph, quantity, foils)| ((u, ph), Holding { quantity, foils }))
    .collect();
    let holding = |u: &str, ph: &str| inv.get(&(u.to_string(), ph.to_string()));
    let owns = |ph: &str| holding(user_id, ph).is_some_and(|h| h.quantity > 0);
    let urls = MediaUrls::for_user(p, user_id).await?;

    let view = |o: &OfferRow| -> Result<OfferView> {
        let sent = o.sender_id == user_id;
        let pending = o.status == "PENDING" && o.expires_at > now;
        let mine: Vec<&ItemRow> = items.iter().filter(|i| i.trade_id == o.id).collect();
        Ok(OfferView {
            id: o.id.clone(),
            sent,
            with: if sent { o.recipient_name.clone() } else { o.sender_name.clone() },
            status: if o.status == "PENDING" && !pending { "EXPIRED".into() } else { o.status.clone() },
            created_at: iso::format(&o.created_at),
            expires_at: iso::format(&o.expires_at),
            // A hidden photo (removed by a moderator, or taken down) is never served: no media URL at all.
            give: mine.iter().filter(|i| i.from_sender == sent).map(|i| photo_view(&urls, &i.photo, owns(&i.photo.id) && i.hidden_at.is_none(), i.foil)).collect::<Result<_>>()?,
            get: mine
                .iter()
                .filter(|i| i.from_sender != sent)
                .map(|i| Ok(GetPhoto { photo: photo_view(&urls, &i.photo, owns(&i.photo.id) && i.hidden_at.is_none(), i.foil)?, is_new: !owns(&i.photo.id) }))
                .collect::<Result<_>>()?,
            available: pending
                && mine.iter().all(|i| !i.is_bonus && i.hidden_at.is_none() && TRADABLE_SERIES.contains(&i.series_status.as_str()))
                && [true, false].into_iter().all(|from_sender| {
                    let giver = if from_sender { &o.sender_id } else { &o.recipient_id };
                    by_photo(mine.iter().filter(|i| i.from_sender == from_sender).map(|i| (i.photo.id.as_str(), i.foil)))
                        .iter()
                        .all(|(id, copies)| can_give(holding(giver, id), copies))
                }),
        })
    };
    let pending_views: Vec<OfferView> = open.iter().map(view).collect::<Result<_>>()?;
    let history = closed.iter().map(view).collect::<Result<_>>()?;
    let (sent, received): (Vec<OfferView>, Vec<OfferView>) = pending_views.into_iter().partition(|o| o.sent);
    Ok(TradesPage {
        opted_in: opt_in.is_some(),
        can_trade: age.is_some() || !p.flags.is_enabled(Flag::AgeVerification).await?,
        received,
        sent,
        history,
    })
}

/// `pendingTradeCount`: offers waiting for my answer (badge in the navigation), from members still active.
pub async fn pending_trade_count(p: &Platform, user_id: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(
        r#"SELECT count(*) FROM "TradeOffer" o JOIN "User" u ON u."id" = o."senderId"
           WHERE o."recipientId" = $1 AND o."status" = 'PENDING' AND o."expiresAt" > $2 AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL"#,
    )
    .bind(user_id)
    .bind(p.now())
    .fetch_one(&p.pool)
    .await?)
}
