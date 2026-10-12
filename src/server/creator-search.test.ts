import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { disableCreator, searchCreators } from "./creator";
import { createDemoSeries } from "./demo";
import { prisma } from "./db";
import { createUser } from "./users";

let lunaUserId: string;

beforeEach(async () => {
  await resetDb();
  await createDemoSeries();
  lunaUserId = (await prisma.creator.findUniqueOrThrow({ where: { handle: "lunarivera" } })).userId;
  // Creator with only a draft: invisible.
  const u = await createUser({ email: "draft@test.local", username: "lunadraft", ageVerifiedAt: new Date() });
  const c = await prisma.creator.create({ data: { userId: u.id, handle: "lunadraft", displayName: "Luna Draft" } });
  await prisma.series.create({ data: { creatorId: c.id, slug: "draft", title: "Draft", status: "DRAFT", shardConfig: DEFAULT_SHARD_CONFIG, rarities: DEFAULT_TIERS } });
});

describe("creator search", () => {
  it("finds by handle or display name, ignoring case and the @", async () => {
    expect((await searchCreators("LUNARIVERA")).map((c) => c.handle)).toEqual(["lunarivera"]);
    expect((await searchCreators("@rivera")).map((c) => c.handle)).toEqual(["lunarivera"]);
    expect((await searchCreators("luna r")).map((c) => c.handle)).toEqual(["lunarivera"]);
  });

  it("hides creators with no published series or disabled ones", async () => {
    expect(await searchCreators("luna")).toHaveLength(1);
    expect(await searchCreators("draft")).toHaveLength(0);
    await disableCreator(lunaUserId);
    expect(await searchCreators("luna")).toHaveLength(0);
  });

  it("with no term, lists visible creators; no results if nothing matches", async () => {
    expect(await searchCreators("")).toHaveLength(1);
    expect(await searchCreators("zzz")).toEqual([]);
  });
});
