//! Card combat, solo against three trainers (port of `src/server/combat.ts`; the rules are in [`engine`]). The server holds
//! the game: the browser sends one move at a time, the server replays the whole log, applies the move and the trainer's
//! answer, and says who won.
//!
//! Guardrails: no stake and no entry cost; only badges and trainer levels are ever won (`CombatProgress`); stats come from a
//! public hash of the photo, whatever its rarity or a foil copy; only owned photos of collections whose creator allowed
//! combat (`Series.combatAllowedAt`), not taken down, not in review; training cards complete any deck; unavailable during a
//! self-exclusion, to adults only (while `ageVerification` is on), behind the `combat` flag; the game's seed is its own.

pub mod engine;

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::NaiveDateTime;
use draw_engine::rarity::parse_tiers;
use economy::collection::media_kind;
use platform::error::{Error, ErrorCode, Result};
use platform::media_url::MediaUrls;
use platform::ratelimit::rate_limit;
use platform::time::iso;
use platform::{Flag, Platform};
use serde::Serialize;
use serde_json::{json, Value};

use engine::{
    card_stats, combat_seed, hash_combat_seed, new_game, play_turn, progress_after, replay, trainer_of, turn_of, Finish, Game, Move, Outcome, Progress, Stats,
    BADGES, DECK_SIZE, MAX_TURNS, RULES_VERSION, TRAINERS, TRAINING_CARDS,
};

const PLAYABLE_SERIES: [&str; 2] = ["LIVE", "ARCHIVED"];
pub const STARTS_PER_HOUR: i64 = 60;
pub const MOVES_PER_MINUTE: i64 = 120;
const SELF_EXCLUDED_MESSAGE: &str = "Card combat is paused during your self-exclusion. Your collection stays as it is.";

fn is_self_excluded(p: &Platform, until: Option<NaiveDateTime>) -> bool {
    until.is_some_and(|u| u > p.now())
}

async fn member(p: &Platform, user_id: &str) -> Result<(Option<NaiveDateTime>, Option<NaiveDateTime>)> {
    sqlx::query_as(r#"SELECT "ageVerifiedAt", "selfExcludedUntil" FROM "User" WHERE "id" = $1"#)
        .bind(user_id)
        .fetch_optional(&p.pool)
        .await?
        .ok_or_else(|| Error::app(ErrorCode::UNAUTHENTICATED))
}

/// `assertMayPlay`: a calm refusal during a self-exclusion, then the age check.
async fn assert_may_play(p: &Platform, user_id: &str) -> Result<()> {
    let (age, until) = member(p, user_id).await?;
    if is_self_excluded(p, until) {
        return Err(Error::msg(ErrorCode::SELF_EXCLUDED, SELF_EXCLUDED_MESSAGE));
    }
    p.flags.assert_age_verified(age).await
}

/* ---------- Cards ---------- */

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PhotoRow {
    id: String,
    number: i32,
    title: String,
    rarity: String,
    storage_key: String,
    series_id: String,
    series_slug: String,
    series_title: String,
    rarities: Value,
}

const PHOTO_COLUMNS: &str =
    r#"ph."id", ph."number", ph."title", ph."rarity", ph."storageKey", ph."seriesId", s."slug" AS "seriesSlug", s."title" AS "seriesTitle", s."rarities""#;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Label {
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SeriesLabel {
    pub slug: String,
    pub title: String,
}

/// A photo card as the member sees it: like in Collection (thumbnail, rarity colour, a foil shine), plus its stats.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoCard {
    #[serde(rename = "ref")]
    pub reference: String,
    pub kind: &'static str,
    pub photo_id: String,
    pub number: i32,
    pub title: String,
    pub media_kind: &'static str,
    pub series: SeriesLabel,
    pub rarity: Label,
    /// Purely visual: a foil copy has the same stats.
    pub foil: bool,
    pub thumb_url: Option<String>,
    pub atk: i64,
    pub hp: i64,
}

