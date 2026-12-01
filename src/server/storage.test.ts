import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readImage, readImageRange, saveImage, storedSize } from "./storage";
import { stripVideoMetadata } from "./video-metadata";

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-test-")); });

describe("byte ranges of a stored video", () => {
  // A real (tiny) video: uploads are parsed and cleaned, so random bytes behind an ftyp are refused.
  const mp4 = stripVideoMetadata(readFileSync(path.join(__dirname, "../../test/fixtures/video/faststart.mov"))).output;

  it("reads only the requested slice, clamped to the end of the file", async () => {
    const key = await saveImage(mp4, "photo");
    expect(await storedSize(key)).toBe(mp4.length);
    expect(await readImageRange(key, 100, 199)).toEqual(mp4.subarray(100, 200));
    expect(await readImageRange(key, mp4.length - 10, mp4.length + 50)).toEqual(mp4.subarray(mp4.length - 10));
    expect(await readImage(key)).toEqual(mp4);
  });

  it("refuses keys outside the photo store", async () => {
    await expect(storedSize("../.env")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(readImageRange("photos/../../.env", 0, 10)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
