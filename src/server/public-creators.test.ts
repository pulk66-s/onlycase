import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { BOT_PREFIX } from "@/lib/demo";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { disableCreator } from "./creator";
import { createDemoSeries } from "./demo";
import { prisma } from "./db";
import { getPublicCreator, listPublicCreators, setPublicPage } from "./public-creators";
import { createUser } from "./users";

let lunaUserId: string;

beforeEach(async () => {
  await resetDb();
  await createDemoSeries();
  // The seeded creator is a demo one: turn it into a real creator; the last test puts the prefix back.
  lunaUserId = (await prisma.creator.update({ where: { handle: "lunarivera" }, data: { displayName: "Luna Rivera" } })).userId;
  // A creator with only a draft has no public page.
  const u = await createUser({ email: "draft@test.local", username: "lunadraft", ageVerifiedAt: new Date() });
  const c = await prisma.creator.create({ data: { userId: u.id, handle: "lunadraft", displayName: "Luna Draft" } });
  await prisma.series.create({ data: { creatorId: c.id, slug: "draft", title: "Draft", status: "DRAFT", shardConfig: DEFAULT_SHARD_CONFIG, rarities: DEFAULT_TIERS } });
});

describe("creators' public pages", () => {
  it("shows a creator with a collection on sale: collections, rarities and drops, never a storage key", async () => {
    const c = await getPublicCreator("LunaRivera");
    expect(c).toMatchObject({ handle: "lunarivera", demo: false });
    expect(c.series.length).toBeGreaterThan(0);
    expect(c.series[0].cases.length).toBeGreaterThan(0);
    expect(c.photoCount).toBe(c.series[0].tiers.reduce((n, t) => n + t.count, 0));
    expect(c.fromCents).toBe(Math.min(...c.series.flatMap((s) => s.cases.map((x) => x.priceCents))));
    expect(JSON.stringify(c)).not.toMatch(/storageKey|coverKey|userId|email/);
    expect((await listPublicCreators()).map((x) => x.handle)).toEqual(["lunarivera"]);
  });

  it("has no page for a creator without a collection on sale", async () => {
    await expect(getPublicCreator("lunadraft")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPublicCreator("nobody")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("disappears when the creator switches it off, closes the shop or is banned", async () => {
    await setPublicPage(lunaUserId, false);
    await expect(getPublicCreator("lunarivera")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await setPublicPage(lunaUserId, true);
    expect((await getPublicCreator("lunarivera")).handle).toBe("lunarivera");

    await prisma.user.update({ where: { id: lunaUserId }, data: { bannedAt: new Date() } });
    expect(await listPublicCreators()).toEqual([]);
    await prisma.user.update({ where: { id: lunaUserId }, data: { bannedAt: null } });

    await disableCreator(lunaUserId);
    await expect(getPublicCreator("lunarivera")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("flags demo creators so they are kept out of search engines", async () => {
    await prisma.creator.update({ where: { handle: "lunarivera" }, data: { displayName: `${BOT_PREFIX}Luna` } });
    expect((await getPublicCreator("lunarivera")).demo).toBe(true);
    expect((await listPublicCreators())[0].demo).toBe(true);
  });
});