fn photo_card(urls: &MediaUrls, ph: &PhotoRow, foil: bool) -> Result<PhotoCard> {
    let tier = parse_tiers(&ph.rarities)?.into_iter().find(|t| t.key == ph.rarity);
    let kind = media_kind(&ph.storage_key);
    let st = card_stats(&ph.series_id, i64::from(ph.number));
    Ok(PhotoCard {
        reference: format!("p:{}", ph.id),
        kind: "photo",
        photo_id: ph.id.clone(),
        number: ph.number,
        title: ph.title.clone(),
        media_kind: kind,
        series: SeriesLabel { slug: ph.series_slug.clone(), title: ph.series_title.clone() },
        rarity: Label {
            label: tier.as_ref().map(|t| t.label.clone()).unwrap_or_else(|| ph.rarity.clone()),
            color: tier.map(|t| t.color).unwrap_or_else(|| "#9aa5b1".into()),
        },
        foil,
        thumb_url: (kind == "image").then(|| urls.thumb(&ph.id)),
        atk: st.atk,
        hp: st.hp,
    })
}

fn training_cards() -> Vec<Value> {
    TRAINING_CARDS.iter().map(|c| json!({ "ref": format!("t:{}", c.key), "kind": "training", "key": c.key, "name": c.name, "atk": c.atk, "hp": c.hp })).collect()
}

/// `ownedCards`: the member's photos usable in combat, and how many owned photos (and collections) are not, for want of consent.
async fn owned_cards(p: &Platform, user_id: &str, urls: &MediaUrls) -> Result<(Vec<PhotoCard>, Value)> {
    #[derive(sqlx::FromRow)]
    #[sqlx(rename_all = "camelCase")]
    struct Row {
        #[sqlx(flatten)]
        photo: PhotoRow,
        foils: i32,
        status: String,
        allowed: bool,
    }
    let rows: Vec<Row> = sqlx::query_as(&format!(
        r#"SELECT {PHOTO_COLUMNS}, i."foils", s."status"::text AS "status", s."combatAllowedAt" IS NOT NULL AS "allowed"
           FROM "InventoryItem" i JOIN "Photo" ph ON ph."id" = i."photoId" JOIN "Series" s ON s."id" = ph."seriesId"
           WHERE i."userId" = $1 AND i."quantity" > 0 AND ph."hiddenAt" IS NULL AND ph."pendingAt" IS NULL
           ORDER BY ph."seriesId" ASC, ph."number" ASC"#
    ))
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    let mut cards = Vec::new();
    let (mut not_allowed, mut series) = (0i64, HashSet::new());
    for r in &rows {
        if !PLAYABLE_SERIES.contains(&r.status.as_str()) {
            continue;
        }
        if r.allowed {
            cards.push(photo_card(urls, &r.photo, r.foils > 0)?);
        } else {
            not_allowed += 1;
            series.insert(r.photo.series_id.clone());
        }
    }
    Ok((cards, json!({ "photos": not_allowed, "collections": series.len() })))
}

