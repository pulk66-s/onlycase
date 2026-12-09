//! Card combat, version 1: the pure, deterministic engine (port of `src/lib/combat/engine.ts`, keep both in step).
//!
//! - Every card is worth [`CARD_POINTS`] points, split between attack (ATK) and hit points (PV) by a public hash of the
//!   photo ([`card_stats`]): the same photo has the same profile for everyone, whatever its rarity or a foil copy.
//! - Two decks of [`DECK_SIZE`] cards. The member plays first. The target loses the attacker's ATK; if it survives, it
//!   strikes back. A card at 0 PV is « hors jeu » for this game only. A side wins once every card of the other side is out;
//!   after [`MAX_TURNS`] turns each, the higher total of PV left wins (equal totals: a draw).
//! - No randomness but the trainer's exact ties, broken by the game's own combat seed (never a draw seed).
//! - The server replays every game from its decks and full move log ([`replay`]): an illegal or altered move is refused.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const RULES_VERSION: &str = "combat-v1";
pub const DECK_SIZE: usize = 5;
pub const CARD_POINTS: i64 = 10;
/// Turns per side.
pub const MAX_TURNS: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stats {
    pub atk: i64,
    pub hp: i64,
}

/// 0: the member, 1: the trainer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Move {
    pub side: u8,
    pub attacker: i64,
    pub target: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveEvent {
    pub side: u8,
    pub attacker: i64,
    pub target: i64,
    pub damage: i64,
    pub riposte: i64,
    pub target_out: bool,
    pub attacker_out: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Won,
    Lost,
    Draw,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Outcome::Won => "won",
            Outcome::Lost => "lost",
            Outcome::Draw => "draw",
        }
    }
}

/// `CombatRuleError`: a move or a deck the rules don't allow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleError(pub &'static str);

fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn hmac(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key");
    m.update(msg);
    m.finalize().into_bytes().into()
}

/// `cardStats`: h = SHA-256("combat-v1:" + seriesId + ":" + number) as a 256-bit integer, ATK = 2 + (h mod 5), PV = 2 × (10 − ATK).
pub fn card_stats(series_id: &str, number: i64) -> Stats {
    let h = sha256(format!("{RULES_VERSION}:{series_id}:{number}").as_bytes());
    let m = h.iter().fold(0i64, |acc, b| (acc * 256 + i64::from(*b)) % 5);
    let atk = 2 + m;
    Stats { atk, hp: 2 * (CARD_POINTS - atk) }
}

/// `pointsOf`: ATK + PV / 2.
pub fn points_of(s: Stats) -> i64 {
    s.atk + s.hp / 2
}

pub struct TrainingCard {
    pub key: &'static str,
    pub name: &'static str,
    pub atk: i64,
    pub hp: i64,
}

/// Generic training cards (illustrations): they complete any deck.
pub const TRAINING_CARDS: [TrainingCard; 5] = [
    TrainingCard { key: "rempart", name: "Rampart", atk: 2, hp: 16 },
    TrainingCard { key: "garde", name: "Guard", atk: 3, hp: 14 },
    TrainingCard { key: "equilibre", name: "Balance", atk: 4, hp: 12 },
    TrainingCard { key: "elan", name: "Momentum", atk: 5, hp: 10 },
    TrainingCard { key: "eclair", name: "Lightning", atk: 6, hp: 8 },
];

pub struct Trainer {
    pub level: i64,
    pub key: &'static str,
    pub name: &'static str,
    pub deck: [Stats; 5],
}

const fn s(atk: i64, hp: i64) -> Stats {
    Stats { atk, hp }
}

/// The three trainers, levels 1 to 3, with decks worth 45, 50 and 55 points.
pub const TRAINERS: [Trainer; 3] = [
    Trainer { level: 1, key: "capucine", name: "Capucine", deck: [s(2, 14), s(3, 12), s(4, 10), s(5, 8), s(3, 12)] },
    Trainer { level: 2, key: "basile", name: "Basile", deck: [s(2, 16), s(3, 14), s(4, 12), s(5, 10), s(6, 8)] },
    Trainer { level: 3, key: "ines", name: "Inès", deck: [s(3, 16), s(4, 14), s(5, 12), s(6, 10), s(7, 8)] },
];
pub const MAX_LEVEL: i64 = 3;

pub fn trainer_of(level: i64) -> Option<&'static Trainer> {
    TRAINERS.iter().find(|t| t.level == level)
}

