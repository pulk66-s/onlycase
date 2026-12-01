import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readImage, saveImage } from "./storage";
import { dosInputs } from "../../test/fixtures/video/dos";
import { STREAMINFO, synthetic } from "../../test/fixtures/video/synthetic";
import { stripVideoMetadata, stripVideoMetadataIsolated, VideoError } from "./video-metadata";

/** Fixtures made by test/fixtures/video/make-fixtures.sh: 2 s of video with known tags, GPS, device and dates. */
const FIXTURES = path.join(__dirname, "../../test/fixtures/video");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name));
/** sha256 of each cleaned fixture; rewrite it when the fixtures are rebuilt (or the stripping changes on purpose). */
const GOLDEN: Record<string, string> = JSON.parse(readFileSync(path.join(FIXTURES, "stripped.sha256.json"), "utf8"));
const NAMES = ["meta.mov", "faststart.mov", "frag.mov", "meta.webm", "flac.mkv"];
const SECRETS = ["SecretTitle", "JaneDoe", "PrivateComment", "SecretEncoder", "AppleSecret", "iPhoneSecret", "48.8584", "2.2945", "SECRET-TRACK-TEXT", "com.apple.quicktime", "xmpmeta", "GStreamer", "VideoHandler", "SoundHandler", "2024-05-01", "Xiph.Org", "libVorbis", "libFLAC"];

/** Top-level boxes, and the creation/modification times of every mvhd/tkhd/mdhd (an independent walk of the output). */
function mp4Facts(b: Buffer) {
  const top: string[] = [];
  const dates: number[] = [];
  const handlers: string[] = [];
  const walk = (from: number, to: number, depth: number) => {
    for (let p = from; p + 8 <= to; ) {
      const size = b.readUInt32BE(p) || to - p;
      const type = b.toString("latin1", p + 4, p + 8);
      if (depth === 0) top.push(type);
      if (["mvhd", "tkhd", "mdhd"].includes(type)) dates.push(b.readUInt32BE(p + 12), b.readUInt32BE(p + 16));
      if (type === "hdlr" && depth === 3) handlers.push(b.toString("latin1", p + 16, p + 20));
      if (["moov", "trak", "mdia"].includes(type)) walk(p + 8, p + size, depth + 1);
      p += size;
    }
  };
  walk(0, b.length, 0);
  return { top, dates, handlers };
}

const hasGst = spawnSync("gst-launch-1.0", ["--version"]).status === 0;

