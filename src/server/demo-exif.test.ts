import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backfillDemoExif, hasImageMetadata, stillFormat, stripStillImage } from "./demo-exif";
import { download } from "./demo-media";

const FIXTURES = path.join(__dirname, "../../test/fixtures/demo-exif");
/**
 * 40×20 stored, left half red and right half blue, with orientation 6 (to be shown rotated 90° clockwise: 20×40, red on
 * top), EXIF (camera, owner, GPS) and XMP (author). Made with sharp's withExif / withMetadata / withXmp; shared with the
 * Rust tests (rust/crates/demo/tests/media.rs).
 */
const dirty = async (format: "jpeg" | "png" | "webp") => readFileSync(path.join(FIXTURES, `gps.${format === "jpeg" ? "jpg" : format}`));

/** Inserts a segment (IPTC, comment…) right after the JPEG's SOI marker. */
function withSegment(jpeg: Buffer, marker: number, payload: string) {
  const body = Buffer.from(payload, "latin1");
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

async function expectClean(bytes: Buffer, format: "jpeg" | "png" | "webp") {
  expect(stillFormat(bytes)).toBe(format);
  expect(hasImageMetadata(bytes, format)).toBe(false);
  const m = await sharp(bytes).metadata();
  expect(m.format).toBe(format);
  expect([m.exif, m.xmp, m.iptc, m.orientation]).toEqual([undefined, undefined, undefined, undefined]);
  for (const s of ["SecretCam", "SecretOwner", "SecretAuthor", "GPS", "Exif"]) expect(bytes.includes(s), s).toBe(false);
  // Orientation applied: shown 20×40, red on top, blue at the bottom.
  expect([m.width, m.height]).toEqual([20, 40]);
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  expect(px(10, 5)[0]).toBeGreaterThan(200);
  expect(px(10, 5)[2]).toBeLessThan(60);
  expect(px(10, 35)[2]).toBeGreaterThan(200);
  expect(px(10, 35)[0]).toBeLessThan(60);
}

describe("stripping the demo images", () => {
  it.each(["jpeg", "png", "webp"] as const)("re-encodes a %s with EXIF, GPS and XMP into a clean, upright one", async (format) => {
    const input = await dirty(format);
    const m = await sharp(input).metadata();
    expect([!!m.exif, !!m.xmp, m.orientation]).toEqual([true, true, 6]);
    // The fixture really carries a GPS IFD (tag 0x8825, either byte order) and the camera / owner strings.
    expect(m.exif!.includes(Buffer.from([0x88, 0x25])) || m.exif!.includes(Buffer.from([0x25, 0x88]))).toBe(true);
    expect(m.exif!.includes("SecretCam") && m.xmp!.includes("SecretAuthor")).toBe(true);
    expect(hasImageMetadata(input, format)).toBe(true);
    const { output, changed } = await stripStillImage(input);
    expect(changed).toBe(true);
    await expectClean(output, format);
    // Already clean: left alone, byte for byte.
    expect(await stripStillImage(output)).toEqual({ output, changed: false });
  });

  it("spots IPTC and comments in a JPEG, keeps a colour profile alone, and ignores other files", async () => {
    const clean = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).jpeg().toBuffer();
    expect(hasImageMetadata(clean, "jpeg")).toBe(false);
    expect(hasImageMetadata(withSegment(clean, 0xed, "Photoshop 3.0\0 8BIM SecretCaption"), "jpeg")).toBe(true);
    expect(hasImageMetadata(withSegment(clean, 0xfe, "SecretComment"), "jpeg")).toBe(true);
    expect(hasImageMetadata(withSegment(clean, 0xe2, "ICC_PROFILE\0\x01\x01"), "jpeg")).toBe(false);
    const stripped = (await stripStillImage(withSegment(clean, 0xed, "Photoshop 3.0\0 8BIM SecretCaption"))).output;
    expect(stripped.includes("SecretCaption")).toBe(false);
    const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).gif().toBuffer();
    expect(await stripStillImage(gif)).toEqual({ output: gif, changed: false });
    const json = Buffer.from('{"query":{}}');
    expect(await stripStillImage(json)).toEqual({ output: json, changed: false });
  });
});