/// `combatSeed`: HMAC-SHA256(server key, "combat-v1|" + gameId), hex. Its own label, never "onlycase-server-seed:".
pub fn combat_seed(key: &str, game_id: &str) -> String {
    hex::encode(hmac(key.as_bytes(), format!("{RULES_VERSION}|{game_id}").as_bytes()))
}

pub fn hash_combat_seed(seed: &str) -> String {
    hex::encode(sha256(seed.as_bytes()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Game {
    pub decks: [Vec<Stats>; 2],
    pub hp: [Vec<i64>; 2],
    pub moves: Vec<Move>,
    pub events: Vec<MoveEvent>,
    pub outcome: Option<Outcome>,
}

pub fn new_game(player: &[Stats], trainer: &[Stats]) -> Result<Game, RuleError> {
    for deck in [player, trainer] {
        if deck.len() != DECK_SIZE {
            return Err(RuleError("A deck has 5 cards."));
        }
        if deck.iter().any(|c| c.atk < 1 || c.hp < 1) {
            return Err(RuleError("Invalid card."));
        }
    }
    Ok(Game {
        decks: [player.to_vec(), trainer.to_vec()],
        hp: [player.iter().map(|c| c.hp).collect(), trainer.iter().map(|c| c.hp).collect()],
        moves: Vec::new(),
        events: Vec::new(),
        outcome: None,
    })
}

/// `sideToMove`.
pub fn side_to_move(g: &Game) -> u8 {
    (g.moves.len() % 2) as u8
}

/// `turnOf`: turns the member has played.
pub fn turn_of(g: &Game) -> usize {
    g.moves.len().div_ceil(2)
}

/// `applyMove`.
pub fn apply_move(g: &Game, mv: Move) -> Result<Game, RuleError> {
    if g.outcome.is_some() {
        return Err(RuleError("The game is over."));
    }
    if mv.side != side_to_move(g) {
        return Err(RuleError("Not this side's turn."));
    }
    let me = mv.side as usize;
    let them = 1 - me;
    let ok = |i: i64, n: usize| i >= 0 && (i as usize) < n;
    if !ok(mv.attacker, g.hp[me].len()) || !ok(mv.target, g.hp[them].len()) {
        return Err(RuleError("No such card."));
    }
    let (a, t) = (mv.attacker as usize, mv.target as usize);
    if g.hp[me][a] <= 0 {
        return Err(RuleError("This card is out of play."));
    }
    if g.hp[them][t] <= 0 {
        return Err(RuleError("The target is out of play."));
    }
    let mut hp = g.hp.clone();
    let damage = g.decks[me][a].atk;
    hp[them][t] = (hp[them][t] - damage).max(0);
    let target_out = hp[them][t] == 0;
    let mut riposte = 0;
    if !target_out {
        riposte = g.decks[them][t].atk;
        hp[me][a] = (hp[me][a] - riposte).max(0);
    }
    let attacker_out = !target_out && hp[me][a] == 0;
    let mut moves = g.moves.clone();
    moves.push(mv);
    let mut events = g.events.clone();
    events.push(MoveEvent { side: mv.side, attacker: mv.attacker, target: mv.target, damage, riposte, target_out, attacker_out });
    let alive = |v: &Vec<i64>| v.iter().any(|h| *h > 0);
    let outcome = if !alive(&hp[1]) {
        Some(Outcome::Won)
    } else if !alive(&hp[0]) {
        Some(Outcome::Lost)
    } else if moves.len() >= 2 * MAX_TURNS {
        let (x, y): (i64, i64) = (hp[0].iter().sum(), hp[1].iter().sum());
        Some(if x > y { Outcome::Won } else if x < y { Outcome::Lost } else { Outcome::Draw })
    } else {
        None
    };
    Ok(Game { decks: g.decks.clone(), hp, moves, events, outcome })
}

/// `tieBreak`: HMAC-SHA256(seed, "tie:" + ply), first 4 bytes big-endian, modulo n.
pub fn tie_break(seed: &str, ply: usize, n: usize) -> usize {
    if n <= 1 {
        return 0;
    }
    let h = hmac(seed.as_bytes(), format!("tie:{ply}").as_bytes());
    (u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as usize) % n
}

/// `trainerMove`: knock out if possible (most dangerous target, weakest card able to); else strike the card that strikes
/// back the least, with a card surviving the riposte if possible, the strongest. Exact ties: [`tie_break`].
pub fn trainer_move(g: &Game, seed: &str) -> Result<Move, RuleError> {
    if g.outcome.is_some() || side_to_move(g) != 1 {
        return Err(RuleError("Not the trainer's turn."));
    }
    let (mine, theirs) = (&g.decks[1], &g.decks[0]);
    let mut best: Vec<([i64; 4], Move)> = Vec::new();
    for a in 0..mine.len() {
        if g.hp[1][a] <= 0 {
            continue;
        }
        for t in 0..theirs.len() {
            if g.hp[0][t] <= 0 {
                continue;
            }
            let knocks_out = mine[a].atk >= g.hp[0][t];
            let survives = mine[a].atk >= g.hp[0][t] || g.hp[1][a] > theirs[t].atk;
            let score = if knocks_out { [1, theirs[t].atk, -mine[a].atk, 0] } else { [0, -theirs[t].atk, i64::from(survives), mine[a].atk] };
            let mv = Move { side: 1, attacker: a as i64, target: t as i64 };
            match best.first().map(|b| score.cmp(&b.0)) {
                None | Some(std::cmp::Ordering::Greater) => best = vec![(score, mv)],
                Some(std::cmp::Ordering::Equal) => best.push((score, mv)),
                Some(std::cmp::Ordering::Less) => {}
            }
        }
    }
    Ok(best[tie_break(seed, g.moves.len(), best.len())].1)
}

/// `playTurn`: the member's move, then (unless the game ended) the trainer's answer.
pub fn play_turn(g: &Game, attacker: i64, target: i64, seed: &str) -> Result<Game, RuleError> {
    let after = apply_move(g, Move { side: 0, attacker, target })?;
    if after.outcome.is_some() {
        return Ok(after);
    }
    let answer = trainer_move(&after, seed)?;
    apply_move(&after, answer)
}

/// `replay`: every member move must be legal, every trainer move exactly what its rules choose.
pub fn replay(player: &[Stats], trainer: &[Stats], moves: &[Move], seed: &str) -> Result<Game, RuleError> {
    let mut g = new_game(player, trainer)?;
    for m in moves {
        if m.side == 1 {
            let expected = trainer_move(&g, seed)?;
            if m.attacker != expected.attacker || m.target != expected.target {
                return Err(RuleError("The trainer's move does not follow its rules."));
            }
        }
        g = apply_move(&g, *m)?;
    }
    Ok(g)
}

/* ---------- Rewards: badges and trainer levels only ---------- */

pub struct Badge {
    pub key: &'static str,
    pub name: &'static str,
}

pub const BADGES: [Badge; 6] = [
    Badge { key: "first-win", name: "First steps" },
    Badge { key: "trainer-1", name: "Capucine's badge" },
    Badge { key: "trainer-2", name: "Basile's badge" },
    Badge { key: "trainer-3", name: "Inès's badge" },
    Badge { key: "untouched", name: "Not a card lost" },
    Badge { key: "ten-wins", name: "Loyal" },
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub level: i64,
    pub wins: i64,
    pub played: i64,
    pub badges: Vec<String>,
}

impl Progress {
    pub fn new() -> Self {
        Self { level: 1, wins: 0, played: 0, badges: Vec::new() }
    }
}

impl Default for Progress {
    fn default() -> Self {
        Self::new()
    }
}

/// How a finished game ended, for [`progress_after`]: an outcome, or given up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Finish {
    Outcome(Outcome),
    Forfeit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgressChange {
    pub progress: Progress,
    pub earned: Vec<&'static str>,
    pub level_up: Option<i64>,
}

/// `progressAfter`: one more game; on a win, one more win, its badges and the next trainer. Nothing else.
pub fn progress_after(p: &Progress, trainer_level: i64, finish: Finish, cards_lost: usize) -> ProgressChange {
    let mut next = Progress { played: p.played + 1, ..p.clone() };
    let mut earned = Vec::new();
    let mut level_up = None;
    if finish == Finish::Outcome(Outcome::Won) {
        next.wins = p.wins + 1;
        let mut add = |k: &'static str| {
            if !next.badges.iter().any(|b| b == k) {
                next.badges.push(k.to_string());
                earned.push(k);
            }
        };
        add("first-win");
        if let Some(b) = BADGES.iter().find(|b| b.key == format!("trainer-{trainer_level}")) {
            add(b.key);
        }
        if cards_lost == 0 {
            add("untouched");
        }
        if p.wins + 1 >= 10 {
            add("ten-wins");
        }
        let unlocked = MAX_LEVEL.min(trainer_level + 1);
        if unlocked > p.level {
            next.level = unlocked;
            level_up = Some(unlocked);
        }
    }
    ProgressChange { progress: next, earned, level_up }
}