describe("video metadata stripping", () => {
  for (const name of NAMES) {
    it(`removes every identifying tag from ${name} and keeps the video`, () => {
      const input = fixture(name);
      for (const s of SECRETS.slice(0, 3)) expect(input.includes(s), `${s} in the fixture`).toBe(true);
      const { output, changed, report } = stripVideoMetadata(input);
      expect(changed).toBe(true);
      for (const s of SECRETS) expect(output.includes(s), s).toBe(false);
      expect(output.length).toBe(input.length);
      const video = report.tracks.find((t) => t.kind === "video");
      expect(video?.durationSec).toBeCloseTo(2, 2);

      // Idempotent: a clean file comes back byte for byte, with the same description.
      const again = stripVideoMetadata(output);
      expect(again.changed).toBe(false);
      expect(again.output.equals(output)).toBe(true);
      expect(again.report).toEqual(report);
      // Same bytes as the Rust port (rust/crates/catalog/tests/video_metadata.rs checks the same digests).
      expect(createHash("sha256").update(output).digest("hex")).toBe(GOLDEN[name]);

      if (name.endsWith(".mov")) {
        const facts = mp4Facts(output);
        expect(facts.dates.every((d) => d === 0)).toBe(true);
        expect(facts.handlers.sort()).toEqual(["soun", "vide"]); // the subtitle track is gone
        // faststart: moov before the media data, whatever the input order (frag has moov first already).
        expect(facts.top.indexOf("moov")).toBeLessThan(facts.top.indexOf(name === "frag.mov" ? "moof" : "mdat"));
        expect(report.tracks.map((t) => t.kind)).toEqual(["video", "audio"]);
      }
    });
  }

  it.skipIf(!hasGst)("leaves files GStreamer still plays to the end, with the same duration and no tags", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "oc-video-"));
    for (const name of NAMES) {
      const file = path.join(dir, name);
      writeFileSync(file, stripVideoMetadata(fixture(name)).output);
      const info = execFileSync("gst-discoverer-1.0", ["-v", file], { encoding: "utf8" });
      expect(info).toContain("Duration: 0:00:02.0");
      expect(info).not.toMatch(/title:|geo-location|datetime|encoder:|device-/);
      expect(info).not.toContain("subtitles #");
      const decode = spawnSync("gst-launch-1.0", ["-q", "filesrc", `location=${file}`, "!", "decodebin", "!", "fakesink"]);
      expect(decode.status, decode.stderr.toString()).toBe(0);
    }
  });

  it("only ever fails with a VideoError on mutated files, and what it accepts is idempotent (seeded fuzzing, 20 s cap)", () => {
    const stopAt = Date.now() + 20_000;
    let seed = 0x2545f491;
    const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8);
    for (const name of NAMES) {
      const input = fixture(name);
      for (let cut = 0; cut < input.length; cut += 97) expect(() => { try { stripVideoMetadata(input.subarray(0, cut)); } catch (e) { if (!(e instanceof VideoError)) throw e; } }).not.toThrow();
      for (let i = 0; i < 1500 && Date.now() < stopAt; i++) {
        const m = Buffer.from(input);
        for (let k = 1 + (rand() % 4); k > 0; k--) m[rand() % m.length] = rand() & 255;
        let out: Buffer | undefined;
        const t0 = performance.now();
        try {
          out = stripVideoMetadata(m).output;
        } catch (e) {
          expect(e).toBeInstanceOf(VideoError);
        }
        if (out) expect(stripVideoMetadata(out).changed, `${name} #${i}`).toBe(false);
        // A mutation never makes the parser slow.
        expect(performance.now() - t0, `${name} #${i}`).toBeLessThan(1_000);
      }
    }
  });

  it("keeps only STREAMINFO of FLAC metadata, walks `wave`, blanks sample-entry names and extensions, refuses encryption", () => {
    const input = synthetic();
    const secrets = ["FlacSecret", "PictureSecret", "libFLAC", "WaveSecret", "VisualSecret", "CompressorSecret"];
    for (const s of secrets) expect(input.includes(s), s).toBe(true);
    const { output, report } = stripVideoMetadata(input);
    for (const s of secrets) expect(output.includes(s), s).toBe(false);
    expect(report.tracks.map((t) => t.kind)).toEqual(["video", "audio"]);
    // STREAMINFO untouched; the two other blocks are now PADDING (type 1), the last-block flag still on the last one.
    const at = output.indexOf(STREAMINFO);
    expect(at).toBeGreaterThan(0);
    expect(output[at - 4]).toBe(0);
    expect(output[at + 34]).toBe(1);
    expect(output[at + 34 + 4 + 41]).toBe(0x81);
    expect(output.includes("frma") && output.includes("pasp")).toBe(true);
    expect(stripVideoMetadata(output).changed).toBe(false);
    expect(createHash("sha256").update(output).digest("hex")).toBe(GOLDEN["synthetic"]);
    expect(() => stripVideoMetadata(synthetic(true))).toThrow("encrypted media is not supported");
  });

  it("refuses damaged, truncated or foreign files", () => {
    const mov = fixture("meta.mov");
    const webm = fixture("meta.webm");
    const broken = Buffer.from(mov);
    broken.writeUInt32BE(0xfffffff0, 20); // a top-level box claiming more bytes than the file has
    const noVideo = Buffer.from(webm);
    noVideo[webm.indexOf(Buffer.from([0x83, 0x81, 0x01])) + 2] = 0x11; // the only track becomes a subtitle track
    const cases = [mov.subarray(0, 30_000), broken, webm.subarray(0, 5_000), noVideo, Buffer.concat([mov.subarray(0, 20), Buffer.from("garbage!")]), Buffer.from("\x1a\x45\xdf\xa3 not really")];
    for (const c of cases) expect(() => stripVideoMetadata(c)).toThrow(VideoError);
  });
});

