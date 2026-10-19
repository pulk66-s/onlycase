import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { sendFeedback } from "./beta";
import { prisma } from "./db";
import { requestTestBudget } from "./test-budget";
import { createUser } from "./users";

const sent = vi.hoisted(() => [] as { to: string; kind: string; subject: string; text: string }[]);
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  appUrl: () => "http://app.test",
  sendMail: vi.fn(async (m: { to: string; kind: string; subject: string; text: string }) => { sent.push(m); }),
}));

let member: string;

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  const admin = await createUser({ email: "admin@test.local", username: "admin" });
  await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN", locale: "fr" } });
  member = (await createUser({ email: "jeanne@test.local", username: "jeanne" })).id;
});

afterEach(() => { delete process.env.SUPER_ADMIN_EMAIL; delete process.env.TEST_BUDGET; });

describe("moderation emails", () => {
  it("emails the admins each beta feedback, in their language, with a link to the right tab", async () => {
    await sendFeedback(member, { kind: "BUG", message: "The case won't open", page: "explore", userAgent: "Firefox" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: "admin@test.local", kind: "FEEDBACK_RECEIVED", subject: "Bug signalé par @jeanne" });
    expect(sent[0].text).toContain("« The case won't open »");
    expect(sent[0].text).toContain("Navigateur : Firefox");
    expect(sent[0].text).toContain("http://app.test/#admin=feedback");
  });

  it("only emails the super admin when SUPER_ADMIN_EMAIL is set", async () => {
    process.env.SUPER_ADMIN_EMAIL = "boss@test.local";
    await sendFeedback(member, { kind: "IDEA", message: "Dark mode" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: "boss@test.local", subject: "Idée de @jeanne" });
  });

  it("emails a test budget request", async () => {
    process.env.TEST_BUDGET = "1";
    await requestTestBudget(member, 2500, "To test the legendary animations");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ kind: "BUDGET_REQUESTED", subject: expect.stringContaining("@jeanne") });
    expect(sent[0].text).toContain("http://app.test/#admin=budgets");
  });
});
