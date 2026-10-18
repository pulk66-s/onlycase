import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { listFeedback, listMyFeedback, sendFeedback } from "./beta";
import { questSourceId, treeSourceId } from "@/lib/quests";
import { adminBetaLeaderboard, adminBetaPoints, betaScoreboard, rateFeedback } from "./beta-score";
import { prisma } from "./db";
import { createFeatureRequest, deleteFeatureRequest, updateFeatureRequest } from "./feature-requests";
import { createUser } from "./users";

vi.mock("./mail", () => ({ appUrl: () => "http://app.test", mails: { featureRequested: () => ({}) }, sendMail: async () => {} }));

let admin: string;
let jeanne: string;
let paul: string;

beforeEach(async () => {
  await resetDb();
  admin = (await createUser({ email: "admin@test.local", username: "admin" })).id;
  await prisma.user.update({ where: { id: admin }, data: { role: "ADMIN" } });
  jeanne = (await createUser({ email: "jeanne@test.local", username: "jeanne" })).id;
  paul = (await createUser({ email: "paul@test.local", username: "paul" })).id;
});

const report = async (userId: string, kind: "BUG" | "IDEA" = "BUG") => {
  await sendFeedback(userId, { kind, message: `${kind} from ${userId}` });
  return (await prisma.feedback.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } })).id;
};
const request = async (userId: string) => (await createFeatureRequest(userId, { title: "Dark mode", description: "Please." }, [])).id;

describe("beta score", () => {
  it("rates feedback once: re-rating replaces the points, 0 takes them back, rating marks it handled", async () => {
    const id = await report(jeanne);
    await rateFeedback(admin, id, 15);
    expect((await betaScoreboard(jeanne)).me).toEqual({ points: 15, rank: 1 });
    expect(await listMyFeedback(jeanne)).toMatchObject([{ id, status: "RESOLVED", points: 15 }]);
    expect(await listFeedback("RESOLVED")).toMatchObject([{ id, points: 15 }]);

    await rateFeedback(admin, id, 50);
    expect((await betaScoreboard(jeanne)).me.points).toBe(50);
    await rateFeedback(admin, id, 0);
    expect((await betaScoreboard(jeanne)).me).toEqual({ points: 0, rank: null });
  });

  it("refuses a rating outside the scale", async () => {
    const id = await report(jeanne);
    await expect(rateFeedback(admin, id, 1000)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(rateFeedback(admin, "nope", 5)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("follows a feature request's status: accepted, shipped, turned down, deleted", async () => {
    const id = await request(paul);
    expect((await betaScoreboard(paul)).me.points).toBe(0);
    await updateFeatureRequest(admin, id, { status: "ACCEPTED" });
    await updateFeatureRequest(admin, id, { status: "IN_PROGRESS" });
    expect((await betaScoreboard(paul)).me.points).toBe(10);
    await updateFeatureRequest(admin, id, { status: "SHIPPED" });
    expect((await betaScoreboard(paul)).me.points).toBe(30);
    await updateFeatureRequest(admin, id, { status: "REJECTED", response: "Changed our mind" });
    expect((await betaScoreboard(paul)).me.points).toBe(0);

    await updateFeatureRequest(admin, id, { status: "SHIPPED" });
    await deleteFeatureRequest(id);
    expect(await prisma.betaPoint.count()).toBe(0);
  });

  it("ranks members (ties share a rank, first to get there first), leaves admins out and lists what earned the points", async () => {
    await rateFeedback(admin, await report(jeanne), 15);
    await rateFeedback(admin, await report(paul, "IDEA"), 5);
    await updateFeatureRequest(admin, await request(paul), { status: "ACCEPTED" });
    await rateFeedback(admin, await report(admin), 50);

    const board = await betaScoreboard(paul);
    expect(board.participants).toBe(2);
    expect(board.leaderboard).toEqual([
      { rank: 1, username: "jeanne", points: 15, me: false },
      { rank: 1, username: "paul", points: 15, me: true },
    ]);
    expect(board.me).toEqual({ points: 15, rank: 1 });
    expect(board.history).toMatchObject([
      { reason: "FEATURE_ACCEPTED", points: 10, kind: "FEATURE", text: "Dark mode" },
      { reason: "FEEDBACK", points: 5, kind: "IDEA" },
    ]);
    expect((await betaScoreboard(admin)).me).toEqual({ points: 50, rank: null });
  });

  it("admin view: every member with points, split by source, and who validated each row", async () => {
    const fb = await report(jeanne);
    await rateFeedback(admin, fb, 30);
    const fr = await request(paul);
    await updateFeatureRequest(admin, fr, { status: "SHIPPED" });
    await prisma.betaPoint.createMany({ data: [
      { userId: jeanne, reason: "QUEST", sourceId: questSourceId(jeanne, "d20000", "visit"), points: 1 },
      { userId: jeanne, reason: "QUEST", sourceId: questSourceId(jeanne, "w19998", "regular"), points: 10 },
      { userId: jeanne, reason: "QUEST", sourceId: treeSourceId(jeanne, "first_case"), points: 3 },
    ] });
    await rateFeedback(admin, await report(admin), 5);

    expect(await adminBetaLeaderboard()).toMatchObject([
      { username: "jeanne", rank: 1, excluded: null, points: 44, entries: 4, by: { feedback: { points: 30, entries: 1 }, daily: { points: 1 }, weekly: { points: 10 }, tree: { points: 3 }, features: { entries: 0 } } },
      { username: "paul", rank: 2, points: 30, by: { features: { points: 30, entries: 2 } } },
      { username: "admin", rank: null, excluded: "admin", points: 5 },
    ]);

    const { entries } = await adminBetaPoints(jeanne);
    expect(entries).toHaveLength(4);
    expect(entries.find((e) => e.reason === "FEEDBACK")).toMatchObject({ points: 30, feedback: { kind: "BUG", status: "RESOLVED", ratedBy: "admin" } });
    expect(entries.flatMap((e) => ("quest" in e ? [e.quest] : []))).toEqual(expect.arrayContaining([
      { period: "daily", key: "visit", day: 20000 }, { period: "weekly", key: "regular", day: 19998 }, { period: "tree", key: "first_case", day: null },
    ]));
    expect((await adminBetaPoints(paul)).entries).toMatchObject([
      { reason: expect.stringMatching(/^FEATURE_/), feature: { title: "Dark mode", status: "SHIPPED", changedBy: "admin" } },
      { reason: expect.stringMatching(/^FEATURE_/), feature: { title: "Dark mode", status: "SHIPPED", changedBy: "admin" } },
    ]);
    await expect(adminBetaPoints("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("deleting the account removes its points", async () => {
    await rateFeedback(admin, await report(jeanne), 30);
    await deleteAccount(jeanne, undefined);
    expect(await prisma.betaPoint.count()).toBe(0);
    expect((await betaScoreboard(paul)).leaderboard).toEqual([]);
  });
});
