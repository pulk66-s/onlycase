import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { enableCreator } from "./creator";
import { getConversation, listConversations, openConversation, sendMessage, unreadCount } from "./messages";
import { createUser } from "./users";

let creatorId: string, fanId: string, otherId: string;
const newUser = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date() })).id;

beforeEach(async () => {
  await resetDb();
  creatorId = await newUser("c@test.local", "lea");
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  fanId = await newUser("f@test.local", "fan");
  otherId = await newUser("o@test.local", "other");
});

describe("messaging", () => {
  it("lets a user write to a creator, who answers in the same thread, with unread counts", async () => {
    const { id } = await openConversation(fanId, "LEA_X");
    expect((await openConversation(fanId, "lea_x")).id).toBe(id); // one thread per pair
    expect(await listConversations(fanId)).toEqual([]); // empty threads are not listed

    await sendMessage(fanId, id, "  Hello!  ");
    expect(await unreadCount(creatorId)).toBe(1);
    expect(await unreadCount(fanId)).toBe(0);
    expect((await listConversations(creatorId))[0]).toMatchObject({ with: { name: "fan", handle: null }, unread: 1, last: { body: "Hello!", mine: false } });

    const asCreator = await getConversation(creatorId, id);
    expect(asCreator.messages).toMatchObject([{ body: "Hello!", mine: false }]);
    expect(await unreadCount(creatorId)).toBe(0); // opening marks as read

    await sendMessage(creatorId, id, "Hi fan");
    expect(await unreadCount(fanId)).toBe(1);
    const asFan = await getConversation(fanId, id);
    expect(asFan.with).toEqual({ name: "Lea", handle: "lea_x" });
    expect(asFan.messages.map((m) => [m.body, m.mine])).toEqual([["Hello!", true], ["Hi fan", false]]);
    expect((await listConversations(fanId))[0]).toMatchObject({ with: { name: "Lea", handle: "lea_x" }, unread: 0 });
  });

  it("keeps threads private, validates input and refuses self-messaging or inactive creators", async () => {
    const { id } = await openConversation(fanId, "lea_x");
    await expect(getConversation(otherId, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendMessage(otherId, id, "intrus")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendMessage(fanId, id, "   ")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(sendMessage(fanId, id, "x".repeat(2001))).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(openConversation(creatorId, "lea_x")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(openConversation(fanId, "nobody")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
