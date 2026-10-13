import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { adminDashboard } from "./admin-dashboard";
import { creatorDashboard } from "./creator-dashboard";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import * as mail from "./mail";
import { confirmPayment, createPurchase } from "./purchases";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";

vi.spyOn(mail, "sendMail").mockResolvedValue(undefined);
let creatorUserId: string;

async function buyer(name: string) {
  const u = await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
  await setClientSeed(u.id, `seed-${name}`);
  return u.id;
}
const buy = async (userId: string, quantity: 1 | 10 = 1) => {
  const p = await createPurchase({ userId, caseSlug: "golden-hour", quantity, idempotencyKey: randomUUID(), provider: "mock" });
  await confirmPayment(p.id, `ref_${p.id}`);
  return p;
};

beforeEach(async () => {
  await resetDb();
  creatorUserId = (await createDemoSeries()).creator.userId;
});

describe("creatorDashboard", () => {
  it("sums paid sales only, with the creator's share, audience and a zero-filled curve", async () => {
    const [a, b] = [await buyer("ann"), await buyer("bob")];
    const p1 = await buy(a);
    await buy(a);
    const p3 = await buy(b, 10);
    const d = await creatorDashboard(creatorUserId, 30);
    expect(d.purchases).toBe(3);
    expect(d.revenueCents).toBe(p1.amountCents * 2 + p3.amountCents);
    expect(d.shareCents).toBe(Math.floor((d.revenueCents * 8000) / 10_000));
    expect(d.openings).toBe(12);
    expect(d.audience).toMatchObject({ buyers: 2, newBuyers: 2, repeatRate: 0.5 });
    expect(d.dailyRevenue).toHaveLength(30);
    expect(d.dailyRevenue.at(-1)!.value).toBe(d.revenueCents);
    expect(d.dailyRevenue.slice(0, -1).every((x) => x.value === 0)).toBe(true);
    expect(d.bestSellers[0]).toMatchObject({ purchases: 3 });
    expect(d.revenueTrend).toBeNull(); // nothing in the previous period to compare with
  });

  it("is for creators only", async () => {
    await expect(creatorDashboard(await buyer("zed"), 30)).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
  });
});

describe("adminDashboard", () => {
  it("counts what is waiting and how old it is, and the platform activity", async () => {
    const a = await buyer("ann");
    await buy(a);
    const photo = await prisma.photo.findFirstOrThrow();
    await prisma.report.create({ data: { reporterId: a, photoId: photo.id, reason: "MINOR" } });
    await prisma.series.updateMany({ data: { status: "IN_REVIEW", rightsAttestedAt: new Date(Date.now() - 3 * 86_400_000) } });
    const d = await adminDashboard();
    expect(d.queues).toMatchObject({ pendingSeries: 1, pendingSeriesOldestDays: 3, photoReports: 1, urgentPhotoReports: 1, messageReports: 0 });
    expect(d.platform.purchases7).toBe(1);
    expect(d.platform.openings7).toBe(1);
    expect(d.platform.users).toBeGreaterThanOrEqual(2);
    expect(d.daily.revenueCents).toHaveLength(14);
    expect(d.daily.openings.at(-1)!.value).toBe(1);
    expect(d.moderation.avgPhotoResolutionHours).toBeNull();
  });
});
