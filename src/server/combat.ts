import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import {
  BADGES, cardStats, combatSeed, CombatRuleError, DECK_SIZE, hashCombatSeed, MAX_TURNS, newGame, NEW_PROGRESS, playTurn, progressAfter, replay,
  RULES_VERSION, TRAINERS, trainerOf, TRAINING_CARDS, turnOf, type Game, type Move, type Outcome, type Progress, type Stats,
} from "@/lib/combat/engine";
import { mediaKindOf } from "@/lib/media";
import { parseTiers } from "@/lib/rarity";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { assertAgeVerified, isEnabled } from "./flags";
import { mediaUrls, type MediaUrls } from "./media-url";
import { rateLimit } from "./ratelimit";
import { masterKey } from "./seeds";

/**
 * Card combat, solo against three trainers (src/lib/combat/engine.ts holds the rules). The server holds the game: the browser
 * sends one move at a time, the server replays the whole log, applies the move and the trainer's answer, and says who won.
 *
 * Guardrails, so combat stays a game of strategy around the collection and never a game of chance or of money:
 * - no stake and no entry cost; nothing of value is ever won: only badges and trainer levels (CombatProgress);
 * - stats come from a public hash of the photo, the same for everyone, whatever the rarity or a foil copy;
 * - only photos the member owns, of collections whose creator allowed combat (Series.combatAllowedAt), not taken down,
 *   not awaiting review; training cards (illustrations) complete any deck;
 * - unavailable during a self-exclusion, to adults only (while `ageVerification` is on), behind the `combat` flag;
 * - the game's seed (only for exact ties of the trainer) is its own, never a draw seed.
 */
const PLAYABLE_SERIES = ["LIVE", "ARCHIVED"] as const;
export const STARTS_PER_HOUR = 60;
export const MOVES_PER_MINUTE = 120;

const SELF_EXCLUDED_MESSAGE = "Card combat is paused during your self-exclusion. Your collection stays as it is.";

/** A card of the member's deck, frozen in the game: a photo (by id, with its stats) or a training card. */
type DeckCard = Stats & ({ ref: string; kind: "photo"; photoId: string; seriesId: string; number: number } | { ref: string; kind: "training"; key: string });
type Decks = { player: DeckCard[]; trainer: Stats[] };

const photoRef = (photoId: string) => `p:${photoId}`;
const trainingRef = (key: string) => `t:${key}`;

const isSelfExcluded = (until: Date | null) => !!until && until.getTime() > Date.now();

async function member(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { ageVerifiedAt: true, selfExcludedUntil: true } });
  if (!u) throw new AppError("UNAUTHENTICATED");
  return u;
}

/** Refuses a self-excluded member (with a calm, combat-specific message) and, while age verification is on, a minor. */
async function assertMayPlay(userId: string) {
  const u = await member(userId);
  if (isSelfExcluded(u.selfExcludedUntil)) throw new AppError("SELF_EXCLUDED", SELF_EXCLUDED_MESSAGE);
  await assertAgeVerified(u.ageVerifiedAt);
}

/** Photos that may enter a deck: owned, of a collection allowed in combat and still public, not taken down, not in review. */
const playablePhoto = { hiddenAt: null, pendingAt: null, series: { status: { in: [...PLAYABLE_SERIES] }, combatAllowedAt: { not: null } } } satisfies Prisma.PhotoWhereInput;

const photoSelect = { id: true, number: true, title: true, rarity: true, storageKey: true, seriesId: true, series: { select: { slug: true, title: true, rarities: true } } } as const;
type PhotoRow = Prisma.PhotoGetPayload<{ select: typeof photoSelect }>;

/** A photo card as the member sees it: like in Collection (thumbnail, rarity colour, a foil shine), plus its stats. */
function photoCard(urls: MediaUrls, p: PhotoRow, foil: boolean) {
  const tier = parseTiers(p.series.rarities).find((t) => t.key === p.rarity);
  const kind = mediaKindOf(p.storageKey);
  return {
    ref: photoRef(p.id), kind: "photo" as const, photoId: p.id, number: p.number, title: p.title, mediaKind: kind,
    series: { slug: p.series.slug, title: p.series.title },
    rarity: { label: tier?.label ?? p.rarity, color: tier?.color ?? "#9aa5b1" },
    /** Purely visual: a foil copy has the same stats. */
    foil,
    thumbUrl: kind === "image" ? urls.photo(p.id, "thumb") : null,
    ...cardStats(p.seriesId, p.number),
  };
}
export type CombatPhotoCard = ReturnType<typeof photoCard>;

