import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { addFavourite, listFavourites, removeFavourite } from "./favourites";
import { exportUserData } from "./profile";
import { createUser } from "./users";

let fan: string;

beforeEach(async () => {
  await resetDb();
  fan = (await createUser({ email: "fan@test.local", username: "fan", ageVerifiedAt: new Date() })).id;
});

describe("favourites", () => {
  it("adds and removes a case, and lists it with the search's card data", async () => {
    await createDemoSeries();
    expect(await addFavourite(fan, "golden-hour")).toEqual({ favourite: true, count: 1 });
    const { cases, count } = await listFavourites(fan);
    expect(count).toBe(1);
    expect(cases[0]).toMatchObject({
      slug: "golden-hour", name: "Case Golden Hour", priceCents: 299, bundlePriceCents: 2690, onSale: true, favourite: true,
      series: { slug: "golden-hour", title: "Golden Hour", photoCount: 18 }, creator: { handle: "lunarivera" },
      collection: { owned: 0, total: 18, complete: false },
    });
    expect(cases[0].favouritedAt).toBeInstanceOf(Date);
    expect(await removeFavourite(fan, "golden-hour")).toEqual({ favourite: false, count: 0 });
    expect((await listFavourites(fan)).cases).toEqual([]);
  });

  it("is idempotent: one row per member and case, the first date kept; removing twice is fine", async () => {
    await createDemoSeries();
    await addFavourite(fan, "golden-hour");
    const first = (await prisma.favourite.findFirstOrThrow()).createdAt;
    await new Promise((r) => setTimeout(r, 5));
    expect(await addFavourite(fan, "golden-hour")).toEqual({ favourite: true, count: 1 });
    await Promise.all([addFavourite(fan, "golden-hour"), addFavourite(fan, "golden-hour")]);
    expect(await prisma.favourite.count()).toBe(1);
    expect((await prisma.favourite.findFirstOrThrow()).createdAt).toEqual(first);
    await removeFavourite(fan, "golden-hour");
    expect(await removeFavourite(fan, "golden-hour")).toEqual({ favourite: false, count: 0 });
    // The table itself refuses a second row for the same pair.
    const kase = await prisma.case.findUniqueOrThrow({ where: { slug: "golden-hour" } });
    await prisma.favourite.create({ data: { userId: fan, caseId: kase.id } });
    await expect(prisma.favourite.create({ data: { userId: fan, caseId: kase.id } })).rejects.toMatchObject({ code: "P2002" });
  });

  it("refuses to star an unknown case or a draft one; un-starring never tells them apart", async () => {
    const { series } = await createDemoSeries();
    await expect(addFavourite(fan, "nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.series.update({ where: { id: series.id }, data: { status: "DRAFT" } });
    await expect(addFavourite(fan, "golden-hour")).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Un-starring answers the same for an unknown, a draft or a not-starred case: it tells nothing about the catalogue.
    expect(await removeFavourite(fan, "nope")).toEqual({ favourite: false, count: 0 });
    expect(await removeFavourite(fan, "golden-hour")).toEqual({ favourite: false, count: 0 });
  });

  it("keeps a case no longer on sale in the list, flagged, and starred last first", async () => {
    const a = await createDemoSeries();
    const b = await createDemoSeries({ suffix: "-b" });
    const c = await createDemoSeries({ suffix: "-c" });
    await addFavourite(fan, "golden-hour");
    await new Promise((r) => setTimeout(r, 5));
    await addFavourite(fan, "golden-hour-b");
    await new Promise((r) => setTimeout(r, 5));
    await addFavourite(fan, "golden-hour-c");
    await prisma.case.update({ where: { id: a.case.id }, data: { active: false } });
    await prisma.series.update({ where: { id: b.series.id }, data: { status: "ARCHIVED" } });
    await prisma.creator.update({ where: { id: c.creator.id }, data: { active: false } });
    const { cases } = await listFavourites(fan);
    expect(cases.map((k) => [k.slug, k.onSale])).toEqual([["golden-hour-c", false], ["golden-hour-b", false], ["golden-hour", false]]);
    // A case off sale can still be starred from its page, and un-starred.
    await removeFavourite(fan, "golden-hour");
    expect(await addFavourite(fan, "golden-hour")).toEqual({ favourite: true, count: 3 });
  });

  it("only shows a member their own favourites", async () => {
    await createDemoSeries();
    const other = (await createUser({ email: "other@test.local", username: "other" })).id;
    await addFavourite(other, "golden-hour");
    expect(await listFavourites(fan)).toEqual({ cases: [], count: 0, slugs: [] });
    expect((await listFavourites(other)).count).toBe(1);
    await removeFavourite(fan, "golden-hour"); // removing mine does not touch theirs
    expect((await listFavourites(other)).count).toBe(1);
  });

  it("lists every starred slug, even beyond the cards it returns", async () => {
    await createDemoSeries();
    await createDemoSeries({ suffix: "-b" });
    await addFavourite(fan, "golden-hour");
    await new Promise((r) => setTimeout(r, 5));
    await addFavourite(fan, "golden-hour-b");
    expect((await listFavourites(fan)).slugs).toEqual(["golden-hour-b", "golden-hour"]);
  });

  it("is exported with the member's data and erased with the account; deleting a case removes its stars", async () => {
    const { case: kase } = await createDemoSeries();
    await createDemoSeries({ suffix: "-b" });
    await addFavourite(fan, "golden-hour");
    const data = await exportUserData(fan);
    expect(data.favourites).toEqual([{ case: "golden-hour", name: "Case Golden Hour", createdAt: expect.any(Date) }]);
    await deleteAccount(fan, undefined);
    expect(await prisma.favourite.count({ where: { userId: fan } })).toBe(0);

    const other = (await createUser({ email: "other@test.local", username: "other" })).id;
    await addFavourite(other, "golden-hour");
    await addFavourite(other, "golden-hour-b");
    await prisma.case.delete({ where: { id: kase.id } });
    expect((await listFavourites(other)).cases.map((c) => c.slug)).toEqual(["golden-hour-b"]);
  });
});
