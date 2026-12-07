import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { parseShardConfig } from "@/lib/draw/config";
import { creditedLeft, paidSpares, spareRegular } from "@/lib/draw/foil";
import { parseTiers } from "@/lib/rarity";
import { getCollection } from "./collection";
import { deleteAccount } from "./account-deletion";
import { prisma } from "./db";
import { decraft } from "./decraft";
import { createDemoSeries } from "./demo";
import { blockUser } from "./message-safety";
import { banUser } from "./moderation";
import { resetFlagCache } from "./flags";
import { exportUserData } from "./profile";
import { acceptOffer, closeOffer, createOffer, findPartners, listTrades, MAX_PENDING_SENT, pendingTradeCount, setTradingOptIn } from "./trades";
import { createUser } from "./users";

let seriesId: string, slug: string, p: string[], alice: string, bob: string;
const newUser = async (name: string) => (await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date() })).id;
const give = (userId: string, photoId: string, quantity: number) =>
  prisma.inventoryItem.upsert({ where: { userId_photoId: { userId, photoId } }, create: { userId, photoId, quantity, source: "DRAW" }, update: { quantity } });
const qty = async (userId: string, photoId: string) => (await prisma.inventoryItem.findUnique({ where: { userId_photoId: { userId, photoId } } }))?.quantity ?? 0;

beforeEach(async () => {
  await resetDb();
  const demo = await createDemoSeries();
  seriesId = demo.series.id;
  slug = demo.series.slug;
  p = (await prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } })).map((x) => x.id);
  alice = await newUser("alice");
  bob = await newUser("bob");
  await setTradingOptIn(alice, true);
  await setTradingOptIn(bob, true);
  // Alice has 3 copies of photo 0, Bob 2 copies of photo 1; each owns one copy of photo 2.
  await give(alice, p[0], 3);
  await give(bob, p[1], 2);
  await give(alice, p[2], 1);
  await give(bob, p[2], 1);
});

