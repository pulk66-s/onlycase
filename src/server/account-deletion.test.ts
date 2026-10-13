import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { prisma } from "./db";
import { hashPassword } from "./password";
import { exportUserData } from "./profile";
import { createUser } from "./users";

beforeEach(resetDb);

async function member(name: string, password?: string) {
  const u = await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date() });
  return prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date(), passwordHash: password ? await hashPassword(password) : null } });
}

describe("deleteAccount", () => {
  it("wipes personal data and keeps the row, and needs the password", async () => {
    const u = await member("ann", "correct horse battery 9!");
    await prisma.session.create({ data: { userId: u.id, tokenHash: "h", expiresAt: new Date(Date.now() + 1e6) } });
    await expect(deleteAccount(u.id, "wrong")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await deleteAccount(u.id, "correct horse battery 9!");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after.email).toMatch(/@deleted\.invalid$/);
    expect(after).toMatchObject({ passwordHash: null, googleId: null, emailVerifiedAt: null });
    expect(after.deletedAt).not.toBeNull();
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
    await expect(deleteAccount(u.id, undefined)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // The e-mail address can be used again.
    await expect(createUser({ email: "ann@test.local", username: "ann" })).resolves.toBeTruthy();
  });

  it("deletes messages and conversations, but keeps those a report relies on", async () => {
    const buyer = await member("bob");
    const owner = await member("cat");
    const creator = await prisma.creator.create({ data: { userId: owner.id, handle: "cat", displayName: "Cat" } });
    const kept = await prisma.conversation.create({ data: { userId: buyer.id, creatorId: creator.id } });
    const m = await prisma.message.create({ data: { conversationId: kept.id, senderId: buyer.id, body: "bad words" } });
    await prisma.messageReport.create({ data: { reporterId: owner.id, reportedUserId: buyer.id, conversationId: kept.id, messageId: m.id, bodySnapshot: "bad words", reason: "HARASSMENT" } });
    const gone = await prisma.conversation.create({ data: { userId: buyer.id, creatorId: (await prisma.creator.create({ data: { userId: (await member("dan")).id, handle: "dan", displayName: "Dan" } })).id } });
    await prisma.message.create({ data: { conversationId: gone.id, senderId: buyer.id, body: "hello" } });

    await deleteAccount(buyer.id, undefined);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: m.id } })).body).toBe("[deleted]");
    expect((await prisma.messageReport.findFirstOrThrow()).bodySnapshot).toBe("bad words");
    expect(await prisma.conversation.findUnique({ where: { id: gone.id } })).toBeNull();
  });

  it("takes a creator's draws off sale", async () => {
    const owner = await member("eve");
    const creator = await prisma.creator.create({ data: { userId: owner.id, handle: "eve", displayName: "Eve", bio: "hi" } });
    const series = await prisma.series.create({ data: { creatorId: creator.id, slug: "s", title: "S", rarities: [], shardConfig: {}, status: "LIVE" } });
    await deleteAccount(owner.id, undefined);
    expect((await prisma.series.findUniqueOrThrow({ where: { id: series.id } })).status).toBe("ARCHIVED");
    expect(await prisma.creator.findUniqueOrThrow({ where: { id: creator.id } })).toMatchObject({ active: false, bio: null, displayName: "Deleted creator" });
  });
});

describe("exportUserData", () => {
  it("includes messages and never leaks an unrevealed server seed", async () => {
    const u = await member("fay");
    const owner = await member("gus");
    const creator = await prisma.creator.create({ data: { userId: owner.id, handle: "gus", displayName: "Gus" } });
    const conv = await prisma.conversation.create({ data: { userId: u.id, creatorId: creator.id } });
    await prisma.message.create({ data: { conversationId: conv.id, senderId: u.id, body: "hi gus" } });
    const data = await exportUserData(u.id);
    expect(data.conversations[0].messages).toMatchObject([{ from: "me", body: "hi gus" }]);
    expect(data.fairnessSeeds.length).toBeGreaterThan(0);
    expect(data.fairnessSeeds.every((s) => s.serverSeed === null)).toBe(true);
  });
});
