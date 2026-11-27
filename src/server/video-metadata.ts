/**
 * Strips identifying metadata from uploaded videos without re-encoding them, the equivalent of
 * `ffmpeg -i in -map 0:v -map 0:a -map_metadata -1 -map_chapters -1 -c copy -fflags +bitexact -movflags +faststart`,
 * written here because ffmpeg is not on the server (and a static ffmpeg would parse hostile uploads with a large C demuxer).
 *
 * The rewrite keeps every byte where it is: what has to go is blanked in place (MP4 boxes renamed `free`, Matroska
 * elements turned into `Void`, payloads zeroed), so no sample offset, cue or seek position changes and the audio/video
 * data is the same bytes. The only move is MP4 "faststart" (moov put before mdat, chunk offsets shifted), as ffmpeg does.
 *
 * MP4/MOV (ISO BMFF / QuickTime): whitelist of the structural boxes; everything else (udta with ©xyz/©day/©mak…, meta
 * with QuickTime keys/ilst, uuid XMP, prft wall-clock times…) becomes `free` with a zeroed payload. mvhd/tkhd/mdhd
 * creation and modification dates are zeroed, hdlr names ("Core Media Video"…) blanked. Tracks that are neither video
 * nor audio (timed metadata such as iPhone location tracks, subtitles, timecode, chapters) are removed and their sample
 * bytes zeroed; in fact every mdat byte that no kept sample points to is zeroed. Files referring to external media are refused.
 *
 * WebM/Matroska: Tags, Chapters, Attachments and any unknown segment child become Void, and so do DateUTC, Title, file
 * names/UIDs in Info and track names; MuxingApp/WritingApp are emptied (they are mandatory, a zeroed string is ""). Tracks
 * that are neither video nor audio are removed with their blocks. SeekHead entries to removed elements are voided, and
 * so are the CRC-32 of the masters that changed.
 *
 * Mirrored by rust/crates/catalog/src/video_metadata.rs. Any structural problem throws a VideoError: the caller refuses the
 * upload, so a file is never stored unless it was fully understood and cleaned.
 */

export class VideoError extends Error {}
function fail(why: string): never {
  throw new VideoError(why);
}

export type VideoTrack = { kind: "video" | "audio"; durationSec: number | null };
export type VideoReport = { container: "mp4" | "webm"; tracks: VideoTrack[]; durationSec: number | null };
export type StripResult = { output: Buffer; changed: boolean; report: VideoReport };

/** Cleans `input` (never modified) and describes what is left. Throws VideoError when the file can't be fully parsed. */
export function stripVideoMetadata(input: Buffer): StripResult {
  try {
    return strip(input);
  } catch (e) {
    // A read past the end of a lying structure surfaces as a RangeError: same verdict, the file is damaged.
    if (e instanceof VideoError) throw e;
    throw new VideoError(e instanceof Error ? e.message : String(e));
  }
}

function strip(input: Buffer): StripResult {
  const b = Buffer.from(input);
  let report: VideoReport;
  let output: Buffer;
  if (input.length >= 8 && input.toString("latin1", 4, 8) === "ftyp") {
    ({ report, output } = stripMp4(b));
  } else if (input.length >= 4 && input.readUInt32BE(0) === EBML) {
    report = stripMatroska(b);
    output = b;
  } else {
    return fail("not an MP4 or WebM file");
  }
  return { output, changed: !output.equals(input), report };
}

/* ---------------------------------------------------------------- MP4 / MOV ---------------------------------------------------------------- */

type Box = { type: string; start: number; /** size field length: 8, or 16 with a 64-bit size */ sizeLen: number; data: number; end: number };

function boxes(b: Buffer, from: number, to: number): Box[] {
  const out: Box[] = [];
  let p = from;
  while (p < to) {
    if (to - p < 8) {
      // QuickTime lets a container end with a 32-bit zero terminator; anything else is truncation.
      if (b.subarray(p, to).every((x) => x === 0)) break;
      fail("truncated box header");
    }
    let size = b.readUInt32BE(p);
    const type = b.toString("latin1", p + 4, p + 8);
    let sizeLen = 8;
    if (size === 1) {
      if (to - p < 16) fail("truncated box header");
      const big = b.readBigUInt64BE(p + 8);
      if (big > BigInt(to - p)) fail(`box ${type} overruns its parent`);
      size = Number(big);
      sizeLen = 16;
    } else if (size === 0) {
      size = to - p;
    }
    const data = p + sizeLen + (type === "uuid" ? 16 : 0);
    if (size < data - p || p + size > to) fail(`box ${type} overruns its parent`);
    out.push({ type, start: p, sizeLen, data, end: p + size });
    p += size;
  }
  return out;
}

