import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { prisma } from "./db";
import {
  addFeatureComment, attachmentFor, createFeatureRequest, deleteFeatureComment, deleteFeatureRequest, listFeatureComments, listFeatureRequests,
  updateFeatureRequest, voteFeatureRequest,
} from "./feature-requests";
import { readAttachment } from "./storage";
import { createUser } from "./users";

const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    featureRequested: (to: string, req: { title: string; author: string; files: string[] }, link: string) =>
      ({ to, subject: `request ${req.title}`, text: `${req.author} ${req.files.join(",")} ${link}` }),
  },
  sendMail: async (m: { to: string; subject: string; text: string }) => { sent.push(m); },
}));

const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]); // empty archive
let png: Buffer;
let admin: { id: string; email: string; role: string };
let member: { id: string; email: string; role: string };
let other: { id: string; email: string; role: string };
const ask = { title: "Dark mode", description: "Please add a dark theme." };
const flush = () => new Promise((r) => setTimeout(r, 20)); // the admin email is sent without being awaited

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
    await updateFeatureRequest(id, { status: "IN_PROGRESS", response: "Planned for November" });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ status: "IN_PROGRESS", response: "Planned for November" });
    expect((await listFeatureRequests(other))[0].statusChangedAt).not.toBeNull();

    await expect(updateFeatureRequest(id, { status: "REJECTED", response: "  " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await updateFeatureRequest(id, { status: "REJECTED", response: "Out of scope for the beta" });
    expect((await listFeatureRequests(member))[0]).toMatchObject({ status: "REJECTED", response: "Out of scope for the beta", mine: true });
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

  it("counts one upvote per member, withdrawable, and closes votes once shipped or turned down", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    expect(await voteFeatureRequest(other.id, id, true)).toEqual({ votes: 1, voted: true });
    expect(await voteFeatureRequest(other.id, id, true)).toEqual({ votes: 1, voted: true }); // twice: still one
    await voteFeatureRequest(admin.id, id, true);
    expect((await listFeatureRequests(other))[0]).toMatchObject({ votes: 2, voted: true, votable: true });
    expect((await listFeatureRequests(member))[0]).toMatchObject({ votes: 2, voted: false });

    expect(await voteFeatureRequest(other.id, id, false)).toEqual({ votes: 1, voted: false });
    await updateFeatureRequest(id, { status: "SHIPPED" });
    await expect(voteFeatureRequest(other.id, id, true)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ votes: 1, votable: false });
    await voteFeatureRequest(admin.id, id, false); // withdrawing stays possible
    await expect(voteFeatureRequest(other.id, "nope", true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lets every member comment; a comment is deleted by its author or an admin only", async () => {
    const { id } = await createFeatureRequest(member.id, ask, []);
    await expect(addFeatureComment(other.id, id, { body: "  " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const c1 = await addFeatureComment(other.id, id, { body: " Yes please, my eyes! " });
    await addFeatureComment(member.id, id, { body: "Thanks!" });
    await addFeatureComment(admin.id, id, { body: "On it." });

    const seen = await listFeatureComments(other, id);
    expect(seen).toMatchObject([
      { body: "Yes please, my eyes!", author: "paul", mine: true, byAuthor: false, byTeam: false, deletable: true },
      { body: "Thanks!", author: "jeanne", mine: false, byAuthor: true, deletable: false },
      { body: "On it.", author: "admin", byTeam: true, deletable: false },
    ]);
    expect((await listFeatureRequests(other))[0].comments).toBe(3);
    expect((await listFeatureComments(admin, id)).every((c) => c.deletable)).toBe(true);

    await expect(deleteFeatureComment(member, c1.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await deleteFeatureComment(other, c1.id);
    await deleteFeatureComment(admin, seen[1].id);
    expect((await listFeatureComments(other, id)).map((c) => c.body)).toEqual(["On it."]);

    // An erased account takes its votes and comments along; its requests go with theirs.
    const second = await createFeatureRequest(other.id, ask, []);
    await voteFeatureRequest(member.id, second.id, true);
    await addFeatureComment(member.id, second.id, { body: "+1" });
    await deleteAccount(member.id, undefined);
    expect(await prisma.featureRequestVote.count()).toBe(0);
    expect(await listFeatureComments(other, second.id)).toEqual([]);
    expect(await prisma.featureRequestComment.count()).toBe(0); // the first request (and the admin's comment) went with jeanne
  });
});
