import { mkdtempSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { POST as openReleaseRoute } from "@/app/api/admin/releases/[id]/route";
import { GET as depictedRoute } from "@/app/api/admin/series/[id]/depicted/route";
import { POST as uploadRoute } from "@/app/api/creator/series/[id]/depicted/[personId]/release/route";
import { POST as publishRoute } from "@/app/api/creator/series/[id]/publish/route";
import { ATTESTATION_TEXT, ATTESTATION_VERSION, MAX_RELEASE_REQUEST_BYTES } from "@/lib/model-releases";
import { keyIdOf, loadKeyring } from "@/lib/release-crypto";
import { addPhoto, createCase, createSeries, deleteSeries, enableCreator, getStudio, publishSeries } from "./creator";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { attestDepicted, listDepictedForModeration, openRelease, reportKeyring, rotateReleaseKeys, unknownStoredKeyIds, uploadRelease } from "./model-releases";
import { approveSeries } from "./moderation";
import { createSession } from "./session";
import { createUser } from "./users";

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const KEY_A = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");
const KEY_B = Buffer.from(Array.from({ length: 32 }, (_, i) => 32 + i)).toString("base64");
const KEY_B_ID = keyIdOf(Buffer.from(KEY_B, "base64"));
const ENV = ["MODEL_RELEASE_KEY", "MODEL_RELEASE_KEYS_PREVIOUS", "SUPER_ADMIN_EMAIL"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let storageDir: string;
beforeAll(() => { storageDir = mkdtempSync(path.join(tmpdir(), "oc-releases-")); process.env.STORAGE_DIR = storageDir; });
afterEach(() => {
  sessionToken = undefined;
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

const png = (n: number) => sharp({ create: { width: 40 + n, height: 50, channels: 3, background: { r: n * 30 % 255, g: 90, b: 120 } } }).png().toBuffer();
const pdf = Buffer.from("%PDF-1.7\nsigned release of Alice, a test document\n%%EOF");
const me = { alias: "Lea", isCreator: true, adult: true, consent: true };
const alice = { alias: "Alice", isCreator: false, adult: true, consent: true };

let creatorId: string, otherCreatorId: string, adminId: string, memberId: string;
const as = async (id: string | null) => { sessionToken = id ? (await createSession(id)).token : undefined; };
const flagOn = () => setFlag(adminId, "modelReleases", true);

async function draftReady(userId = creatorId) {
  const s = await createSeries(userId, { title: "Sunsets", description: null });
  for (let i = 0; i < 5; i++) await addPhoto(userId, s.id, await png(i), { title: `P${i}`, rarity: "COMMON" });
  await createCase(userId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2700 });
  return s.id;
}
/** A submitted collection with Lea and Alice listed (flag on). Returns the ids. */
async function submitted() {
  await flagOn();
  const seriesId = await draftReady();
  await publishSeries(creatorId, seriesId, true, [me, alice]);
  const people = await prisma.depictedPerson.findMany({ where: { seriesId }, orderBy: { alias: "asc" } });
  return { seriesId, aliceId: people[0].id, leaId: people[1].id };
}

beforeEach(async () => {
  await resetDb();
  process.env.MODEL_RELEASE_KEY = KEY_A;
  delete process.env.MODEL_RELEASE_KEYS_PREVIOUS;
  delete process.env.SUPER_ADMIN_EMAIL;
  const mk = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  creatorId = await mk("c@test.local", "lea");
  otherCreatorId = await mk("o@test.local", "other");
  memberId = await mk("m@test.local", "member");
  adminId = await mk("a@test.local", "admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  await prisma.user.updateMany({ data: { emailVerifiedAt: new Date() } });
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  await enableCreator(otherCreatorId, { handle: "other_x", displayName: "Other", acceptTerms: true });
});

describe("studio, flag modelReleases off (default)", () => {
  it("keeps the single certification: attestRights alone submits, a list sent anyway is ignored", async () => {
    const id = await draftReady();
    await expect(publishSeries(creatorId, id, false)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await publishSeries(creatorId, id, true, [{ alias: "", isCreator: false, adult: false, consent: false }]);
    expect((await prisma.series.findUniqueOrThrow({ where: { id } })).status).toBe("IN_REVIEW");
    expect(await prisma.depictedPerson.count()).toBe(0);
    expect((await getStudio(creatorId)).series[0].depicted).toEqual([]);
  });

  it("refuses release uploads (FEATURE_DISABLED), even with a key", async () => {
    const id = await draftReady();
    await expect(attestDepicted(creatorId, id, [me])).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    const p = await prisma.depictedPerson.create({ data: { seriesId: id, alias: "x", adultAttested: true, consentAttested: true, attestedAt: new Date(), attestationVersion: "v" } });
    await expect(uploadRelease(creatorId, id, p.id, pdf)).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
  });
});

describe("studio, flag modelReleases on", () => {
  it("requires the list of the people depicted for a new submission", async () => {
    await flagOn();
    const id = await draftReady();
    await expect(publishSeries(creatorId, id, true)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(publishSeries(creatorId, id, true, [])).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(publishSeries(creatorId, id, true, [{ ...alice, consent: false }])).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(publishSeries(creatorId, id, true, [{ ...alice, adult: false }])).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(publishSeries(creatorId, id, true, [{ ...alice, alias: "   " }])).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(publishSeries(creatorId, id, true, [me, { ...alice, isCreator: true }])).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(publishSeries(creatorId, id, false, [me])).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect((await prisma.series.findUniqueOrThrow({ where: { id } })).status).toBe("DRAFT");

    await publishSeries(creatorId, id, true, [me, { ...alice, alias: "  Alice  " }]);
    const s = await prisma.series.findUniqueOrThrow({ where: { id }, include: { depicted: { orderBy: { alias: "asc" } } } });
    expect(s.status).toBe("IN_REVIEW");
    expect(s.depicted.map((p) => [p.alias, p.isCreator, p.adultAttested, p.consentAttested, p.attestationVersion])).toEqual([
      ["Alice", false, true, true, ATTESTATION_VERSION], ["Lea", true, true, true, ATTESTATION_VERSION],
    ]);
    expect(s.depicted[0].attestedAt.getTime()).toBe(s.rightsAttestedAt!.getTime());
    const text = await prisma.releaseAttestationText.findUniqueOrThrow({ where: { version: ATTESTATION_VERSION } });
    expect(text.textEn).toBe(ATTESTATION_TEXT);
    expect(text.textFr).toMatch(/^Je certifie/);
    expect((await getStudio(creatorId)).series[0].depicted).toMatchObject([{ alias: "Lea", isCreator: true }, { alias: "Alice", releases: 0 }]);
  });

  it("the publish route takes the list as `depicted`", async () => {
    await flagOn();
    const id = await draftReady();
    await as(creatorId);
    const post = (body: unknown) => publishRoute(new Request("http://app.test/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
    expect((await post({ attestRights: true })).status).toBe(400);
    expect((await post({ attestRights: true, depicted: [me] })).status).toBe(200);
    expect(await prisma.depictedPerson.count({ where: { seriesId: id } })).toBe(1);
  });

  it("a photo added to a live collection needs the list again, and re-stamps it", async () => {
    const { seriesId } = await submitted();
    await approveSeries(adminId, seriesId);
    const before = await prisma.depictedPerson.findMany({ where: { seriesId } });
    await expect(addPhoto(creatorId, seriesId, await png(9), { rarity: "COMMON" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(await prisma.photo.count({ where: { seriesId, pendingAt: { not: null } } })).toBe(0);
    const ids = before.map((p) => ({ id: p.id, alias: p.alias, isCreator: p.isCreator, adult: true, consent: true }));
    await addPhoto(creatorId, seriesId, await png(9), { rarity: "COMMON", depicted: [...ids, { alias: "Bob", isCreator: false, adult: true, consent: true }] });
    const after = await prisma.depictedPerson.findMany({ where: { seriesId } });
    expect(after).toHaveLength(3);
    for (const p of before) expect(after.find((a) => a.id === p.id)!.attestedAt.getTime()).toBeGreaterThanOrEqual(p.attestedAt.getTime());
    expect(await prisma.photo.count({ where: { seriesId, pendingAt: { not: null } } })).toBe(1);
  });

  it("drafts and collections submitted before the flag are not asked anything when adding photos", async () => {
    const live = await draftReady();
    await publishSeries(creatorId, live, true);
    await approveSeries(adminId, live);
    await flagOn();
    // Drafts: the list comes with the submission, not with each photo.
    const draft = await createSeries(creatorId, { title: "Draft", description: null });
    await addPhoto(creatorId, draft.id, await png(1), { rarity: "COMMON" });
    // Live and submitted before the flag: adding photos now needs the list.
    await expect(addPhoto(creatorId, live, await png(2), { rarity: "COMMON" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await addPhoto(creatorId, live, await png(2), { rarity: "COMMON", depicted: [me] });
  });

  it("updating the list keeps a person who has a release on file, removes the others; locked during review", async () => {
    const { seriesId, aliceId, leaId } = await submitted();
    await uploadRelease(creatorId, seriesId, aliceId, pdf);
    await expect(attestDepicted(creatorId, seriesId, [{ id: leaId, ...me }])).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await approveSeries(adminId, seriesId);
    await attestDepicted(creatorId, seriesId, [{ id: leaId, ...me }]);
    expect((await prisma.depictedPerson.findMany({ where: { seriesId } })).map((p) => p.id).sort()).toEqual([aliceId, leaId].sort());
    await attestDepicted(creatorId, seriesId, [{ alias: "Carol", isCreator: false, adult: true, consent: true }]);
    expect((await prisma.depictedPerson.findMany({ where: { seriesId }, orderBy: { alias: "asc" } })).map((p) => p.alias)).toEqual(["Alice", "Carol"]);
    await expect(attestDepicted(otherCreatorId, seriesId, [me])).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("attestation history", () => {
  it("keeps every attestation as its own row; a person with a release keeps their name", async () => {
    const { seriesId, aliceId, leaId } = await submitted();
    await approveSeries(adminId, seriesId);
    await uploadRelease(creatorId, seriesId, aliceId, pdf);
    await expect(attestDepicted(creatorId, seriesId, [{ id: aliceId, ...alice, alias: "Alicia" }, { id: leaId, ...me }])).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await attestDepicted(creatorId, seriesId, [{ id: aliceId, ...alice }, { id: leaId, ...me, alias: "Lea M." }]);
    const rows = await prisma.depictedAttestation.findMany({ where: { seriesId }, orderBy: [{ attestedAt: "asc" }, { alias: "asc" }] });
    expect(rows.map((r) => [r.personId, r.alias, r.attestationVersion, r.attestedById])).toEqual([
      [aliceId, "Alice", ATTESTATION_VERSION, creatorId], [leaId, "Lea", ATTESTATION_VERSION, creatorId],
      [aliceId, "Alice", ATTESTATION_VERSION, creatorId], [leaId, "Lea M.", ATTESTATION_VERSION, creatorId],
    ]);
    expect((await prisma.depictedPerson.findUniqueOrThrow({ where: { id: leaId } })).alias).toBe("Lea M.");
    // A refused photo records no attestation.
    const before = await prisma.depictedAttestation.count();
    await expect(addPhoto(creatorId, seriesId, Buffer.from("not an image"), { rarity: "COMMON", depicted: [{ id: aliceId, ...alice }] })).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    expect(await prisma.depictedAttestation.count()).toBe(before);
  });
});

describe("keyring report", () => {
  it("names skipped previous keys by position and stored key ids nobody configured, never key material", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await reportKeyring(loadKeyring({}))).toEqual([]);
      const { seriesId, aliceId } = await submitted();
      await uploadRelease(creatorId, seriesId, aliceId, pdf);
      const stored = keyIdOf(Buffer.from(KEY_A, "hex"));
      const ring = loadKeyring({ MODEL_RELEASE_KEY: KEY_B, MODEL_RELEASE_KEYS_PREVIOUS: "oops" });
      expect(await unknownStoredKeyIds(ring)).toEqual([stored]);
      const lines = await reportKeyring(ring);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("entry 1 ignored");
      expect(lines[1]).toContain(stored);
      for (const l of spy.mock.calls.flat().map(String)) for (const secret of [KEY_A, KEY_B, "oops"]) expect(l).not.toContain(secret);
      expect(await reportKeyring(loadKeyring({ MODEL_RELEASE_KEY: KEY_A }))).toEqual([]);
      expect(await reportKeyring(loadKeyring({}))).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("release uploads", () => {
  it("are refused cleanly when MODEL_RELEASE_KEY is missing or malformed (503), never stored", async () => {
    const { seriesId, aliceId } = await submitted();
    for (const value of [undefined, "", "too-short", "a1".repeat(31), "a1".repeat(32)]) {
      if (value === undefined) delete process.env.MODEL_RELEASE_KEY; else process.env.MODEL_RELEASE_KEY = value;
      await expect(uploadRelease(creatorId, seriesId, aliceId, pdf)).rejects.toMatchObject({ code: "RELEASE_KEY_UNAVAILABLE", status: 503 });
    }
    expect(await prisma.modelRelease.count()).toBe(0);
    // A malformed previous key alone does not disable the current one.
    process.env.MODEL_RELEASE_KEY = KEY_A;
    process.env.MODEL_RELEASE_KEYS_PREVIOUS = "nope";
    await uploadRelease(creatorId, seriesId, aliceId, pdf);
  });

  it("are sniffed (PDF, JPEG, PNG, 10 MB) and checked against the creator and the collection", async () => {
    const { seriesId, aliceId } = await submitted();
    for (const bad of [Buffer.from("GIF89a..."), Buffer.from("plain text"), Buffer.alloc(0), Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)])]) {
      await expect(uploadRelease(creatorId, seriesId, aliceId, bad)).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    }
    await expect(uploadRelease(otherCreatorId, seriesId, aliceId, pdf)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const otherSeries = await createSeries(creatorId, { title: "Other", description: null });
    await expect(uploadRelease(creatorId, otherSeries.id, aliceId, pdf)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(uploadRelease(memberId, seriesId, aliceId, pdf)).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    await uploadRelease(creatorId, seriesId, aliceId, jpeg);
    await uploadRelease(creatorId, seriesId, aliceId, await png(3));
    expect((await prisma.modelRelease.findMany({ orderBy: { createdAt: "asc" } })).map((r) => r.mimeType)).toEqual(["image/jpeg", "image/png"]);
  });

  it("only ciphertext reaches the disk, under releases/, mode 0600, bound to its record", async () => {
    const { seriesId, aliceId } = await submitted();
    await as(creatorId);
    const fd = new FormData();
    fd.append("file", new File([pdf], "release.pdf"));
    const encoded = new Response(fd);
    const body = Buffer.from(await encoded.arrayBuffer());
    const contentType = encoded.headers.get("content-type")!;
    const upload = (length: string | null) => uploadRoute(
      new Request("http://app.test/x", { method: "POST", body, headers: { "content-type": contentType, ...(length === null ? {} : { "content-length": length }) } }),
      { params: Promise.resolve({ id: seriesId, personId: aliceId }) } as never,
    );
    // The declared size is checked before the body is read: missing, not a number, or over the limit.
    for (const length of [null, "abc", String(MAX_RELEASE_REQUEST_BYTES + 1)]) expect((await upload(length)).status).toBe(400);
    expect(await prisma.modelRelease.count()).toBe(0);
    const res = await upload(String(body.length));
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const r = await prisma.modelRelease.findUniqueOrThrow({ where: { id } });
    expect(r).toMatchObject({ seriesId, depictedPersonId: aliceId, mimeType: "application/pdf", sizeBytes: pdf.length, keyId: keyIdOf(Buffer.from(KEY_A, "hex")), uploadedById: creatorId });
    expect(r.storageKey).toMatch(/^releases\/[0-9a-f]{32}\.bin$/);
    const file = path.join(storageDir, r.storageKey);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const onDisk = await readFile(file);
    expect(onDisk.includes(Buffer.from("signed release of Alice"))).toBe(false);
    expect(onDisk.includes(Buffer.from("%PDF"))).toBe(false);
    expect((await readdir(path.join(storageDir, "releases"))).every((f) => f.endsWith(".bin"))).toBe(true);
    expect((await getStudio(creatorId)).series[0].depicted.find((p) => p.alias === "Alice")!.releases).toBe(1);
  });
});

describe("moderator access to releases", () => {
  async function withRelease() {
    const ids = await submitted();
    const { id } = await uploadRelease(creatorId, ids.seriesId, ids.aliceId, pdf);
    return { ...ids, releaseId: id };
  }
  const view = (releaseId: string, body: unknown) =>
    openReleaseRoute(new Request("http://app.test/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: releaseId }) } as never);

  it("is for moderators only: signed out 401, member or creator 404, nothing journaled", async () => {
    const { releaseId, seriesId } = await withRelease();
    expect((await view(releaseId, { reason: "Checking the consent" })).status).toBe(401);
    for (const who of [memberId, creatorId]) {
      await as(who);
      expect((await view(releaseId, { reason: "Checking the consent" })).status).toBe(404);
      expect((await depictedRoute(new Request("http://app.test/x"), { params: Promise.resolve({ id: seriesId }) } as never)).status).toBe(404);
    }
    expect(await prisma.releaseAccessLog.count()).toBe(0);
    expect(await prisma.moderationLog.count({ where: { action: "VIEW_MODEL_RELEASE" } })).toBe(0);
  });

  it("needs a reason, then streams the decrypted file as a no-store, nosniff attachment and journals it twice", async () => {
    const { releaseId, seriesId } = await withRelease();
    await as(adminId);
    expect((await view(releaseId, { reason: "  no " })).status).toBe(400);
    expect((await view(releaseId, {})).status).toBe(400);
    expect(await prisma.releaseAccessLog.count()).toBe(0);

    const res = await view(releaseId, { reason: "Report MINOR on photo 3: checking the consent" });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(pdf)).toBe(true);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="release-${releaseId}.pdf"`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");

    expect(await prisma.releaseAccessLog.findMany({ select: { releaseId: true, adminId: true, reason: true } })).toEqual([
      { releaseId, adminId, reason: "Report MINOR on photo 3: checking the consent" },
    ]);
    expect(await prisma.moderationLog.findMany({ where: { action: "VIEW_MODEL_RELEASE" }, select: { adminId: true, targetType: true, targetId: true, targetLabel: true, note: true } })).toEqual([
      { adminId, targetType: "release", targetId: releaseId, targetLabel: "Sunsets — Alice", note: "Report MINOR on photo 3: checking the consent" },
    ]);
    const listing = await depictedRoute(new Request("http://app.test/x"), { params: Promise.resolve({ id: seriesId }) } as never);
    expect(listing.headers.get("cache-control")).toBe("no-store");
    const { people } = (await listing.json()) as { people: { alias: string; releases: { id: string; views: number }[] }[] };
    expect(people.find((p) => p.alias === "Alice")!.releases).toEqual([expect.objectContaining({ id: releaseId, views: 1 })]);
    expect(JSON.stringify(people)).not.toContain("wrappedKey");
  });

  it("gives one constant error for a missing key, a wrong key or a tampered file, and still journals the attempt", async () => {
    const { releaseId } = await withRelease();
    const r = await prisma.modelRelease.findUniqueOrThrow({ where: { id: releaseId } });
    const errors: unknown[] = [];
    const attempt = async () => { try { await openRelease(adminId, releaseId, "Checking the release"); } catch (e) { errors.push(e); } };
    delete process.env.MODEL_RELEASE_KEY;
    await attempt();
    process.env.MODEL_RELEASE_KEY = KEY_B;
    await attempt();
    process.env.MODEL_RELEASE_KEY = KEY_A;
    const file = path.join(storageDir, r.storageKey);
    const blob = await readFile(file);
    blob[blob.length - 1] ^= 1;
    await writeFile(file, blob);
    await attempt();
    // A stored type outside PDF / JPEG / PNG is never served.
    blob[blob.length - 1] ^= 1;
    await writeFile(file, blob);
    await prisma.modelRelease.update({ where: { id: releaseId }, data: { mimeType: "text/html" } });
    await attempt();
    expect(errors).toHaveLength(4);
    for (const e of errors) expect(e).toMatchObject({ code: "RELEASE_UNREADABLE", message: "This release can't be read." });
    expect(await prisma.releaseAccessLog.count()).toBe(4);
    await expect(openRelease(adminId, "nope", "Checking the release")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists the people for the review queue, without content", async () => {
    const { seriesId, releaseId } = await withRelease();
    const people = await listDepictedForModeration(seriesId);
    expect(people.map((p) => [p.alias, p.adult, p.consent, p.releases.map((r) => r.id)])).toEqual([["Lea", true, true, []], ["Alice", true, true, [releaseId]]]);
  });
});

describe("key rotation", () => {
  it("re-wraps data keys only: dry run writes nothing, a real run moves them, a second run finds nothing", async () => {
    const { seriesId, aliceId, leaId } = await submitted();
    const a = await uploadRelease(creatorId, seriesId, aliceId, pdf);
    await uploadRelease(creatorId, seriesId, leaId, await png(4));
    const from = keyIdOf(Buffer.from(KEY_A, "hex"));
    const to = KEY_B_ID;
    const files = async () => Promise.all((await prisma.modelRelease.findMany({ orderBy: { id: "asc" } })).map((r) => readFile(path.join(storageDir, r.storageKey))));
    const filesBefore = await files();
    const rowsBefore = await prisma.modelRelease.findMany({ orderBy: { id: "asc" } });
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_B, MODEL_RELEASE_KEYS_PREVIOUS: KEY_A });

    expect(await rotateReleaseKeys({ from, to, dryRun: true }, keys)).toEqual({ from, to, dryRun: true, total: 2, rewrapped: 2, failed: [] });
    expect(await prisma.modelRelease.findMany({ orderBy: { id: "asc" } })).toEqual(rowsBefore);

    expect(await rotateReleaseKeys({ from, to, dryRun: false }, keys)).toMatchObject({ total: 2, rewrapped: 2, failed: [] });
    const rowsAfter = await prisma.modelRelease.findMany({ orderBy: { id: "asc" } });
    expect(rowsAfter.every((r) => r.keyId === to)).toBe(true);
    expect(rowsAfter.map((r) => Buffer.from(r.wrappedKey).toString("hex"))).not.toEqual(rowsBefore.map((r) => Buffer.from(r.wrappedKey).toString("hex")));
    expect((await files()).every((f, i) => f.equals(filesBefore[i]))).toBe(true);

    expect(await rotateReleaseKeys({ from, to, dryRun: false }, keys)).toMatchObject({ total: 0, rewrapped: 0 });
    process.env.MODEL_RELEASE_KEY = KEY_B;
    expect((await openRelease(adminId, a.id, "After the rotation")).body.equals(pdf)).toBe(true);

    await expect(rotateReleaseKeys({ from: to, to, dryRun: true }, keys)).rejects.toThrow("same key");
    await expect(rotateReleaseKeys({ from: "0000000000000000", to, dryRun: true }, keys)).rejects.toThrow("not configured");
    await expect(rotateReleaseKeys({ from: to, to: from, dryRun: true }, loadKeyring({ MODEL_RELEASE_KEY: KEY_B }))).rejects.toThrow("not configured");
  });

  it("reports a release it cannot unwrap, and leaves it as is", async () => {
    const { seriesId, aliceId } = await submitted();
    const { id } = await uploadRelease(creatorId, seriesId, aliceId, pdf);
    await prisma.modelRelease.update({ where: { id }, data: { seriesId: "tampered" } });
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_B, MODEL_RELEASE_KEYS_PREVIOUS: KEY_A });
    const from = keyIdOf(Buffer.from(KEY_A, "hex"));
    expect(await rotateReleaseKeys({ from, to: keys.current!.id, dryRun: false }, keys)).toMatchObject({ total: 1, rewrapped: 0, failed: [id] });
    expect((await prisma.modelRelease.findUniqueOrThrow({ where: { id } })).keyId).toBe(from);
  });
});

describe("deleting a draft", () => {
  it("removes its encrypted release files with it", async () => {
    await flagOn();
    const seriesId = await draftReady();
    await attestDepicted(creatorId, seriesId, [alice]);
    const person = await prisma.depictedPerson.findFirstOrThrow({ where: { seriesId } });
    const { id } = await uploadRelease(creatorId, seriesId, person.id, pdf);
    const { storageKey } = await prisma.modelRelease.findUniqueOrThrow({ where: { id } });
    await deleteSeries(creatorId, seriesId);
    expect(await prisma.modelRelease.count()).toBe(0);
    await expect(stat(path.join(storageDir, storageKey))).rejects.toThrow();
  });
});
