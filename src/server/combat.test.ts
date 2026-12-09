import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/combat/route";
import { POST as START } from "@/app/api/combat/games/route";
import { POST as MOVE } from "@/app/api/combat/games/[id]/route";
import { cardStats, combatSeed, hashCombatSeed, newGame, playTurn, replay, TRAINERS, type Move } from "@/lib/combat/engine";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { getCombat, playMove, startGame } from "./combat";
import { updateSeries } from "./creator";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { setFlag } from "./flags";
import { masterKey } from "./seeds";
import { createSession } from "./session";
import { createUser } from "./users";

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

let seriesId: string, creatorUserId: string, photos: { id: string; number: number }[], alice: string, admin: string;
const newUser = async (name: string, extra: object = {}) => (await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date(), ...extra })).id;
const give = (userId: string, photoId: string, quantity = 1, foils = 0) =>
  prisma.inventoryItem.upsert({ where: { userId_photoId: { userId, photoId } }, create: { userId, photoId, quantity, foils, source: "DRAW" }, update: { quantity, foils } });
const allow = (on = true) => prisma.series.update({ where: { id: seriesId }, data: { combatAllowedAt: on ? new Date() : null } });
const TRAINING = ["t:rempart", "t:garde", "t:equilibre", "t:elan", "t:eclair"];

/** Plays a game to its end: always the member's first card in play on the trainer's first card in play. */
async function playOut(userId: string, gameId: string) {
  for (let i = 0; i < 30; i++) {
    const g = (await getCombat(userId)).active;
    if (!g || g.id !== gameId) break;
    const r = await playMove(userId, gameId, { ply: g.ply, attacker: g.player.findIndex((f) => f.hp > 0), target: g.opponent.findIndex((f) => f.hp > 0) });
    if (r.game.status !== "ACTIVE") return r;
  }
  throw new Error("the game did not end");
}

beforeEach(async () => {
  await resetDb();
  sessionToken = undefined;
  const demo = await createDemoSeries();
  seriesId = demo.series.id;
  creatorUserId = demo.creator.userId;
  photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" }, select: { id: true, number: true } });
  alice = await newUser("alice");
  admin = (await prisma.user.create({ data: { email: "admin@test.local", username: "admin", role: "ADMIN" } })).id;
  await setFlag(admin, "combat", true);
});

describe("combat: the flag", () => {
  it("is off by default: every endpoint answers 503 while it is off", async () => {
    await setFlag(admin, "combat", false);
    sessionToken = (await createSession(alice)).token;
    const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const r1 = await GET(new Request("http://app.test/api/combat"), undefined);
    const r2 = await START(new Request("http://app.test/api/combat/games", post({ trainer: 1, deck: TRAINING })), undefined);
    const r3 = await MOVE(new Request("http://app.test/api/combat/games/x", post({ forfeit: true })), { params: Promise.resolve({ id: "x" }) });
    for (const r of [r1, r2, r3]) {
      expect(r.status).toBe(503);
      expect((await r.json()).error.code).toBe("FEATURE_DISABLED");
    }
    expect(await prisma.featureFlag.findUnique({ where: { key: "combat" } })).toMatchObject({ enabled: false });
  });

  it("flag on: session only (401 without one), then the screen and a game through the routes", async () => {
    const r0 = await GET(new Request("http://app.test/api/combat"), undefined);
    expect(r0.status).toBe(401);
    await prisma.user.update({ where: { id: alice }, data: { emailVerifiedAt: new Date() } });
    sessionToken = (await createSession(alice)).token;
    const r1 = await GET(new Request("http://app.test/api/combat"), undefined);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ available: true, progress: { level: 1, wins: 0 }, cards: [], active: null });
    const r2 = await START(new Request("http://app.test/api/combat/games", { method: "POST", body: JSON.stringify({ trainer: 1, deck: TRAINING }) }), undefined);
    const g = await r2.json();
    expect(r2.status).toBe(200);
    const r3 = await MOVE(new Request(`http://app.test/api/combat/games/${g.id}`, { method: "POST", body: JSON.stringify({ ply: 0, attacker: 0, target: 9 }) }), { params: Promise.resolve({ id: g.id }) });
    expect(r3.status).toBe(400);
  });
});

