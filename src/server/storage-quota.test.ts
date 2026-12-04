import { mkdtempSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { POST as coverRoute } from "@/app/api/creator/series/[id]/cover/route";
import { POST as photoRoute } from "@/app/api/creator/series/[id]/photos/route";
import { POST as seriesRoute } from "@/app/api/creator/series/route";
import { POST as featureRequestRoute } from "@/app/api/feature-requests/route";
import { MB } from "@/lib/storage-quota";
import { createSeries, enableCreator } from "./creator";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { uploadRelease } from "./model-releases";
import { createSession } from "./session";
import { alertModerators, storedBytes } from "./storage-quota";
import { createUser } from "./users";

/*
 * Storage quota (flag storageQuota): bytes stored per rolling 24 hours, bytes stored in all, draft collections at once.
 * Flag off: every upload answers exactly as before and nothing is counted. Moderators are exempt.
 * Mirrored in rust/crates/catalog/tests/storage_quota.rs.
 */

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
type Sent = { to: string; kind: string; subject: string; text: string };
const sent: Sent[] = [];
vi.mock("./mail", async () => {
  const real = await vi.importActual<typeof import("./mail")>("./mail");
  return {
    appUrl: () => "http://app.test",
    mails: { ...real.mails, featureRequested: (to: string) => ({ to, kind: "FEATURE_REQUESTED", subject: "request", text: "" }) },
    sendMail: async (m: Sent) => { sent.push(m); },
  };
});

const ENV = ["STORAGE_QUOTA_DAILY_MB", "STORAGE_QUOTA_TOTAL_MB", "STORAGE_QUOTA_DRAFTS", "SUPER_ADMIN_EMAIL", "MODEL_RELEASE_KEY"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let storage: string;
beforeAll(() => { storage = process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-quota-")); });
afterEach(() => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });

let creatorId: string, adminId: string, seriesId: string;
beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  for (const k of ENV) delete process.env[k];
  const mk = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  creatorId = await mk("c@test.local", "lea");
  adminId = await mk("a@test.local", "admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  await prisma.user.updateMany({ data: { emailVerifiedAt: new Date() } });
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  seriesId = (await createSeries(creatorId, { title: "Sunsets", description: null })).id;
  sessionToken = (await createSession(creatorId)).token;
});

const quotaOn = () => setFlag(adminId, "storageQuota", true);
const files = async (dir: string) => (await readdir(path.join(storage, dir)).catch(() => [] as string[])).length;
const png = (n = 0) => sharp({ create: { width: 64 + n, height: 48, channels: 3, background: { r: 200, g: 90, b: 40 } } }).png().toBuffer();

async function multipart(file: Buffer | null, fields: Record<string, string> = {}, name = "file") {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append(name, new File([new Uint8Array(file)], "upload.png"));
  const encoded = new Response(fd);
  return { body: Buffer.from(await encoded.arrayBuffer()), contentType: encoded.headers.get("content-type")! };
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const post = (body: BodyInit, contentType: string, lang = "en") => new Request("http://app.test/x", {
  method: "POST", body, headers: { "content-type": contentType, "accept-language": lang }, duplex: "half",
} as RequestInit);
const uploadPhoto = async (lang = "en", n = 0) => {
  const { body, contentType } = await multipart(await png(n), { title: "Dusk" });
  return photoRoute(post(body, contentType, lang), ctx(seriesId));
};
const newSeries = (lang = "en") => seriesRoute(new Request("http://app.test/x", {
  method: "POST", body: JSON.stringify({ title: "Another one" }), headers: { "content-type": "application/json", "accept-language": lang },
}), ctx(""));
type Err = { error: { code: string; message: string } };
/** Uploads already counted in the window: `bytes` each, `hoursAgo` each. */
const counted = (rows: [bytes: number, hoursAgo: number][], userId = creatorId) =>
  prisma.storageUpload.createMany({ data: rows.map(([bytes, h]) => ({ userId, kind: "photo", bytes, createdAt: new Date(Date.now() - h * 3600_000) })) });
/** Stored bytes the member already holds, without files: one feature-request attachment of this size. */
const holding = (bytes: number, userId = creatorId) =>
  prisma.featureRequest.create({ data: { userId, title: "t", description: "d", attachments: { create: { name: "a.zip", storageKey: "attachments/x.zip", size: bytes } } } });
const utc = (d: Date) => `${new Date(Math.ceil(d.getTime() / 60_000) * 60_000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

describe("flag off: uploads behave exactly as before", () => {
  it("photo, cover, new collection and attachments go through past every limit, and nothing is counted", async () => {
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    process.env.STORAGE_QUOTA_DRAFTS = "1";
    await counted([[5 * MB, 1]]);
    await holding(5 * MB);
    const before = await prisma.storageUpload.count();
    const photo = await uploadPhoto();
    expect(photo.status).toBe(200);
    expect(Object.keys(await photo.json())).toEqual(["id", "number"]);
    const { body, contentType } = await multipart(await png());
    const cover = await coverRoute(post(body, contentType), ctx(seriesId));
    expect([cover.status, await cover.json()]).toEqual([200, { ok: true }]);
    const series = await newSeries();
    expect(series.status).toBe(200);
    expect(Object.keys(await series.json())).toEqual(["id", "slug"]);
    await setFlag(adminId, "featureRequests", true);
    const fr = await multipart(await png(), { title: "Dark mode", description: "Please." }, "files");
    expect((await featureRequestRoute(post(fr.body, fr.contentType), ctx(""))).status).toBe(200);
    expect(await prisma.storageUpload.count()).toBe(before);
  });
});

describe("flag on", () => {
  it("counts each stored file once, with its size on disk, and forgets rows older than 24 hours", async () => {
    await quotaOn();
    await counted([[123, 30]]);
    expect((await uploadPhoto()).status).toBe(200);
    const rows = await prisma.storageUpload.findMany();
    const photo = await prisma.photo.findFirstOrThrow();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: creatorId, kind: "photo", bytes: (await stat(path.join(storage, photo.storageKey))).size });
    expect(await storedBytes(creatorId)).toBe(rows[0].bytes);
  });

  it("daily: no room left is refused before the file is processed, with the use and when it fits, in French", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    await counted([[0.75 * MB, 20], [0.25 * MB, 2]]);
    const oldest = (await prisma.storageUpload.findFirstOrThrow({ orderBy: { createdAt: "asc" } })).createdAt;
    const before = await files("photos");
    const res = await uploadPhoto("fr");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "STORAGE_QUOTA_REACHED", message:
      `Limite d'envoi quotidienne atteinte : tu as envoyé 1 Mo sur tes 1 Mo des dernières 24 heures. Ce fichier passera à partir du ${utc(new Date(oldest.getTime() + 24 * 3600_000))}.` } });
    expect(await files("photos")).toBe(before);
    expect(await prisma.photo.count()).toBe(0);
  });

  it("daily: a stored file that doesn't fit in what is left is deleted, and the message says when it will", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    await counted([[MB - 30, 3], [20, 1]]);
    const oldest = (await prisma.storageUpload.findFirstOrThrow({ orderBy: { createdAt: "asc" } })).createdAt;
    const before = await files("photos");
    const res = await uploadPhoto();
    expect(res.status).toBe(409);
    expect(((await res.json()) as Err).error.message).toBe(
      `Daily upload limit reached: you have uploaded 1 MB of your 1 MB in the last 24 hours. This file will fit from ${utc(new Date(oldest.getTime() + 24 * 3600_000))}.`);
    expect(await files("photos")).toBe(before);
    expect(await prisma.photo.count()).toBe(0);
    expect(await prisma.storageUpload.count()).toBe(2);
  });

  it("daily: uploads older than 24 hours don't count", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    await counted([[MB, 25]]);
    expect((await uploadPhoto()).status).toBe(200);
    // The old row left with this upload: only the new one remains.
    expect(await prisma.storageUpload.count()).toBe(1);
  });

  it("total: photos, covers, releases and attachments count; over the limit is refused, cover included, nothing stored", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    await holding(MB);
    const before = [await files("photos"), await files("covers")];
    const res = await uploadPhoto("fr");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "STORAGE_QUOTA_REACHED", message:
      "Limite de stockage atteinte : tes fichiers occupent 1 Mo sur tes 1 Mo. Supprime des photos, des vidéos ou des collections en brouillon pour faire de la place." } });
    const { body, contentType } = await multipart(await png());
    const cover = await coverRoute(post(body, contentType), ctx(seriesId));
    expect(cover.status).toBe(409);
    expect(((await cover.json()) as Err).error.message).toBe("Storage limit reached: your files take up 1 MB of your 1 MB. Delete photos, videos or draft collections to make room.");
    expect([await files("photos"), await files("covers")]).toEqual(before);
    expect(await prisma.storageUpload.count()).toBe(0);
  });

  it("total: a file that would cross the limit is deleted once stored", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    await holding(MB - 10);
    const before = await files("photos");
    const res = await uploadPhoto();
    expect(res.status).toBe(409);
    expect(((await res.json()) as Err).error.code).toBe("STORAGE_QUOTA_REACHED");
    expect(await files("photos")).toBe(before);
  });

  it("total: stored sizes come from the disk and the existing columns", async () => {
    await quotaOn();
    expect((await uploadPhoto("en", 1)).status).toBe(200);
    expect((await uploadPhoto("en", 2)).status).toBe(200);
    const { body, contentType } = await multipart(await png());
    expect((await coverRoute(post(body, contentType), ctx(seriesId))).status).toBe(200);
    await holding(1000);
    const counted = (await prisma.storageUpload.findMany()).reduce((n, r) => n + r.bytes, 0);
    expect(await storedBytes(creatorId)).toBe(counted + 1000);
  });

  it("drafts: at most STORAGE_QUOTA_DRAFTS collections in draft at once", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_DRAFTS = "2";
    expect((await newSeries()).status).toBe(200);
    const res = await newSeries("fr");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "STORAGE_QUOTA_REACHED", message:
      "Limite de brouillons atteinte : tu as déjà 2 collections en brouillon (maximum 2). Soumets ou supprime un brouillon pour en créer un nouveau." } });
    // A collection that left draft frees a place.
    await prisma.series.update({ where: { id: seriesId }, data: { status: "LIVE" } });
    expect((await newSeries()).status).toBe(200);
  });

  it("drafts: 10 by default", async () => {
    await quotaOn();
    for (let i = 1; i < 10; i++) await createSeries(creatorId, { title: `S${i}`, description: null });
    const res = await newSeries();
    expect(((await res.json()) as Err).error.message).toBe("Draft limit reached: you already have 10 draft collections (maximum 10). Submit or delete a draft to create a new one.");
  });

  it("feature-request attachments count toward the daily limit; a request without files is never refused", async () => {
    await quotaOn();
    await setFlag(adminId, "featureRequests", true);
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    await counted([[MB, 1]]);
    const before = await files("attachments");
    const withFile = await multipart(await png(), { title: "Dark mode", description: "Please." }, "files");
    const res = await featureRequestRoute(post(withFile.body, withFile.contentType), ctx(""));
    expect(res.status).toBe(409);
    expect(((await res.json()) as Err).error.message).toMatch(/^Daily upload limit reached/);
    expect(await files("attachments")).toBe(before);
    expect(await prisma.featureRequest.count()).toBe(0);
    const noFile = await multipart(null, { title: "Dark mode", description: "Please." });
    expect((await featureRequestRoute(post(noFile.body, noFile.contentType), ctx(""))).status).toBe(200);
  });

  it("model releases count: a refused release leaves no encrypted file", async () => {
    await quotaOn();
    await setFlag(adminId, "modelReleases", true);
    process.env.MODEL_RELEASE_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");
    const person = await prisma.depictedPerson.create({ data: { seriesId, alias: "Alice", adultAttested: true, consentAttested: true, attestedAt: new Date(), attestationVersion: "v" } });
    const pdf = Buffer.from("%PDF-1.7\nsigned release, a test document\n%%EOF");
    const before = await files("releases");
    await uploadRelease(creatorId, seriesId, person.id, pdf);
    expect(await prisma.storageUpload.findFirstOrThrow()).toMatchObject({ kind: "release" });
    expect(await storedBytes(creatorId)).toBe(pdf.length);
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    await holding(MB);
    await expect(uploadRelease(creatorId, seriesId, person.id, pdf)).rejects.toMatchObject({ code: "STORAGE_QUOTA_REACHED" });
    expect(await files("releases")).toBe(before + 1);
    expect(await prisma.modelRelease.count()).toBe(1);
  });

  it("moderators are exempt from every limit, and not counted", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    process.env.STORAGE_QUOTA_DRAFTS = "1";
    await prisma.user.update({ where: { id: creatorId }, data: { role: "ADMIN" } });
    await counted([[5 * MB, 1]]);
    await holding(5 * MB);
    expect((await uploadPhoto()).status).toBe(200);
    expect((await newSeries()).status).toBe(200);
    expect(await prisma.storageUpload.count()).toBe(1);
    // With SUPER_ADMIN_EMAIL set, only that account moderates: another ADMIN is a creator like the others.
    process.env.SUPER_ADMIN_EMAIL = "a@test.local";
    expect((await uploadPhoto()).status).toBe(409);
    process.env.SUPER_ADMIN_EMAIL = "c@test.local";
    expect((await uploadPhoto()).status).toBe(200);
  });
});

