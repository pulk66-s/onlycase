import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { addPhoto, createCase, createSeries, enableCreator, publishSeries } from "./creator";
import { prisma } from "./db";
import { approveSeries } from "./moderation";
import { setClientSeed } from "./seeds";
import {
  checkInStreak, createStreakGoal, deleteStreakGoal, getCreatorStreak, listCreatorStreakGoals, listMyStreaks, openFromStreakReward,
  streakCreditsFor, updateStreakGoal,
} from "./streaks";
import { createUser } from "./users";

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-test-")); });

const png = (n: number) => sharp({ create: { width: 60 + n, height: 80, channels: 3, background: { r: n * 20 % 255, g: 80, b: 160 } } }).png().toBuffer();
let creatorUserId: string, creatorId: string, fanId: string, caseId: string;

async function newUser(email: string, username: string) {
  const u = await createUser({ email, username, ageVerifiedAt: new Date() });
  await setClientSeed(u.id, `graine-${username}`);
  return u.id;
}

async function liveCase() {
  const s = await createSeries(creatorUserId, { title: "Streak series" });
  for (const [i, r] of (["COMMON", "COMMON", "UNCOMMON", "RARE", "LEGENDARY"] as const).entries()) {
    await addPhoto(creatorUserId, s.id, await png(i), { title: `P${i}`, rarity: r });
  }
  const kase = await createCase(creatorUserId, s.id, { name: "Main drop", priceCents: 299, bundlePriceCents: 2690 });
  await publishSeries(creatorUserId, s.id, true);
  const admin = await createUser({ email: "admin@test.local", username: "admin_x" });
  await approveSeries(admin.id, s.id);
  return kase.id;
}

const goal = (over: Partial<Parameters<typeof createStreakGoal>[1]> = {}) =>
  createStreakGoal(creatorUserId, { caseId, days: 3, rewardCases: 2, repeat: false, ...over });

/** Moves the clock to noon (Paris) `n` days after the start of the test. */
const start = new Date("2026-10-15T10:00:00Z").getTime();
const onDay = (n: number) => vi.setSystemTime(new Date(start + n * 86_400_000));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onDay(0);
  await resetDb();
  creatorUserId = await newUser("c@test.local", "lea");
  await enableCreator(creatorUserId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  creatorId = (await prisma.creator.findUniqueOrThrow({ where: { userId: creatorUserId } })).id;
  fanId = await newUser("f@test.local", "fan");
  caseId = await liveCase();
});
afterEach(() => { vi.useRealTimers(); });

