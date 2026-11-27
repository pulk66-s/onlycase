import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as getImage } from "@/app/api/photos/[id]/image/route";
import { GET as getPreview } from "@/app/api/photos/[id]/preview/route";
import { GET as getCover } from "@/app/api/series/[slug]/cover/route";
import { getCollection } from "./collection";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { setFlag } from "./flags";
import { mediaUrls, signedMediaUrl } from "./media-url";
import { listTakedowns } from "./moderation";
import { createSession } from "./session";
import { saveImage } from "./storage";

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
// The routes run outside Next here: no request scope to opt out of prerendering.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-media-")); });

const ENV = ["PRIVATE_MEDIA_GRACE_UNTIL", "SUPER_ADMIN_EMAIL"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  sessionToken = undefined;
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

type Users = { owner: string; other: string; admin: string; admin2: string };
let u: Users;
let photoId: string, previewId: string, seriesSlug: string;

const user = async (username: string, role: "USER" | "ADMIN" = "USER") =>
  (await prisma.user.create({ data: { email: `${username}@test.local`, username, role, emailVerifiedAt: new Date() } })).id;
const as = async (id: string | null) => { sessionToken = id ? (await createSession(id)).token : undefined; };

beforeEach(async () => {
  await resetDb();
  const { series } = await createDemoSeries();
  seriesSlug = series.slug;
  const photos = await prisma.photo.findMany({ where: { seriesId: series.id }, orderBy: { number: "asc" } });
  previewId = photos[0].id; // isPreview
  photoId = photos[3].id;
  // A real stored image, so the cache headers of a stored photo are the ones checked.
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 80, b: 40 } } }).png().toBuffer();
  await prisma.photo.update({ where: { id: photoId }, data: { storageKey: await saveImage(png, "photo") } });
  u = { owner: await user("owner"), other: await user("other"), admin: await user("admin", "ADMIN"), admin2: await user("admin2", "ADMIN") };
  await prisma.inventoryItem.create({ data: { userId: u.owner, photoId, quantity: 1, source: "DRAW", firstObtainedAt: new Date() } });
});

/** GET of a media URL (path + query) as the signed-in member. */
const image = (url: string) => getImage(new Request(`http://app.test${url}`), { params: Promise.resolve({ id: url.split("/")[3] }) } as never);
const plain = (id = photoId) => `/api/photos/${id}/image`;
const privateMediaOn = () => setFlag(u.admin, "privateMedia", true);
/** The URL as the collection hands it to the owner. */
const ownerUrl = async () => (await getCollection(u.owner, seriesSlug)).photos.find((p) => p.id === photoId)!;

describe("photo URLs, flag privateMedia off (default)", () => {
  it("are plain, and the route answers as before: owner 200 cached a day, non-holder 404, signed-out 401", async () => {
    const p = await ownerUrl();
    expect(p.imageUrl).toBe(plain());
    expect(p.thumbUrl).toBe(`${plain()}?size=thumb`);
    await as(u.owner);
    const res = await image(p.imageUrl!);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400, immutable");
    expect(res.headers.get("vary")).toBe("Cookie");
    // A signature (e.g. a page loaded before a rollback) is ignored, whatever it is.
    expect((await image(`${plain()}?exp=1&sig=nope`)).status).toBe(200);
    await as(u.other);
    expect((await image(plain())).status).toBe(404);
    await as(null);
    expect((await image(plain())).status).toBe(401);
  });
});

