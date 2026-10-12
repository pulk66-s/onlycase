import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { enableCreator } from "./creator";
import { getConversation, openConversation, reportInConversation, sendMessage, setBlocked } from "./messages";
import { listMessageReports } from "./message-safety";
import { createUser } from "./users";

let creatorId: string, fanId: string, otherId: string, convId: string;
const newUser = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date() })).id;

beforeEach(async () => {
  await resetDb();
  creatorId = await newUser("c@test.local", "lea");
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  fanId = await newUser("f@test.local", "fan");
  otherId = await newUser("o@test.local", "other");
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