describe("streak goals", () => {
  it("are created by the creator on their own drops, with bounded terms, one per length, a handful at once", async () => {
    expect(await goal()).toMatchObject({ days: 3, rewardCases: 2, repeat: false, active: true });
    await expect(goal()).rejects.toMatchObject({ code: "INVALID_INPUT" }); // same length
    await expect(goal({ days: 1 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(goal({ days: 10, rewardCases: 11 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    for (const days of [7, 14, 30, 60]) await goal({ days });
    await expect(goal({ days: 90 })).rejects.toMatchObject({ code: "INVALID_INPUT" });

    const other = await newUser("o@test.local", "other");
    await enableCreator(other, { handle: "other_x", displayName: "Other", acceptTerms: true });
    await expect(createStreakGoal(other, { caseId, days: 5, rewardCases: 1, repeat: false })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("can be withdrawn, and deleted only while nobody reached them", async () => {
    const g = await goal({ days: 2 });
    await checkInStreak(fanId, "lea_x");
    onDay(1);
    await checkInStreak(fanId, "lea_x");
    await expect(deleteStreakGoal(creatorUserId, g.id)).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await updateStreakGoal(creatorUserId, g.id, { active: false });
    expect((await getCreatorStreak(creatorId, fanId)).goals).toHaveLength(0);
    const unused = await goal({ days: 5 });
    await deleteStreakGoal(creatorUserId, unused.id);

    const studio = await listCreatorStreakGoals(creatorId);
    expect(studio).toMatchObject({ onStreak: 1, goals: [{ id: g.id, rewarded: 1, active: false }] });
  });
});

describe("check-ins", () => {
  it("count consecutive days, once a day, and break after a missed day", async () => {
    expect(await checkInStreak(fanId, "lea_x")).toMatchObject({ current: 1, alreadyCheckedIn: false });
    expect(await checkInStreak(fanId, "lea_x")).toMatchObject({ current: 1, alreadyCheckedIn: true });
    onDay(1);
    expect(await checkInStreak(fanId, "lea_x")).toMatchObject({ current: 2, best: 2 });
    expect((await getCreatorStreak(creatorId, fanId)).me).toEqual({ current: 2, best: 2, checkedInToday: true });
    onDay(3);
    expect((await getCreatorStreak(creatorId, fanId)).me).toEqual({ current: 0, best: 2, checkedInToday: false });
    expect(await checkInStreak(fanId, "lea_x")).toMatchObject({ current: 1, best: 2 });
  });

  it("grant a goal once per streak, and again on a new streak", async () => {
    await goal({ days: 3, rewardCases: 2 });
    for (const d of [0, 1]) { onDay(d); expect((await checkInStreak(fanId, "lea_x")).rewards).toEqual([]); }
    onDay(2);
    const reached = await checkInStreak(fanId, "lea_x");
    expect(reached.rewards).toMatchObject([{ days: 3, cases: 2, case: { name: "Main drop" } }]);
    expect((await checkInStreak(fanId, "lea_x")).rewards).toEqual([]); // replay the same day
    onDay(3);
    expect((await checkInStreak(fanId, "lea_x")).rewards).toEqual([]); // day 4: already rewarded in this run

    for (const d of [5, 6, 7]) { onDay(d); await checkInStreak(fanId, "lea_x"); } // a new run reaches it again
    expect(await prisma.streakReward.count()).toBe(2);
  });

  it("grant a repeating goal at every multiple of its length", async () => {
    await goal({ days: 2, rewardCases: 1, repeat: true });
    for (let d = 0; d < 6; d++) { onDay(d); await checkInStreak(fanId, "lea_x"); }
    expect((await prisma.streakReward.findMany({ orderBy: { milestone: "asc" } })).map((r) => r.milestone)).toEqual([2, 4, 6]);
  });

  it("are refused on one's own page, for unverified ages and while self-excluded", async () => {
    await expect(checkInStreak(creatorUserId, "lea_x")).rejects.toMatchObject({ code: "OWN_CASE" });
    const minor = await createUser({ email: "m@test.local", username: "minor" });
    await expect(checkInStreak(minor.id, "lea_x")).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    await prisma.user.update({ where: { id: fanId }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } });
    await expect(checkInStreak(fanId, "lea_x")).rejects.toMatchObject({ code: "SELF_EXCLUDED" });
    await expect(checkInStreak(fanId, "nobody")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("streak rewards", () => {
  async function earn() {
    await goal({ days: 2, rewardCases: 3 });
    await checkInStreak(fanId, "lea_x");
    onDay(1);
    const [r] = (await checkInStreak(fanId, "lea_x")).rewards;
    return r.id;
  }

  it("open as free, fair draws that are not sales, idempotently", async () => {
    const id = await earn();
    expect(await streakCreditsFor(fanId, caseId)).toEqual([{ id, credits: 3, days: 2 }]);
    const key = randomUUID();
    const a = await openFromStreakReward(fanId, id, 2, key);
    const b = await openFromStreakReward(fanId, id, 2, key);
    expect(a.credits).toBe(1);
    expect(b.openings.map((o) => o.nonce)).toEqual(a.openings.map((o) => o.nonce));
    expect(await prisma.opening.count()).toBe(2);
    expect(await prisma.purchase.findFirstOrThrow({ where: { streakRewardId: id } })).toMatchObject({ amountCents: 0, provider: "streak", status: "FULFILLED" });
    expect(await prisma.invoice.count()).toBe(0);
    await expect(openFromStreakReward(fanId, id, 2, randomUUID())).rejects.toMatchObject({ code: "NO_CREDITS" });
    // Someone else's reward does not exist for them.
    const other = await newUser("x@test.local", "xother");
    await expect(openFromStreakReward(other, id, 1, randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("are listed on the member's profile with their streaks", async () => {
    const id = await earn();
    expect(await listMyStreaks(fanId)).toMatchObject({
      streaks: [{ creator: { handle: "lea_x" }, current: 2, best: 2, checkedInToday: true }],
      rewards: [{ id, days: 2, credits: 3, case: { name: "Main drop", available: true } }],
    });
  });
});