const trainingCards = () => TRAINING_CARDS.map((c) => ({ ref: trainingRef(c.key), kind: "training" as const, key: c.key, name: c.name, atk: c.atk, hp: c.hp }));

/** The member's owned photos usable in combat, and how many owned photos (and collections) are not, because of consent. */
async function ownedCards(userId: string, urls: MediaUrls) {
  const items = await prisma.inventoryItem.findMany({
    where: { userId, quantity: { gt: 0 }, photo: { hiddenAt: null, pendingAt: null } },
    select: { foils: true, photo: { select: { ...photoSelect, series: { select: { slug: true, title: true, rarities: true, status: true, combatAllowedAt: true } } } } },
    orderBy: [{ photo: { seriesId: "asc" } }, { photo: { number: "asc" } }],
  });
  const playable = items.filter((i) => (PLAYABLE_SERIES as readonly string[]).includes(i.photo.series.status) && i.photo.series.combatAllowedAt !== null);
  const notAllowed = items.filter((i) => (PLAYABLE_SERIES as readonly string[]).includes(i.photo.series.status) && i.photo.series.combatAllowedAt === null);
  return {
    cards: playable.map((i) => photoCard(urls, i.photo, i.foils > 0)),
    notAllowed: { photos: notAllowed.length, collections: new Set(notAllowed.map((i) => i.photo.seriesId)).size },
  };
}

async function progressOf(db: Pick<Tx, "combatProgress">, userId: string): Promise<Progress> {
  const p = await db.combatProgress.findUnique({ where: { userId } });
  return p ? { level: p.level, wins: p.wins, played: p.played, badges: p.badges } : { ...NEW_PROGRESS, badges: [] };
}

const progressView = (p: Progress) => ({
  level: p.level, wins: p.wins, played: p.played,
  badges: BADGES.map((b) => ({ key: b.key, name: b.name, earned: p.badges.includes(b.key) })),
});

/* ---------- Games ---------- */

const readDecks = (json: Prisma.JsonValue) => json as unknown as Decks;
const readMoves = (json: Prisma.JsonValue) => json as unknown as Move[];
const seedOf = (gameId: string) => combatSeed(masterKey(), gameId);
type GameRow = { id: string; userId: string; trainerLevel: number; seedHash: string; decks: Prisma.JsonValue; moves: Prisma.JsonValue; status: string; createdAt: Date; finishedAt: Date | null };

/** Replays a stored game (refusing a log that does not follow the rules: it would mean the row was altered). */
function replayRow(row: GameRow): Game {
  const decks = readDecks(row.decks);
  try {
    return replay(decks.player, decks.trainer, readMoves(row.moves), seedOf(row.id));
  } catch (e) {
    if (e instanceof CombatRuleError) throw new AppError("INVALID_INPUT", "This game can't be replayed: it was altered.");
    throw e;
  }
}

/** What the screen shows of a game: both sides with their PV left, the log, and the seed once the game is over. */
async function gameView(row: GameRow, game: Game, urls: MediaUrls) {
  const decks = readDecks(row.decks);
  const trainer = trainerOf(row.trainerLevel)!;
  const photoIds = decks.player.flatMap((c) => (c.kind === "photo" ? [c.photoId] : []));
  const [photos, held] = await Promise.all([
    // Still showable: not taken down, not in review, collection still public and still allowed in combat.
    prisma.photo.findMany({ where: { id: { in: photoIds }, ...playablePhoto }, select: photoSelect }),
    prisma.inventoryItem.findMany({ where: { userId: row.userId, photoId: { in: photoIds } }, select: { photoId: true, quantity: true, foils: true } }),
  ]);
  const byId = new Map(photos.map((p) => [p.id, p]));
  const holding = new Map(held.map((h) => [h.photoId, h]));
  const training = new Map<string, { name: string }>(TRAINING_CARDS.map((c) => [c.key, c]));
  const finished = row.status !== "ACTIVE";
  return {
    id: row.id, status: row.status, rulesVersion: RULES_VERSION,
    trainer: { level: trainer.level, key: trainer.key, name: trainer.name },
    turn: turnOf(game), maxTurns: MAX_TURNS, ply: game.moves.length,
    seedHash: row.seedHash, seed: finished ? seedOf(row.id) : null,
    player: decks.player.map((c, i) => {
      const base = { ref: c.ref, atk: c.atk, maxHp: c.hp, hp: game.hp[0][i] };
      if (c.kind === "training") return { ...base, kind: "training" as const, key: c.key, name: training.get(c.key)?.name ?? c.key, photo: null };
      const p = byId.get(c.photoId);
      const h = holding.get(c.photoId);
      // The photo (thumbnail, title, collection, number) only while the member still owns it and it can still be played: it
      // may have been traded, taken down, sent to review, or its creator may have withdrawn consent since the game started.
      // The card keeps its frozen stats either way, so the game can finish.
      const photo = p && h && h.quantity > 0 ? photoCard(urls, p, h.foils > 0) : null;
      return { ...base, kind: "photo" as const, key: null, name: photo ? `n°${photo.number}` : "?", photo };
    }),
    opponent: decks.trainer.map((c, i) => ({ atk: c.atk, maxHp: c.hp, hp: game.hp[1][i] })),
    log: game.events,
    outcome: (row.status === "FORFEIT" ? "forfeit" : game.outcome) as Outcome | "forfeit" | null,
  };
}
export type CombatGameView = Awaited<ReturnType<typeof gameView>>;

