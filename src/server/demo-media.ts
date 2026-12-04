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

/** A download larger than this is aborted while it is read (demo media are a few MB at most). */
export const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
/** Redirects followed per request, each to an https URL only. */
export const MAX_REDIRECTS = 3;
/** Whole request (redirects and body included); `DEMO_FETCH_TIMEOUT_MS` changes it (tests). */
const timeoutMs = () => Number(process.env.DEMO_FETCH_TIMEOUT_MS) || 30_000;

/** Fetches `url`, following at most MAX_REDIRECTS redirects, each to an https URL. */
async function fetchFollowing(url: string, init: RequestInit): Promise<Response> {
  let current = url;
  for (let hops = 0; ; hops++) {
    const res = await fetch(current, { ...init, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel();
    if (hops >= MAX_REDIRECTS) throw new Error(`${url}: too many redirects`);
    const next = new URL(location, current);
    if (next.protocol !== "https:") throw new Error(`${url}: redirect to a non-https URL refused`);
    current = next.href;
  }
}

/** The body, read as a stream and aborted past MAX_DOWNLOAD_BYTES (a declared size over it is refused unread). */
async function readCapped(res: Response, url: string): Promise<Buffer> {
  const tooLarge = () => new Error(`${url}: larger than ${MAX_DOWNLOAD_BYTES} bytes`);
  if (Number(res.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) {
    await res.body?.cancel();
    throw tooLarge();
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > MAX_DOWNLOAD_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
}

/**
 * Downloads once, then reads from the local cache (so re-running the seed works offline). Requests are spaced out and a
 * 429/503 is retried after the delay the server asks for, so public APIs (Wikimedia) are not hammered. A JPEG/PNG/WebP is
 * stripped of its metadata (EXIF, GPS, XMP…, orientation applied) before it is cached: the cache never keeps them.
 * Bounded like any outgoing request: 15 MB at most (read as a stream), a timeout, at most 3 redirects, https only.
 */
export async function download(url: string, headers?: Record<string, string>): Promise<Buffer> {
  const file = cacheFile(url);
  try { return await readFile(file); } catch { /* not cached yet */ }
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(0, lastFetchAt + 700 - Date.now()));
    lastFetchAt = Date.now();
    const signal = AbortSignal.timeout(timeoutMs());
    const res = await fetchFollowing(url, { signal, headers });
    if ((res.status === 429 || res.status === 503) && attempt < 6) {
      await sleep((Number(res.headers.get("retry-after")) || 10) * 1000 + 500);
      continue;
    }
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const { output: buf } = await stripStillImage(await readCapped(res, url));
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
