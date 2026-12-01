import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetDb } from "../../test/db";
import { getCollection } from "./collection";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { login } from "./accounts";
import { createSession, findSessionUser } from "./session";
import {
  AUTO_HIDE_THRESHOLD, banUser, decideOnPhoto, decideOnSeries, listModerationLog, listReportQueue, listSeriesReportQueue, moderationCounts, reportPhoto, reportSeries,
  restorePhoto, restoreSeries, searchUsers, unbanUser,
} from "./moderation";
import { hashPassword } from "./password";
import { createUser } from "./users";

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-mod-")); });

let adminId: string, creatorUserId: string, seriesId: string, photoId: string, otherPhotoId: string;
const fans: string[] = [];
const newUser = async (name: string) => (await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date() })).id;
const own = (userId: string, pid = photoId) => prisma.inventoryItem.create({ data: { userId, photoId: pid, quantity: 1, source: "DRAW" } });

beforeEach(async () => {
  await resetDb();
  const demo = await createDemoSeries();
  seriesId = demo.series.id;
  creatorUserId = demo.creator.userId;
  const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } });
  photoId = photos[0].id;
  otherPhotoId = photos[1].id;
  adminId = await newUser("admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  fans.length = 0;
  for (let i = 0; i < AUTO_HIDE_THRESHOLD; i++) {
    const id = await newUser(`fan${i}`);
    await own(id);
    fans.push(id);
  }
});

const isHidden = async (id = photoId) => (await prisma.photo.findUniqueOrThrow({ where: { id } })).hiddenAt !== null;