const child = (b: Buffer, parent: Box, type: string) => boxes(b, parent.data, parent.end).find((x) => x.type === type);
const need = (box: Box, bytes: number) => {
  if (box.end - box.data < bytes) fail(`box ${box.type} is too short`);
};

/** Turns a box into `free` with a zeroed payload (its size field is kept, so nothing around it moves). */
function blank(b: Buffer, box: Box) {
  b.write("free", box.start + 4, "latin1");
  b.fill(0, box.start + box.sizeLen, box.end);
}

/** Zeroes the creation and modification times of an mvhd/tkhd/mdhd box. */
function zeroDates(b: Buffer, box: Box) {
  need(box, 4);
  const len = b[box.data] === 1 ? 16 : 8;
  need(box, 4 + len);
  b.fill(0, box.data + 4, box.data + 4 + len);
}

type Mp4Track = { id: number; handler: string; timescale: number; duration: number; stbl: Box | undefined; trak: Box };
type Range = [number, number];

const TOP_KEEP = new Set(["ftyp", "moov", "mdat", "moof", "mfra", "sidx", "ssix", "styp"]);
const MOOV_KEEP = new Set(["mvhd", "trak", "mvex"]);
const TRAK_KEEP = new Set(["tkhd", "tref", "trgr", "edts", "mdia", "tapt"]);
const MDIA_KEEP = new Set(["mdhd", "hdlr", "minf", "elng"]);
const MINF_KEEP = new Set(["vmhd", "smhd", "hmhd", "nmhd", "sthd", "gmhd", "hdlr", "dinf", "stbl"]);
const AV = new Set(["vide", "soun"]);

function stripMp4(b: Buffer): { report: VideoReport; output: Buffer } {
  const top = boxes(b, 0, b.length);
  const moovs = top.filter((x) => x.type === "moov");
  if (moovs.length !== 1) fail("expected exactly one moov box");
  const moov = moovs[0];
  for (const box of top) if (!TOP_KEEP.has(box.type)) blank(b, box);

  const mvhd = child(b, moov, "mvhd") ?? fail("no mvhd box");
  zeroDates(b, mvhd);
  const tracks: Mp4Track[] = [];
  let mvex: Box | undefined;
  for (const box of boxes(b, moov.data, moov.end)) {
    if (!MOOV_KEEP.has(box.type)) blank(b, box);
    else if (box.type === "mvex") mvex = box;
    else if (box.type === "trak") tracks.push(readTrak(b, box));
  }
  const kept = tracks.filter((t) => AV.has(t.handler));
  const dropped = new Set(tracks.filter((t) => !AV.has(t.handler)).map((t) => t.id));
  for (const t of tracks) if (dropped.has(t.id)) blank(b, t.trak);
  if (!kept.some((t) => t.handler === "vide")) fail("no video track");

  // Sample data of the kept tracks; every other mdat byte is zeroed below.
  const ranges: Range[] = [];
  const trex = new Map<number, Box>();
  if (mvex) {
    for (const box of boxes(b, mvex.data, mvex.end)) {
      if (box.type !== "trex") continue;
      need(box, 24);
      const id = b.readUInt32BE(box.data + 4);
      if (dropped.has(id)) blank(b, box);
      else trex.set(id, box);
    }
  }
  const fragDuration = new Map<number, number>();
  for (const t of kept) if (t.stbl) ranges.push(...sampleRanges(b, t.stbl));
  const moofs = top.filter((x) => x.type === "moof");
  for (const moof of moofs) ranges.push(...fragmentRanges(b, moof, dropped, trex, fragDuration));
  const mdats = top.filter((x) => x.type === "mdat").map((m): Range => [m.data, m.end]);
  for (const [s, e] of ranges) if (!mdats.some(([ms, me]) => s >= ms && e <= me)) fail("sample data outside mdat");
  zeroUnreferenced(b, mdats, ranges);

  const report: VideoReport = {
    container: "mp4",
    tracks: kept.map((t) => ({
      kind: t.handler === "vide" ? "video" : "audio",
      durationSec: t.timescale ? (t.duration || fragDuration.get(t.id) || 0) / t.timescale : null,
    })),
    durationSec: null,
  };
  report.durationSec = Math.max(0, ...report.tracks.map((t) => t.durationSec ?? 0)) || null;
  const output = moofs.length === 0 ? faststart(b, top, moov, kept) : b;
  return { report, output };
}