const activeGameRow = (userId: string) => prisma.combatGame.findFirst({ where: { userId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } });

/** Everything the combat screen needs: whether the member may play, their progress, trainers, cards, and the game in progress. */
export async function getCombat(userId: string) {
  const u = await member(userId);
  const selfExcluded = isSelfExcluded(u.selfExcludedUntil);
  const ageRequired = !u.ageVerifiedAt && (await isEnabled("ageVerification"));
  const progress = await progressOf(prisma, userId);
  const trainers = TRAINERS.map((t) => ({
    level: t.level, key: t.key, name: t.name, points: t.deck.reduce((a, c) => a + c.atk + c.hp / 2, 0),
    unlocked: t.level <= progress.level, beaten: progress.badges.includes(`trainer-${t.level}`),
  }));
  if (selfExcluded) {
    // Nothing else while excluded: a calm message, no cards, no game.
    return { available: false as const, selfExcludedUntil: u.selfExcludedUntil!.toISOString(), ageRequired, progress: progressView(progress), trainers, cards: [], training: [], notAllowed: { photos: 0, collections: 0 }, active: null };
  }
  const urls = await mediaUrls(userId);
  const { cards, notAllowed } = await ownedCards(userId, urls);
  const row = await activeGameRow(userId);
  return {
    available: !ageRequired, selfExcludedUntil: null, ageRequired, progress: progressView(progress), trainers, cards, training: trainingCards(), notAllowed,
    active: row ? await gameView(row, replayRow(row), urls) : null,
  };
}

/** Starts a game against a trainer the member has unlocked, with 5 different cards (photos and/or training cards). */
export async function startGame(userId: string, input: { trainer: number; deck: string[] }) {
  await assertMayPlay(userId);
  await rateLimit(`combat-start:${userId}`, STARTS_PER_HOUR, 3_600_000);
  const trainer = trainerOf(input.trainer);
  if (!trainer) throw new AppError("INVALID_INPUT", "This trainer does not exist.");
  if (input.deck.length !== DECK_SIZE || new Set(input.deck).size !== DECK_SIZE) throw new AppError("INVALID_INPUT", "Pick 5 different cards.");

  const photoIds = input.deck.filter((r) => r.startsWith("p:")).map((r) => r.slice(2));
  const owned = await prisma.inventoryItem.findMany({
    where: { userId, quantity: { gt: 0 }, photoId: { in: photoIds }, photo: playablePhoto },
    select: { photo: { select: { id: true, seriesId: true, number: true } } },
  });
  const byId = new Map(owned.map((o) => [o.photo.id, o.photo]));
  const player: DeckCard[] = input.deck.map((ref) => {
    if (ref.startsWith("t:")) {
      const c = TRAINING_CARDS.find((x) => x.key === ref.slice(2));
      if (!c) throw new AppError("INVALID_INPUT", "This card can't be used in combat.");
      return { ref, kind: "training", key: c.key, atk: c.atk, hp: c.hp };
    }
    const p = ref.startsWith("p:") ? byId.get(ref.slice(2)) : undefined;
    if (!p) throw new AppError("INVALID_INPUT", "This card can't be used in combat.");
    return { ref, kind: "photo", photoId: p.id, seriesId: p.seriesId, number: p.number, ...cardStats(p.seriesId, p.number) };
  });
  const decks: Decks = { player, trainer: trainer.deck.map((c) => ({ atk: c.atk, hp: c.hp })) };
  newGame(player, decks.trainer); // validates both decks

  const row = await prisma.$transaction(async (tx) => {
    // One game at a time per member: the lock serialises two starts; a game left in progress is given up (nothing is lost).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`combat:${userId}`}))`;
    const progress = await progressOf(tx, userId);
    if (trainer.level > progress.level) throw new AppError("FORBIDDEN", "Beat the previous trainer first.");
    // Only games still in progress: a game playMove has just finished keeps its result (and its progress).
    const { count } = await tx.combatGame.updateMany({ where: { userId, status: "ACTIVE" }, data: { status: "FORFEIT", finishedAt: new Date() } });
    if (count) {
      const now = await progressOf(tx, userId);
      await saveProgress(tx, userId, { ...now, played: now.played + count });
    }
    const id = randomUUID();
    return tx.combatGame.create({ data: { id, userId, trainerLevel: trainer.level, rulesVersion: RULES_VERSION, seedHash: hashCombatSeed(seedOf(id)), decks: decks as unknown as Prisma.InputJsonValue } });
  });
  return gameView(row, replayRow(row), await mediaUrls(userId));
}

