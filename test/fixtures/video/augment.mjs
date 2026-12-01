// Adds to the GStreamer-made QuickTime fixtures the metadata phones write and qtmux doesn't: a moov/udta with ©xyz (GPS),
// ©day, ©mak, ©mod; an Apple moov/meta with QuickTime keys (com.apple.quicktime.location.ISO6709…); a top-level XMP uuid box.
// Run by make-fixtures.sh. Usage: node augment.mjs <file.mov> [--moov] (--moov: also the moov boxes; chunk offsets are
// shifted when moov comes before mdat).
import { readFileSync, writeFileSync } from "node:fs";

const [file, flag] = process.argv.slice(2);
const b = readFileSync(file);

const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32BE(n); return x; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]); };
const full = (type, ...parts) => box(type, u32(0), ...parts);
// QuickTime user-data text: 16-bit length, 16-bit language, text.
const qtText = (type, text) => { const t = Buffer.from(text); const h = Buffer.alloc(4); h.writeUInt16BE(t.length); h.writeUInt16BE(0x15c7, 2); return box(type, h, t); };

const udta = box("udta", qtText("©xyz", "+48.8584+002.2945+035.000/"), qtText("©day", "2024-05-01T10:20:30+0200"), qtText("©mak", "AppleSecret"), qtText("©mod", "iPhoneSecret"));
const KEYS = ["com.apple.quicktime.location.ISO6709", "com.apple.quicktime.make", "com.apple.quicktime.creationdate"];
const VALUES = ["+48.8584+002.2945+035.000/", "AppleSecret", "2024-05-01T10:20:30+0200"];
const keys = full("keys", u32(KEYS.length), ...KEYS.map((k) => Buffer.concat([u32(8 + k.length), Buffer.from("mdta"), Buffer.from(k)])));
const ilst = box("ilst", ...VALUES.map((v, i) => Buffer.concat([u32(8 + 16 + v.length), u32(i + 1), box("data", u32(1), u32(0), Buffer.from(v))])));
const hdlr = full("hdlr", u32(0), Buffer.from("mdta"), Buffer.alloc(12), Buffer.from([0]));
const meta = box("meta", hdlr, keys, ilst);
const xmp = Buffer.concat([u32(8 + 16 + 0), Buffer.from("uuid"), Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex")]);
const xmpBody = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description exif:GPSLatitude="48,51.504N" exif:GPSLongitude="2,17.67E" tiff:Model="iPhoneSecret"/></x:xmpmeta>');
xmp.writeUInt32BE(xmp.length + xmpBody.length);
const xmpBox = Buffer.concat([xmp, xmpBody]);

// Top-level boxes.
const top = [];
for (let p = 0; p < b.length; ) { const size = b.readUInt32BE(p); top.push({ type: b.toString("latin1", p + 4, p + 8), start: p, end: p + size }); p += size; }
const moov = top.find((x) => x.type === "moov");
let out = b;
if (flag === "--moov") {
  const extra = Buffer.concat([udta, meta]);
  const grown = Buffer.concat([b.subarray(moov.start, moov.end), extra]);
  grown.writeUInt32BE(grown.length);
  const mdat = top.find((x) => x.type === "mdat");
  if (moov.start < mdat.start) {
    // Shift every stco entry by what moov grew.
    for (let i = 0; i + 8 <= grown.length; i++) {
      if (grown.toString("latin1", i + 4, i + 8) !== "stco") continue;
      const n = grown.readUInt32BE(i + 12);
      for (let k = 0; k < n; k++) grown.writeUInt32BE(grown.readUInt32BE(i + 16 + 4 * k) + extra.length, i + 16 + 4 * k);
    }
  }
  out = Buffer.concat([b.subarray(0, moov.start), grown, b.subarray(moov.end)]);
}
writeFileSync(file, Buffer.concat([out, xmpBox]));
