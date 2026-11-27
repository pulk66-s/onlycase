import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { type ApiScope, authenticateBearer, createApiToken } from "./api-tokens";
import { prisma } from "./db";
import {
  addFeatureComment, attachmentFor, COMMENT_EMAIL_COOLDOWN_MS, createFeatureRequest, deleteFeatureComment, deleteFeatureRequest, featureRequestFeed, followFeatureRequest,
  listFeatureComments, listFeatureRequests, updateFeatureRequest, voteFeatureRequest,
} from "./feature-requests";
import { readAttachment } from "./storage";
import { createUser } from "./users";

const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    featureRequested: (to: string, req: { title: string; author: string; files: string[] }, link: string) =>
      ({ to, subject: `request ${req.title}`, text: `${req.author} ${req.files.join(",")} ${link}` }),
    featureCommented: (to: string, c: { title: string; author: string; body: string; reply: boolean }, link: string) =>
      ({ to, subject: `${c.reply ? "reply" : "comment"} ${c.title}`, text: `${c.author}: ${c.body} ${link}` }),
    featureStatusChanged: (to: string, c: { title: string; status: string; response: string | null }, link: string) =>
      ({ to, subject: `status ${c.title}`, text: `${c.status} ${c.response} ${link}` }),
  },
  sendMail: async (m: { to: string; subject: string; text: string }) => { sent.push(m); },
}));

const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]); // empty archive
let png: Buffer;
let admin: { id: string; email: string; role: string };
let member: { id: string; email: string; role: string };
let other: { id: string; email: string; role: string };
const ask = { title: "Dark mode", description: "Please add a dark theme." };
const flush = () => new Promise((r) => setTimeout(r, 150)); // the emails are sent without being awaited

beforeAll(async () => {
  process.env.STORAGE_DIR = await mkdtemp(path.join(tmpdir(), "oc-fr-"));
  png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#09f" } }).png().toBuffer();
});

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  delete process.env.SUPER_ADMIN_EMAIL;
  const a = await createUser({ email: "admin@test.local", username: "admin" });
  await prisma.user.update({ where: { id: a.id }, data: { role: "ADMIN" } });
  admin = { id: a.id, email: "admin@test.local", role: "ADMIN" };
  member = { id: (await createUser({ email: "jeanne@test.local", username: "jeanne" })).id, email: "jeanne@test.local", role: "USER" };
  other = { id: (await createUser({ email: "paul@test.local", username: "paul" })).id, email: "paul@test.local", role: "USER" };
});

