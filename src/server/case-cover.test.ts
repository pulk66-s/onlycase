import { mkdtempSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as caseCoverRoute } from "@/app/api/cases/[slug]/cover/route";
import { addPhoto, createCase, createSeries, deleteCase, deleteSeries, enableCreator, getStudio, listMarketplace, publishSeries, removeCaseCover, setCaseCover, setCover } from "./creator";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { approveSeries, listPendingSeries } from "./moderation";
import { createSession } from "./session";
import { storedBytes } from "./storage-quota";
import { createUser } from "./users";

/*
 * A drop's own image (flag `caseCovers`): the creator gives each drop an image, shown wherever the drop is instead of the
 * collection's cover; a drop without one, or any drop while the flag is off, shows the collection's cover.
 */

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

let storage: string;
beforeAll(() => { storage = process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-case-cover-")); });

const png = (n: number) => sharp({ create: { width: 60 + n, height: 80, channels: 3, background: { r: (n * 20) % 255, g: 80, b: 160 } } }).png().toBuffer();
const covers = async () => (await readdir(path.join(storage, "covers")).catch(() => [] as string[])).length;
const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) }) as never;

let creatorId: string, memberId: string, adminId: string, seriesId: string, caseId: string, caseSlug: string, seriesSlug: string;

async function draft() {
  const s = await createSeries(creatorId, { title: "Portraits", description: null });
  for (let i = 0; i < 5; i++) await addPhoto(creatorId, s.id, await png(i), { title: `P${i}`, rarity: "COMMON" });
  const c = await createCase(creatorId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2500 });
  return { s, c };
}

beforeEach(async () => {
  await resetDb();
  const mk = async (email: string, username: string) => (await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  creatorId = await mk("c@test.local", "lea");
  memberId = await mk("m@test.local", "max");
  adminId = await mk("a@test.local", "admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  await prisma.user.updateMany({ data: { emailVerifiedAt: new Date() } });
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  const { s, c } = await draft();
  ({ id: seriesId, slug: seriesSlug } = s);
  ({ id: caseId, slug: caseSlug } = c);
  await setCover(creatorId, seriesId, await png(50));
  await publishSeries(creatorId, seriesId, true);
  await approveSeries(adminId, seriesId);
  sessionToken = undefined;
});

const studioCase = async () => (await getStudio(creatorId)).series[0].cases[0];
const marketCover = async () => (await listMarketplace())[0].series.coverUrl;

describe("drop images (flag caseCovers)", () => {
  it("is refused while the flag is off, and every drop shows the collection's cover", async () => {
    await expect(setCaseCover(creatorId, caseId, await png(1))).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    expect((await studioCase()).coverUrl).toBeNull();
    expect(await marketCover()).toBe(`/api/series/${seriesSlug}/cover`);
  });

  it("replaces the collection's cover wherever the drop is shown, and goes back to it when the flag is switched off", async () => {
    await setFlag(adminId, "caseCovers", true);
    const before = await covers();
    await setCaseCover(creatorId, caseId, await png(2));
    expect(await covers()).toBe(before + 1);
    expect((await studioCase()).coverUrl).toBe(`/api/cases/${caseSlug}/cover`);
    expect(await marketCover()).toBe(`/api/cases/${caseSlug}/cover`);

    // A new image replaces the old file.
    await setCaseCover(creatorId, caseId, await png(3));
    expect(await covers()).toBe(before + 1);

    await setFlag(adminId, "caseCovers", false);
    expect(await marketCover()).toBe(`/api/series/${seriesSlug}/cover`);
    // Kept, and still removable by its creator while the flag is off.
    expect((await studioCase()).coverUrl).toBe(`/api/cases/${caseSlug}/cover`);
    await removeCaseCover(creatorId, caseId);
    expect((await studioCase()).coverUrl).toBeNull();
    expect(await covers()).toBe(before);
  });

  it("only the drop's creator can change it", async () => {
    await setFlag(adminId, "caseCovers", true);
    await enableCreator(memberId, { handle: "max_x", displayName: "Max", acceptTerms: true });
    await expect(setCaseCover(memberId, caseId, await png(4))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(removeCaseCover(memberId, caseId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("counts in the storage quota and its file goes with the drop or the collection", async () => {
    await setFlag(adminId, "caseCovers", true);
    const before = await storedBytes(creatorId);
    await setCaseCover(creatorId, caseId, await png(5));
    expect(await storedBytes(creatorId)).toBeGreaterThan(before);

    const files = await covers();
    await deleteCase(creatorId, caseId);
    expect(await covers()).toBe(files - 1);

    const other = await draft();
    await setCaseCover(creatorId, other.c.id, await png(6));
    const withDraft = await covers();
    await deleteSeries(creatorId, other.s.id);
    expect(await covers()).toBe(withDraft - 1);
  });

  it("is served to members with the cover's visibility: the collection's cover when it has none, a placeholder while suspended", async () => {
    sessionToken = (await createSession(memberId)).token;
    const get = async () => caseCoverRoute(new Request("http://app.test"), ctx(caseSlug));
    const collectionCover = Buffer.from(await (await get()).arrayBuffer());
    expect((await get()).headers.get("Content-Type")).toBe("image/webp");

    await setFlag(adminId, "caseCovers", true);
    await setCaseCover(creatorId, caseId, await png(7));
    const own = await get();
    expect(own.headers.get("Content-Type")).toBe("image/webp");
    expect(Buffer.from(await own.arrayBuffer()).equals(collectionCover)).toBe(false);

    await prisma.series.update({ where: { id: seriesId }, data: { status: "SUSPENDED" } });
    expect((await get()).headers.get("Content-Type")).toBe("image/svg+xml");

    await prisma.series.update({ where: { id: seriesId }, data: { status: "DRAFT" } });
    expect((await get()).status).toBe(404);
  });

  it("is shown to the moderators reviewing the collection", async () => {
    await setFlag(adminId, "caseCovers", true);
    const other = await draft();
    await setCaseCover(creatorId, other.c.id, await png(8));
    await publishSeries(creatorId, other.s.id, true);
    const pending = await listPendingSeries(adminId);
    expect(pending[0].cases).toEqual([{ name: "Standard", priceCents: 300, coverUrl: `/api/cases/${other.c.slug}/cover` }]);
  });
});
