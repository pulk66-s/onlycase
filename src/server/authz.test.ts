import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as getCase } from "@/app/api/cases/[slug]/route";
import { GET as getStats } from "@/app/api/cases/[slug]/stats/route";
import { GET as getCover } from "@/app/api/series/[slug]/cover/route";
import { getCollection } from "./collection";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { addFavourite } from "./favourites";
import { createSession } from "./session";

/**
 * Authorization audit (2026-12): a collection submitted for review hasn't been approved yet, so its case page, odds, collection,
 * cover and favourites answer only its creator and the moderators — a link shared before the review gets a 404 like a draft.
 */

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
// The routes run outside Next here: no request scope to opt out of prerendering.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-authz-")); });
afterEach(() => { sessionToken = undefined; });

let creatorUserId: string, member: string, admin: string, seriesId: string, seriesSlug: string, caseSlug: string;

const user = async (username: string, role: "USER" | "ADMIN" = "USER") =>
  (await prisma.user.create({ data: { email: `${username}@test.local`, username, role, emailVerifiedAt: new Date(), ageVerifiedAt: new Date() } })).id;
const as = async (id: string | null) => { sessionToken = id ? (await createSession(id)).token : undefined; };
const status = (s: "DRAFT" | "IN_REVIEW" | "LIVE") => prisma.series.update({ where: { id: seriesId }, data: { status: s } });

const casePage = async () => (await getCase(new Request(`http://app.test/api/cases/${caseSlug}`), { params: Promise.resolve({ slug: caseSlug }) } as never)).status;
const stats = async () => (await getStats(new Request(`http://app.test/api/cases/${caseSlug}/stats`), { params: Promise.resolve({ slug: caseSlug }) } as never)).status;
const cover = async () => (await getCover(new Request(`http://app.test/api/series/${seriesSlug}/cover`), { params: Promise.resolve({ slug: seriesSlug }) } as never)).status;

beforeEach(async () => {
  await resetDb();
  const demo = await createDemoSeries();
  creatorUserId = demo.creator.userId;
  await prisma.user.update({ where: { id: creatorUserId }, data: { emailVerifiedAt: new Date() } });
  seriesId = demo.series.id;
  seriesSlug = demo.series.slug;
  caseSlug = demo.case.slug;
  member = await user("member");
  admin = await user("admin", "ADMIN");
});

describe("a collection in review", () => {
  beforeEach(() => status("IN_REVIEW"));

  it("is a 404 for another member and for a visitor: case page, odds, cover", async () => {
    await as(member);
    expect(await casePage()).toBe(404);
    expect(await stats()).toBe(404);
    expect(await cover()).toBe(404);
    await as(null);
    expect(await casePage()).toBe(404);
    expect(await stats()).toBe(404);
  });

  it("can't be opened as a collection or starred by another member", async () => {
    await expect(getCollection(member, seriesSlug)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(addFavourite(member, caseSlug)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.favourite.count()).toBe(0);
  });

  it("stays visible to its creator", async () => {
    await as(creatorUserId);
    expect(await casePage()).toBe(200);
    expect(await stats()).toBe(200);
    expect(await cover()).toBe(200);
    await expect(getCollection(creatorUserId, seriesSlug)).resolves.toMatchObject({ series: { slug: seriesSlug } });
  });

  it("stays visible to the moderators reviewing it", async () => {
    await as(admin);
    expect(await casePage()).toBe(200);
    expect(await stats()).toBe(200);
    expect(await cover()).toBe(200);
  });
});

describe("other statuses (unchanged, except a draft's odds)", () => {
  it("a draft's odds are a 404 like its case page, even signed out", async () => {
    await status("DRAFT");
    expect(await stats()).toBe(404);
    await as(creatorUserId);
    expect(await casePage()).toBe(404);
    expect(await stats()).toBe(404);
  });

  it("a live collection answers every member and its odds answer a visitor", async () => {
    await as(null);
    expect(await stats()).toBe(200);
    expect(await casePage()).toBe(200);
    await as(member);
    expect(await cover()).toBe(200);
    await expect(getCollection(member, seriesSlug)).resolves.toMatchObject({ series: { slug: seriesSlug } });
    await expect(addFavourite(member, caseSlug)).resolves.toMatchObject({ favourite: true });
  });
});
