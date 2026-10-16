import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { FLAG_KEYS, type FlagKey } from "@/lib/flags";
import { currentPeriod, questSourceId } from "@/lib/quests";
import { streakDay } from "@/lib/streak";
import { sendFeedback } from "./beta";
import { betaScoreboard } from "./beta-score";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { resetFlagCache } from "./flags";
import { confirmPayment, createPurchase } from "./purchases";
import { claimAllQuests, claimQuest, questBoard } from "./quests";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";

vi.mock("./mail", () => ({ appUrl: () => "http://app.test", mails: { featureRequested: () => ({}) }, sendMail: async () => {} }));

let jeanne: string;
let admin: string;

/** Every feature off but these: the quests drawn become predictable. */
async function onlyFlags(...on: FlagKey[]) {
  await prisma.featureFlag.deleteMany();
  await prisma.featureFlag.createMany({ data: FLAG_KEYS.map((key) => ({ key, enabled: on.includes(key) })) });
  resetFlagCache();
}
const quest = async (userId: string, period: "daily" | "weekly", key: string) =>
  (await questBoard(userId))[period].quests.find((q) => q.key === key);

beforeEach(async () => {
  await resetDb();
  jeanne = (await createUser({ email: "jeanne@test.local", username: "jeanne", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  admin = (await createUser({ email: "admin@test.local", username: "admin" })).id;
  await prisma.user.update({ where: { id: admin }, data: { role: "ADMIN" } });
});

describe("quests", () => {
  it("pays a quest once, into the beta score and its history", async () => {
    await onlyFlags("feedback");
    expect(await quest(jeanne, "daily", "visit")).toMatchObject({ done: true, claimed: false, points: 1 });
    expect(await claimQuest(jeanne, "daily", "visit")).toEqual({ points: 1 });
    expect(await claimQuest(jeanne, "daily", "visit")).toEqual({ points: 0 });
    expect(await quest(jeanne, "daily", "visit")).toMatchObject({ claimed: true });

    const board = await betaScoreboard(jeanne);
    expect(board.me).toEqual({ points: 1, rank: 1 });
    expect(board.history).toMatchObject([{ reason: "QUEST", points: 1, kind: "QUEST", text: "daily:visit" }]);
  });

  it("measures progress from what the member did, and refuses an unfinished or unknown quest", async () => {
    await onlyFlags("feedback");
    expect(await quest(jeanne, "weekly", "feedback1")).toMatchObject({ progress: 0, target: 1, done: false });
    await expect(claimQuest(jeanne, "weekly", "feedback1")).rejects.toMatchObject({ code: "QUEST_NOT_DONE" });
    await expect(claimQuest(jeanne, "weekly", "open50")).rejects.toMatchObject({ code: "NOT_FOUND" });

    await sendFeedback(jeanne, { kind: "BUG", message: "The leaderboard flickers on my phone." });
    expect(await quest(jeanne, "weekly", "feedback1")).toMatchObject({ progress: 1, done: true });
    expect(await claimQuest(jeanne, "weekly", "feedback1")).toEqual({ points: 5 });
  });

  it("counts the cases opened during the day", async () => {
    await onlyFlags("purchases");
    await createDemoSeries();
    await setClientSeed(jeanne, "test-seed");
    const p = await createPurchase({ userId: jeanne, caseSlug: "golden-hour", quantity: 10, idempotencyKey: randomUUID(), provider: "mock" });
    await confirmPayment(p.id, `ref_${p.id}`);

    const daily = (await questBoard(jeanne)).daily.quests;
    const open = daily.find((q) => q.metric === "openings")!;
    expect(open).toMatchObject({ done: true, progress: open.target });
    expect(daily.find((q) => q.metric === "newPhotos")).toMatchObject({ done: true });
  });

  it("pays the sweep bonus once every other quest of the period is claimed, and claims all at once", async () => {
    await onlyFlags("feedback");
    expect(await quest(jeanne, "daily", "sweep")).toMatchObject({ target: 1, progress: 0, done: false });
    await expect(claimQuest(jeanne, "daily", "sweep")).rejects.toMatchObject({ code: "QUEST_NOT_DONE" });

    await sendFeedback(jeanne, { kind: "IDEA", message: "Show the quests on the home page." });
    const board = await questBoard(jeanne);
    expect(board.claimable).toBe(2); // visit, feedback1 (the sweeps wait for them)
    // visit 1 + daily sweep 3 + feedback1 5 (the weekly sweep still needs 5 active days)
    expect(await claimAllQuests(jeanne)).toEqual({ points: 9 });
    expect(await claimAllQuests(jeanne)).toEqual({ points: 0 });
    expect((await questBoard(jeanne)).points).toBe(9);
  });

  it("follows the streak of days with a daily quest claimed, and the active days of the week", async () => {
    await onlyFlags();
    const today = streakDay();
    await prisma.betaPoint.createMany({
      data: [1, 2, 4].map((ago) => ({ userId: jeanne, reason: "QUEST" as const, sourceId: questSourceId(jeanne, `d${today - ago}`, "visit"), points: 1, createdAt: new Date(Date.now() - ago * 86_400_000) })),
    });
    expect((await questBoard(jeanne)).streak).toEqual({ days: 2, today: false });
    await claimQuest(jeanne, "daily", "visit");
    const board = await questBoard(jeanne);
    expect(board.streak).toEqual({ days: 3, today: true });

    const week = currentPeriod("weekly");
    const inWeek = [0, 1, 2, 4].filter((ago) => today - ago >= week.firstDay).length;
    expect(board.weekly.quests.find((q) => q.key === "regular")!.progress).toBe(inWeek);
  });

  it("gives a level and a rank; admins play but don't compete", async () => {
    await onlyFlags();
    await claimQuest(admin, "daily", "visit");
    await prisma.betaPoint.create({ data: { userId: jeanne, reason: "FEEDBACK", sourceId: "f1", points: 30 } });
    const board = await questBoard(jeanne);
    expect(board).toMatchObject({ points: 30, fromQuests: 0, rank: 1, participants: 1, level: { level: 2, title: "Explorer" } });
    expect(await questBoard(admin)).toMatchObject({ points: 1, fromQuests: 1, rank: null });
  });
});