describe("hostile inputs (security review)", () => {
  // Counts that cost no bytes, quadratic range checks, millions of tiny boxes/elements: each is refused or processed fast.
  for (const { name, make } of dosInputs()) {
    it(`${name}: refused or done in under a second`, () => {
      const input = make();
      const t0 = performance.now();
      try {
        stripVideoMetadata(input);
      } catch (e) {
        expect(e).toBeInstanceOf(VideoError);
      }
      expect(performance.now() - t0).toBeLessThan(1_000);
    });
  }

  it("stops a long parse at its cooperative time budget", () => {
    const input = dosInputs().find((d) => d.name.startsWith("1.5M"))!.make();
    expect(() => stripVideoMetadata(input, { timeMs: 1 })).toThrow("time budget exceeded");
  });

  it("never runs out of memory in a 256 MB worker", async () => {
    for (const { name, make } of dosInputs()) {
      const r = await stripVideoMetadataIsolated(make(), { maxHeapMb: 256 }).then(() => "ok", (e: Error) => e.message);
      expect(r, name).not.toMatch(/exit|memory|timed out/i);
    }
  });
});

describe("isolated stripping (worker thread)", () => {
  it("gives the same result as the in-process engine", async () => {
    for (const name of ["meta.mov", "frag.mov", "meta.webm"]) {
      const r = await stripVideoMetadataIsolated(fixture(name));
      const local = stripVideoMetadata(fixture(name));
      expect(r.output.equals(local.output)).toBe(true);
      expect(r.report).toEqual(local.report);
      expect(r.changed).toBe(true);
    }
    await expect(stripVideoMetadataIsolated(fixture("meta.mov").subarray(0, 30_000))).rejects.toBeInstanceOf(VideoError);
  });

  it("is killed and refused past its time budget", async () => {
    await expect(stripVideoMetadataIsolated(fixture("meta.mov"), { timeoutMs: 1 })).rejects.toThrow(/timed out/);
    // The pool slot is given back: the next call works.
    expect((await stripVideoMetadataIsolated(fixture("meta.webm"))).changed).toBe(true);
  });

  it("is killed and refused when it runs out of its heap", async () => {
    await expect(stripVideoMetadataIsolated(dosInputs().find((d) => d.name.startsWith("many elements"))!.make(), { maxHeapMb: 4 })).rejects.toBeInstanceOf(VideoError);
  });
});

describe("video uploads", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "oc-test-"));
    process.env.STORAGE_DIR = dir;
  });

  it("stores the cleaned file, never the original", async () => {
    const key = await saveImage(fixture("meta.mov"), "photo");
    expect(key).toMatch(/^photos\/[0-9a-f]{32}\.mp4$/);
    const stored = await readImage(key);
    expect(stored.equals(stripVideoMetadata(fixture("meta.mov")).output)).toBe(true);
    for (const s of SECRETS) expect(stored.includes(s), s).toBe(false);
    const webm = await saveImage(fixture("meta.webm"), "photo");
    expect(webm).toMatch(/\.webm$/);
    expect((await readImage(webm)).includes("SecretTitle")).toBe(false);
  });

  it("refuses a damaged video with INVALID_IMAGE and writes nothing", async () => {
    const before = readdirSync(path.join(dir, "photos"));
    await expect(saveImage(fixture("meta.mov").subarray(0, 30_000), "photo")).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(saveImage(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(32)]), "photo")).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    expect(readdirSync(path.join(dir, "photos"))).toEqual(before);
  });
});