describe("emails to the moderators", () => {
  /** The quota emails sent so far (other emails, such as the feature-request one, left out). */
  const alerts = () => sent.filter((m) => m.kind.startsWith("STORAGE_QUOTA"));
  /** Waits until `n` quota emails were sent: they leave without the member's answer waiting for them. */
  const alerted = (n: number) => vi.waitFor(() => expect(alerts()).toHaveLength(n));
  /** Lets an email that should not go have the time to go, then checks it didn't. */
  const quiet = async (n: number) => { await new Promise((r) => setTimeout(r, 150)); expect(alerts()).toHaveLength(n); };

  it("total: a refusal emails the moderator which limit, the use, and links to the Accounts tab", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    await holding(MB);
    expect((await uploadPhoto()).status).toBe(409);
    await alerted(1);
    expect(alerts()[0]).toMatchObject({ to: "a@test.local", kind: "STORAGE_QUOTA_REACHED", subject: "@lea reached the storage limit" });
    expect(alerts()[0].text).toBe([
      "@lea's files take up 1 MB of their 1 MB. Their uploads are refused until they delete files.",
      "",
      "The limits are set on the server: STORAGE_QUOTA_DAILY_MB, STORAGE_QUOTA_TOTAL_MB, STORAGE_QUOTA_DRAFTS. At most one email per member and limit every 24 hours.",
      "",
      "Review it in the moderation panel:\nhttp://app.test/#admin=users",
    ].join("\n"));
  });

  it("daily: a refusal emails when uploads will go through again, in the moderator's language", async () => {
    await quotaOn();
    await prisma.user.update({ where: { id: adminId }, data: { locale: "fr" } });
    process.env.STORAGE_QUOTA_DAILY_MB = "1";
    await counted([[MB, 2]]);
    const oldest = (await prisma.storageUpload.findFirstOrThrow()).createdAt;
    expect((await uploadPhoto()).status).toBe(409);
    await alerted(1);
    expect(alerts()[0]).toMatchObject({ kind: "STORAGE_QUOTA_REACHED", subject: "@lea a atteint la limite d'envoi quotidienne" });
    expect(alerts()[0].text).toMatch(new RegExp(`^@lea a envoyé 1 Mo sur ses 1 Mo des dernières 24 heures\\. Ses envois sont refusés jusqu'au ${utc(new Date(oldest.getTime() + 24 * 3600_000))}\\.`));
  });

  it("drafts: a refused new collection emails the count and the maximum", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_DRAFTS = "1";
    expect((await newSeries()).status).toBe(409);
    await alerted(1);
    expect(alerts()[0]).toMatchObject({ kind: "STORAGE_QUOTA_REACHED", subject: "@lea reached the draft limit" });
    expect(alerts()[0].text).toMatch(/^@lea has 1 draft collections \(maximum 1\)\. New collections are refused/);
  });

  it("near: an upload that brings the files to 80 % of the total limit emails the share, below it nothing", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    await holding(0.5 * MB);
    expect((await uploadPhoto()).status).toBe(200);
    await quiet(0);
    await holding(0.3 * MB);
    expect((await uploadPhoto("en", 1)).status).toBe(200);
    await alerted(1);
    expect(alerts()[0]).toMatchObject({ kind: "STORAGE_QUOTA_NEAR", subject: "@lea has used 80% of their storage" });
    expect(alerts()[0].text).toMatch(/^@lea's files take up 1 MB of their 1 MB\. Uploads will be refused past 1 MB\./);
  });

  it("at most one email per member and limit in any 24 hours; other limits and other members are counted apart", async () => {
    await alertModerators(creatorId, "total", { used: 5, limit: 5 });
    await alertModerators(creatorId, "total", { used: 5, limit: 5 });
    expect(alerts()).toHaveLength(1);
    await alertModerators(creatorId, "drafts", { count: 1, max: 1 });
    await alertModerators(adminId, "total", { used: 5, limit: 5 });
    expect(alerts()).toHaveLength(3);
    // 24 hours later the same limit emails again.
    await prisma.storageQuotaAlert.updateMany({ where: { userId: creatorId, kind: "total" }, data: { sentAt: new Date(Date.now() - 24 * 3600_000) } });
    await alertModerators(creatorId, "total", { used: 5, limit: 5 });
    expect(alerts()).toHaveLength(4);
    // Two refusals at the same moment: one email.
    await Promise.all([1, 2, 3].map(() => alertModerators(creatorId, "daily", { used: 1, limit: 1, freesAt: "x" })));
    expect(alerts()).toHaveLength(5);
  });

  it("a refused member keeps getting the error, without a second email the same day", async () => {
    await quotaOn();
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    await holding(MB);
    expect((await uploadPhoto()).status).toBe(409);
    await alerted(1);
    expect((await uploadPhoto()).status).toBe(409);
    await quiet(1);
  });

  it("flag off and moderators: no email", async () => {
    process.env.STORAGE_QUOTA_TOTAL_MB = "1";
    process.env.STORAGE_QUOTA_DRAFTS = "1";
    await holding(MB);
    expect((await uploadPhoto()).status).toBe(200);
    await quotaOn();
    await prisma.user.update({ where: { id: creatorId }, data: { role: "ADMIN" } });
    expect((await uploadPhoto()).status).toBe(200);
    expect((await newSeries()).status).toBe(200);
    await quiet(0);
    expect(await prisma.storageQuotaAlert.count()).toBe(0);
  });
});
