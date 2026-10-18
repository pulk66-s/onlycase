import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { prisma } from "./db";
import { attachmentFor, createFeatureRequest, deleteFeatureRequest, listFeatureRequests, updateFeatureRequest } from "./feature-requests";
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
    await updateFeatureRequest(admin.id, id, { status: "IN_PROGRESS", response: "Planned for November" });
    expect((await listFeatureRequests(other))[0]).toMatchObject({ status: "IN_PROGRESS", response: "Planned for November" });
    expect((await listFeatureRequests(other))[0].statusChangedAt).not.toBeNull();

    await expect(updateFeatureRequest(admin.id, id, { status: "REJECTED", response: "  " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await updateFeatureRequest(admin.id, id, { status: "REJECTED", response: "Out of scope for the beta" });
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
});
