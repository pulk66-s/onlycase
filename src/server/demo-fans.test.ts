import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { BOT_PREFIX } from "./demo-creators";
import { runDemoFans } from "./demo-fans";
import { createUser } from "./users";

const TODAY = 20_000;

/** A demo creator with one live case and a streak goal on it. */
async function botCreator(handle: string, goal: { days: number; rewardCases: number; repeat?: boolean }, prefix = BOT_PREFIX) {
  const user = await createUser({ email: `${handle}@onlycase.local`, username: handle, ageVerifiedAt: new Date() });
  const creator = await prisma.creator.create({ data: { userId: user.id, handle, displayName: `${prefix}${handle}` } });
  const series = await prisma.series.create({
    data: {
      creatorId: creator.id, slug: `${handle}-s`, title: handle, status: "LIVE", rarities: DEFAULT_TIERS, shardConfig: DEFAULT_SHARD_CONFIG,
      cases: { create: [{ slug: `${handle}-c`, name: "Standard", priceCents: 199, bundlePriceCents: 1790, drawConfig: DEFAULT_DRAW_CONFIG }] },
    },
    include: { cases: true },
  });
  await prisma.streakGoal.create({ data: { creatorId: creator.id, caseId: series.cases[0].id, repeat: false, ...goal } });
  return creator;
}

const streakOf = (username: string, handle: string) =>
  prisma.creatorStreak.findFirstOrThrow({ where: { user: { username }, creator: { handle } }, select: { current: true, lastDay: true } });

beforeEach(async () => {
  await resetDb();
  await botCreator("gerard_mobilier", { days: 3, rewardCases: 1 });
  await botCreator("pigeon_corp", { days: 2, rewardCases: 1, repeat: true });
});

describe("demo fans", () => {
  it("are created with live streaks of the planned length, earning the goals on the way", async () => {
    const r = await runDemoFans({ create: true, today: TODAY });
    expect(r.fans).toBe(6);
    expect(await streakOf("bot_marcel", "gerard_mobilier")).toEqual({ current: 12, lastDay: TODAY });
    expect(await streakOf("bot_huguette", "pigeon_corp")).toEqual({ current: 30, lastDay: TODAY });
    // Creators missing from this database are simply not followed.
    expect(await prisma.creatorStreak.count({ where: { creator: { handle: "nuagiste_agree" } } })).toBe(0);
    const marcel = await prisma.streakReward.findMany({ where: { user: { username: "bot_marcel" } }, select: { milestone: true, goal: { select: { creator: { select: { handle: true } } } } } });
    expect(marcel.map((m) => [m.goal.creator.handle, m.milestone]).sort()).toEqual([["gerard_mobilier", 3], ["pigeon_corp", 2], ["pigeon_corp", 4]]);
    // No password: nobody can sign in as them.
    expect(await prisma.user.count({ where: { username: { startsWith: "bot_" }, passwordHash: { not: null } } })).toBe(0);
  });

  it("check in once a day: nothing more the same day, one more day the next, nothing created by the sweep", async () => {
    await runDemoFans({ create: true, today: TODAY });
    expect((await runDemoFans({ today: TODAY })).checkIns).toBe(0);
    const next = await runDemoFans({ today: TODAY + 1 });
    expect(next.checkIns).toBe(await prisma.creatorStreak.count());
    expect(await streakOf("bot_marcel", "gerard_mobilier")).toEqual({ current: 13, lastDay: TODAY + 1 });

    await resetDb();
    expect(await runDemoFans({ today: TODAY })).toEqual({ fans: 0, checkIns: 0 });
    expect(await prisma.user.count()).toBe(0);
  });

  it("replay missed days, and leave real members and real creators alone", async () => {
    await runDemoFans({ create: true, today: TODAY });
    await runDemoFans({ today: TODAY + 3 }); // the sweep did not run for two days
    expect(await streakOf("bot_marcel", "gerard_mobilier")).toEqual({ current: 15, lastDay: TODAY + 3 });

    await resetDb();
    await botCreator("gerard_mobilier", { days: 3, rewardCases: 1 }, ""); // a real creator with a demo handle
    const real = await createUser({ email: "marcel@example.com", username: "bot_marcel", ageVerifiedAt: new Date() });
    await runDemoFans({ create: true, today: TODAY });
    expect(await prisma.creatorStreak.count()).toBe(0);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: real.id } })).toMatchObject({ email: "marcel@example.com" });
  });
});
