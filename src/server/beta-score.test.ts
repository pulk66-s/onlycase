import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { listFeedback, listMyFeedback, sendFeedback } from "./beta";
import { betaScoreboard, rateFeedback } from "./beta-score";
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
    await updateFeatureRequest(id, { status: "ACCEPTED" });
    await updateFeatureRequest(id, { status: "IN_PROGRESS" });
    expect((await betaScoreboard(paul)).me.points).toBe(10);
    await updateFeatureRequest(id, { status: "SHIPPED" });
    expect((await betaScoreboard(paul)).me.points).toBe(30);
    await updateFeatureRequest(id, { status: "REJECTED", response: "Changed our mind" });
    expect((await betaScoreboard(paul)).me.points).toBe(0);

    await updateFeatureRequest(id, { status: "SHIPPED" });
    await deleteFeatureRequest(id);
    expect(await prisma.betaPoint.count()).toBe(0);
  });

  it("ranks members (ties share a rank, first to get there first), leaves admins out and lists what earned the points", async () => {
    await rateFeedback(admin, await report(jeanne), 15);
    await rateFeedback(admin, await report(paul, "IDEA"), 5);
    await updateFeatureRequest(await request(paul), { status: "ACCEPTED" });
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

  it("deleting the account removes its points", async () => {
    await rateFeedback(admin, await report(jeanne), 30);
    await deleteAccount(jeanne, undefined);
    expect(await prisma.betaPoint.count()).toBe(0);
    expect((await betaScoreboard(paul)).leaderboard).toEqual([]);
  });
});
