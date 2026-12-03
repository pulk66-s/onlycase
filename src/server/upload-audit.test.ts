import { mkdtempSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { POST as coverRoute } from "@/app/api/creator/series/[id]/cover/route";
import { POST as photoRoute } from "@/app/api/creator/series/[id]/photos/route";
import { POST as featureRequestRoute } from "@/app/api/feature-requests/route";
import { addPhoto, createSeries, deletePhoto, deleteSeries, enableCreator, setCover, updatePhoto, updateSeries } from "./creator";
import { prisma } from "./db";
import { MAX_TOTAL_BYTES } from "./feature-requests";
import { setFlag } from "./flags";
import { createSession } from "./session";
import { MAX_UPLOAD_BYTES, MAX_VIDEO_BYTES, saveAttachment, saveImage } from "./storage";
import { MULTIPART_ENVELOPE_BYTES } from "./upload-body";
import { createUser } from "./users";

/*
 * Upload audit (2026-12): what a member sends is refused before it costs memory or disk.
 * - an upload body larger than the route's largest file is refused before it is buffered (declared or streamed);
 * - an animation is limited in total pixels, every frame counted (a tiny GIF can declare thousands of full-size frames);
 * - a cover whose database write fails leaves no file behind;
 * - a photo whose thumbnail can't be written leaves no original behind;
 * - a collection or photo deleted by a concurrent request answers NOT_FOUND (Prisma's P2025), not a 500.
 * Mirrored in rust/crates/catalog/tests/api_studio.rs, catalog/tests/storage.rs and engagement/tests/api_feature_requests.rs.
 */

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
/** Set to make the next thumbnail write (`*.t.webp`) fail; every other write goes through. */
const failThumb = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const writeFile: typeof fs.writeFile = async (file, ...rest) => {
    if (failThumb.on && String(file).endsWith(".t.webp")) {
      failThumb.on = false;
      throw new Error("disk full");
    }
    return fs.writeFile(file, ...rest);
  };
  return { ...fs, default: { ...fs, writeFile }, writeFile };
});
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: { featureRequested: (to: string) => ({ to, subject: "request", text: "" }) },
  sendMail: async () => {},
}));

let storage: string;
beforeAll(() => { storage = process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-upload-")); });

let creatorId: string, adminId: string, seriesId: string;
beforeEach(async () => {
  await resetDb();
  const mk = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  creatorId = await mk("c@test.local", "lea");
  adminId = await mk("a@test.local", "admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  await prisma.user.updateMany({ data: { emailVerifiedAt: new Date() } });
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  seriesId = (await createSeries(creatorId, { title: "Sunsets", description: null })).id;
  sessionToken = (await createSession(creatorId)).token;
});

const files = async (dir: string) => (await readdir(path.join(storage, dir)).catch(() => [] as string[])).length;
const png = () => sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 90, b: 40 } } }).png().toBuffer();

/** A multipart body (bytes and content type) holding `file` and the given text fields. */
async function multipart(file: Buffer | null, fields: Record<string, string> = {}, name = "file") {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append(name, new File([new Uint8Array(file)], "upload.png"));
  const encoded = new Response(fd);
  return { body: Buffer.from(await encoded.arrayBuffer()), contentType: encoded.headers.get("content-type")! };
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const post = (body: BodyInit, contentType: string, length?: string) => new Request("http://app.test/x", {
  method: "POST", body, headers: { "content-type": contentType, ...(length === undefined ? {} : { "content-length": length }) }, duplex: "half",
} as RequestInit);

/** A body that never ends (1 MiB chunks): only a capped reader can answer it. Counts the chunks pulled. */
function endless() {
  const chunk = new Uint8Array(1024 * 1024);
  const pulled = { n: 0 };
  const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled.n++; c.enqueue(chunk); } });
  return { stream, pulled };
}

/** Animated GIF fixtures (test/fixtures/image/make-fixtures.mjs). */
const fixture = (name: string) => readFileSync(path.join(__dirname, "../../test/fixtures/image", name));