function readTrak(b: Buffer, trak: Box): Mp4Track {
  let id = 0;
  let handler = "";
  let timescale = 0;
  let duration = 0;
  let stbl: Box | undefined;
  for (const box of boxes(b, trak.data, trak.end)) {
    if (!TRAK_KEEP.has(box.type)) {
      blank(b, box);
    } else if (box.type === "tkhd") {
      zeroDates(b, box);
      const v1 = b[box.data] === 1;
      need(box, v1 ? 24 : 16);
      id = b.readUInt32BE(box.data + (v1 ? 20 : 12));
    } else if (box.type === "mdia") {
      for (const m of boxes(b, box.data, box.end)) {
        if (!MDIA_KEEP.has(m.type)) {
          blank(b, m);
        } else if (m.type === "mdhd") {
          zeroDates(b, m);
          const v1 = b[m.data] === 1;
          need(m, v1 ? 32 : 20);
          timescale = b.readUInt32BE(m.data + (v1 ? 20 : 12));
          duration = v1 ? Number(b.readBigUInt64BE(m.data + 24)) : b.readUInt32BE(m.data + 16);
          if (!v1 && duration === 0xffffffff) duration = 0;
        } else if (m.type === "hdlr") {
          handler = hdlr(b, m);
        } else if (m.type === "minf") {
          for (const n of boxes(b, m.data, m.end)) {
            if (!MINF_KEEP.has(n.type)) blank(b, n);
            else if (n.type === "hdlr") hdlr(b, n);
            else if (n.type === "dinf") checkDinf(b, n);
            else if (n.type === "stbl") stbl = n;
          }
        }
      }
    }
  }
  if (!handler) fail("track without a handler");
  return { id, handler, timescale, duration, stbl, trak };
}

/** Returns the handler type and blanks the rest (manufacturer and name, e.g. "Core Media Video" / "appl"). */
function hdlr(b: Buffer, box: Box) {
  need(box, 12);
  b.fill(0, box.data + 12, box.end);
  return b.toString("latin1", box.data + 8, box.data + 12);
}

/** Every data reference must be "self-contained" (flag 1): a path or URL to another file is refused. */
function checkDinf(b: Buffer, dinf: Box) {
  for (const dref of boxes(b, dinf.data, dinf.end)) {
    if (dref.type !== "dref") continue;
    need(dref, 8);
    for (const entry of boxes(b, dref.data + 8, dref.end)) {
      need(entry, 4);
      if ((b.readUInt32BE(entry.data) & 1) === 0) fail("the video refers to external media");
      b.fill(0, entry.data + 4, entry.end);
    }
  }
}

