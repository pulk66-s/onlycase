import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { enableCreator } from "./creator";
import { getConversation, openConversation, reportInConversation, sendMessage, setBlocked } from "./messages";
import { decideOnMessageReport, getReportContext, listMessageReports } from "./message-safety";
import { listModerationLog, moderationCounts } from "./moderation";
import { prisma } from "./db";
import { createUser } from "./users";

let creatorId: string, fanId: string, otherId: string, convId: string, adminId: string;
const newUser = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date() })).id;

beforeEach(async () => {
  await resetDb();
  creatorId = await newUser("c@test.local", "lea");
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  fanId = await newUser("f@test.local", "fan");
  otherId = await newUser("o@test.local", "other");
  adminId = await newUser("a@test.local", "admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  convId = (await openConversation(fanId, "lea_x")).id;
});

describe("reporting messages", () => {
  it("lets either side report a message from the other, keeps the text as evidence and marks it reported", async () => {
    await sendMessage(fanId, convId, "send me pics or else");
    const [m] = (await getConversation(creatorId, convId)).messages;
    expect(m.reported).toBe(false);

    await reportInConversation(creatorId, convId, { messageId: m.id, reason: "THREAT", details: " scary " });
    expect((await getConversation(creatorId, convId)).messages[0].reported).toBe(true);
    expect((await getConversation(fanId, convId)).messages[0].reported).toBe(false); // the reporter only

    const queue = await listMessageReports();
    expect(queue).toMatchObject([{ reason: "THREAT", details: "scary", reporter: "lea", reported: { id: fanId, username: "fan" }, message: "send me pics or else", serious: true }]);
  });

  it("rejects reporting your own message, an unknown message, a duplicate, or a missing reason text", async () => {
    await sendMessage(fanId, convId, "hello");
    await sendMessage(creatorId, convId, "hi");
    const [first, second] = (await getConversation(fanId, convId)).messages;

    await expect(reportInConversation(fanId, convId, { messageId: first.id, reason: "SPAM" })).rejects.toMatchObject({ code: "INVALID_INPUT" }); // own message
    await expect(reportInConversation(fanId, convId, { messageId: "nope", reason: "SPAM" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reportInConversation(fanId, convId, { messageId: second.id, reason: "OTHER" })).rejects.toMatchObject({ code: "INVALID_INPUT" }); // OTHER needs details

    await reportInConversation(fanId, convId, { messageId: second.id, reason: "SPAM" });
    await expect(reportInConversation(fanId, convId, { messageId: second.id, reason: "SPAM" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("reports a whole conversation once, and only for participants", async () => {
    await sendMessage(fanId, convId, "hello");
    await expect(reportInConversation(otherId, convId, { reason: "SPAM" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await reportInConversation(creatorId, convId, { reason: "HARASSMENT" });
    await expect(reportInConversation(creatorId, convId, { reason: "SPAM" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await listMessageReports()).toMatchObject([{ messageId: null, message: null, reason: "HARASSMENT" }]);
  });

  it("puts serious reasons first in the queue", async () => {
    await sendMessage(fanId, convId, "a");
    await reportInConversation(creatorId, convId, { reason: "SPAM" });
    const other = await newUser("p@test.local", "pat");
    await enableCreator(other, { handle: "pat_x", displayName: "Pat", acceptTerms: true });
    const c2 = (await openConversation(fanId, "pat_x")).id;
    await sendMessage(fanId, c2, "b");
    await reportInConversation(other, c2, { reason: "MINOR" });
    expect((await listMessageReports()).map((r) => r.reason)).toEqual(["MINOR", "SPAM"]);
  });
});

describe("blocking", () => {
  it("stops messages in both directions without telling the blocked person, and can be undone", async () => {
    await sendMessage(fanId, convId, "hello");
    expect((await setBlocked(creatorId, convId, true)).blocked).toBe("me");

    expect((await getConversation(creatorId, convId)).blocked).toBe("me");
    expect((await getConversation(fanId, convId)).blocked).toBe("locked"); // does not reveal who blocked
    await expect(sendMessage(fanId, convId, "please")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(sendMessage(creatorId, convId, "no")).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await setBlocked(fanId, convId, false); // the blocked person cannot lift it
    expect((await getConversation(creatorId, convId)).blocked).toBe("me");

    await setBlocked(creatorId, convId, false);
    expect((await getConversation(fanId, convId)).blocked).toBeNull();
    await sendMessage(fanId, convId, "thanks");
  });

  it("only participants can block", async () => {
    await expect(setBlocked(otherId, convId, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("moderating message reports", () => {
  it("shows the conversation around the reported message and journals the access", async () => {
    for (const t of ["m1", "m2", "m3", "m4", "m5", "m6", "m7"]) await sendMessage(fanId, convId, t);
    const msgs = (await getConversation(creatorId, convId)).messages;
    await reportInConversation(creatorId, convId, { messageId: msgs[3].id, reason: "HARASSMENT" });
    const [report] = await listMessageReports();

    const ctx = await getReportContext(adminId, report.id);
    expect(ctx.messages.map((m) => m.body)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
    expect(ctx.messages.filter((m) => m.flagged).map((m) => m.body)).toEqual(["m4"]);
    expect(ctx.messages.every((m) => m.from === "reported")).toBe(true); // all sent by the fan

    expect(await listModerationLog()).toMatchObject([{ action: "VIEW_CONVERSATION", by: "admin", target: "lea ↔ fan" }]);
  });

  it("dismisses or settles a report once, and counts the open ones", async () => {
    await sendMessage(fanId, convId, "hello");
    await reportInConversation(creatorId, convId, { reason: "SPAM" });
    expect(await moderationCounts()).toMatchObject({ openMessages: 1 });
    const [report] = await listMessageReports();

    await decideOnMessageReport(adminId, report.id, "dismiss", "false alarm");
    expect(await moderationCounts()).toMatchObject({ openMessages: 0 });
    expect(await listMessageReports("open")).toEqual([]);
    expect(await listMessageReports("done")).toMatchObject([{ id: report.id, status: "DISMISSED" }]);
    await expect(decideOnMessageReport(adminId, report.id, "resolve")).rejects.toMatchObject({ code: "NOT_FOUND" }); // already handled
    expect(await listModerationLog()).toMatchObject([{ action: "DISMISS_REPORTS", note: "false alarm" }]);
  });

  it("bans the reported account and settles every open report about it", async () => {
    await sendMessage(fanId, convId, "hello");
    await reportInConversation(creatorId, convId, { reason: "THREAT" });
    const other = await newUser("p@test.local", "pat");
    await enableCreator(other, { handle: "pat_x", displayName: "Pat", acceptTerms: true });
    const c2 = (await openConversation(fanId, "pat_x")).id;
    await sendMessage(fanId, c2, "hey");
    await reportInConversation(other, c2, { reason: "SPAM" });
    expect((await listMessageReports()).every((r) => r.openAgainstUser === 2)).toBe(true);

    await decideOnMessageReport(adminId, (await listMessageReports())[0].id, "ban_user", "threats", "f");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fanId } })).bannedAt).not.toBeNull();
    expect(await listMessageReports()).toEqual([]);
    expect((await listMessageReports("done")).map((r) => r.status)).toEqual(["ACTIONED", "ACTIONED"]);
    expect((await listModerationLog()).map((l) => l.action)).toEqual(expect.arrayContaining(["BAN_USER", "ACTION_MESSAGE_REPORT"]));
  });

  it("refuses to ban a moderator and leaves the report open", async () => {
    await prisma.user.update({ where: { id: fanId }, data: { role: "ADMIN" } });
    await sendMessage(fanId, convId, "hello");
    await reportInConversation(creatorId, convId, { reason: "SPAM" });
    const [report] = await listMessageReports();
    await expect(decideOnMessageReport(adminId, report.id, "ban_user")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await listMessageReports()).toHaveLength(1); // rolled back
  });
});