describe("upload bodies are capped before they are buffered", () => {
  it("photo: a declared size over the largest video is refused unread, nothing stored", async () => {
    const { body, contentType } = await multipart(await png());
    const before = await files("photos");
    const res = await photoRoute(post(body, contentType, String(MAX_VIDEO_BYTES + MULTIPART_ENVELOPE_BYTES + 1)), ctx(seriesId));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_IMAGE");
    expect(await prisma.photo.count()).toBe(0);
    expect(await files("photos")).toBe(before);
  });

  it("photo: an honest upload still goes through", async () => {
    const { body, contentType } = await multipart(await png(), { title: "Dusk" });
    const res = await photoRoute(post(body, contentType, String(body.length)), ctx(seriesId));
    expect(res.status).toBe(200);
    expect((await prisma.photo.findFirstOrThrow()).title).toBe("Dusk");
  });

  it("cover: a body streamed without a size stops being read past the limit", async () => {
    const { stream, pulled } = endless();
    const before = await files("covers");
    const { contentType } = await multipart(null);
    const res = await coverRoute(post(stream, contentType), ctx(seriesId));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_IMAGE");
    // 12 MB + the envelope: a few chunks past it at most (the stream's own read-ahead), never the whole thing.
    expect(pulled.n).toBeLessThan((MAX_UPLOAD_BYTES + MULTIPART_ENVELOPE_BYTES) / (1024 * 1024) + 4);
    expect(await files("covers")).toBe(before);
  });

  it("cover: an honest upload still goes through", async () => {
    const { body, contentType } = await multipart(await png());
    const res = await coverRoute(post(body, contentType, String(body.length)), ctx(seriesId));
    expect(res.status).toBe(200);
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).coverKey).toMatch(/^covers\//);
  });

  it("feature request: over 50 MB declared is refused unread; a normal one is accepted", async () => {
    await setFlag(adminId, "featureRequests", true);
    const { body, contentType } = await multipart(await png(), { title: "Dark mode", description: "Please." }, "files");
    const big = await featureRequestRoute(post(body, contentType, String(MAX_TOTAL_BYTES + MULTIPART_ENVELOPE_BYTES + 1)), ctx(""));
    expect(big.status).toBe(400);
    expect(((await big.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
    expect(await prisma.featureRequest.count()).toBe(0);
    const ok = await featureRequestRoute(post(body, contentType, String(body.length)), ctx(""));
    expect(ok.status).toBe(200);
    expect(await prisma.featureRequestAttachment.count()).toBe(1);
  });
});

describe("animations are limited in total pixels, every frame counted", () => {
  it("a photo or an attachment whose frames add up past the limit is refused (15 × 4 Mpx in 56 KB)", async () => {
    const bomb = fixture("frames-bomb.gif");
    expect(bomb.length).toBeLessThan(100_000);
    const before = await files("photos");
    await expect(saveImage(bomb, "photo")).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(saveAttachment(bomb)).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    expect(await files("photos")).toBe(before);
  });

  it("an ordinary animation is still accepted and stays animated", async () => {
    const key = await saveImage(fixture("anim-3.gif"), "photo");
    expect(key).toMatch(/^photos\/[0-9a-f]{32}\.webp$/);
    expect((await sharp(path.join(storage, key), { animated: true }).metadata()).pages).toBe(3);
  });
});

describe("no file is left behind when the database write fails", () => {
  it("cover", async () => {
    const before = await files("covers");
    const spy = vi.spyOn(prisma.series, "update").mockRejectedValueOnce(new Error("db down"));
    try {
      await expect(setCover(creatorId, seriesId, await png())).rejects.toThrow("db down");
    } finally {
      spy.mockRestore();
    }
    expect(await files("covers")).toBe(before);
  });

  it("photo: a thumbnail that can't be written takes the original with it", async () => {
    const before = await files("photos");
    failThumb.on = true;
    await expect(saveImage(await png(), "photo")).rejects.toThrow("disk full");
    expect(failThumb.on).toBe(false);
    expect(await files("photos")).toBe(before);
  });
});

describe("a collection or photo deleted meanwhile answers NOT_FOUND", () => {
  /** The row goes just before the write, as if a concurrent request had deleted it after the ownership check. */
  function deletedBefore<M extends object, K extends keyof M>(delegate: M, method: K, remove: () => Promise<unknown>): { mockRestore: () => void } {
    const real = (delegate[method] as (...a: unknown[]) => Promise<unknown>).bind(delegate);
    return vi.spyOn(delegate, method as never).mockImplementationOnce((async (...args: unknown[]) => {
      await remove();
      return real(...args);
    }) as never);
  }
  const removeSeries = () => prisma.series.delete({ where: { id: seriesId } });

  it("cover: NOT_FOUND, and the new file goes too", async () => {
    const before = await files("covers");
    const spy = deletedBefore(prisma.series, "update", removeSeries);
    await expect(setCover(creatorId, seriesId, await png())).rejects.toMatchObject({ code: "NOT_FOUND" });
    spy.mockRestore();
    expect(await files("covers")).toBe(before);
  });

  it("collection: renamed, consent switched or deleted", async () => {
    let spy = deletedBefore(prisma.series, "update", removeSeries);
    await expect(updateSeries(creatorId, seriesId, { title: "Dawns" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    spy.mockRestore();

    seriesId = (await createSeries(creatorId, { title: "Sunsets", description: null })).id;
    spy = deletedBefore(prisma, "$transaction", removeSeries);
    await expect(updateSeries(creatorId, seriesId, { combatAllowed: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    spy.mockRestore();

    seriesId = (await createSeries(creatorId, { title: "Sunsets", description: null })).id;
    spy = deletedBefore(prisma, "$transaction", removeSeries);
    await expect(deleteSeries(creatorId, seriesId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    spy.mockRestore();
  });

  it("photo: updated or deleted", async () => {
    const photo = await addPhoto(creatorId, seriesId, await png(), {});
    const removePhoto = () => prisma.photo.delete({ where: { id: photo.id } });
    let spy = deletedBefore(prisma.photo, "update", removePhoto);
    await expect(updatePhoto(creatorId, photo.id, { title: "Late" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    spy.mockRestore();

    const again = await addPhoto(creatorId, seriesId, await png(), {});
    spy = deletedBefore(prisma.photo, "delete", () => prisma.photo.deleteMany({ where: { id: again.id } }));
    await expect(deletePhoto(creatorId, again.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    spy.mockRestore();
  });
});