describe("reporting a photo", () => {
  it("is only possible for the owner of a photo, once, with a valid reason", async () => {
    const stranger = await newUser("stranger");
    await expect(reportPhoto(stranger, photoId, { reason: "COPYRIGHT" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reportPhoto(creatorUserId, photoId, { reason: "COPYRIGHT" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reportPhoto(fans[0], photoId, { reason: "OTHER" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await reportPhoto(fans[0], photoId, { reason: "OTHER", details: "  looks stolen " });
    await expect(reportPhoto(fans[0], photoId, { reason: "COPYRIGHT" })).rejects.toMatchObject({ code: "ALREADY_REPORTED" });
    expect((await prisma.report.findFirstOrThrow()).details).toBe("looks stolen");
  });

  it("hides the photo at once for a serious reason, and after several members for the others", async () => {
    await reportPhoto(fans[0], photoId, { reason: "COPYRIGHT" });
    await reportPhoto(fans[1], photoId, { reason: "COPYRIGHT" });
    expect(await isHidden()).toBe(false);
    await reportPhoto(fans[2], photoId, { reason: "COPYRIGHT" });
    expect(await isHidden()).toBe(true);

    await own(fans[0], otherPhotoId);
    expect(await reportPhoto(fans[0], otherPhotoId, { reason: "MINOR" })).toEqual({ hidden: true });
    expect(await isHidden(otherPhotoId)).toBe(true);
    expect((await listModerationLog()).map((l) => [l.action, l.by])).toEqual([["HIDE_PHOTO", "system"], ["HIDE_PHOTO", "system"]]);
  });

  it("keeps a hidden photo counted as owned but without its image", async () => {
    await reportPhoto(fans[0], photoId, { reason: "ILLEGAL" });
    const coll = await getCollection(fans[0], "golden-hour");
    expect(coll.photos.find((p) => p.id === photoId)).toMatchObject({ quantity: 1, removed: true, imageUrl: null, thumbUrl: null });
  });
});

const seriesStatus = async () => (await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status;

describe("reporting a collection", () => {
  it("is open to any member who can see it, owner or not, once, but not to its creator", async () => {
    const stranger = await newUser("stranger");
    await expect(reportSeries(creatorUserId, "golden-hour", { reason: "COPYRIGHT" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(reportSeries(stranger, "nope", { reason: "COPYRIGHT" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reportSeries(stranger, "golden-hour", { reason: "OTHER" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await reportSeries(stranger, "golden-hour", { reason: "OTHER", details: "  fake creator " });
    await reportSeries(fans[0], "golden-hour", { reason: "COPYRIGHT" });
    await expect(reportSeries(stranger, "golden-hour", { reason: "COPYRIGHT" })).rejects.toMatchObject({ code: "ALREADY_REPORTED" });
    expect((await prisma.seriesReport.findFirstOrThrow({ where: { reporterId: stranger } })).details).toBe("fake creator");
  });

  it("refuses a collection that is not on public view", async () => {
    await prisma.series.update({ where: { id: seriesId }, data: { status: "SUSPENDED" } });
    await expect(reportSeries(fans[0], "golden-hour", { reason: "MINOR" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("never takes the collection down by itself, even for a serious reason", async () => {
    for (const fan of fans) await reportSeries(fan, "golden-hour", { reason: "MINOR" });
    expect(await seriesStatus()).toBe("LIVE");
    expect(await listModerationLog()).toEqual([]);
  });

  it("lists reported collections serious first, and settles them", async () => {
    await reportSeries(fans[0], "golden-hour", { reason: "NON_CONSENSUAL", details: "no consent" });
    const queue = await listSeriesReportQueue("open");
    expect(queue.map((q) => [q.series.id, q.urgent])).toEqual([[seriesId, true]]);
    expect(queue[0].reports[0]).toMatchObject({ reason: "NON_CONSENSUAL", reporter: "fan0", details: "no consent" });
    expect(await moderationCounts()).toMatchObject({ openSeries: 1, openPhotos: 0 });

    await decideOnSeries(adminId, seriesId, "dismiss", "fine");
    expect(await seriesStatus()).toBe("LIVE");
    expect((await prisma.seriesReport.findFirstOrThrow()).status).toBe("DISMISSED");
    expect(await listSeriesReportQueue("open")).toEqual([]);
    expect((await listSeriesReportQueue("done"))[0].series.id).toBe(seriesId);
    await expect(decideOnSeries(adminId, seriesId, "dismiss")).rejects.toMatchObject({ code: "NOT_FOUND" }); // already handled
  });

  it("suspends the collection, or bans its creator", async () => {
    await reportSeries(fans[0], "golden-hour", { reason: "COPYRIGHT" });
    await decideOnSeries(adminId, seriesId, "suspend_series", null, "f");
    expect(await seriesStatus()).toBe("SUSPENDED");
    expect((await prisma.seriesReport.findFirstOrThrow()).status).toBe("ACTIONED");

    await restoreSeries(adminId, seriesId);
    await reportSeries(fans[1], "golden-hour", { reason: "ILLEGAL" });
    await decideOnSeries(adminId, seriesId, "ban_creator", "repeat offender", "f");
    expect(await seriesStatus()).toBe("SUSPENDED");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } })).bannedAt).not.toBeNull();
    expect((await listModerationLog()).map((l) => l.action)).toEqual(expect.arrayContaining(["SUSPEND_SERIES", "BAN_USER"]));
  });
});

describe("moderation queue and decisions", () => {
  it("lists reported photos with their reports, serious ones first", async () => {
    await reportPhoto(fans[0], photoId, { reason: "COPYRIGHT" });
    await own(fans[1], otherPhotoId);
    await reportPhoto(fans[1], otherPhotoId, { reason: "NON_CONSENSUAL", details: "no consent" });
    const queue = await listReportQueue("open", adminId);
    expect(queue.map((q) => [q.photo.id, q.urgent])).toEqual([[otherPhotoId, true], [photoId, false]]);
    expect(queue[0].reports[0]).toMatchObject({ reason: "NON_CONSENSUAL", reporter: "fan1", details: "no consent" });
    expect(await moderationCounts()).toMatchObject({ openPhotos: 2, hiddenPhotos: 1 });
  });

  it("dismissing restores an automatically hidden photo and closes the reports", async () => {
    await reportPhoto(fans[0], photoId, { reason: "MINOR" });
    expect(await isHidden()).toBe(true);
    await decideOnPhoto(adminId, photoId, "dismiss", "false alarm");
    expect(await isHidden()).toBe(false);
    expect((await prisma.report.findFirstOrThrow()).status).toBe("DISMISSED");
    expect(await listReportQueue("open", adminId)).toEqual([]);
    expect((await listReportQueue("done", adminId))[0].photo.id).toBe(photoId);
    await expect(decideOnPhoto(adminId, photoId, "dismiss")).rejects.toMatchObject({ code: "NOT_FOUND" }); // already handled
  });

  it("removes a photo, then restores it", async () => {
    await reportPhoto(fans[0], photoId, { reason: "COPYRIGHT" });
    await decideOnPhoto(adminId, photoId, "remove", null, "f");
    expect(await isHidden()).toBe(true);
    expect((await prisma.report.findFirstOrThrow()).status).toBe("ACTIONED");
    await restorePhoto(adminId, photoId, "reviewed with the creator");
    expect(await isHidden()).toBe(false);
    await expect(restorePhoto(adminId, photoId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("suspends the collection, taking it off sale, and restores it", async () => {
    await reportPhoto(fans[0], photoId, { reason: "COPYRIGHT" });
    await decideOnPhoto(adminId, photoId, "suspend_series", null, "f");
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("SUSPENDED");
    await restoreSeries(adminId, seriesId);
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("LIVE");
  });

  it("bans the creator: sessions revoked, sign-in refused, collections suspended; unban reopens the account", async () => {
    await prisma.user.update({ where: { id: creatorUserId }, data: { emailVerifiedAt: new Date(), passwordHash: await hashPassword("a-good-password-1") } });
    const { token } = await createSession(creatorUserId);
    await reportPhoto(fans[0], photoId, { reason: "ILLEGAL" });
    await decideOnPhoto(adminId, photoId, "ban_creator", "illegal content", "f");

    const user = await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } });
    expect(user.bannedAt).not.toBeNull();
    expect(user.banReason).toBe("illegal content");
    expect(await findSessionUser(token)).toBeNull();
    await expect(login("luna@onlycase.local", "a-good-password-1")).rejects.toMatchObject({ code: "ACCOUNT_BANNED" });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("SUSPENDED");
    expect((await prisma.creator.findUniqueOrThrow({ where: { userId: creatorUserId } })).active).toBe(false);
    await expect(restoreSeries(adminId, seriesId)).rejects.toMatchObject({ code: "INVALID_INPUT" });

    expect((await searchUsers("", { banned: true })).users.map((u) => u.username)).toEqual([user.username]);
    const everyone = await searchUsers("");
    expect(everyone.total).toBeGreaterThan(1);
    expect(everyone.users.find((u) => u.id === creatorUserId)).toMatchObject({ banned: true, demo: true });
    await unbanUser(adminId, creatorUserId);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } })).bannedAt).toBeNull();
    await restoreSeries(adminId, seriesId);
    expect((await listModerationLog()).map((l) => l.action)).toEqual(expect.arrayContaining(["BAN_USER", "UNBAN_USER", "SUSPEND_SERIES", "RESTORE_SERIES", "HIDE_PHOTO"]));
  });

  it("never bans a moderator or oneself", async () => {
    const other = await newUser("admin2");
    await prisma.user.update({ where: { id: other }, data: { role: "ADMIN" } });
    await expect(banUser(adminId, other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(banUser(adminId, adminId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