describe("feature requests", () => {
  it("stores the request with its files and emails the admins", async () => {
    const { id } = await createFeatureRequest(member.id, ask, [{ name: "mockup.png", data: png }, { name: "../../etc/project.zip", data: ZIP }]);
    await flush();
    expect(sent).toEqual([{ to: "admin@test.local", subject: "request Dark mode", text: "jeanne mockup.png,project.zip http://app.test/#features" }]);

    const [r] = await listFeatureRequests(other);
    expect(r).toMatchObject({ id, title: "Dark mode", status: "SUBMITTED", author: "jeanne", mine: false });
    const [image, zip] = r.attachments;
    expect(image).toMatchObject({ name: "mockup.png", image: true });
    expect(image.url).not.toBeNull(); // images: every member
    expect(zip).toMatchObject({ name: "project.zip", image: false, url: null }); // zips: author and admins only
    expect((await listFeatureRequests(member))[0].attachments[1].url).not.toBeNull();
    expect((await listFeatureRequests(admin))[0].attachments[1].url).not.toBeNull();

    // The image is re-encoded (WebP), the zip kept byte for byte; the zip is refused to another member.
    const stored = await attachmentFor(other, image.id);
    expect((await sharp(await readAttachment(stored.storageKey)).metadata()).format).toBe("webp");
    await expect(attachmentFor(other, zip.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await readAttachment((await attachmentFor(admin, zip.id)).storageKey)).toEqual(ZIP);
  });

  it("only emails the super admin when one is set", async () => {
    process.env.SUPER_ADMIN_EMAIL = "boss@test.local";
    await createUser({ email: "boss@test.local", username: "boss" });
    await createFeatureRequest(member.id, ask, []);
    await flush();
    expect(sent.map((m) => m.to)).toEqual(["boss@test.local"]);
  });

  it("refuses other files, and keeps nothing when one of them is bad", async () => {
    await expect(createFeatureRequest(member.id, ask, [{ name: "a.png", data: png }, { name: "evil.exe", data: Buffer.from("MZ not an image") }]))
      .rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(createFeatureRequest(member.id, { ...ask, title: " " }, [])).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(createFeatureRequest(member.id, ask, new Array(9).fill({ name: "x.zip", data: ZIP }))).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await prisma.featureRequest.count()).toBe(0);
    expect(await prisma.featureRequestAttachment.count()).toBe(0);
  });

  it("moves along the steps; turning one down needs a reason, shown to everyone", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    await updateFeatureRequest(admin.id, id, { status: "IN_PROGRESS", response: "Planned for November" });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ status: "IN_PROGRESS", response: "Planned for November" });
    expect((await listFeatureRequests(other))[0].statusChangedAt).not.toBeNull();

    await expect(updateFeatureRequest(admin.id, id, { status: "REJECTED", response: "  " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await updateFeatureRequest(admin.id, id, { status: "REJECTED", response: "Out of scope for the beta" });
    expect((await listFeatureRequests(member))[0]).toMatchObject({ status: "REJECTED", response: "Out of scope for the beta", mine: true });
  });

  it("keeps the answer when a status comes without one, and clears it on null", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    await updateFeatureRequest(admin.id, id, { status: "ACCEPTED", response: "Thanks, it's on the list!" });
    await updateFeatureRequest(admin.id, id, { status: "SHIPPED" });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ status: "SHIPPED", response: "Thanks, it's on the list!" });
    await updateFeatureRequest(admin.id, id, { status: "REJECTED" });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ status: "REJECTED", response: "Thanks, it's on the list!" });
    await expect(updateFeatureRequest(admin.id, id, { status: "REJECTED", response: null })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await updateFeatureRequest(admin.id, id, { status: "SHIPPED", response: null });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ status: "SHIPPED", response: null });
  });

  it("deletes a request with its files, and an erased account takes its requests along", async () => {
    const first = await createFeatureRequest(member.id, ask, [{ name: "a.zip", data: ZIP }]);
    const key = (await prisma.featureRequestAttachment.findFirstOrThrow()).storageKey;
    await deleteFeatureRequest(first.id);
    await expect(readAttachment(key)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await createFeatureRequest(member.id, ask, [{ name: "b.zip", data: ZIP }]);
    const key2 = (await prisma.featureRequestAttachment.findFirstOrThrow()).storageKey;
    await deleteAccount(member.id, undefined);
    expect(await prisma.featureRequest.count()).toBe(0);
    await expect(readAttachment(key2)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("feed", () => {
  it("feeds an admin:read token every request since a date (inclusive), oldest first, with its score and comments", async () => {
    await prisma.user.updateMany({ data: { emailVerifiedAt: new Date() } });
    const at = (s: string) => new Date(`2026-11-10T10:00:${s}Z`);
    for (const [title, createdAt] of [["second", at("02")], ["first", at("01")], ["third", at("03")]] as const) {
      await prisma.featureRequest.create({ data: { userId: member.id, title, description: `about ${title}`, createdAt } });
    }
    const second = await prisma.featureRequest.findFirstOrThrow({ where: { title: "second" } });
    await voteFeatureRequest(other.id, second.id, 1);
    await addFeatureComment(other.id, second.id, { body: "yes" });
    const caller = (id: string, scopes: ApiScope[]) => createApiToken(id, { name: "my_world", scopes }).then((t) => authenticateBearer(`Bearer ${t.token}`));

    const boss = await caller(admin.id, ["admin:read"]);
    expect((await featureRequestFeed(boss, new Date(0))).map((r) => r.title)).toEqual(["first", "second", "third"]);
    const feed = await featureRequestFeed(boss, at("02"));
    expect(feed.map((r) => r.title)).toEqual(["second", "third"]);
    expect(feed[0]).toEqual({
      id: second.id, title: "second", description: "about second", status: "SUBMITTED", from: "jeanne", score: 1, comments: 1,
      createdAt: "2026-11-10T10:00:02.000Z", url: `http://app.test/#feature=${second.id}`,
    });

    await expect(featureRequestFeed(await caller(admin.id, ["read"]), new Date(0))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("votes", () => {
  it("votes up or down, changes or takes the vote back; the board shows the score and the viewer's vote", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const third = (await createUser({ email: "lea@test.local", username: "lea" })).id;
    expect(await voteFeatureRequest(other.id, id, 1)).toEqual({ score: 1, myVote: 1 });
    expect(await voteFeatureRequest(third, id, -1)).toEqual({ score: 0, myVote: -1 });
    expect(await voteFeatureRequest(third, id, 1)).toEqual({ score: 2, myVote: 1 });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ score: 2, myVote: 1, comments: 0 });
    expect(await voteFeatureRequest(other.id, id, 0)).toEqual({ score: 1, myVote: 0 });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ score: 1, myVote: 0 });
    expect((await listFeatureRequests(member))[0]).toMatchObject({ score: 1, myVote: 0 });
  });

  it("refuses a vote on one's own request or on an unknown one", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    await expect(voteFeatureRequest(member.id, id, 1)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(voteFeatureRequest(other.id, "nope", 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.featureVote.count()).toBe(0);
  });

  it("an up-vote follows the request, a down-vote doesn't, and voting again doesn't undo an unfollow", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    expect((await listFeatureRequests(member))[0].following).toBe(true); // the author follows their request
    await voteFeatureRequest(other.id, id, -1);
    expect((await listFeatureRequests(other))[0].following).toBe(false);
    await voteFeatureRequest(other.id, id, 1);
    expect((await listFeatureRequests(other))[0].following).toBe(true);
    expect(await followFeatureRequest(other.id, id, false)).toEqual({ following: false });
    await voteFeatureRequest(other.id, id, 0);
    await voteFeatureRequest(other.id, id, 1);
    expect((await listFeatureRequests(other))[0].following).toBe(false);
    await expect(followFeatureRequest(other.id, "nope", true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("comments", () => {
  it("builds a thread with replies; a removed comment stays as a placeholder and isn't counted", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const top = await addFeatureComment(other.id, id, { body: "  Yes please!  " });
    expect(top).toMatchObject({ body: "Yes please!", parentId: null, author: "paul", mine: true, team: false, deleted: false });
    const reply = await addFeatureComment(admin.id, id, { body: "On it.", parentId: top.id });
    expect(reply).toMatchObject({ parentId: top.id, author: "admin", team: true });
    expect((await listFeatureRequests(member))[0].comments).toBe(2);

    await deleteFeatureComment(other, top.id);
    const thread = await listFeatureComments(member, id);
    expect(thread.map((c) => [c.body, c.deleted, c.author])).toEqual([["", true, null], ["On it.", false, "admin"]]);
    expect((await listFeatureRequests(member))[0].comments).toBe(1);
    await expect(addFeatureComment(member.id, id, { body: "late", parentId: top.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteFeatureComment(other, top.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("checks the text, the request and the parent", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const elsewhere = await createFeatureRequest(member.id, { ...ask, title: "Sound" }, []);
    const c = await addFeatureComment(other.id, elsewhere.id, { body: "hi" });
    await expect(addFeatureComment(other.id, id, { body: "   " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(addFeatureComment(other.id, id, { body: "x".repeat(2001) })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(addFeatureComment(other.id, "nope", { body: "hi" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(addFeatureComment(other.id, id, { body: "hi", parentId: c.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listFeatureComments(other, "nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("only its author or a moderator removes a comment", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const c = await addFeatureComment(other.id, id, { body: "spam" });
    await expect(deleteFeatureComment(member, c.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await deleteFeatureComment(admin, c.id);
    expect(await prisma.featureComment.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ body: "" });
    await expect(deleteFeatureComment(admin, "nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an erased account's comments are emptied in place, its votes and follows removed", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const c = await addFeatureComment(other.id, id, { body: "my opinion" });
    await addFeatureComment(member.id, id, { body: "thanks", parentId: c.id });
    await voteFeatureRequest(other.id, id, 1);
    await deleteAccount(other.id, undefined);
    const thread = await listFeatureComments(member, id);
    expect(thread.map((x) => [x.body, x.deleted, x.author])).toEqual([["", true, null], ["thanks", false, "jeanne"]]);
    expect(await prisma.featureVote.count()).toBe(0);
    expect(await prisma.featureFollow.count({ where: { userId: other.id } })).toBe(0);
  });
});

describe("follower emails", () => {
  it("a comment emails every follower but its writer, at most once an hour per request", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const third = await createUser({ email: "lea@test.local", username: "lea" });
    await voteFeatureRequest(third.id, id, 1);
    await flush();
    sent.length = 0;

    const first = await addFeatureComment(other.id, id, { body: "Great idea" });
    await flush();
    expect(sent.map((m) => [m.to, m.subject, m.text]).sort()).toEqual([
      ["jeanne@test.local", "comment Dark mode", `paul: Great idea http://app.test/#feature=${id}`],
      ["lea@test.local", "comment Dark mode", `paul: Great idea http://app.test/#feature=${id}`],
    ]);

    // Paul now follows too; the others were emailed less than an hour ago.
    sent.length = 0;
    await addFeatureComment(member.id, id, { body: "Thanks!", parentId: first.id });
    await flush();
    expect(sent.map((m) => [m.to, m.subject])).toEqual([["paul@test.local", "reply Dark mode"]]);

    // An hour later, Léa hears about the next one again.
    await prisma.featureFollow.updateMany({ data: { notifiedAt: new Date(Date.now() - COMMENT_EMAIL_COOLDOWN_MS - 1000) } });
    sent.length = 0;
    await addFeatureComment(member.id, id, { body: "Any news?" });
    await flush();
    expect(sent.map((m) => m.to).sort()).toEqual(["lea@test.local", "paul@test.local"]);
  });

  it("a new status or answer emails the followers (even within the hour), not the admin, nor who unfollowed or was suspended", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    const third = await createUser({ email: "lea@test.local", username: "lea" });
    const fourth = await createUser({ email: "max@test.local", username: "max" });
    await voteFeatureRequest(other.id, id, 1);
    await voteFeatureRequest(third.id, id, 1);
    await voteFeatureRequest(fourth.id, id, 1);
    await followFeatureRequest(third.id, id, false);
    await prisma.user.update({ where: { id: fourth.id }, data: { bannedAt: new Date() } });
    await followFeatureRequest(admin.id, id, true);
    await addFeatureComment(admin.id, id, { body: "Looking into it" });
    await flush();
    sent.length = 0;

    await updateFeatureRequest(admin.id, id, { status: "ACCEPTED", response: "For December" });
    await flush();
    expect(sent.map((m) => [m.to, m.subject, m.text]).sort()).toEqual([
      ["jeanne@test.local", "status Dark mode", `ACCEPTED For December http://app.test/#feature=${id}`],
      ["paul@test.local", "status Dark mode", `ACCEPTED For December http://app.test/#feature=${id}`],
    ]);

    // Saving the same decision again sends nothing; a new answer alone does.
    sent.length = 0;
    await updateFeatureRequest(admin.id, id, { status: "ACCEPTED", response: "For December" });
    await flush();
    expect(sent).toEqual([]);
    await updateFeatureRequest(admin.id, id, { status: "ACCEPTED", response: "For January after all" });
    await flush();
    expect(sent.map((m) => m.to).sort()).toEqual(["jeanne@test.local", "paul@test.local"]);
  });

  it("a status email doesn't use up the hourly comment email", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    await updateFeatureRequest(admin.id, id, { status: "ACCEPTED", response: null });
    await flush();
    expect(sent.map((m) => [m.to, m.subject])).toContainEqual(["jeanne@test.local", "status Dark mode"]);
    sent.length = 0;
    await addFeatureComment(other.id, id, { body: "Nice" });
    await flush();
    expect(sent.map((m) => [m.to, m.subject])).toEqual([["jeanne@test.local", "comment Dark mode"]]);
  });
});