describe("combat: creator consent", () => {
  it("a collection not allowed gives no playable card, and its photos can't enter a deck", async () => {
    for (const p of photos.slice(0, 3)) await give(alice, p.id);
    const view = await getCombat(alice);
    expect(view.cards).toEqual([]);
    expect(view.notAllowed).toEqual({ photos: 3, collections: 1 });
    await expect(startGame(alice, { trainer: 1, deck: [`p:${photos[0].id}`, ...TRAINING.slice(0, 4)] })).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await allow();
    const allowed = await getCombat(alice);
    expect(allowed.cards.map((c) => c.photoId)).toEqual(photos.slice(0, 3).map((p) => p.id));
    expect(allowed.notAllowed).toEqual({ photos: 0, collections: 0 });
    const g = await startGame(alice, { trainer: 1, deck: [`p:${photos[0].id}`, ...TRAINING.slice(0, 4)] });
    expect(g.player[0]).toMatchObject({ kind: "photo", ...{ atk: cardStats(seriesId, photos[0].number).atk } });

    // Withdrawn: out of new decks; the game already started goes on, nothing is lost.
    await allow(false);
    expect((await getCombat(alice)).cards).toEqual([]);
    await expect(startGame(alice, { trainer: 1, deck: [`p:${photos[1].id}`, ...TRAINING.slice(0, 4)] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await prisma.inventoryItem.count({ where: { userId: alice } })).toBe(3);
  });

  it("only the creator of the collection switches it, from the studio", async () => {
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).combatAllowedAt).toBeNull();
    await expect(updateSeries(alice, seriesId, { combatAllowed: true })).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
    const other = await createDemoSeries({ suffix: "-2" });
    await expect(updateSeries(other.creator.userId, seriesId, { combatAllowed: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).combatAllowedAt).toBeNull();
    await updateSeries(creatorUserId, seriesId, { combatAllowed: true });
    const at = (await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).combatAllowedAt;
    expect(at).toBeInstanceOf(Date);
    await updateSeries(creatorUserId, seriesId, { combatAllowed: true, title: "Golden Hour" }); // unchanged: the date stays
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).combatAllowedAt).toEqual(at);
    await updateSeries(creatorUserId, seriesId, { combatAllowed: false });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).combatAllowedAt).toBeNull();
  });

  it("records every real switch of the consent: collection, creator, who acted, on/off and when (a refused try records nothing)", async () => {
    const creatorId = (await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).creatorId;
    await expect(updateSeries(alice, seriesId, { combatAllowed: true })).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
    await updateSeries(creatorUserId, seriesId, { combatAllowed: true });
    await updateSeries(creatorUserId, seriesId, { combatAllowed: true }); // no change: no new line
    await updateSeries(creatorUserId, seriesId, { title: "Golden Hour" }); // not about consent
    await updateSeries(creatorUserId, seriesId, { combatAllowed: false });
    const log = await prisma.combatConsent.findMany({ where: { seriesId }, orderBy: { createdAt: "asc" } });
    expect(log.map((l) => ({ seriesId: l.seriesId, creatorId: l.creatorId, userId: l.userId, allowed: l.allowed }))).toEqual([
      { seriesId, creatorId, userId: creatorUserId, allowed: true },
      { seriesId, creatorId, userId: creatorUserId, allowed: false },
    ]);
    const s = await prisma.series.findUniqueOrThrow({ where: { id: seriesId } });
    expect(s.combatAllowedAt).toBeNull();
    // The switch-on date is the one recorded.
    await updateSeries(creatorUserId, seriesId, { combatAllowed: true });
    const [on] = await prisma.combatConsent.findMany({ where: { seriesId, allowed: true }, orderBy: { createdAt: "desc" }, take: 1 });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).combatAllowedAt).toEqual(on.createdAt);
  });

  it("photos taken down, awaiting review, not owned or of a suspended collection can't be played", async () => {
    await allow();
    const [a, b, c, d] = photos;
    await give(alice, a.id); await give(alice, b.id); await give(alice, c.id);
    await prisma.photo.update({ where: { id: a.id }, data: { hiddenAt: new Date() } });
    await prisma.photo.update({ where: { id: b.id }, data: { pendingAt: new Date() } });
    expect((await getCombat(alice)).cards.map((x) => x.photoId)).toEqual([c.id]);
    for (const p of [a, b, d]) await expect(startGame(alice, { trainer: 1, deck: [`p:${p.id}`, ...TRAINING.slice(0, 4)] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await prisma.series.update({ where: { id: seriesId }, data: { status: "SUSPENDED" } });
    expect((await getCombat(alice)).cards).toEqual([]);
  });
});

describe("combat: a game in progress re-checks its photos", () => {
  it("hides a photo taken down, sent to review, of a collection no longer public or no longer allowed; the stats stay", async () => {
    await allow();
    for (const p of photos.slice(0, 4)) await give(alice, p.id);
    const deck = photos.slice(0, 4).map((p) => `p:${p.id}`);
    const g = await startGame(alice, { trainer: 1, deck: [...deck, "t:eclair"] });
    expect(g.player.slice(0, 4).map((f) => f.photo?.number)).toEqual(photos.slice(0, 4).map((p) => p.number));
    const stats = g.player.map((f) => [f.atk, f.maxHp]);

    await prisma.photo.update({ where: { id: photos[0].id }, data: { hiddenAt: new Date() } });
    await prisma.photo.update({ where: { id: photos[1].id }, data: { pendingAt: new Date() } });
    let view = (await getCombat(alice)).active!;
    expect(view.player.map((f) => f.photo === null)).toEqual([true, true, false, false, true]);
    expect(view.player.slice(0, 2).map((f) => f.name)).toEqual(["?", "?"]);
    expect(JSON.stringify(view.player.slice(0, 2))).not.toMatch(/thumb|image|title|golden/i);
    expect(view.player.map((f) => [f.atk, f.maxHp])).toEqual(stats);

    await allow(false); // consent withdrawn
    view = (await getCombat(alice)).active!;
    expect(view.player.every((f) => f.photo === null)).toBe(true);
    await allow();
    await prisma.series.update({ where: { id: seriesId }, data: { status: "SUSPENDED" } });
    const r = await playMove(alice, g.id, { ply: 0, attacker: 4, target: 0 }); // the game goes on, with its frozen stats
    expect(r.game.player.every((f) => f.photo === null)).toBe(true);
    expect(r.game.ply).toBe(2);
    expect(r.game.player.map((f) => [f.atk, f.maxHp])).toEqual(stats);
  });
});

describe("combat: stats, foil and rarity", () => {
  it("a foil copy and the rarity change nothing: the stats are those of the public hash", async () => {
    await allow();
    const [a, b] = photos;
    await give(alice, a.id, 2, 2);
    await give(alice, b.id, 1, 0);
    const before = (await getCombat(alice)).cards;
    expect(before.map((c) => [c.atk, c.hp])).toEqual([a, b].map((p) => [cardStats(seriesId, p.number).atk, cardStats(seriesId, p.number).hp]));
    expect(before[0].foil).toBe(true);
    await prisma.inventoryItem.update({ where: { userId_photoId: { userId: alice, photoId: a.id } }, data: { foils: 0 } });
    await prisma.photo.update({ where: { id: b.id }, data: { rarity: "LEGENDARY" } });
    const after = (await getCombat(alice)).cards;
    expect(after.map((c) => [c.atk, c.hp])).toEqual(before.map((c) => [c.atk, c.hp]));
    expect(after[0].foil).toBe(false);
    expect(after[1].rarity.label).not.toBe(before[1].rarity.label);
  });
});

describe("combat: games", () => {
  it("anyone can play with training cards only; the server replays, validates and answers for the trainer", async () => {
    const g = await startGame(alice, { trainer: 1, deck: TRAINING });
    expect(g).toMatchObject({ status: "ACTIVE", ply: 0, turn: 0, seed: null, trainer: { level: 1, key: "capucine" } });
    expect(g.seedHash).toBe(hashCombatSeed(combatSeed(masterKey(), g.id)));
    const r = await playMove(alice, g.id, { ply: 0, attacker: 4, target: 0 });
    expect(r.game.ply).toBe(2); // the member's move and the trainer's answer
    expect(r.game.log.map((e) => e.side)).toEqual([0, 1]);
    // Retried or out-of-order requests don't play twice; illegal moves are refused.
    await expect(playMove(alice, g.id, { ply: 0, attacker: 4, target: 0 })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(playMove(alice, g.id, { ply: 2, attacker: 7, target: 0 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Somebody else's game does not exist for me.
    const bob = await newUser("bob");
    await expect(playMove(bob, g.id, { ply: 2, attacker: 0, target: 0 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a stored log that was tampered with", async () => {
    const g = await startGame(alice, { trainer: 1, deck: TRAINING });
    await playMove(alice, g.id, { ply: 0, attacker: 4, target: 0 });
    const row = await prisma.combatGame.findUniqueOrThrow({ where: { id: g.id } });
    const moves = row.moves as unknown as Move[];
    await prisma.combatGame.update({ where: { id: g.id }, data: { moves: [moves[0], { ...moves[1], target: (moves[1].target + 1) % 5 }] } });
    await expect(playMove(alice, g.id, { ply: 2, attacker: 0, target: 0 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(getCombat(alice)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("one game at a time: a new game gives up the one in progress; trainers unlock in order", async () => {
    await expect(startGame(alice, { trainer: 2, deck: TRAINING })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(startGame(alice, { trainer: 1, deck: [...TRAINING.slice(0, 4), TRAINING[0]] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const a = await startGame(alice, { trainer: 1, deck: TRAINING });
    const b = await startGame(alice, { trainer: 1, deck: TRAINING });
    expect((await prisma.combatGame.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("FORFEIT");
    expect((await getCombat(alice)).active?.id).toBe(b.id);
    expect((await getCombat(alice)).progress).toMatchObject({ played: 1, wins: 0, level: 1 });
  });

  it("a new game racing the move that finishes the previous one never rewrites its result nor loses progress", async () => {
    const strong = Array.from({ length: 5 }, () => ({ atk: 100, hp: 100 })), weak = Array.from({ length: 5 }, () => ({ atk: 1, hp: 1 }));
    for (let round = 0; round < 6; round++) {
      const g = await startGame(alice, { trainer: 1, deck: TRAINING });
      // One member move from a win: the stored decks and log are rewritten to a game that follows the rules.
      const seed = combatSeed(masterKey(), g.id);
      let s = newGame(strong, weak);
      while (s.hp[1].filter((h) => h > 0).length > 1) s = playTurn(s, { attacker: 0, target: s.hp[1].findIndex((h) => h > 0) }, seed);
      expect(s.outcome).toBeNull();
      await prisma.combatGame.update({ where: { id: g.id }, data: { decks: { player: strong.map((c, i) => ({ ...c, ref: `t:x${i}`, kind: "training", key: "x" })), trainer: weak }, moves: s.moves } });
      const [move, start] = await Promise.allSettled([
        playMove(alice, g.id, { ply: s.moves.length, attacker: 0, target: s.hp[1].findIndex((h) => h > 0) }),
        startGame(alice, { trainer: 1, deck: TRAINING }),
      ]);
      expect(start.status).toBe("fulfilled");
      const status = (await prisma.combatGame.findUniqueOrThrow({ where: { id: g.id } })).status;
      expect(status).toBe(move.status === "fulfilled" ? "WON" : "FORFEIT");
      // The progress counts every finished game once, and every win.
      const games = await prisma.combatGame.findMany({ where: { userId: alice } });
      const p = await prisma.combatProgress.findUniqueOrThrow({ where: { userId: alice } });
      expect(p.played).toBe(games.filter((x) => x.status !== "ACTIVE").length);
      expect(p.wins).toBe(games.filter((x) => x.status === "WON").length);
      // Clean slate for the next round: the game just started is given up through the normal path.
      const active = games.find((x) => x.status === "ACTIVE")!;
      await playMove(alice, active.id, { forfeit: true });
    }
  });

  it("a finished game reveals its seed, and its log replays to the same result", async () => {
    const g = await startGame(alice, { trainer: 1, deck: TRAINING });
    const end = await playOut(alice, g.id);
    expect(end.game.seed).toBe(combatSeed(masterKey(), g.id));
    const row = await prisma.combatGame.findUniqueOrThrow({ where: { id: g.id } });
    expect(row.finishedAt).toBeInstanceOf(Date);
    const decks = row.decks as unknown as { player: { atk: number; hp: number }[]; trainer: { atk: number; hp: number }[] };
    expect(decks.trainer).toEqual(TRAINERS[0].deck);
    const replayed = replay(decks.player, decks.trainer, row.moves as unknown as Move[], end.game.seed!);
    expect({ won: "WON", lost: "LOST", draw: "DRAW" }[replayed.outcome!]).toBe(row.status);
  });
});

describe("combat: rewards are badges and levels only, nothing of value", () => {
  /** Every table that holds something of value or money: none may change because of combat. */
  const valueTables = async () => ({
    purchases: await prisma.purchase.count(), openings: await prisma.opening.count(), shardTx: await prisma.shardTransaction.count(),
    shardBalances: await prisma.shardBalance.findMany({ orderBy: [{ userId: "asc" }, { seriesId: "asc" }] }), subscriptions: await prisma.subscription.count(),
    invoices: await prisma.invoice.count(), seeds: await prisma.serverSeed.findMany({ orderBy: { id: "asc" } }), inventory: await prisma.inventoryItem.findMany({ orderBy: [{ userId: "asc" }, { photoId: "asc" }] }),
    betaPoints: await prisma.betaPoint.count(), user: await prisma.user.findUniqueOrThrow({ where: { id: alice }, select: { testBudgetCents: true, referralCredits: true } }),
    streakRewards: await prisma.streakReward.count(), creatorStreaks: await prisma.creatorStreak.findMany({ orderBy: { id: "asc" } }),
    completions: await prisma.seriesCompletion.count(), pity: await prisma.pityState.findMany({ orderBy: [{ userId: "asc" }, { caseId: "asc" }] }),
    trades: await prisma.tradeOffer.count(), referrals: await prisma.referral.count(),
  });

  it("winning grants badges and the next trainer, and nothing else anywhere", async () => {
    await allow();
    await give(alice, photos[0].id, 3, 1);
    const before = await valueTables();
    // A deck of five 6-ATK cards beats level 1: put each trainer card out in two hits at most.
    const strong = ["t:eclair", "t:elan", "t:equilibre", "t:garde", "t:rempart"];
    let won = false;
    for (let attempt = 0; attempt < 3 && !won; attempt++) {
      const g = await startGame(alice, { trainer: 1, deck: strong });
      const end = await playOut(alice, g.id);
      if (end.game.outcome === "won") {
        won = true;
        expect(end.reward).toMatchObject({ levelUp: { level: 2, trainer: "Basile" } });
        expect(end.reward!.badges.map((b) => b.key)).toEqual(expect.arrayContaining(["first-win", "trainer-1"]));
        expect(Object.keys(end.reward!).sort()).toEqual(["badges", "levelUp"]);
      }
    }
    expect(won).toBe(true);
    const p = await prisma.combatProgress.findUniqueOrThrow({ where: { userId: alice } });
    expect(p).toMatchObject({ level: 2, wins: 1 });
    expect(p.badges).toEqual(expect.arrayContaining(["first-win", "trainer-1"]));
    expect(await valueTables()).toEqual(before);
  });

  it("losing or giving up takes nothing: the collection and every balance stay", async () => {
    await allow();
    await give(alice, photos[0].id, 2, 1);
    const before = await valueTables();
    const g = await startGame(alice, { trainer: 1, deck: [`p:${photos[0].id}`, ...TRAINING.slice(0, 4)] });
    const r = await playMove(alice, g.id, { forfeit: true });
    expect(r.game.outcome).toBe("forfeit");
    expect(r.reward).toEqual({ badges: [], levelUp: null });
    expect(await valueTables()).toEqual(before);
    expect(r.progress).toMatchObject({ played: 1, wins: 0, level: 1 });
  });
});

describe("combat: seeds of its own", () => {
  it("starting and playing games never creates, reads into or moves a draw seed", async () => {
    await prisma.serverSeed.updateMany({ where: { userId: alice }, data: { nextNonce: 7 } });
    const seeds = await prisma.serverSeed.findMany({ orderBy: { id: "asc" } });
    expect(seeds.length).toBeGreaterThan(0);
    const g = await startGame(alice, { trainer: 1, deck: TRAINING });
    await playOut(alice, g.id);
    expect(await prisma.serverSeed.findMany({ orderBy: { id: "asc" } })).toEqual(seeds);
    expect(seeds.map((x) => x.hash)).not.toContain(g.seedHash);
  });
});

describe("combat: self-exclusion and age", () => {
  it("is unavailable during a self-exclusion, with a calm message and nothing else", async () => {
    await allow();
    await give(alice, photos[0].id);
    const g = await startGame(alice, { trainer: 1, deck: TRAINING });
    const until = new Date(Date.now() + 7 * 86_400_000);
    await prisma.user.update({ where: { id: alice }, data: { selfExcludedUntil: until } });
    const view = await getCombat(alice);
    expect(view).toMatchObject({ available: false, selfExcludedUntil: until.toISOString(), cards: [], training: [], active: null });
    await expect(startGame(alice, { trainer: 1, deck: TRAINING })).rejects.toMatchObject({ code: "SELF_EXCLUDED", status: 403 });
    await expect(playMove(alice, g.id, { ply: 0, attacker: 0, target: 0 })).rejects.toMatchObject({ code: "SELF_EXCLUDED" });
    await expect(playMove(alice, g.id, { ply: 0, attacker: 0, target: 0 })).rejects.toThrow(/paused during your self-exclusion/);
  });

  it("needs a verified age while age verification is on", async () => {
    const minor = await newUser("unverified", { ageVerifiedAt: null });
    expect(await getCombat(minor)).toMatchObject({ available: false, ageRequired: true });
    await expect(startGame(minor, { trainer: 1, deck: TRAINING })).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
  });
});

describe("combat: account deletion", () => {
  it("erases the member's games and progress", async () => {
    const g = await startGame(alice, { trainer: 1, deck: TRAINING });
    await playMove(alice, g.id, { forfeit: true });
    await deleteAccount(alice, undefined);
    expect(await prisma.combatGame.count({ where: { userId: alice } })).toBe(0);
    expect(await prisma.combatProgress.count({ where: { userId: alice } })).toBe(0);
  });
});