/** Byte ranges of a classic (non-fragmented) track, chunk by chunk, from stsz/stz2 + stsc + stco/co64. */
function sampleRanges(b: Buffer, stbl: Box): Range[] {
  const kids = boxes(b, stbl.data, stbl.end);
  const find = (t: string) => kids.find((k) => k.type === t);
  const stsz = find("stsz");
  const stz2 = find("stz2");
  const stsc = find("stsc");
  const stco = find("stco");
  const co64 = find("co64");
  if ((!stsz && !stz2) || !stsc || (!stco && !co64)) fail("incomplete sample table");

  let count: number;
  let sizeOf: (i: number) => number;
  if (stsz) {
    need(stsz, 12);
    const fixed = b.readUInt32BE(stsz.data + 4);
    count = b.readUInt32BE(stsz.data + 8);
    if (!fixed) need(stsz, 12 + 4 * count);
    sizeOf = fixed ? () => fixed : (i) => b.readUInt32BE(stsz.data + 12 + 4 * i);
  } else {
    const z = stz2!;
    need(z, 12);
    const field = b[z.data + 7];
    count = b.readUInt32BE(z.data + 8);
    if (![4, 8, 16].includes(field)) fail("bad stz2 field size");
    need(z, 12 + Math.ceil((field * count) / 8));
    const at = z.data + 12;
    sizeOf = field === 16 ? (i) => b.readUInt16BE(at + 2 * i) : field === 8 ? (i) => b[at + i] : (i) => (i % 2 ? b[at + (i >> 1)] & 15 : b[at + (i >> 1)] >> 4);
  }
  need(stsc, 8);
  const runs = b.readUInt32BE(stsc.data + 4);
  need(stsc, 8 + 12 * runs);
  const offsets = stco ?? co64!;
  need(offsets, 8);
  const chunks = b.readUInt32BE(offsets.data + 4);
  need(offsets, 8 + (stco ? 4 : 8) * chunks);
  const chunkOffset = (c: number) => (stco ? b.readUInt32BE(stco.data + 8 + 4 * c) : Number(b.readBigUInt64BE(co64!.data + 8 + 8 * c)));

  const out: Range[] = [];
  let sample = 0;
  for (let r = 0; r < runs; r++) {
    const first = b.readUInt32BE(stsc.data + 8 + 12 * r);
    const perChunk = b.readUInt32BE(stsc.data + 12 + 12 * r);
    const next = r + 1 < runs ? b.readUInt32BE(stsc.data + 8 + 12 * (r + 1)) : chunks + 1;
    if (first < 1 || next < first || next > chunks + 1) fail("bad sample-to-chunk table");
    for (let c = first; c < next; c++) {
      if (sample + perChunk > count) fail("sample table runs past its samples");
      let len = 0;
      for (let i = 0; i < perChunk; i++) len += sizeOf(sample++);
      const off = chunkOffset(c - 1);
      if (len) out.push([off, off + len]);
    }
  }
  return out;
}

/** Byte ranges of the kept tracks' samples in a movie fragment; trafs of removed tracks are blanked. */
function fragmentRanges(b: Buffer, moof: Box, dropped: Set<number>, trex: Map<number, Box>, durations: Map<number, number>): Range[] {
  const out: Range[] = [];
  let prevEnd = moof.start;
  let firstTraf = true;
  for (const traf of boxes(b, moof.data, moof.end)) {
    if (traf.type === "mfhd") continue;
    if (traf.type !== "traf") {
      blank(b, traf);
      continue;
    }
    const kids = boxes(b, traf.data, traf.end);
    const tfhd = kids.find((k) => k.type === "tfhd") ?? fail("traf without tfhd");
    need(tfhd, 8);
    const flags = b.readUInt32BE(tfhd.data) & 0xffffff;
    const id = b.readUInt32BE(tfhd.data + 4);
    let p = tfhd.data + 8;
    const field = (flag: number, bytes: 4 | 8) => {
      if (!(flags & flag)) return undefined;
      if (p + bytes > tfhd.end) fail("tfhd is too short");
      const v = bytes === 8 ? Number(b.readBigUInt64BE(p)) : b.readUInt32BE(p);
      p += bytes;
      return v;
    };
    const baseOffset = field(0x01, 8);
    field(0x02, 4);
    const ex = trex.get(id);
    const defDuration = field(0x08, 4) ?? (ex ? b.readUInt32BE(ex.data + 12) : 0);
    const defSize = field(0x10, 4) ?? (ex ? b.readUInt32BE(ex.data + 16) : 0);
    // ISO 14496-12 8.8.7: explicit base, else the moof (default-base-is-moof, or the first traf), else where the previous traf's data ended.
    const base = baseOffset ?? (flags & 0x020000 || firstTraf ? moof.start : prevEnd);
    let pos = base;
    firstTraf = false;
    const own: Range[] = [];
    let duration = 0;
    for (const trun of kids) {
      if (trun.type !== "trun") continue;
      need(trun, 8);
      const tf = b.readUInt32BE(trun.data) & 0xffffff;
      const n = b.readUInt32BE(trun.data + 4);
      let q = trun.data + 8;
      if (tf & 0x01) {
        need(trun, 12);
        pos = base + b.readInt32BE(q);
        q += 4;
      }
      if (tf & 0x04) q += 4;
      const per = [0x100, 0x200, 0x400, 0x800].filter((f) => tf & f).length * 4;
      if (q + per * n > trun.end) fail("trun is too short");
      let len = 0;
      for (let i = 0; i < n; i++, q += per) {
        let r = q;
        if (tf & 0x100) {
          duration += b.readUInt32BE(r);
          r += 4;
        } else duration += defDuration;
        len += tf & 0x200 ? b.readUInt32BE(r) : defSize;
      }
      if (len) own.push([pos, pos + len]);
      pos += len;
    }
    prevEnd = pos;
    if (dropped.has(id)) blank(b, traf);
    else {
      out.push(...own);
      durations.set(id, (durations.get(id) ?? 0) + duration);
    }
  }
  return out;
}