describe("trading", () => {
  it("swaps spare copies, both ways, in one go", async () => {
    const { id } = await createOffer(alice, { to: "BOB", give: [p[0]], take: [p[1]] });
    expect(await pendingTradeCount(bob)).toBe(1);
    const asBob = await listTrades(bob);
    expect(asBob.received[0]).toMatchObject({ with: "alice", available: true, give: [{ id: p[1] }], get: [{ id: p[0], isNew: true, thumbUrl: null, imageUrl: null }] });

    await acceptOffer(bob, id);
    expect([await qty(alice, p[0]), await qty(alice, p[1]), await qty(bob, p[0]), await qty(bob, p[1])]).toEqual([2, 1, 1, 1]);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { userId_photoId: { userId: bob, photoId: p[0] } } })).source).toBe("TRADE");
    expect((await listTrades(alice)).history[0]).toMatchObject({ status: "ACCEPTED", sent: true });
    await expect(acceptOffer(bob, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("only moves spare copies, needs something on both sides, and caps each side", async () => {
    await expect(createOffer(alice, { to: "bob", give: [p[2]], take: [p[1]] })).rejects.toMatchObject({ code: "TRADE_UNAVAILABLE" }); // her only copy
    await expect(createOffer(alice, { to: "bob", give: [p[0]], take: [p[2]] })).rejects.toMatchObject({ code: "TRADE_UNAVAILABLE" }); // his only copy
    await expect(createOffer(alice, { to: "bob", give: [p[0]], take: [] })).rejects.toMatchObject({ code: "INVALID_INPUT" }); // no gifts
    await expect(createOffer(alice, { to: "bob", give: [p[0]], take: [p[0]] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(createOffer(alice, { to: "bob", give: p.slice(0, 6), take: [p[1]] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(createOffer(alice, { to: "alice", give: [p[0]], take: [p[1]] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("never takes a member's last copy, even when two offers race for the same spare", async () => {
    const carol = await newUser("carol");
    await setTradingOptIn(carol, true);
    await give(carol, p[3], 2);
    // Bob has one spare of photo 1, asked for twice.
    const a = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    const c = await createOffer(carol, { to: "bob", give: [p[3]], take: [p[1]] });
    const results = await Promise.allSettled([acceptOffer(bob, a.id), acceptOffer(bob, c.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await qty(bob, p[1])).toBe(1);
    const statuses = (await prisma.tradeOffer.findMany({ select: { status: true } })).map((t) => t.status).sort();
    expect(statuses).toEqual(["ACCEPTED", "UNAVAILABLE"]);
    // The failed side moved nothing.
    expect((await qty(carol, p[3])) + (await qty(bob, p[3]))).toBe(2);
  });

  it("requires both members to opt in, and opting out withdraws open offers", async () => {
    const dave = await newUser("dave");
    await give(dave, p[4], 2);
    await expect(createOffer(dave, { to: "bob", give: [p[4]], take: [p[1]] })).rejects.toMatchObject({ code: "TRADING_OPT_IN_REQUIRED" });
    await expect(createOffer(alice, { to: "dave", give: [p[0]], take: [p[4]] })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await setTradingOptIn(alice, false);
    expect(await pendingTradeCount(bob)).toBe(0);
    expect((await listTrades(bob)).history[0].status).toBe("CANCELLED");
  });

  it("refuses members who blocked each other, and closes offers on a ban or an account deletion", async () => {
    await blockUser(bob, alice);
    await expect(createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.userBlock.deleteMany();

    const admin = await newUser("admin");
    await prisma.user.update({ where: { id: admin }, data: { role: "ADMIN" } });
    const first = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await banUser(admin, alice);
    await expect(acceptOffer(bob, first.id)).rejects.toMatchObject({ code: "NOT_FOUND" });

    const erin = await newUser("erin");
    await setTradingOptIn(erin, true);
    await give(erin, p[5], 2);
    await createOffer(erin, { to: "bob", give: [p[5]], take: [p[1]] });
    await deleteAccount(erin, undefined);
    expect(await pendingTradeCount(bob)).toBe(0);
  });

  it("lets the sender cancel and the recipient decline, nobody else", async () => {
    const { id } = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await expect(closeOffer(bob, id, "cancel")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(closeOffer(alice, id, "decline")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(acceptOffer(alice, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await closeOffer(bob, id, "decline");
    expect((await listTrades(alice)).history[0].status).toBe("DECLINED");
  });

  it("treats an offer past its date as expired", async () => {
    const { id } = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await prisma.tradeOffer.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(acceptOffer(bob, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listTrades(bob)).history[0].status).toBe("EXPIRED");
    expect(await pendingTradeCount(bob)).toBe(0);
  });

  it("closes the offer as unavailable when a photo was taken down meanwhile", async () => {
    const { id } = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await prisma.photo.update({ where: { id: p[0] }, data: { hiddenAt: new Date() } });
    expect((await listTrades(bob)).received[0].available).toBe(false);
    await expect(acceptOffer(bob, id)).rejects.toMatchObject({ code: "TRADE_UNAVAILABLE" });
    expect(await qty(alice, p[0])).toBe(3);
    expect((await prisma.tradeOffer.findUniqueOrThrow({ where: { id } })).status).toBe("UNAVAILABLE");
  });

  it("limits how many offers can wait for an answer", async () => {
    await give(alice, p[0], 2 + MAX_PENDING_SENT);
    await give(bob, p[1], 2 + MAX_PENDING_SENT);
    for (let i = 0; i < MAX_PENDING_SENT; i++) await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await expect(createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("completes a collection (and grants its bonus) when the last missing photo arrives by trade", async () => {
    const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } });
    for (const ph of photos.slice(2)) await give(bob, ph.id, 1);
    await give(bob, p[1], 2);
    // Bob only misses photo 0, Alice has spares of it.
    const { id } = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    expect(await acceptOffer(bob, id)).toMatchObject({ completedSeries: 1 });
    expect(await prisma.seriesCompletion.count({ where: { userId: bob, seriesId } })).toBe(1);
  });

  it("finds partners with spares of what I miss, and never shows blocked or non-trading members", async () => {
    const carol = await newUser("carol");
    await give(carol, p[1], 5); // has spares but doesn't trade
    const res = await findPartners(alice, slug);
    expect(res.partners.map((x) => x.username)).toEqual(["bob"]);
    expect(res.partners[0].theirSpares).toMatchObject([{ id: p[1], missingForMe: true }]);
    expect(res.partners[0].mySpares).toMatchObject([{ id: p[0], missingForThem: true }]);
    await blockUser(alice, bob);
    expect((await findPartners(alice, slug)).partners).toEqual([]);
    await expect(findPartners(carol, slug)).rejects.toMatchObject({ code: "TRADING_OPT_IN_REQUIRED" });
  });

  it("is part of the data export", async () => {
    const { id } = await createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] });
    await acceptOffer(bob, id);
    const data = await exportUserData(bob);
    expect(data.trades).toMatchObject([{ with: "alice", sentByMe: false, status: "ACCEPTED", gave: [{ number: 2 }], got: [{ number: 1 }] }]);
  });
});

describe("trading foils", () => {
  const holding = (userId: string, photoId: string) => prisma.inventoryItem.findUnique({ where: { userId_photoId: { userId, photoId } }, select: { quantity: true, foils: true } });
  const setFoils = (userId: string, photoId: string, foils: number) => prisma.inventoryItem.update({ where: { userId_photoId: { userId, photoId } }, data: { foils } });

  it("a foil copy changes hands as a foil, and the giver keeps one copy", async () => {
    await setFoils(alice, p[0], 1); // 3 copies, 1 foil
    const partners = await findPartners(bob, slug);
    expect(partners.partners[0].theirSpares.filter((c) => c.id === p[0]).map((c) => c.foil).sort()).toEqual([false, true]);

    const { id } = await createOffer(alice, { to: "bob", give: [`${p[0]}:foil`], take: [p[1]] });
    expect((await listTrades(bob)).received[0]).toMatchObject({ available: true, get: [{ id: p[0], foil: true, key: `${p[0]}:foil` }] });
    await acceptOffer(bob, id);
    expect(await holding(alice, p[0])).toEqual({ quantity: 2, foils: 0 });
    expect(await holding(bob, p[0])).toEqual({ quantity: 1, foils: 1 });
  });

  it("keeps a regular spare only when the foils stay covered", async () => {
    await give(alice, p[0], 2);
    await setFoils(alice, p[0], 2); // both copies foil: no regular spare, one foil spare
    await expect(createOffer(alice, { to: "bob", give: [p[0]], take: [p[1]] })).rejects.toMatchObject({ code: "TRADE_UNAVAILABLE" });
    await expect(createOffer(alice, { to: "bob", give: [p[0], `${p[0]}:foil`], take: [p[1]] })).rejects.toMatchObject({ code: "TRADE_UNAVAILABLE" });
    const { id } = await createOffer(alice, { to: "bob", give: [`${p[0]}:foil`], take: [p[1]] });
    await acceptOffer(bob, id);
    expect(await holding(alice, p[0])).toEqual({ quantity: 1, foils: 1 });
  });
});

describe("shardsOnDecraftOnly: a copy credited at draw time is paid once, even traded", () => {
  async function withFlag<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
    if (on) await prisma.featureFlag.create({ data: { key: "shardsOnDecraftOnly", enabled: true } });
    resetFlagCache();
    try {
      return await fn();
    } finally {
      await prisma.featureFlag.deleteMany({ where: { key: "shardsOnDecraftOnly" } });
      resetFlagCache();
    }
  }
  const hold = (userId: string, photoId: string, quantity: number, foils: number, creditedCopies = 0) =>
    prisma.inventoryItem.upsert({
      where: { userId_photoId: { userId, photoId } },
      create: { userId, photoId, quantity, foils, creditedCopies, source: "DRAW" },
      update: { quantity, foils, creditedCopies },
    });
  const holding = (userId: string, photoId: string) =>
    prisma.inventoryItem.findUniqueOrThrow({ where: { userId_photoId: { userId, photoId } }, select: { quantity: true, foils: true, creditedCopies: true } });
  const valueOf = async (photoId: string) => {
    const ph = await prisma.photo.findUniqueOrThrow({ where: { id: photoId }, include: { series: true } });
    return parseShardConfig(ph.series.shardConfig).perDuplicate[parseTiers(ph.series.rarities).findIndex((t) => t.key === ph.rarity)];
  };
  /** What a draw writes for a foil duplicate credited at once (a foil already held): its value, in a DUPLICATE line. */
  const creditAtDraw = async (userId: string, delta: number) => {
    await prisma.shardBalance.upsert({ where: { userId_seriesId: { userId, seriesId } }, create: { userId, seriesId, balance: delta }, update: { balance: { increment: delta } } });
    await prisma.shardTransaction.create({ data: { userId, seriesId, delta, reason: "DUPLICATE" } });
  };
  /** Decrafts every spare copy of a photo; what it gave. */
  const decraftSpares = async (userId: string, photoId: string) => {
    const h = await holding(userId, photoId);
    const n = spareRegular(h.quantity, h.foils);
    return n > 0 ? (await decraft(userId, [{ photoId, count: n }])).gained : 0;
  };
  /** Shards ever paid for copies of a photo, at draw time (creditAtDraw) and on decraft, all members together. */
  const paidFor = async (photoId: string) => {
    const lines = await prisma.shardTransaction.findMany({ where: { OR: [{ reason: "DECRAFT", photoId }, { reason: "DUPLICATE" }] } });
    return lines.reduce((a, t) => a + t.delta, 0);
  };
  const expectLedgerIsBalance = async (userId: string) => {
    const sum = (await prisma.shardTransaction.aggregate({ where: { userId, seriesId }, _sum: { delta: true } }))._sum.delta ?? 0;
    const balance = (await prisma.shardBalance.findUnique({ where: { userId_seriesId: { userId, seriesId } } }))?.balance ?? 0;
    expect(sum).toBe(balance);
  };
  const trade = async (from: string, to: string, toName: string, give: string, take: string) => {
    const { id } = await createOffer(from, { to: toName, give: [give], take: [take] });
    await acceptOffer(to, id);
  };
  const photoOf = async (userId: string, photoId: string) => (await getCollection(userId, slug)).photos.find((x) => x.id === photoId)!;

  /** Alice holds 2 foils of photo 3, one of them credited at draw time; Bob holds one regular copy of it. */
  const creditedFoilScenario = async () => {
    await hold(alice, p[3], 2, 2, 1);
    await creditAtDraw(alice, await valueOf(p[3]));
    await hold(bob, p[3], 1, 0);
  };

  it("on: a credited foil given to a member holding no foil is paid exactly once across both members", async () => {
    await creditedFoilScenario();
    const value = await valueOf(p[3]);
    await withFlag(true, async () => {
      await trade(alice, bob, "bob", `${p[3]}:foil`, p[1]);
      expect(await holding(alice, p[3])).toEqual({ quantity: 1, foils: 1, creditedCopies: 0 });
      // Bob keeps the foil, his regular copy turns spare: already paid, so decrafting it gives nothing (and says so).
      expect(await holding(bob, p[3])).toEqual({ quantity: 2, foils: 1, creditedCopies: 1 });
      expect(await photoOf(bob, p[3])).toMatchObject({ paidSpares: 1 });
      expect(await decraftSpares(bob, p[3])).toBe(0);
      expect(await decraftSpares(alice, p[3])).toBe(0);
    });
    expect(await paidFor(p[3])).toBe(value);
    expect(await prisma.shardTransaction.count({ where: { reason: "DECRAFT" } })).toBe(0);
    await expectLedgerIsBalance(alice);
    await expectLedgerIsBalance(bob);
  });

  it("off: the same trade and decraft pay exactly as today", async () => {
    await creditedFoilScenario();
    const value = await valueOf(p[3]);
    await withFlag(false, async () => {
      await trade(alice, bob, "bob", `${p[3]}:foil`, p[1]);
      expect(await holding(bob, p[3])).toMatchObject({ quantity: 2, foils: 1 });
      expect(await photoOf(bob, p[3])).not.toHaveProperty("paidSpares");
      expect(await decraftSpares(bob, p[3])).toBe(value);
    });
    expect(await paidFor(p[3])).toBe(2 * value);
    await expectLedgerIsBalance(alice);
    await expectLedgerIsBalance(bob);
  });

  it("on: regular copies, and foils never credited, keep paying on decraft once traded", async () => {
    const [v3, v4] = [await valueOf(p[3]), await valueOf(p[4])];
    await hold(alice, p[3], 3, 2, 1); // one regular spare (paid on decraft) and one credited foil
    await hold(bob, p[3], 1, 0);
    await hold(bob, p[4], 2, 1); // a foil drawn while no foil was held: never credited
    await hold(alice, p[4], 1, 0);
    await withFlag(true, async () => {
      await trade(alice, bob, "bob", p[3], p[1]);
      expect(await holding(alice, p[3])).toEqual({ quantity: 2, foils: 2, creditedCopies: 1 });
      expect(await holding(bob, p[3])).toEqual({ quantity: 2, foils: 0, creditedCopies: 0 });
      expect(await photoOf(bob, p[3])).not.toHaveProperty("paidSpares");
      expect(await decraftSpares(bob, p[3])).toBe(v3);
      await trade(alice, bob, "bob", p[0], `${p[4]}:foil`);
      expect(await holding(alice, p[4])).toEqual({ quantity: 2, foils: 1, creditedCopies: 0 });
      expect(await decraftSpares(alice, p[4])).toBe(v4);
    });
    await expectLedgerIsBalance(alice);
    await expectLedgerIsBalance(bob);
  });

  it("on: trading a credited foil back and forth never pays it again", async () => {
    await creditedFoilScenario();
    await hold(alice, p[0], 20, 0);
    await hold(bob, p[1], 20, 0);
    const value = await valueOf(p[3]);
    await withFlag(true, async () => {
      for (let i = 0; i < 3; i++) {
        await trade(alice, bob, "bob", `${p[3]}:foil`, p[1]);
        await trade(bob, alice, "alice", `${p[3]}:foil`, p[0]);
      }
      expect(await holding(alice, p[3])).toEqual({ quantity: 2, foils: 2, creditedCopies: 1 });
      expect(await holding(bob, p[3])).toEqual({ quantity: 1, foils: 0, creditedCopies: 0 });
      await trade(alice, bob, "bob", `${p[3]}:foil`, p[1]);
      expect(await decraftSpares(alice, p[3])).toBe(0);
      expect(await decraftSpares(bob, p[3])).toBe(0);
    });
    expect(await paidFor(p[3])).toBe(value);
    await expectLedgerIsBalance(alice);
    await expectLedgerIsBalance(bob);
  });

  it("how the credited copies follow the copies that leave a holding", () => {
    expect(creditedLeft(1, 1, true)).toBe(0); // a traded foil takes a credited copy first
    expect(creditedLeft(0, 2, true)).toBe(0);
    expect(creditedLeft(1, 2, false)).toBe(1); // a regular copy leaving takes an unpaid one first…
    expect(creditedLeft(2, 2, false)).toBe(1); // …unless nothing unpaid is left
    expect(creditedLeft(3, 1, false)).toBe(0); // a single copy left is the kept one
    expect(paidSpares(2, 1, 1)).toBe(1);
    expect(paidSpares(3, 2, 1)).toBe(0); // the credited copy is the spare foil; the regular spare is unpaid
    expect(paidSpares(3, 1, 1)).toBe(1); // two regular spares, one already paid
    expect(paidSpares(3, 0, 0)).toBe(0);
  });
});
