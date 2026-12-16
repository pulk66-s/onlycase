import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { settleBackground } from "@/server/background";
import { requireSuperAdmin } from "./auth";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import * as mail from "./mail";
import { checkout, paymentProviderName } from "./payments";
import { createPurchase } from "./purchases";
import { setClientSeed } from "./seeds";
import { createSession } from "./session";
import { decideBudgetRequest, getTestBudget, requestTestBudget } from "./test-budget";
import { createUser } from "./users";

vi.spyOn(mail, "sendMail").mockResolvedValue(undefined);
let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));

let userId: string;
const buy = (provider = "mock") => createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider });
const balance = async () => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).testBudgetCents;
const verified = (email: string, username: string, role: "USER" | "ADMIN" = "USER") =>
  prisma.user.create({ data: { email, username, role, emailVerifiedAt: new Date() } });
const price = async () => (await prisma.case.findUniqueOrThrow({ where: { slug: "golden-hour" } })).priceCents;

beforeEach(async () => {
  await resetDb();
  await createDemoSeries();
  userId = (await createUser({ email: "a@test.local", username: "a", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  await setClientSeed(userId, "budget-seed");
  process.env.TEST_BUDGET = "1";
});
afterEach(() => { delete process.env.TEST_BUDGET; delete process.env.SUPER_ADMIN_EMAIL; sessionToken = undefined; });

describe("test budget (TEST_BUDGET=1)", () => {
  it("stays unlimited when the flag is off", async () => {
    delete process.env.TEST_BUDGET;
    await expect(buy()).resolves.toMatchObject({ status: "PENDING" });
    expect(await getTestBudget(userId)).toEqual({ enabled: false });
    await expect(requestTestBudget(userId, 1000, "I want to test the bundle")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a mock purchase without budget, then pays from the approved budget", async () => {
    await expect(buy()).rejects.toMatchObject({ code: "TEST_BUDGET_INSUFFICIENT" });
    const req = await requestTestBudget(userId, 5000, "Testing the pity on golden hour");
    await expect(requestTestBudget(userId, 1000, "A second one at once")).rejects.toMatchObject({ code: "BUDGET_REQUEST_PENDING" });
    expect(await decideBudgetRequest(req.id, true, "ok")).toEqual({ balanceCents: 5000 });
    await expect(decideBudgetRequest(req.id, false)).rejects.toMatchObject({ code: "BUDGET_REQUEST_DECIDED" });
    await buy();
    expect(await balance()).toBe(5000 - (await price()));
  });

  it("validates the request and credits nothing on refusal", async () => {
    await expect(requestTestBudget(userId, 1000, "short")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(requestTestBudget(userId, 10_000_000, "A justification long enough")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const req = await requestTestBudget(userId, 1000, "A justification long enough");
    await decideBudgetRequest(req.id, false, "not now");
    expect(await balance()).toBe(0);
    expect(await getTestBudget(userId)).toMatchObject({ balanceCents: 0, requests: [{ status: "REJECTED", reviewNote: "not now" }] });
  });

  it("doesn't touch the budget for other providers", async () => {
    await expect(buy("shards-like")).resolves.toBeTruthy();
    expect(await balance()).toBe(0);
  });

  it("only the super admin decides, not another ADMIN", async () => {
    const admin = await verified("mod@test.local", "mod", "ADMIN");
    sessionToken = (await createSession(admin.id)).token;
    await expect(requireSuperAdmin()).rejects.toMatchObject({ code: "NOT_FOUND" });
    process.env.SUPER_ADMIN_EMAIL = "boss@test.local";
    const boss = await verified("boss@test.local", "boss");
    sessionToken = (await createSession(boss.id)).token;
    await expect(requireSuperAdmin()).resolves.toMatchObject({ id: boss.id });
  });
});

describe("play money in production (closed beta)", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PAYMENT_PROVIDER", "mock");
    vi.stubEnv("SEED_MASTER_KEY", "1".repeat(64));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("only accepts the mock provider with TEST_BUDGET=1", () => {
    expect(paymentProviderName()).toBe("mock");
    delete process.env.TEST_BUDGET;
    expect(() => paymentProviderName()).toThrow(expect.objectContaining({ code: "PAYMENT_PROVIDER_UNAVAILABLE" }));
  });

  it("accepts the mock provider with TEST_BUDGET=unlimited, without charging any budget", async () => {
    process.env.TEST_BUDGET = "unlimited";
    expect(paymentProviderName()).toBe("mock");
    const result = await checkout(await buy(paymentProviderName()));
    expect(result.kind).toBe("fulfilled");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).testBudgetCents).toBe(0);
  });

  it("opens the case without an invoice, receipt or spending alert", async () => {
    await prisma.user.update({ where: { id: userId }, data: { testBudgetCents: 5000 } });
    vi.mocked(mail.sendMail).mockClear();
    const result = await checkout(await buy(paymentProviderName()));
    expect(result.kind).toBe("fulfilled");
    await settleBackground(); // what follows a payment runs after the answer: wait for it before checking it did nothing
    expect(await prisma.invoice.count()).toBe(0);
    expect(mail.sendMail).not.toHaveBeenCalled();
  });
});
