import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { EMAIL_LOG_DAYS, listEmailLog } from "./email-log";
import { mails, sendMail } from "./mail";

beforeEach(resetDb);

describe("email log", () => {
  it("records every email sendMail lets out, with its template and recipient", async () => {
    await prisma.user.create({ data: { email: "alice@x.fr", username: "alice" } });
    await sendMail(mails.reset("Alice@X.fr", "http://localhost/?reset=secret"));
    await sendMail(mails.verify("stranger@y.fr", "http://localhost/verify"));

    const { emails, last7Days } = await listEmailLog({});
    expect(emails.map((m) => [m.to, m.kind, m.status, m.username])).toEqual([
      ["stranger@y.fr", "VERIFY", "SENT", null],
      ["alice@x.fr", "RESET", "SENT", "alice"],
    ]);
    expect(last7Days).toEqual({ sent: 2, failed: 0 });
    // Only the subject is kept, never the body and its one-time link.
    expect(JSON.stringify(await prisma.emailLog.findMany())).not.toContain("secret");
  });

  it("finds a recipient by address or username, and filters the failures", async () => {
    await prisma.user.create({ data: { email: "bob@x.fr", username: "bobby" } });
    await sendMail(mails.reset("bob@x.fr", "l"));
    await sendMail(mails.reset("carol@x.fr", "l"));
    await prisma.emailLog.create({ data: { to: "carol@x.fr", kind: "RECEIPT", subject: "Invoice", status: "FAILED", error: "mailbox full" } });

    expect((await listEmailLog({ q: "bobb" })).emails.map((m) => m.to)).toEqual(["bob@x.fr"]);
    expect((await listEmailLog({ q: "carol" })).emails).toHaveLength(2);
    const failed = await listEmailLog({ status: "FAILED" });
    expect(failed.emails.map((m) => [m.to, m.error])).toEqual([["carol@x.fr", "mailbox full"]]);
  });

  it("drops entries older than the retention period", async () => {
    const old = new Date(Date.now() - (EMAIL_LOG_DAYS + 1) * 86_400_000);
    await prisma.emailLog.create({ data: { to: "old@x.fr", kind: "VERIFY", subject: "s", status: "SENT", createdAt: old } });
    await sendMail(mails.verify("new@x.fr", "l"));
    expect((await listEmailLog({})).emails.map((m) => m.to)).toEqual(["new@x.fr"]);
    expect(await prisma.emailLog.count()).toBe(1);
  });
});
