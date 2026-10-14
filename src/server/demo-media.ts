import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";
import { saveImage } from "./storage";

const MDN = "https://interactive-examples.mdn.mozilla.net/media/cc0-videos";
const GIF = "https://upload.wikimedia.org/wikipedia/commons/2/2c/Rotating_earth_%28large%29.gif";
const picsum = (seed: string, w: number, h: number) => `https://picsum.photos/seed/${seed}/${w}/${h}`;

/** Demo photo number -> animated / video source (everything else is a still image). Covers every media kind the app supports. */
const SPECIAL: Record<number, string> = { 12: GIF, 16: `${MDN}/flower.mp4`, 17: `${MDN}/flower.webm`, 18: GIF };

const cacheDir = () => path.resolve(process.env.STORAGE_DIR ?? "storage", "_demo-cache");

/** Downloads once, then reads from the local cache (so re-running the seed works offline). */
export async function download(url: string): Promise<Buffer> {
  const file = path.join(cacheDir(), url.replace(/[^a-z0-9]+/gi, "_").slice(-120));
  try { return await readFile(file); } catch { /* not cached yet */ }
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await mkdir(cacheDir(), { recursive: true });
  await writeFile(file, buf);
  return buf;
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
