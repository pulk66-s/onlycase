/**
 * A small hand-built MP4 for what GStreamer can't produce here: a FLAC audio track whose `dfLa` carries VORBIS_COMMENT
 * tags and a PICTURE, a QuickTime `wave` box with an unknown child, a compressor name and an unknown extension box in
 * the video sample entry. `encrypted: true` adds a `sinf` (protection info) to the audio entry.
 * Mirrored by `synthetic_mp4()` in rust/crates/catalog/tests/video_metadata.rs.
 */
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const box = (t: string, ...parts: Buffer[]) => {
  const d = Buffer.concat(parts);
  return Buffer.concat([u32(d.length + 8), Buffer.from(t, "latin1"), d]);
};
const full = (t: string, ...p: Buffer[]) => box(t, u32(0), ...p);
const z = (n: number) => Buffer.alloc(n);

/** FLAC metadata block: last flag, type, 24-bit length, body. */
const flacBlock = (last: boolean, type: number, body: Buffer) => Buffer.concat([Buffer.from([(last ? 0x80 : 0) | type, body.length >> 16, (body.length >> 8) & 255, body.length & 255]), body]);
export const STREAMINFO = Buffer.from(Array.from({ length: 34 }, (_, i) => (i * 7 + 3) & 255));

function trak(id: number, handler: string, entry: Buffer, chunkOffset: number) {
  const tkhd = z(80);
  tkhd.writeUInt32BE(id, 8);
  const mdhd = z(20);
  mdhd.writeUInt32BE(1000, 8);
  mdhd.writeUInt32BE(2000, 12);
  const stbl = box(
    "stbl",
    full("stsd", u32(1), entry),
    full("stts", u32(1), u32(1), u32(2000)),
    full("stsz", u32(4), u32(1)),
    full("stsc", u32(1), u32(1), u32(1), u32(1)),
    full("stco", u32(1), u32(chunkOffset)),
  );
  const minf = box("minf", full(handler === "vide" ? "vmhd" : "smhd", z(handler === "vide" ? 8 : 4)), box("dinf", full("dref", u32(1), full("url ", Buffer.alloc(0)))), stbl);
  // "url " with flags 1 = self-contained.
  minf.writeUInt32BE(1, minf.indexOf("url ") + 4);
  return box("trak", full("tkhd", tkhd), box("mdia", full("mdhd", mdhd), full("hdlr", u32(0), Buffer.from(handler), z(12)), minf));
}

export function synthetic(encrypted = false) {
  const ftyp = box("ftyp", Buffer.from("isom"), u32(0), Buffer.from("isom"));
  const visual = z(78);
  visual.writeUInt16BE(1, 6);
  visual.writeUInt16BE(64, 24);
  visual.writeUInt16BE(48, 26);
  visual.write("CompressorSecret", 43, "latin1");
  const video = box("jpeg", visual, box("pasp", u32(1), u32(1)), box("junk", Buffer.from("VisualSecret")));
  const sound = z(28);
  sound.writeUInt16BE(1, 6);
  sound.writeUInt16BE(1, 16);
  sound.writeUInt16BE(16, 18);
  sound.writeUInt32BE(44100 * 65536, 24);
  const flac = Buffer.concat([
    flacBlock(false, 0, STREAMINFO),
    flacBlock(false, 4, Buffer.from("....reference libFLAC....TITLE=FlacSecret")),
    flacBlock(true, 6, Buffer.from("PictureSecret-image-bytes")),
  ]);
  const wave = box("wave", box("frma", Buffer.from("fLaC")), box("junk", Buffer.from("WaveSecret")), Buffer.from([0, 0, 0, 8, 0, 0, 0, 0]));
  const audio = box("fLaC", sound, full("dfLa", flac), wave, ...(encrypted ? [box("sinf", box("frma", Buffer.from("fLaC")))] : []));
  const moovFor = (offset: number) => box("moov", full("mvhd", z(96)), trak(1, "vide", video, offset), trak(2, "soun", audio, offset + 4));
  const head = ftyp.length + moovFor(0).length + 8;
  return Buffer.concat([ftyp, moovFor(head), box("mdat", Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))]);
}