async function saveProgress(tx: Pick<Tx, "combatProgress">, userId: string, p: Progress) {
  const data = { level: p.level, wins: p.wins, played: p.played, badges: p.badges };
  await tx.combatProgress.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

const STATUS_OF: Record<Outcome, "WON" | "LOST" | "DRAW"> = { won: "WON", lost: "LOST", draw: "DRAW" };

/**
 * Plays the member's move (`ply`: the number of moves already played, so a retried request can't play twice) and the
 * trainer's answer; or gives up. A finished game updates the progress: badges and level on a win, nothing else ever.
 */
export async function playMove(userId: string, gameId: string, input: { ply: number; attacker: number; target: number } | { forfeit: true }) {
  await assertMayPlay(userId);
  await rateLimit(`combat-move:${userId}`, MOVES_PER_MINUTE, 60_000);
  const out = await prisma.$transaction(async (tx) => {
    // The member's combat lock first (as startGame): a game and the progress it writes never interleave with a new start.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`combat:${userId}`}))`;
    const [locked] = await tx.$queryRaw<GameRow[]>`
      SELECT "id", "userId", "trainerLevel", "seedHash", "decks", "moves", "status"::text AS "status", "createdAt", "finishedAt"
      FROM "CombatGame" WHERE "id" = ${gameId} AND "userId" = ${userId} FOR UPDATE`;
    if (!locked) throw new AppError("NOT_FOUND");
    if (locked.status !== "ACTIVE") throw new AppError("IDEMPOTENCY_CONFLICT", "This game is over.");
    const before = replayRow(locked);
    let after: Game;
    let status: "ACTIVE" | "WON" | "LOST" | "DRAW" | "FORFEIT";
    if ("forfeit" in input) {
      after = before;
      status = "FORFEIT";
    } else {
      if (input.ply !== before.moves.length) throw new AppError("IDEMPOTENCY_CONFLICT", "This turn was already played.");
      try {
        after = playTurn(before, { attacker: input.attacker, target: input.target }, seedOf(locked.id));
      } catch (e) {
        if (e instanceof CombatRuleError) throw new AppError("INVALID_INPUT", "This move is not allowed.");
        throw e;
      }
      status = after.outcome ? STATUS_OF[after.outcome] : "ACTIVE";
    }
    const finishedAt = status === "ACTIVE" ? null : new Date();
    const row = await tx.combatGame.update({
      where: { id: locked.id },
      data: { moves: after.moves as unknown as Prisma.InputJsonValue, status, finishedAt },
    });
    let reward: { earned: string[]; levelUp: number | null } | null = null;
    if (status !== "ACTIVE") {
      const cardsLost = after.hp[0].filter((v) => v === 0).length;
      const r = progressAfter(await progressOf(tx, userId), { trainerLevel: locked.trainerLevel, outcome: status === "FORFEIT" ? "forfeit" : after.outcome!, cardsLost });
      await saveProgress(tx, userId, r.progress);
      reward = { earned: r.earned, levelUp: r.levelUp };
    }
    return { row, after, reward };
  });
  const view = await gameView(out.row, out.after, await mediaUrls(userId));
  return {
    game: view,
    reward: out.reward && {
      badges: out.reward.earned.map((k) => ({ key: k, name: BADGES.find((b) => b.key === k)!.name })),
      levelUp: out.reward.levelUp && { level: out.reward.levelUp, trainer: trainerOf(out.reward.levelUp)!.name },
    },
    progress: progressView(await progressOf(prisma, userId)),
  };
}