/** Zeroes every mdat byte outside `keep` (removed tracks' samples, padding, whatever a camera parked there). */
function zeroUnreferenced(b: Buffer, mdats: Range[], keep: Range[]) {
  const sorted = [...keep].sort((x, y) => x[0] - y[0]);
  for (const [ms, me] of mdats) {
    let p = ms;
    for (const [s, e] of sorted) {
      if (e <= p || s >= me) continue;
      if (s > p) b.fill(0, p, s);
      p = Math.max(p, e);
    }
    if (p < me) b.fill(0, p, me);
  }
}

/** Moves moov before the first mdat (ffmpeg's +faststart), shifting the chunk offsets of the kept tracks. */
function faststart(b: Buffer, top: Box[], moov: Box, kept: Mp4Track[]): Buffer {
  const at = top.findIndex((x) => x.type === "mdat");
  if (at < 0 || top.indexOf(moov) < at) return b;
  const from = top[at].start;
  const shift = moov.end - moov.start;
  const moved = Buffer.from(b.subarray(moov.start, moov.end));
  for (const t of kept) {
    if (!t.stbl) continue;
    for (const box of boxes(b, t.stbl.data, t.stbl.end)) {
      if (box.type !== "stco" && box.type !== "co64") continue;
      need(box, 8);
      const n = b.readUInt32BE(box.data + 4);
      need(box, 8 + n * (box.type === "stco" ? 4 : 8));
      for (let i = 0; i < n; i++) {
        const src = box.data + 8 + i * (box.type === "stco" ? 4 : 8);
        const rel = src - moov.start;
        const off = box.type === "stco" ? b.readUInt32BE(src) : Number(b.readBigUInt64BE(src));
        const next = off >= from && off < moov.start ? off + shift : off;
        if (box.type === "co64") moved.writeBigUInt64BE(BigInt(next), rel);
        else if (next > 0xffffffff) return b; // would need co64: keep the original layout
        else moved.writeUInt32BE(next, rel);
      }
    }
  }
  return Buffer.concat([b.subarray(0, from), moved, b.subarray(from, moov.start), b.subarray(moov.end)]);
}

/* ---------------------------------------------------------------- WebM / Matroska ---------------------------------------------------------------- */

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const VOID = 0xec;
const CRC32 = 0xbf;
const SEEKHEAD = 0x114d9b74;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;
const CUES = 0x1c53bb6b;
const SEGMENT_KEEP = new Set([SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, VOID, CRC32]);
const ID = {
  docType: 0x4282,
  seek: 0x4dbb,
  seekId: 0x53ab,
  timestampScale: 0x2ad7b1,
  duration: 0x4489,
  muxingApp: 0x4d80,
  writingApp: 0x5741,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  trackType: 0x83,
  trackName: 0x536e,
  codecName: 0x258688,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
};
/** Info children kept as they are (everything else, DateUTC, Title, SegmentUUID, file names, family, is voided). */
const INFO_KEEP = new Set([ID.timestampScale, ID.duration, VOID, CRC32]);
const CLUSTER_KEEP = new Set([0xe7, 0x5854, 0xa7, 0xab, ID.simpleBlock, ID.blockGroup, 0xaf, VOID, CRC32]);

/** An element: `end` is -1 when its size is "unknown" (live-recorded files: Segment and Cluster only). */
type El = { id: number; start: number; data: number; end: number };