describe("demo cache", () => {
  let root: string;
  let cache: string;
  const at = (name: string) => path.join(cache, name);
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "oc-demo-exif-"));
    cache = path.join(root, "_demo-cache");
    mkdirSync(cache);
    process.env.STORAGE_DIR = root;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("download caches (and returns) fetched images without their metadata", async () => {
    const jpeg = await dirty("jpeg");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(jpeg))));
    const url = "https://picsum.photos/seed/exif-test/40/20";
    const got = await download(url);
    await expectClean(got, "jpeg");
    const [name] = readdirSync(cache);
    expect(readFileSync(at(name)).equals(got)).toBe(true);
  });

  it("backfill: dry run writes nothing, then cleans in place keeping mode and owner, and is idempotent", async () => {
    const files: Record<string, Buffer> = {
      a_jpeg: await dirty("jpeg"),
      b_png: await dirty("png"),
      c_webp: await dirty("webp"),
      d_clean: await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).jpeg().toBuffer(),
      e_gif: await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).gif().toBuffer(),
      f_json: Buffer.from('{"query":{}}'),
      g_broken: (await dirty("jpeg")).subarray(0, 400),
    };
    for (const [name, bytes] of Object.entries(files)) writeFileSync(at(name), bytes, { mode: 0o600 });
    const owner = statSync(at("a_jpeg"));

    const lines: string[] = [];
    const dry = await backfillDemoExif({ dryRun: true, log: (l) => lines.push(l) });
    expect(dry).toEqual({ scanned: 5, cleaned: 3, alreadyClean: 1, failed: 1, skipped: 2 });
    expect(lines.at(-1)).toBe("[dry run] scanned 5, to clean 3, already clean 1, failed 1 (other files skipped: 2)");
    for (const [name, bytes] of Object.entries(files)) expect(readFileSync(at(name)).equals(bytes), name).toBe(true);

    // A file owned by someone else is refused and left as is.
    expect(await backfillDemoExif({ uid: owner.uid + 1, log: () => {} })).toMatchObject({ cleaned: 0, failed: 4 });
    for (const [name, bytes] of Object.entries(files)) expect(readFileSync(at(name)).equals(bytes), name).toBe(true);

    // --limit stops after N images (names are walked in order).
    expect(await backfillDemoExif({ limit: 1, log: () => {} })).toMatchObject({ scanned: 1, cleaned: 1 });

    expect(await backfillDemoExif({ log: () => {} })).toEqual({ scanned: 5, cleaned: 2, alreadyClean: 2, failed: 1, skipped: 2 });
    for (const [name, format] of [["a_jpeg", "jpeg"], ["b_png", "png"], ["c_webp", "webp"]] as const) {
      await expectClean(readFileSync(at(name)), format);
      const st = statSync(at(name));
      expect([st.mode & 0o777, st.uid, st.gid]).toEqual([0o600, owner.uid, owner.gid]);
    }
    // Untouched: the clean image, other files and the broken one (never deleted). No temp file left behind.
    for (const name of ["d_clean", "e_gif", "f_json", "g_broken"]) expect(readFileSync(at(name)).equals(files[name]), name).toBe(true);
    expect(readdirSync(cache).filter((f) => f.startsWith("."))).toEqual([]);

    // Second run: a no-op.
    const snapshot = readdirSync(cache).map((f) => [f, readFileSync(at(f)), statSync(at(f)).mtimeMs] as const);
    expect(await backfillDemoExif({ log: () => {} })).toEqual({ scanned: 5, cleaned: 0, alreadyClean: 4, failed: 1, skipped: 2 });
    for (const [f, bytes, mtime] of snapshot) {
      expect(readFileSync(at(f)).equals(bytes), f).toBe(true);
      expect(statSync(at(f)).mtimeMs).toBe(mtime);
    }
  });

  it("backfill: no cache folder is not an error", async () => {
    process.env.STORAGE_DIR = path.join(root, "nowhere");
    expect(await backfillDemoExif({ log: () => {} })).toEqual({ scanned: 0, cleaned: 0, alreadyClean: 0, failed: 0, skipped: 0 });
  });
});
