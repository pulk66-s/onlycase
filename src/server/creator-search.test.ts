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
  // Créatrice qui n'a qu'un brouillon : invisible.
  const u = await createUser({ email: "draft@test.local", username: "lunadraft", ageVerifiedAt: new Date() });
  const c = await prisma.creator.create({ data: { userId: u.id, handle: "lunadraft", displayName: "Luna Brouillon" } });
  await prisma.series.create({ data: { creatorId: c.id, slug: "brouillon", title: "Brouillon", status: "DRAFT", shardConfig: DEFAULT_SHARD_CONFIG, rarities: DEFAULT_TIERS } });
});

describe("recherche de créateurs", () => {
  it("trouve par pseudo ou nom affiché, sans tenir compte de la casse ni du @", async () => {
    expect((await searchCreators("LUNARIVERA")).map((c) => c.handle)).toEqual(["lunarivera"]);
    expect((await searchCreators("@rivera")).map((c) => c.handle)).toEqual(["lunarivera"]);
    expect((await searchCreators("luna r")).map((c) => c.handle)).toEqual(["lunarivera"]);
  });

  it("masque les créateurs sans série publiée ou désactivés", async () => {
    expect(await searchCreators("luna")).toHaveLength(1);
    expect(await searchCreators("brouillon")).toHaveLength(0);
    await disableCreator(lunaUserId);
    expect(await searchCreators("luna")).toHaveLength(0);
  });

  it("sans terme, liste les créateurs visibles ; aucun résultat si rien ne correspond", async () => {
    expect(await searchCreators("")).toHaveLength(1);
    expect(await searchCreators("zzz")).toEqual([]);
  });
});
