import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";
import { stripStillImage } from "./demo-exif";
import { saveImage } from "./storage";

const MDN = "https://interactive-examples.mdn.mozilla.net/media/cc0-videos";
const GIF = "https://upload.wikimedia.org/wikipedia/commons/2/2c/Rotating_earth_%28large%29.gif";
const picsum = (seed: string, w: number, h: number) => `https://picsum.photos/seed/${seed}/${w}/${h}`;

/** Demo photo number -> animated / video source (everything else is a still image). Covers every media kind the app supports. */
const SPECIAL: Record<number, string> = { 12: GIF, 16: `${MDN}/flower.mp4`, 17: `${MDN}/flower.webm`, 18: GIF };

const cacheDir = () => path.resolve(process.env.STORAGE_DIR ?? "storage", "_demo-cache");

/** Cache file of a URL: readable for short ones, hashed for long ones (whose tails may be identical). */
function cacheFile(url: string) {
  const name = url.replace(/[^a-z0-9]+/gi, "_");
  return path.join(cacheDir(), name.length <= 120 ? name : `${name.slice(-80)}_${createHash("sha1").update(url).digest("hex").slice(0, 16)}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastFetchAt = 0;

/**
 * Downloads once, then reads from the local cache (so re-running the seed works offline). Requests are spaced out and a
 * 429/503 is retried after the delay the server asks for, so public APIs (Wikimedia) are not hammered. A JPEG/PNG/WebP is
 * stripped of its metadata (EXIF, GPS, XMP…, orientation applied) before it is cached: the cache never keeps them.
 */
export async function download(url: string, headers?: Record<string, string>): Promise<Buffer> {
  const file = cacheFile(url);
  try { return await readFile(file); } catch { /* not cached yet */ }
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(0, lastFetchAt + 700 - Date.now()));
    lastFetchAt = Date.now();
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000), headers });
    if ((res.status === 429 || res.status === 503) && attempt < 6) {
      await sleep((Number(res.headers.get("retry-after")) || 10) * 1000 + 500);
      continue;
    }
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const { output: buf } = await stripStillImage(Buffer.from(await res.arrayBuffer()));
    await mkdir(cacheDir(), { recursive: true });
    await writeFile(file, buf);
    return buf;
  }
}

/**
 * Development only: replaces the placeholder art of the demo series (storage keys under `demo/`) with real photos,
 * GIFs and videos stored through the regular upload pipeline, and gives each demo series a cover.
 */
export async function seedDemoMedia() {
  if (process.env.NODE_ENV === "production") throw new Error("Demo media is reserved for development.");
  const series = await prisma.series.findMany({ where: { slug: { startsWith: "golden-hour" } }, include: { photos: true } });
  let done = 0;
  for (const s of series) {
    for (const p of s.photos.filter((x) => x.storageKey.startsWith("demo/"))) {
      const src = SPECIAL[p.number] ?? picsum(`onlycase-${p.number}`, 900, 1200);
      const key = await saveImage(await download(src), "photo");
      await prisma.photo.update({ where: { id: p.id }, data: { storageKey: key } });
      done++;
    }
    if (!s.coverKey) {
      const coverKey = await saveImage(await download(picsum("onlycase-cover", 1200, 1200)), "cover");
      await prisma.series.update({ where: { id: s.id }, data: { coverKey } });
    }
  }
  return done;
}