async fn progress_of<'e, E: sqlx::PgExecutor<'e>>(db: E, user_id: &str) -> Result<Progress> {
    let row: Option<(i32, i32, i32, Vec<String>)> =
        sqlx::query_as(r#"SELECT "level", "wins", "played", "badges" FROM "CombatProgress" WHERE "userId" = $1"#).bind(user_id).fetch_optional(db).await?;
    Ok(row.map(|(level, wins, played, badges)| Progress { level: level.into(), wins: wins.into(), played: played.into(), badges }).unwrap_or_default())
}

async fn save_progress(conn: &mut sqlx::PgConnection, user_id: &str, pr: &Progress, now: NaiveDateTime) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO "CombatProgress" ("userId", "level", "wins", "played", "badges", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT ("userId") DO UPDATE SET "level" = $2, "wins" = $3, "played" = $4, "badges" = $5, "updatedAt" = $6"#,
    )
    .bind(user_id)
    .bind(pr.level as i32)
    .bind(pr.wins as i32)
    .bind(pr.played as i32)
    .bind(&pr.badges)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

fn progress_view(pr: &Progress) -> Value {
    json!({
        "level": pr.level, "wins": pr.wins, "played": pr.played,
        "badges": BADGES.iter().map(|b| json!({ "key": b.key, "name": b.name, "earned": pr.badges.iter().any(|x| x == b.key) })).collect::<Vec<_>>(),
    })
}

/* ---------- Games ---------- */

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct GameRow {
    id: String,
    user_id: String,
    trainer_level: i32,
    seed_hash: String,
    decks: Value,
    moves: Value,
    status: String,
}

const GAME_COLUMNS: &str = r#""id", "userId", "trainerLevel", "seedHash", "decks", "moves", "status"::text AS "status""#;

fn seed_of(p: &Platform, game_id: &str) -> Result<String> {
    Ok(combat_seed(&p.settings.seed_master_key()?, game_id))
}

fn stats_of(v: &Value) -> Stats {
    Stats { atk: v["atk"].as_i64().unwrap_or(0), hp: v["hp"].as_i64().unwrap_or(0) }
}

fn decks_of(row: &GameRow) -> (Vec<Value>, Vec<Stats>, Vec<Stats>) {
    let player: Vec<Value> = row.decks["player"].as_array().cloned().unwrap_or_default();
    let ps = player.iter().map(stats_of).collect();
    let ts = row.decks["trainer"].as_array().map(|a| a.iter().map(stats_of).collect()).unwrap_or_default();
    (player, ps, ts)
}

fn altered() -> Error {
    Error::msg(ErrorCode::INVALID_INPUT, "This game can't be replayed: it was altered.")
}

/// `replayRow`: a stored log that does not follow the rules means the row was altered.
fn replay_row(p: &Platform, row: &GameRow) -> Result<Game> {
    let (_, player, trainer) = decks_of(row);
    let moves: Vec<Move> = serde_json::from_value(row.moves.clone()).map_err(|_| altered())?;
    replay(&player, &trainer, &moves, &seed_of(p, &row.id)?).map_err(|_| altered())
}

/// `gameView`: both sides with their PV left, the log, and the seed once the game is over.
async fn game_view(p: &Platform, row: &GameRow, game: &Game, urls: &MediaUrls) -> Result<Value> {
    let (player, _, _) = decks_of(row);
    let trainer = trainer_of(row.trainer_level.into()).ok_or_else(altered)?;
    let photo_ids: Vec<String> = player.iter().filter(|c| c["kind"] == "photo").filter_map(|c| c["photoId"].as_str().map(str::to_string)).collect();
    // Still showable: not taken down, not in review, collection still public and still allowed in combat.
    let photos: Vec<PhotoRow> = sqlx::query_as(&format!(
        r#"SELECT {PHOTO_COLUMNS} FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId"
           WHERE ph."id" = ANY($1) AND ph."hiddenAt" IS NULL AND ph."pendingAt" IS NULL
             AND s."status"::text IN ('LIVE', 'ARCHIVED') AND s."combatAllowedAt" IS NOT NULL"#
    ))
        .bind(&photo_ids)
        .fetch_all(&p.pool)
        .await?;
    let held: Vec<(String, i32, i32)> = sqlx::query_as(r#"SELECT "photoId", "quantity", "foils" FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = ANY($2)"#)
        .bind(&row.user_id)
        .bind(&photo_ids)
        .fetch_all(&p.pool)
        .await?;
    let by_id: HashMap<&str, &PhotoRow> = photos.iter().map(|ph| (ph.id.as_str(), ph)).collect();
    let holding: HashMap<&str, (i32, i32)> = held.iter().map(|(id, q, f)| (id.as_str(), (*q, *f))).collect();
    let finished = row.status != "ACTIVE";
    let mut fighters = Vec::new();
    for (i, c) in player.iter().enumerate() {
        let (atk, max_hp, hp) = (c["atk"].clone(), c["hp"].clone(), game.hp[0][i]);
        if c["kind"] == "training" {
            let key = c["key"].as_str().unwrap_or("");
            let name = TRAINING_CARDS.iter().find(|t| t.key == key).map(|t| t.name).unwrap_or(key);
            fighters.push(json!({ "ref": c["ref"], "atk": atk, "maxHp": max_hp, "hp": hp, "kind": "training", "key": key, "name": name, "photo": null }));
            continue;
        }
        let pid = c["photoId"].as_str().unwrap_or("");
        let ph = by_id.get(pid);
        // The photo (thumbnail, title, collection, number) only while the member still owns it and it can still be played; the
        // card keeps its frozen stats either way, so the game can finish.
        let (photo, name) = match (ph, holding.get(pid)) {
            (Some(ph), Some((q, f))) if *q > 0 => {
                (serde_json::to_value(photo_card(urls, ph, *f > 0)?).map_err(|e| Error::internal(e.to_string()))?, format!("n°{}", ph.number))
            }
            _ => (Value::Null, "?".to_string()),
        };
        fighters.push(json!({ "ref": c["ref"], "atk": atk, "maxHp": max_hp, "hp": hp, "kind": "photo", "key": null, "name": name, "photo": photo }));
    }
    let outcome = if row.status == "FORFEIT" { json!("forfeit") } else { game.outcome.map(|o| json!(o.as_str())).unwrap_or(Value::Null) };
    Ok(json!({
        "id": row.id, "status": row.status, "rulesVersion": RULES_VERSION,
        "trainer": { "level": trainer.level, "key": trainer.key, "name": trainer.name },
        "turn": turn_of(game), "maxTurns": MAX_TURNS, "ply": game.moves.len(),
        "seedHash": row.seed_hash, "seed": if finished { json!(seed_of(p, &row.id)?) } else { Value::Null },
        "player": fighters,
        "opponent": game.decks[1].iter().enumerate().map(|(i, c)| json!({ "atk": c.atk, "maxHp": c.hp, "hp": game.hp[1][i] })).collect::<Vec<_>>(),
        "log": game.events,
        "outcome": outcome,
    }))
}

/// `getCombat`: whether the member may play, their progress, trainers, cards, and the game in progress.
pub async fn get_combat(p: &Platform, user_id: &str) -> Result<Value> {
    let (age, until) = member(p, user_id).await?;
    let self_excluded = is_self_excluded(p, until);
    let age_required = age.is_none() && p.flags.is_enabled(Flag::AgeVerification).await?;
    let progress = progress_of(&p.pool, user_id).await?;
    let trainers: Vec<Value> = TRAINERS
        .iter()
        .map(|t| {
            json!({
                "level": t.level, "key": t.key, "name": t.name, "points": t.deck.iter().map(|c| engine::points_of(*c)).sum::<i64>(),
                "unlocked": t.level <= progress.level, "beaten": progress.badges.iter().any(|b| *b == format!("trainer-{}", t.level)),
            })
        })
        .collect();
    if self_excluded {
        return Ok(json!({
            "available": false, "selfExcludedUntil": until.map(|u| iso::format(&u)), "ageRequired": age_required,
            "progress": progress_view(&progress), "trainers": trainers, "cards": [], "training": [],
            "notAllowed": { "photos": 0, "collections": 0 }, "active": null,
        }));
    }
    let urls = MediaUrls::for_user(p, user_id).await?;
    let (cards, not_allowed) = owned_cards(p, user_id, &urls).await?;
    let row: Option<GameRow> =
        sqlx::query_as(&format!(r#"SELECT {GAME_COLUMNS} FROM "CombatGame" WHERE "userId" = $1 AND "status" = 'ACTIVE' ORDER BY "createdAt" DESC LIMIT 1"#))
            .bind(user_id)
            .fetch_optional(&p.pool)
            .await?;
    let active = match row {
        Some(row) => {
            let g = replay_row(p, &row)?;
            game_view(p, &row, &g, &urls).await?
        }
        None => Value::Null,
    };
    Ok(json!({
        "available": !age_required, "selfExcludedUntil": null, "ageRequired": age_required, "progress": progress_view(&progress),
        "trainers": trainers, "cards": cards, "training": training_cards(), "notAllowed": not_allowed, "active": active,
    }))
}

fn unusable() -> Error {
    Error::msg(ErrorCode::INVALID_INPUT, "This card can't be used in combat.")
}

/// `startGame`: against an unlocked trainer, with 5 different cards (`p:<photoId>` / `t:<training key>`).
pub async fn start_game(p: &Platform, user_id: &str, trainer_level: i64, deck: &[String]) -> Result<Value> {
    assert_may_play(p, user_id).await?;
    rate_limit(p, &format!("combat-start:{user_id}"), STARTS_PER_HOUR, Duration::from_secs(3600)).await?;
    let trainer = trainer_of(trainer_level).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "This trainer does not exist."))?;
    if deck.len() != DECK_SIZE || deck.iter().collect::<HashSet<_>>().len() != DECK_SIZE {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick 5 different cards."));
    }
    let photo_ids: Vec<String> = deck.iter().filter_map(|r| r.strip_prefix("p:").map(str::to_string)).collect();
    let owned: Vec<(String, String, i32)> = sqlx::query_as(
        r#"SELECT ph."id", ph."seriesId", ph."number" FROM "InventoryItem" i JOIN "Photo" ph ON ph."id" = i."photoId" JOIN "Series" s ON s."id" = ph."seriesId"
           WHERE i."userId" = $1 AND i."quantity" > 0 AND i."photoId" = ANY($2) AND ph."hiddenAt" IS NULL AND ph."pendingAt" IS NULL
             AND s."status"::text IN ('LIVE', 'ARCHIVED') AND s."combatAllowedAt" IS NOT NULL"#,
    )
    .bind(user_id)
    .bind(&photo_ids)
    .fetch_all(&p.pool)
    .await?;
    let by_id: HashMap<&str, (&str, i32)> = owned.iter().map(|(id, s, n)| (id.as_str(), (s.as_str(), *n))).collect();
    let mut player = Vec::new();
    let mut stats = Vec::new();
    for r in deck {
        if let Some(key) = r.strip_prefix("t:") {
            let c = TRAINING_CARDS.iter().find(|c| c.key == key).ok_or_else(unusable)?;
            player.push(json!({ "ref": r, "kind": "training", "key": c.key, "atk": c.atk, "hp": c.hp }));
            stats.push(Stats { atk: c.atk, hp: c.hp });
            continue;
        }
        let id = r.strip_prefix("p:").ok_or_else(unusable)?;
        let (series_id, number) = *by_id.get(id).ok_or_else(unusable)?;
        let st = card_stats(series_id, i64::from(number));
        player.push(json!({ "ref": r, "kind": "photo", "photoId": id, "seriesId": series_id, "number": number, "atk": st.atk, "hp": st.hp }));
        stats.push(st);
    }
    new_game(&stats, &trainer.deck).map_err(|e| Error::msg(ErrorCode::INVALID_INPUT, e.0))?;
    let decks = json!({ "player": player, "trainer": trainer.deck.iter().map(|c| json!({ "atk": c.atk, "hp": c.hp })).collect::<Vec<_>>() });

    let now = p.now();
    let mut tx = p.pool.begin().await?;
    // One game at a time per member: the lock serialises two starts; a game left in progress is given up.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(format!("combat:{user_id}")).execute(&mut *tx).await?;
    let progress = progress_of(&mut *tx, user_id).await?;
    if trainer.level > progress.level {
        return Err(Error::msg(ErrorCode::FORBIDDEN, "Beat the previous trainer first."));
    }
    let stale = sqlx::query(r#"UPDATE "CombatGame" SET "status" = 'FORFEIT', "finishedAt" = $2, "updatedAt" = $2 WHERE "userId" = $1 AND "status" = 'ACTIVE'"#)
        .bind(user_id)
        .bind(now)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if stale > 0 {
        let current = progress_of(&mut *tx, user_id).await?;
        save_progress(&mut tx, user_id, &Progress { played: current.played + stale as i64, ..current }, now).await?;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let seed_hash = hash_combat_seed(&seed_of(p, &id)?);
    sqlx::query(
        r#"INSERT INTO "CombatGame" ("id", "userId", "trainerLevel", "rulesVersion", "seedHash", "decks", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $7)"#,
    )
    .bind(&id)
    .bind(user_id)
    .bind(trainer.level as i32)
    .bind(RULES_VERSION)
    .bind(&seed_hash)
    .bind(&decks)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let row = GameRow { id, user_id: user_id.to_string(), trainer_level: trainer.level as i32, seed_hash, decks, moves: json!([]), status: "ACTIVE".into() };
    let g = replay_row(p, &row)?;
    game_view(p, &row, &g, &MediaUrls::for_user(p, user_id).await?).await
}

/// What the member sends: a move (`ply`: moves already played) or giving up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlayInput {
    Move { ply: i64, attacker: i64, target: i64 },
    Forfeit,
}

fn status_of(o: Outcome) -> &'static str {
    match o {
        Outcome::Won => "WON",
        Outcome::Lost => "LOST",
        Outcome::Draw => "DRAW",
    }
}

/// `playMove`: the member's move and the trainer's answer, or giving up. A finished game updates the progress.
pub async fn play_move(p: &Platform, user_id: &str, game_id: &str, input: PlayInput) -> Result<Value> {
    assert_may_play(p, user_id).await?;
    rate_limit(p, &format!("combat-move:{user_id}"), MOVES_PER_MINUTE, Duration::from_secs(60)).await?;
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    // The member's combat lock first (as start_game): a game and the progress it writes never interleave with a new start.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(format!("combat:{user_id}")).execute(&mut *tx).await?;
    let locked: GameRow = sqlx::query_as(&format!(r#"SELECT {GAME_COLUMNS} FROM "CombatGame" WHERE "id" = $1 AND "userId" = $2 FOR UPDATE"#))
        .bind(game_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Error::app(ErrorCode::NOT_FOUND))?;
    if locked.status != "ACTIVE" {
        return Err(Error::msg(ErrorCode::IDEMPOTENCY_CONFLICT, "This game is over."));
    }
    let before = replay_row(p, &locked)?;
    let (after, status) = match input {
        PlayInput::Forfeit => (before, "FORFEIT"),
        PlayInput::Move { ply, attacker, target } => {
            if ply != before.moves.len() as i64 {
                return Err(Error::msg(ErrorCode::IDEMPOTENCY_CONFLICT, "This turn was already played."));
            }
            let after = play_turn(&before, attacker, target, &seed_of(p, &locked.id)?).map_err(|_| Error::msg(ErrorCode::INVALID_INPUT, "This move is not allowed."))?;
            let status = after.outcome.map(status_of).unwrap_or("ACTIVE");
            (after, status)
        }
    };
    let finished_at = (status != "ACTIVE").then_some(now);
    let moves = serde_json::to_value(&after.moves).map_err(|e| Error::internal(e.to_string()))?;
    sqlx::query(r#"UPDATE "CombatGame" SET "moves" = $2, "status" = $3::"CombatStatus", "finishedAt" = $4, "updatedAt" = $5 WHERE "id" = $1"#)
        .bind(&locked.id)
        .bind(&moves)
        .bind(status)
        .bind(finished_at)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    let mut reward = Value::Null;
    if status != "ACTIVE" {
        let cards_lost = after.hp[0].iter().filter(|h| **h == 0).count();
        let finish = if status == "FORFEIT" { Finish::Forfeit } else { Finish::Outcome(after.outcome.expect("finished")) };
        let change = progress_after(&progress_of(&mut *tx, user_id).await?, locked.trainer_level.into(), finish, cards_lost);
        save_progress(&mut tx, user_id, &change.progress, now).await?;
        reward = json!({
            "badges": change.earned.iter().map(|k| json!({ "key": k, "name": BADGES.iter().find(|b| b.key == *k).map(|b| b.name).unwrap_or(k) })).collect::<Vec<_>>(),
            "levelUp": change.level_up.map(|l| json!({ "level": l, "trainer": trainer_of(l).map(|t| t.name) })),
        });
    }
    tx.commit().await?;
    let row = GameRow { moves, status: status.to_string(), ..locked };
    let view = game_view(p, &row, &after, &MediaUrls::for_user(p, user_id).await?).await?;
    Ok(json!({ "game": view, "reward": reward, "progress": progress_view(&progress_of(&p.pool, user_id).await?) }))
}