function vint(b: Buffer, p: number, limit: number, maxLen: number): { len: number; value: number; unknown: boolean } {
  if (p >= limit) fail("truncated element");
  const first = b[p];
  if (first === 0) fail("invalid EBML number");
  const len = Math.clz32(first) - 23;
  if (len > maxLen || p + len > limit) fail("invalid EBML number");
  let value = first & (0xff >> len);
  let ones = value === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[p + i];
    ones &&= b[p + i] === 0xff;
  }
  return { len, value, unknown: ones };
}

function element(b: Buffer, p: number, limit: number): El {
  const idv = vint(b, p, limit, 4);
  const id = b.readUIntBE(p, idv.len);
  const size = vint(b, p + idv.len, limit, 8);
  const data = p + idv.len + size.len;
  if (size.unknown) {
    if (id !== SEGMENT && id !== CLUSTER) fail("unknown size on a fixed-size element");
    return { id, start: p, data, end: -1 };
  }
  if (data + size.value > limit) fail("element overruns its parent");
  return { id, start: p, data, end: data + size.value };
}

/** Children of [from, to). With `stop`, the parent has an unknown size and ends before the first id in `stop`. */
function elements(b: Buffer, from: number, to: number, stop?: Set<number>): { list: El[]; end: number } {
  const list: El[] = [];
  let p = from;
  while (p < to) {
    if (stop) {
      const idv = vint(b, p, to, 4);
      if (stop.has(b.readUIntBE(p, idv.len))) break;
    }
    const el = element(b, p, to);
    if (el.end === -1) {
      if (el.id !== CLUSTER) fail("unexpected unknown-size element");
      el.end = elements(b, el.data, to, CLUSTER_ENDS).end;
    }
    list.push(el);
    p = el.end;
  }
  return { list, end: p };
}
/** What can follow an unknown-size Cluster: any segment-level element, or a new EBML header / segment. */
const CLUSTER_ENDS = new Set([SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, 0x1254c367, 0x1043a770, 0x1941a469, EBML, SEGMENT]);
const SEGMENT_ENDS = new Set([EBML, SEGMENT]);

/** Rewrites an element as a Void of the same total length with a zeroed payload. */
function voidOut(b: Buffer, el: { start: number; end: number }) {
  const total = el.end - el.start;
  const n = total >= 10 ? 8 : total - 1; // size field length; total >= 2 always (id + size)
  b[el.start] = VOID;
  b.fill(0, el.start + 1, el.end);
  b[el.start + 1] = 1 << (8 - n);
  let payload = total - 1 - n;
  for (let i = n - 1; i >= 1 && payload > 0; i--, payload = Math.floor(payload / 256)) b[el.start + 1 + i] = payload % 256;
}

const uint = (b: Buffer, el: El) => (el.end - el.data === 0 ? 0 : el.end - el.data > 6 ? fail("integer too large") : b.readUIntBE(el.data, el.end - el.data));

/** Voids the CRC-32 children of a master whose content changed (their checksum would be wrong). */
function dropCrc(b: Buffer, list: El[], changed: boolean) {
  if (changed) for (const el of list) if (el.id === CRC32) voidOut(b, el);
}

/** Zeroes a Void's payload: editors park old data (previous tags…) in Voids. */
const wipe = (b: Buffer, el: El) => b.fill(0, el.data, el.end);

/** Runs `fn` on a master's children, then voids its CRC-32 if any byte of the master changed. */
function master(b: Buffer, el: El, fn: (kids: El[]) => void) {
  const before = Buffer.from(b.subarray(el.data, el.end));
  const kids = elements(b, el.data, el.end).list;
  fn(kids);
  dropCrc(b, kids, !before.equals(b.subarray(el.data, el.end)));
}

const TRACK_KIND: Record<number, VideoTrack["kind"]> = { 1: "video", 2: "audio" };

