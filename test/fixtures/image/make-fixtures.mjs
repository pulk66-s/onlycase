// Builds the animated GIF fixtures of the upload audit (src/server/upload-audit.test.ts, rust/crates/catalog/tests/storage.rs).
// Run from the repository root: node test/fixtures/image/make-fixtures.mjs
//   frames-bomb.gif: 15 frames of 2000×2000 (4 Mpx each, under the 50 Mpx limit; 60 Mpx together, over it) in ~56 KB.
//   anim-3.gif:      3 frames of 90×90, an ordinary animation.
// Frames alternate between two colours so the encoder can't merge them into one.
import { writeFileSync } from "node:fs";
import sharp from "sharp";

async function gif(size, frames, name) {
  const page = size * size * 3;
  const raw = Buffer.alloc(page * frames);
  for (let p = 0; p < frames; p++) raw.fill(p % 2 ? 0x30 : 0xd0, p * page, (p + 1) * page);
  const out = await sharp(raw, { raw: { width: size, height: size * frames, channels: 3, pageHeight: size } }).gif().toBuffer();
  writeFileSync(new URL(name, import.meta.url), out);
}

await gif(2000, 15, "frames-bomb.gif");
await gif(90, 3, "anim-3.gif");
