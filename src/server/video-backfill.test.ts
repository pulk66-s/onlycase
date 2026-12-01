import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { addPhoto, createSeries, enableCreator } from "./creator";
import { prisma } from "./db";
import { createUser } from "./users";
import { backfillVideoMetadata } from "./video-backfill";
import { stripVideoMetadata } from "./video-metadata";

const FIXTURES = path.join(__dirname, "../../test/fixtures/video");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name));
const hex = (n: number) => n.toString(16).padStart(32, "0");

let root: string;
const at = (key: string) => path.join(root, key);
/** Writes `bytes` as if an older version had stored them as is, mode 0600. */
const plant = (key: string, bytes: Buffer) => writeFileSync(at(key), bytes, { mode: 0o600 });

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "oc-backfill-"));
  process.env.STORAGE_DIR = root;
  await resetDb();
});

describe("video metadata backfill", () => {
  it("cleans old videos in place, skips clean and damaged ones, and is idempotent", async () => {
    const u = await createUser({ email: "c@test.local", username: "lea", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
    await enableCreator(u.id, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
    const s = await createSeries(u.id, { title: "Videos" });
    // A fresh upload (already clean), then three rows pointing at files stored by the old code, one of them gone.
    const fresh = await addPhoto(u.id, s.id, fixture("meta.webm"), {});
    const freshKey = (await prisma.photo.findUniqueOrThrow({ where: { id: fresh.id } })).storageKey;
    const dirty = { mov: `photos/${hex(1)}.mp4`, webm: `photos/${hex(2)}.webm`, broken: `photos/${hex(3)}.mp4`, orphan: `photos/${hex(4)}.mp4`, gone: `photos/${hex(5)}.mp4` };
    for (const [i, key] of [dirty.mov, dirty.webm, dirty.broken, dirty.gone].entries()) {
      const p = await addPhoto(u.id, s.id, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).png().toBuffer(), { title: `P${i}` });
      await prisma.photo.update({ where: { id: p.id }, data: { storageKey: key } });
    }
    plant(dirty.mov, fixture("meta.mov"));
    plant(dirty.webm, fixture("meta.webm"));
    const broken = fixture("meta.mov").subarray(0, 20_000);
    plant(dirty.broken, broken);
    plant(dirty.orphan, fixture("frag.mov")); // on disk, no row

    // Dry run: reports, writes nothing.
    const before = readdirSync(path.join(root, "photos")).map((f) => [f, readFileSync(path.join(root, "photos", f))] as const);
    const lines: string[] = [];
    const dry = await backfillVideoMetadata({ dryRun: true, log: (l) => lines.push(l) });
    expect(dry).toEqual({ scanned: 6, cleaned: 3, alreadyClean: 1, failed: 1, missing: 1 });
    expect(lines.at(-1)).toBe("[dry run] scanned 6, to clean 3, already clean 1, failed 1, missing 1");
    for (const [f, bytes] of before) expect(readFileSync(path.join(root, "photos", f)).equals(bytes), f).toBe(true);

    // --limit stops after N files (keys are walked in order).
    expect(await backfillVideoMetadata({ limit: 1, log: () => {} })).toMatchObject({ scanned: 1, cleaned: 1 });

    const run = await backfillVideoMetadata({ log: () => {} });
    expect(run).toEqual({ scanned: 6, cleaned: 2, alreadyClean: 2, failed: 1, missing: 1 });
    for (const key of [dirty.mov, dirty.webm, dirty.orphan]) {
      const bytes = readFileSync(at(key));
      expect(bytes.includes("SecretTitle"), key).toBe(false);
      expect(stripVideoMetadata(bytes).changed).toBe(false);
      expect(statSync(at(key)).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(at(dirty.mov)).equals(stripVideoMetadata(fixture("meta.mov")).output)).toBe(true);
    // The damaged file is never touched, nothing is left behind, the clean upload is unchanged.
    expect(readFileSync(at(dirty.broken)).equals(broken)).toBe(true);
    expect(readdirSync(path.join(root, "photos")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(readFileSync(at(freshKey)).equals(stripVideoMetadata(fixture("meta.webm")).output)).toBe(true);

    expect(await backfillVideoMetadata({ log: () => {} })).toEqual({ scanned: 6, cleaned: 0, alreadyClean: 4, failed: 1, missing: 1 });
  });

  it("runs as the npm script (tsx), worker included", () => {
    mkdirSync(path.join(root, "photos"), { recursive: true });
    const key = `photos/${hex(7)}.mp4`;
    plant(key, fixture("meta.mov"));
    const env = { ...process.env, STORAGE_DIR: root };
    const run = (...args: string[]) => execFileSync("npx", ["tsx", "prisma/strip-video-metadata.ts", ...args], { cwd: path.join(__dirname, "../.."), env, encoding: "utf8" });
    expect(run("--dry-run")).toContain("[dry run] scanned 1, to clean 1, already clean 0, failed 0, missing 0");
    expect(run()).toContain("scanned 1, cleaned 1, already clean 0, failed 0, missing 0");
    expect(readFileSync(at(key)).equals(stripVideoMetadata(fixture("meta.mov")).output)).toBe(true);
  });

  it("only touches files it owns (as root: gives the owner back) and never brings back a deleted video", async () => {
    const u = await createUser({ email: "c@test.local", username: "lea", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
    await enableCreator(u.id, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
    const s = await createSeries(u.id, { title: "Videos" });
    const keys = [1, 2, 3].map((n) => `photos/${hex(n)}.mp4`);
    for (const [i, key] of keys.entries()) {
      const p = await addPhoto(u.id, s.id, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).png().toBuffer(), { title: `P${i}` });
      await prisma.photo.update({ where: { id: p.id }, data: { storageKey: key } });
      plant(key, fixture("meta.mov"));
    }
    const owner = statSync(at(keys[0])).uid;
    const lines: string[] = [];

    // Someone else's files: refused, untouched.
    expect(await backfillVideoMetadata({ uid: owner + 1, log: (l) => lines.push(l) })).toMatchObject({ scanned: 3, cleaned: 0, failed: 3 });
    expect(lines[0]).toContain(`owned by uid ${owner}`);
    for (const key of keys) expect(readFileSync(at(key)).equals(fixture("meta.mov"))).toBe(true);

    // Deleted while being cleaned (row, then file, as deletePhoto does): not resurrected, no temp file left.
    const deleteDuringRun = async (key: string) => {
      if (key !== keys[1]) return;
      await prisma.photo.deleteMany({ where: { storageKey: key } });
      unlinkSync(at(key));
    };
    // As root (uid 0): the new file keeps the original owner, group and mode.
    const run = await backfillVideoMetadata({ uid: 0, beforeReplace: deleteDuringRun, log: () => {} });
    expect(run).toMatchObject({ scanned: 3, cleaned: 2, failed: 1 });
    expect(existsSync(at(keys[1]))).toBe(false);
    for (const key of [keys[0], keys[2]]) {
      const st = statSync(at(key));
      expect([st.uid, st.mode & 0o777]).toEqual([owner, 0o600]);
      expect(stripVideoMetadata(readFileSync(at(key))).changed).toBe(false);
    }
    expect(readdirSync(path.join(root, "photos")).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    // A file swapped for another meanwhile is left alone too.
    plant(keys[0], fixture("meta.mov"));
    const swap = async (key: string) => {
      if (key === keys[0]) plant(key, fixture("faststart.mov"));
    };
    expect(await backfillVideoMetadata({ beforeReplace: swap, log: () => {} })).toMatchObject({ failed: 1 });
    expect(readFileSync(at(keys[0])).equals(fixture("faststart.mov"))).toBe(true);
  });
});