function stripMatroska(b: Buffer): VideoReport {
  const header = element(b, 0, b.length);
  if (header.id !== EBML || header.end === -1) fail("no EBML header");
  const docType = elements(b, header.data, header.end).list.find((e) => e.id === ID.docType);
  const doc = docType ? b.toString("latin1", docType.data, docType.end).replace(/\0+$/, "") : "matroska";
  if (doc !== "webm" && doc !== "matroska") fail(`unsupported document type ${doc}`);

  const tracks: VideoTrack[] = [];
  let duration: number | null = null;
  let clusters = 0;
  let p = header.end;
  while (p < b.length) {
    const el = element(b, p, b.length);
    if (el.id === SEGMENT) {
      const { list, end } = elements(b, el.data, el.end === -1 ? b.length : el.end, el.end === -1 ? SEGMENT_ENDS : undefined);
      el.end = end;
      const seg = stripSegment(b, list);
      tracks.push(...seg.tracks);
      duration ??= seg.duration;
      clusters += seg.clusters;
    } else if (el.end === -1) {
      fail("unknown size at the top level");
    } else if (el.id === VOID) {
      wipe(b, el);
    } else {
      voidOut(b, el);
    }
    p = el.end;
  }
  if (!tracks.some((t) => t.kind === "video")) fail("no video track");
  if (!clusters) fail("no video data");
  return { container: "webm", tracks: tracks.map((t) => ({ ...t, durationSec: duration })), durationSec: duration };
}

function stripSegment(b: Buffer, list: El[]) {
  const tracks: VideoTrack[] = [];
  const dropped = new Set<number>();
  let duration: number | null = null;
  let scale = 1_000_000;
  let clusters = 0;
  // Tracks first: the clusters need to know which track numbers are removed.
  for (const el of list) {
    if (el.id !== TRACKS) continue;
    master(b, el, (kids) => {
      for (const k of kids) {
        if (k.id === VOID) wipe(b, k);
        else if (k.id === ID.trackEntry) {
          let num = 0;
          let type = 0;
          master(b, k, (fields) => {
            for (const f of fields) {
              if (f.id === ID.trackNumber) num = uint(b, f);
              else if (f.id === ID.trackType) type = uint(b, f);
              else if (f.id === ID.trackName || f.id === ID.codecName) voidOut(b, f);
              else if (f.id === VOID) wipe(b, f);
            }
          });
          const kind = TRACK_KIND[type];
          if (kind) tracks.push({ kind, durationSec: null });
          else {
            dropped.add(num);
            voidOut(b, k);
          }
        } else if (k.id !== CRC32) voidOut(b, k);
      }
    });
  }
  for (const el of list) {
    if (el.id === TRACKS) continue;
    if (el.id === VOID) wipe(b, el);
    else if (!SEGMENT_KEEP.has(el.id)) voidOut(b, el);
    else if (el.id === INFO) {
      master(b, el, (kids) => {
        for (const k of kids) {
          if (k.id === ID.timestampScale) scale = uint(b, k) || scale;
          else if (k.id === ID.duration) duration = k.end - k.data === 8 ? b.readDoubleBE(k.data) : k.end - k.data === 4 ? b.readFloatBE(k.data) : null;
          else if (k.id === ID.muxingApp || k.id === ID.writingApp || k.id === VOID) wipe(b, k);
          else if (!INFO_KEEP.has(k.id)) voidOut(b, k);
        }
      });
    } else if (el.id === SEEKHEAD) {
      master(b, el, (kids) => {
        for (const k of kids) {
          if (k.id === VOID) wipe(b, k);
          else if (k.id === ID.seek) {
            const target = elements(b, k.data, k.end).list.find((f) => f.id === ID.seekId);
            const len = target ? target.end - target.data : 0;
            const id = target && len >= 1 && len <= 4 ? b.readUIntBE(target.data, len) : 0;
            if (!SEGMENT_KEEP.has(id) || id === VOID || id === CRC32) voidOut(b, k);
          } else if (k.id !== CRC32) voidOut(b, k);
        }
      });
    } else if (el.id === CLUSTER) {
      clusters++;
      master(b, el, (kids) => {
        for (const k of kids) {
          if (k.id === VOID) wipe(b, k);
          else if (!CLUSTER_KEEP.has(k.id)) voidOut(b, k);
          else if (k.id === ID.simpleBlock || k.id === ID.blockGroup) {
            const block = k.id === ID.simpleBlock ? k : elements(b, k.data, k.end).list.find((f) => f.id === ID.block);
            if (!block) fail("block group without a block");
            if (dropped.has(vint(b, block.data, block.end, 8).value)) voidOut(b, k);
          }
        }
      });
    }
  }
  return { tracks, duration: duration === null ? null : (duration * scale) / 1e9, clusters };
}