describe("photo URLs, flag privateMedia on", () => {
  beforeEach(privateMediaOn);

  it("are signed for the member, and the owner's signed URL is served with a short private cache", async () => {
    const p = await ownerUrl();
    expect(p.imageUrl).toMatch(new RegExp(`^${plain()}\\?exp=\\d+&sig=[\\w-]{43}$`));
    expect(p.thumbUrl).toMatch(new RegExp(`^${plain()}\\?size=thumb&exp=\\d+&sig=[\\w-]{43}$`));
    await as(u.owner);
    for (const url of [p.imageUrl!, p.thumbUrl!]) {
      const res = await image(url);
      expect(res.status).toBe(200);
      const cc = res.headers.get("cache-control")!;
      expect(cc).toMatch(/^private, max-age=\d+$/);
      expect(Number(cc.split("=")[1])).toBeLessThanOrEqual(3600);
      expect(res.headers.get("vary")).toBe("Cookie");
    }
  });

  it("refuses with 403 a signature made for another member, for another size, expired or tampered", async () => {
    const p = await ownerUrl();
    await as(u.other);
    expect((await image(p.imageUrl!)).status).toBe(403);
    await as(u.owner);
    // The full-size signature doesn't open the thumbnail.
    expect((await image(p.imageUrl!.replace("?", "?size=thumb&"))).status).toBe(403);
    expect((await image(signedMediaUrl(photoId, "full", u.owner, Date.now() - 3 * 3600_000))).status).toBe(403);
    const sig = p.imageUrl!.split("sig=")[1];
    const flipped = `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    expect((await image(p.imageUrl!.replace(sig, flipped))).status).toBe(403);
    const exp = Number(p.imageUrl!.split("exp=")[1].split("&")[0]);
    expect((await image(p.imageUrl!.replace(`exp=${exp}`, `exp=${exp + 3600}`))).status).toBe(403);
    const res = await image(`${plain()}?exp=${exp}`);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    // Still a session first.
    await as(null);
    expect((await image(p.imageUrl!)).status).toBe(401);
  });

  it("refuses an unsigned URL after the grace period, and serves it (uncached) during it", async () => {
    await as(u.owner);
    expect((await image(plain())).status).toBe(403);
    process.env.PRIVATE_MEDIA_GRACE_UNTIL = new Date(Date.now() - 60_000).toISOString();
    expect((await image(plain())).status).toBe(403);
    process.env.PRIVATE_MEDIA_GRACE_UNTIL = new Date(Date.now() + 3600_000).toISOString();
    const res = await image(plain());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    // The grace period only covers unsigned URLs: a bad signature is still refused.
    expect((await image(`${plain()}?exp=1&sig=x`)).status).toBe(403);
  });

  it("keeps 404 for a member who doesn't hold the photo, even with a valid signature of their own", async () => {
    await as(u.other);
    expect((await image(signedMediaUrl(photoId, "full", u.other))).status).toBe(404);
    expect((await image(signedMediaUrl("nope", "full", u.other))).status).toBe(404);
  });

  it("still serves previews and covers without a signature", async () => {
    await as(u.other);
    const preview = await getPreview(new Request(`http://app.test/api/photos/${previewId}/preview`), { params: Promise.resolve({ id: previewId }) } as never);
    expect(preview.status).toBe(200);
    const cover = await getCover(new Request(`http://app.test/api/series/${seriesSlug}/cover`), { params: Promise.resolve({ slug: seriesSlug }) } as never);
    expect(cover.status).toBe(200);
  });
});

describe("hidden photos", () => {
  beforeEach(() => prisma.photo.update({ where: { id: photoId }, data: { hiddenAt: new Date() } }));

  it.each([false, true])("are served to moderators only (mayModerate), flag on: %s", async (on) => {
    if (on) await privateMediaOn();
    const url = async (viewer: string) => (await mediaUrls(viewer)).photo(photoId);
    await as(u.owner);
    expect((await image(await url(u.owner))).status).toBe(404);
    await as(u.admin);
    expect((await image(await url(u.admin))).status).toBe(200);
    // With a super admin configured, another ADMIN is not a moderator: same answer as for a member.
    process.env.SUPER_ADMIN_EMAIL = "admin@test.local";
    await as(u.admin2);
    expect((await image(await url(u.admin2))).status).toBe(404);
    await as(u.admin);
    expect((await image(await url(u.admin))).status).toBe(200);
  });

  it("are linked from the takedown list with a URL signed for the moderator", async () => {
    await privateMediaOn();
    const [p] = (await listTakedowns(u.admin)).photos;
    expect(p.imageUrl).toMatch(/\?exp=\d+&sig=/);
    await as(u.admin);
    expect((await image(p.imageUrl)).status).toBe(200);
  });
});
