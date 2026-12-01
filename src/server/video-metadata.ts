/**
 * Strips identifying metadata from uploaded videos without re-encoding them, the equivalent of
 * `ffmpeg -i in -map 0:v -map 0:a -map_metadata -1 -map_chapters -1 -c copy -fflags +bitexact -movflags +faststart`,
 * written here because ffmpeg is not on the server (and a static ffmpeg would parse hostile uploads with a large C demuxer).
 *
 * The rewrite keeps every byte where it is: what has to go is blanked in place (MP4 boxes renamed `free`, Matroska
 * elements turned into `Void`, payloads zeroed), so no sample offset, cue or seek position changes and the audio/video
 * data is the same bytes. The only move is MP4 "faststart" (moov put before mdat, chunk offsets shifted), as ffmpeg does.
 *
 * Fail closed: at every level only the boxes/elements needed for playback are kept (whitelists), everything else is blanked.
 *
 * MP4/MOV (ISO BMFF / QuickTime): udta (©xyz/©day/©mak…), meta (QuickTime keys/ilst), uuid (XMP), prft (wall-clock
 * times) and anything unknown become `free`; mvhd/tkhd/mdhd dates are zeroed, hdlr names and sample-entry vendor and
 * compressor names blanked, unknown sample-entry extensions dropped (QuickTime `wave` walked the same way), FLAC `dfLa`
 * reduced to STREAMINFO (tags and pictures become zeroed padding), encrypted entries (`sinf`) refused. Tracks that are neither video nor audio (timed
 * metadata such as iPhone location tracks, subtitles, timecode, chapters) are removed, and every mdat byte that no kept
 * sample points to is zeroed. Files referring to external media are refused.
 *
 * WebM/Matroska: Tags, Chapters, Attachments and any unknown segment child become Void, and so do DateUTC, Title, file
 * names/UIDs in Info, track names and every TrackEntry/BlockGroup/Cues child not needed for playback (BlockAdditions
 * included, so a VP8/VP9 alpha layer is dropped). MuxingApp/WritingApp are emptied (mandatory, a zeroed string is "");
 * the vendor string and comments of a Vorbis CodecPrivate are blanked, a FLAC one keeps STREAMINFO only, and the
 * Video/Audio/ContentEncodings/BlockAdditionMapping masters keep their playback fields only (encryption is refused). Tracks that are neither video nor audio are removed
 * with their blocks. SeekHead entries to removed elements are voided, and so are the CRC-32 of the masters that changed.
 *
 * Not touched (as with ffmpeg -c copy): metadata inside the codec bitstream itself, e.g. H.264/HEVC SEI user data (x264
 * settings, DJI GPS), and the image content.
 *
 * Budgets: hostile files can declare huge counts in a few bytes, so every count is bounded by the bytes that back it,
 * the number of boxes/elements is capped (per container and in total) and a cooperative time budget is checked. On top,
 * uploads run `stripVideoMetadataIsolated`: a worker thread with a heap limit and a hard timeout, off the event loop.
 *
 * The whole engine lives in one self-contained function (`engine`) so the worker can be started from its source without
 * any bundler support. Mirrored by rust/crates/catalog/src/video_metadata.rs (same output bytes).
 */
import { Worker } from "node:worker_threads";

export class VideoError extends Error {}

export type VideoTrack = { kind: "video" | "audio"; durationSec: number | null };
export type VideoReport = { container: "mp4" | "webm"; tracks: VideoTrack[]; durationSec: number | null };
export type StripResult = { output: Buffer; changed: boolean; report: VideoReport };
/** timeMs: cooperative time budget; maxNodes: boxes/elements in the whole file; maxChildren: in one container. */
export type StripLimits = { timeMs?: number; maxNodes?: number; maxChildren?: number };
export const VIDEO_LIMITS = { timeMs: 8_000, maxNodes: 2_000_000, maxChildren: 200_000 };

type Engine = (input: Buffer, limits?: StripLimits) => StripResult;
let run: Engine | undefined;

/** Cleans `input` (never modified) and describes what is left, on the calling thread. Throws VideoError when the file can't be fully parsed. */
export function stripVideoMetadata(input: Buffer, limits: StripLimits = {}): StripResult {
  run ??= engine();
  try {
    return run(input, limits);
  } catch (e) {
    throw e instanceof VideoError ? e : new VideoError(e instanceof Error ? e.message : String(e));
  }
}

/* ---------------------------------------------------------------- isolation ---------------------------------------------------------------- */

export type IsolatedOptions = { timeoutMs?: number; maxHeapMb?: number };
const MAX_WORKERS = 2;
let active = 0;
const waiting: (() => void)[] = [];

// `__name`: esbuild with keepNames (tsx, so the backfill script) wraps inner functions in calls to that helper.
const WORKER_SOURCE = `const { parentPort, workerData } = require("node:worker_threads");
var __name = (f) => f;
const strip = (${engine.toString()})();
try {
  const i = workerData.input;
  const r = strip(Buffer.from(i.buffer, i.byteOffset, i.byteLength), workerData.limits);
  const output = new Uint8Array(r.output);
  parentPort.postMessage({ ok: true, output, changed: r.changed, report: r.report }, [output.buffer]);
} catch (e) {
  parentPort.postMessage({ ok: false, message: String((e && e.message) || e) });
}`;

/**
 * Same as stripVideoMetadata, in a worker thread: the event loop never runs the parser, the worker's heap is capped
 * (an out-of-memory kills the worker, not the server) and it is terminated after `timeoutMs`. At most MAX_WORKERS run at once.
 */
export async function stripVideoMetadataIsolated(input: Buffer, { timeoutMs = 10_000, maxHeapMb = 384 }: IsolatedOptions = {}): Promise<StripResult> {
  if (active < MAX_WORKERS) active++;
  else await new Promise<void>((r) => waiting.push(r)); // the releaser hands its slot over
  try {
    const copy = new Uint8Array(input); // its own ArrayBuffer, moved to the worker
    return await new Promise<StripResult>((resolve, reject) => {
      let settled = false;
      const done = (f: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        f();
        void worker.terminate();
      };
      const worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { input: copy, limits: { timeMs: Math.max(1, timeoutMs - 1_000) } },
        transferList: [copy.buffer],
        resourceLimits: { maxOldGenerationSizeMb: maxHeapMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      });
      const timer = setTimeout(() => done(() => reject(new VideoError("video check timed out"))), timeoutMs);
      worker.on("message", (m: { ok: true; output: Uint8Array; changed: boolean; report: VideoReport } | { ok: false; message: string }) =>
        done(() => (m.ok ? resolve({ output: Buffer.from(m.output.buffer, m.output.byteOffset, m.output.byteLength), changed: m.changed, report: m.report }) : reject(new VideoError(m.message)))),
      );
      worker.on("error", (e) => done(() => reject(new VideoError(e.message))));
      worker.on("exit", (code) => done(() => reject(new VideoError(`video check stopped (exit ${code})`))));
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/* ---------------------------------------------------------------- engine ---------------------------------------------------------------- */

/**
 * Returns the stripping function. Self-contained on purpose (no reference to anything outside, no class, no spread):
 * its source is what the worker runs. Errors are plain Errors, turned into VideoError by the callers.
 */
function engine() {
  type Box = { type: string; start: number; /** size field length: 8, or 16 with a 64-bit size */ sizeLen: number; data: number; end: number };
  type Mp4Track = { id: number; handler: string; timescale: number; duration: number; stbl: Box | undefined; trak: Box };
  type El = { id: number; start: number; data: number; end: number };
  type Report = { container: "mp4" | "webm"; tracks: { kind: "video" | "audio"; durationSec: number | null }[]; durationSec: number | null };

  let nodes = 0;
  let maxNodes = 0;
  let maxChildren = 0;
  let deadline = 0;
  let ticks = 0;

  function fail(why: string): never {
    throw new Error(why);
  }
  function tick(n: number) {
    ticks += n;
    if (ticks >= 65_536) {
      ticks = 0;
      if (Date.now() > deadline) fail("time budget exceeded");
    }
  }
  /** Called for each box/element read: caps the total and the size of one container. */
  function counted(siblings: number) {
    if (++nodes > maxNodes) fail("too many boxes or elements");
    if (siblings >= maxChildren) fail("too many children in one container");
    tick(1);
  }

  /** Sample byte ranges, merged when contiguous, in two growable typed arrays. */
  function rangeList() {
    let starts = new Float64Array(1024);
    let ends = new Float64Array(1024);
    let n = 0;
    return {
      get size() {
        return n;
      },
      add(s: number, e: number) {
        if (e <= s) return;
        if (n > 0 && ends[n - 1] === s) {
          ends[n - 1] = e;
          return;
        }
        if (n === starts.length) {
          if (n >= maxNodes) fail("too many sample ranges");
          const s2 = new Float64Array(n * 2);
          s2.set(starts);
          starts = s2;
          const e2 = new Float64Array(n * 2);
          e2.set(ends);
          ends = e2;
        }
        starts[n] = s;
        ends[n] = e;
        n++;
        tick(1);
      },
      /** Ranges ordered by start: [starts, ends]. */
      sorted(): [Float64Array, Float64Array] {
        let ordered = true;
        for (let i = 1; i < n && ordered; i++) ordered = starts[i] >= starts[i - 1];
        if (ordered) return [starts.subarray(0, n), ends.subarray(0, n)];
        const idx = new Uint32Array(n);
        for (let i = 0; i < n; i++) idx[i] = i;
        idx.sort((a, b) => starts[a] - starts[b]);
        const s = new Float64Array(n);
        const e = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          s[i] = starts[idx[i]];
          e[i] = ends[idx[i]];
        }
        return [s, e];
      },
    };
  }
  type Ranges = ReturnType<typeof rangeList>;

  function strip(input: Buffer, limits?: { timeMs?: number; maxNodes?: number; maxChildren?: number }) {
    nodes = 0;
    ticks = 0;
    maxNodes = (limits && limits.maxNodes) || 2_000_000;
    maxChildren = (limits && limits.maxChildren) || 200_000;
    deadline = Date.now() + ((limits && limits.timeMs) || 8_000);
    const b = Buffer.from(input);
    let report: Report;
    let output: Buffer;
    if (input.length >= 8 && input.toString("latin1", 4, 8) === "ftyp") {
      const r = stripMp4(b);
      report = r.report;
      output = r.output;
    } else if (input.length >= 4 && input.readUInt32BE(0) === EBML) {
      report = stripMatroska(b);
      output = b;
    } else {
      fail("not an MP4 or WebM file");
    }
    return { output, changed: !output.equals(input), report };
  }

  /* ------------------------------------------------------------ MP4 / MOV ------------------------------------------------------------ */

  function boxes(b: Buffer, from: number, to: number): Box[] {
    const out: Box[] = [];
    let p = from;
    while (p < to) {
      if (to - p < 8) {
        // QuickTime lets a container end with a 32-bit zero terminator; anything else is truncation.
        for (let i = p; i < to; i++) if (b[i] !== 0) fail("truncated box header");
        break;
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
      counted(out.length);
      out.push({ type, start: p, sizeLen, data, end: p + size });
      p += size;
    }
    return out;
  }

  function need(box: Box, bytes: number) {
    if (box.end - box.data < bytes) fail(`box ${box.type} is too short`);
  }
  /** The only box of `type` among `list` (undefined if none); two of them is refused, players disagree on which wins. */
  function single(list: Box[], type: string) {
    let found: Box | undefined;
    for (const x of list) {
      if (x.type !== type) continue;
      if (found) fail(`duplicate ${type} box`);
      found = x;
    }
    return found;
  }

  /** Turns a box into `free` with a zeroed payload (its size field is kept, so nothing around it moves). */
  function blank(b: Buffer, box: Box) {
    b.write("free", box.start + 4, "latin1");
    b.fill(0, box.start + box.sizeLen, box.end);
  }
  /** Blanks every child of [from, to) whose type is not in `keep`; returns the children. */
  function keepOnly(b: Buffer, from: number, to: number, keep: string[]) {
    const kids = boxes(b, from, to);
    for (const k of kids) if (keep.indexOf(k.type) < 0) blank(b, k);
    return kids.filter((k) => keep.indexOf(k.type) >= 0);
  }

  /** Zeroes the creation and modification times of an mvhd/tkhd/mdhd box. */
  function zeroDates(b: Buffer, box: Box) {
    need(box, 4);
    const len = b[box.data] === 1 ? 16 : 8;
    need(box, 4 + len);
    b.fill(0, box.data + 4, box.data + 4 + len);
  }

  const TOP_KEEP = ["ftyp", "moov", "mdat", "moof", "mfra", "sidx", "ssix", "styp"];
  const MOOV_KEEP = ["mvhd", "trak", "mvex"];
  const MVEX_KEEP = ["mehd", "trex", "leva"];
  const TRAK_KEEP = ["tkhd", "tref", "trgr", "edts", "mdia", "tapt"];
  const MDIA_KEEP = ["mdhd", "hdlr", "minf", "elng"];
  const MINF_KEEP = ["vmhd", "smhd", "hmhd", "nmhd", "sthd", "gmhd", "hdlr", "dinf", "stbl"];
  const STBL_KEEP = ["stsd", "stts", "ctts", "cslg", "stss", "stsh", "stps", "sdtp", "sbgp", "sgpd", "subs", "saiz", "saio", "stsz", "stz2", "stsc", "stco", "co64", "padb", "stdp"];
  const MOOF_KEEP = ["mfhd", "traf"];
  const TRAF_KEEP = ["tfhd", "tfdt", "trun", "sbgp", "sgpd", "subs", "saiz", "saio", "senc"];
  /** Codec configuration and display boxes a video / audio sample entry may carry; anything else in it is blanked. */
  const VISUAL_KEEP = ["avcC", "hvcC", "lhvC", "av1C", "vpcC", "vvcC", "esds", "dvcC", "dvvC", "dvwC", "pasp", "colr", "clap", "btrt", "fiel", "gama", "chrm", "mdcv", "clli", "cclv", "amve", "st3d", "sv3d", "vexu", "hfov", "glbl", "ccst"];
  const AUDIO_KEEP = ["esds", "dOps", "dfLa", "dac3", "dec3", "dac4", "alac", "chnl", "chan", "btrt", "wave", "SA3D", "mhaC", "pcmC", "srat", "dmlp", "ddts"];
  /** QuickTime `wave` (decompression parameters): format, codec config and channel layout; "\0\0\0\0" is its terminator. */
  const WAVE_KEEP = ["frma", "mp4a", "esds", "enda", "chan", "alac", "dOps", "dfLa", "\0\0\0\0"];
  const AV = ["vide", "soun"];

  function stripMp4(b: Buffer): { report: Report; output: Buffer } {
    const top = boxes(b, 0, b.length);
    let moov: Box | undefined;
    for (const x of top) if (x.type === "moov") moov = moov ? fail("expected exactly one moov box") : x;
    if (!moov) fail("expected exactly one moov box");
    for (const box of top) if (TOP_KEEP.indexOf(box.type) < 0) blank(b, box);
    const mdats: Box[] = top.filter((x) => x.type === "mdat");
    let mdatBytes = 0;
    for (const m of mdats) mdatBytes += m.end - m.data;
    const budget = { samples: 0, mdatBytes };

    const moovKids = keepOnly(b, moov.data, moov.end, MOOV_KEEP);
    const mvhd = single(moovKids, "mvhd") || fail("no mvhd box");
    zeroDates(b, mvhd);
    const mvex = single(moovKids, "mvex");
    const tracks: Mp4Track[] = [];
    for (const box of moovKids) if (box.type === "trak") tracks.push(readTrak(b, box));
    const kept = tracks.filter((t) => AV.indexOf(t.handler) >= 0);
    const dropped = new Set(tracks.filter((t) => AV.indexOf(t.handler) < 0).map((t) => t.id));
    for (const t of tracks) if (dropped.has(t.id)) blank(b, t.trak);
    if (!kept.some((t) => t.handler === "vide")) fail("no video track");

    // Sample data of the kept tracks; every other mdat byte is zeroed below.
    const ranges = rangeList();
    const trex = new Map<number, Box>();
    if (mvex) {
      for (const box of keepOnly(b, mvex.data, mvex.end, MVEX_KEEP)) {
        if (box.type !== "trex") continue;
        need(box, 24);
        const id = b.readUInt32BE(box.data + 4);
        if (dropped.has(id)) blank(b, box);
        else trex.set(id, box);
      }
    }
    const fragDuration = new Map<number, number>();
    for (const t of kept) if (t.stbl) sampleRanges(b, t.stbl, ranges, budget);
    const moofs = top.filter((x) => x.type === "moof");
    for (const moof of moofs) fragmentRanges(b, moof, dropped, trex, fragDuration, ranges, budget);
    zeroUnreferenced(b, mdats, ranges);

    const tracksOut = kept.map((t) => ({
      kind: (t.handler === "vide" ? "video" : "audio") as "video" | "audio",
      durationSec: t.timescale ? (t.duration || fragDuration.get(t.id) || 0) / t.timescale : null,
    }));
    let longest = 0;
    for (const t of tracksOut) longest = Math.max(longest, t.durationSec || 0);
    const report: Report = { container: "mp4", tracks: tracksOut, durationSec: longest || null };
    const output = moofs.length === 0 ? faststart(b, top, moov, kept) : b;
    return { report, output };
  }

  function readTrak(b: Buffer, trak: Box): Mp4Track {
    const kids = keepOnly(b, trak.data, trak.end, TRAK_KEEP);
    const tkhd = single(kids, "tkhd") || fail("track without tkhd");
    zeroDates(b, tkhd);
    const v1 = b[tkhd.data] === 1;
    need(tkhd, v1 ? 24 : 16);
    const id = b.readUInt32BE(tkhd.data + (v1 ? 20 : 12));
    const edts = single(kids, "edts");
    if (edts) keepOnly(b, edts.data, edts.end, ["elst"]);
    const tapt = single(kids, "tapt");
    if (tapt) keepOnly(b, tapt.data, tapt.end, ["clef", "prof", "enof"]);
    // tref / trgr hold track ids only.
    const mdia = single(kids, "mdia") || fail("track without mdia");
    const m = keepOnly(b, mdia.data, mdia.end, MDIA_KEEP);
    const mdhd = single(m, "mdhd") || fail("track without mdhd");
    zeroDates(b, mdhd);
    const mv1 = b[mdhd.data] === 1;
    need(mdhd, mv1 ? 32 : 20);
    const timescale = b.readUInt32BE(mdhd.data + (mv1 ? 20 : 12));
    let duration = mv1 ? Number(b.readBigUInt64BE(mdhd.data + 24)) : b.readUInt32BE(mdhd.data + 16);
    if (!mv1 && duration === 0xffffffff) duration = 0;
    const handler = hdlr(b, single(m, "hdlr") || fail("track without a handler"));
    let stbl: Box | undefined;
    const minf = single(m, "minf");
    if (minf) {
      const n = keepOnly(b, minf.data, minf.end, MINF_KEEP);
      const h = single(n, "hdlr");
      if (h) hdlr(b, h);
      const dinf = single(n, "dinf");
      if (dinf) checkDinf(b, dinf);
      stbl = single(n, "stbl");
      if (stbl && AV.indexOf(handler) >= 0) {
        const s = keepOnly(b, stbl.data, stbl.end, STBL_KEEP);
        const stsd = single(s, "stsd");
        if (stsd) sampleEntries(b, stsd, handler);
      }
    }
    if (AV.indexOf(handler) >= 0 && !stbl) fail("track without a sample table");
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
    for (const dref of keepOnly(b, dinf.data, dinf.end, ["dref"])) {
      need(dref, 8);
      for (const entry of boxes(b, dref.data + 8, dref.end)) {
        need(entry, 4);
        if ((b.readUInt32BE(entry.data) & 1) === 0) fail("the video refers to external media");
        b.fill(0, entry.data + 4, entry.end);
      }
    }
  }

  /**
   * Sample entries (avc1, hvc1, mp4a, jpeg…): the vendor and compressor name are blanked, and so is any extension box
   * that is not codec configuration or display information.
   */
  function sampleEntries(b: Buffer, stsd: Box, handler: string) {
    need(stsd, 8);
    const count = b.readUInt32BE(stsd.data + 4);
    const entries = boxes(b, stsd.data + 8, stsd.end);
    if (entries.length !== count) fail("bad sample description count");
    for (const e of entries) {
      let at: number;
      if (handler === "vide") {
        // 6 reserved + data ref index, then (QuickTime) version, revision, vendor, temporal and spatial quality, then
        // width…frame count, then a 32-byte compressor name, depth and pre_defined.
        need(e, 78);
        b.fill(0, e.data + 8, e.data + 24);
        b.fill(0, e.data + 42, e.data + 74);
        at = e.data + 78;
      } else {
        // QuickTime sound description version 0/1/2 (ISO: reserved, 0) decides where the extensions start.
        need(e, 28);
        const version = b.readUInt16BE(e.data + 8);
        b.fill(0, e.data + 10, e.data + 16);
        at = e.data + (version === 1 ? 44 : version === 2 ? 64 : 28);
        need(e, at - e.data);
      }
      extensions(b, at, e.end, handler === "vide" ? VISUAL_KEEP : AUDIO_KEEP);
    }
  }

  /** Sample-entry extensions: whitelisted, `wave` walked, FLAC tags blanked; encrypted media (`sinf`) is refused. */
  function extensions(b: Buffer, from: number, to: number, keep: string[]) {
    for (const x of boxes(b, from, to)) if (x.type === "sinf") fail("encrypted media is not supported");
    for (const x of keepOnly(b, from, to, keep)) {
      if (x.type === "wave") extensions(b, x.data, x.end, WAVE_KEEP);
      else if (x.type === "dfLa") {
        need(x, 4);
        blankFlacMetadata(b, x.data + 4, x.end);
      }
    }
  }

  /**
   * FLAC metadata blocks (MP4 `dfLa` after its version/flags, Matroska A_FLAC CodecPrivate after "fLaC"): STREAMINFO is
   * kept, every other block (VORBIS_COMMENT tags, PICTURE, APPLICATION, SEEKTABLE, CUESHEET…) becomes a zeroed PADDING
   * block of the same length, so nothing moves and the last-block flag stays where it was.
   */
  function blankFlacMetadata(b: Buffer, from: number, to: number) {
    let p = from;
    let first = true;
    for (;;) {
      if (p + 4 > to) fail("bad FLAC metadata");
      const last = b[p] & 0x80;
      const type = b[p] & 0x7f;
      const len = b.readUIntBE(p + 1, 3);
      if (p + 4 + len > to || (first && type !== 0)) fail("bad FLAC metadata");
      if (type !== 0) {
        b[p] = last | 1;
        b.fill(0, p + 4, p + 4 + len);
      }
      first = false;
      p += 4 + len;
      tick(1);
      if (last) break;
    }
    if (p !== to) fail("bad FLAC metadata");
  }

  /** Byte ranges of a classic (non-fragmented) track, chunk by chunk, from stsz/stz2 + stsc + stco/co64. */
  function sampleRanges(b: Buffer, stbl: Box, out: Ranges, budget: { samples: number; mdatBytes: number }) {
    const kids = boxes(b, stbl.data, stbl.end);
    const stsz = single(kids, "stsz");
    const stz2 = single(kids, "stz2");
    const stsc = single(kids, "stsc");
    const stco = single(kids, "stco");
    const co64 = single(kids, "co64");
    if ((!stsz && !stz2) || !stsc || (!stco && !co64) || (stsz && stz2) || (stco && co64)) fail("incomplete sample table");

    let count: number;
    let fixed = 0;
    let sizeOf: (i: number) => number;
    if (stsz) {
      need(stsz, 12);
      fixed = b.readUInt32BE(stsz.data + 4);
      count = b.readUInt32BE(stsz.data + 8);
      if (!fixed) need(stsz, 12 + 4 * count);
      sizeOf = (i) => b.readUInt32BE(stsz.data + 12 + 4 * i);
    } else {
      const z = stz2 as Box;
      need(z, 12);
      const field = b[z.data + 7];
      count = b.readUInt32BE(z.data + 8);
      if (field !== 4 && field !== 8 && field !== 16) fail("bad stz2 field size");
      need(z, 12 + Math.ceil((field * count) / 8));
      const at = z.data + 12;
      sizeOf = field === 16 ? (i) => b.readUInt16BE(at + 2 * i) : field === 8 ? (i) => b[at + i] : (i) => (i % 2 ? b[at + (i >> 1)] & 15 : b[at + (i >> 1)] >> 4);
    }
    // Every sample takes at least one byte of mdat: more samples than that is a lie, refused before any loop.
    budget.samples += count;
    if (budget.samples > budget.mdatBytes) fail("more samples than media bytes");
    need(stsc, 8);
    const runs = b.readUInt32BE(stsc.data + 4);
    need(stsc, 8 + 12 * runs);
    const offsets = (stco || co64) as Box;
    need(offsets, 8);
    const chunks = b.readUInt32BE(offsets.data + 4);
    need(offsets, 8 + (stco ? 4 : 8) * chunks);
    const chunkOffset = (c: number) => (stco ? b.readUInt32BE(stco.data + 8 + 4 * c) : Number(b.readBigUInt64BE(offsets.data + 8 + 8 * c)));

    let sample = 0;
    for (let r = 0; r < runs; r++) {
      const first = b.readUInt32BE(stsc.data + 8 + 12 * r);
      const perChunk = b.readUInt32BE(stsc.data + 12 + 12 * r);
      const next = r + 1 < runs ? b.readUInt32BE(stsc.data + 8 + 12 * (r + 1)) : chunks + 1;
      if (first < 1 || next < first || next > chunks + 1) fail("bad sample-to-chunk table");
      for (let c = first; c < next; c++) {
        if (sample + perChunk > count) fail("sample table runs past its samples");
        let len = 0;
        if (fixed) {
          len = perChunk * fixed;
          sample += perChunk;
          tick(1);
        } else {
          for (let i = 0; i < perChunk; i++) len += sizeOf(sample++);
          tick(perChunk + 1);
        }
        const off = chunkOffset(c - 1);
        out.add(off, off + len);
      }
    }
  }

  /** Byte ranges of the kept tracks' samples in a movie fragment; trafs of removed tracks are blanked. */
  function fragmentRanges(b: Buffer, moof: Box, dropped: Set<number>, trex: Map<number, Box>, durations: Map<number, number>, out: Ranges, budget: { samples: number; mdatBytes: number }) {
    let prevEnd = moof.start;
    let firstTraf = true;
    for (const traf of keepOnly(b, moof.data, moof.end, MOOF_KEEP)) {
      if (traf.type !== "traf") continue;
      const kids = keepOnly(b, traf.data, traf.end, TRAF_KEEP);
      const tfhd = single(kids, "tfhd") || fail("traf without tfhd");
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
      const own: number[] = [];
      let duration = 0;
      for (const trun of kids) {
        if (trun.type !== "trun") continue;
        need(trun, 8);
        const tf = b.readUInt32BE(trun.data) & 0xffffff;
        const n = b.readUInt32BE(trun.data + 4);
        budget.samples += n;
        if (budget.samples > budget.mdatBytes) fail("more samples than media bytes");
        let q = trun.data + 8;
        if (tf & 0x01) {
          need(trun, 12);
          pos = base + b.readInt32BE(q);
          q += 4;
        }
        if (tf & 0x04) q += 4;
        let per = 0;
        for (const f of [0x100, 0x200, 0x400, 0x800]) if (tf & f) per += 4;
        if (q + per * n > trun.end) fail("trun is too short");
        let len = 0;
        if (!(tf & 0x100)) duration += n * defDuration;
        if (!(tf & 0x200)) len += n * defSize;
        if (tf & 0x300) {
          for (let i = 0; i < n; i++, q += per) {
            let r = q;
            if (tf & 0x100) {
              duration += b.readUInt32BE(r);
              r += 4;
            }
            if (tf & 0x200) len += b.readUInt32BE(r);
          }
          tick(n + 1);
        }
        own.push(pos, pos + len);
        pos += len;
      }
      prevEnd = pos;
      if (dropped.has(id)) blank(b, traf);
      else {
        for (let i = 0; i < own.length; i += 2) out.add(own[i], own[i + 1]);
        durations.set(id, (durations.get(id) || 0) + duration);
      }
    }
  }

  /**
   * One sweep over the sorted ranges and the mdats (in file order): each range must sit inside one mdat, and every mdat
   * byte outside the ranges (removed tracks' samples, padding, whatever a camera parked there) is zeroed.
   */
  function zeroUnreferenced(b: Buffer, mdats: Box[], ranges: Ranges) {
    const [starts, ends] = ranges.sorted();
    let k = 0;
    for (const m of mdats) {
      let p = m.data;
      for (; k < starts.length && starts[k] < m.end; k++) {
        const s = starts[k];
        const e = ends[k];
        if (s < m.data || e > m.end) fail("sample data outside mdat");
        if (s > p) b.fill(0, p, s);
        if (e > p) p = e;
      }
      if (p < m.end) b.fill(0, p, m.end);
    }
    if (k < starts.length) fail("sample data outside mdat");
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
        const w = box.type === "stco" ? 4 : 8;
        need(box, 8);
        const n = b.readUInt32BE(box.data + 4);
        need(box, 8 + n * w);
        for (let i = 0; i < n; i++) {
          const src = box.data + 8 + i * w;
          const rel = src - moov.start;
          const off = w === 4 ? b.readUInt32BE(src) : Number(b.readBigUInt64BE(src));
          const next = off >= from && off < moov.start ? off + shift : off;
          if (w === 8) moved.writeBigUInt64BE(BigInt(next), rel);
          else if (next > 0xffffffff) return b; // would need co64: keep the original layout
          else moved.writeUInt32BE(next, rel);
        }
        tick(n);
      }
    }
    return Buffer.concat([b.subarray(0, from), moved, b.subarray(from, moov.start), b.subarray(moov.end)]);
  }

  /* ------------------------------------------------------------ WebM / Matroska ------------------------------------------------------------ */

  const EBML = 0x1a45dfa3;
  const SEGMENT = 0x18538067;
  const VOID = 0xec;
  const CRC32 = 0xbf;
  const SEEKHEAD = 0x114d9b74;
  const INFO = 0x1549a966;
  const TRACKS = 0x1654ae6b;
  const CLUSTER = 0x1f43b675;
  const CUES = 0x1c53bb6b;
  const SEGMENT_KEEP = [SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, VOID, CRC32];
  /** EBMLVersion, EBMLReadVersion, EBMLMaxIDLength, EBMLMaxSizeLength, DocType, DocTypeVersion, DocTypeReadVersion, DocTypeExtension. */
  const HEADER_KEEP = [0x4286, 0x42f7, 0x42f2, 0x42f3, 0x4282, 0x4287, 0x4285, 0x4281, VOID, CRC32];
  /** Info children kept as they are (everything else, DateUTC, Title, SegmentUUID, file names, family, is voided). */
  const INFO_KEEP = [0x2ad7b1, 0x4489, VOID, CRC32];
  /**
   * TrackEntry fields needed to play: number, UID, type, flags, lacing, caches, durations, timestamp scale, block
   * additions mapping, language, codec id/private/delay, seek pre-roll, Video, Audio, ContentEncodings. Name, CodecName,
   * attachment links, translations, codec URLs… are voided.
   */
  const TRACK_KEEP = [0xd7, 0x73c5, 0x83, 0xb9, 0x88, 0x55aa, 0x55ab, 0x55ac, 0x55ad, 0x55ae, 0x55af, 0x9c, 0x6de7, 0x6df8, 0x23e383, 0x234e7a, 0x23314f, 0x55ee, 0x41e4, 0x22b59c, 0x22b59d, 0x86, 0x63a2, 0x56aa, 0x56bb, 0xaa, 0xe0, 0xe1, 0x6d80, VOID, CRC32];
  const CLUSTER_KEEP = [0xe7, 0x5854, 0xa7, 0xab, 0xa3, 0xa0, 0xaf, VOID, CRC32];
  /** Block, BlockDuration, ReferencePriority, ReferenceBlock, CodecState, DiscardPadding (BlockAdditions is voided). */
  const BLOCKGROUP_KEEP = [0xa1, 0x9b, 0xfa, 0xfb, 0xa4, 0x75a2, VOID, CRC32];
  const CUEPOINT_KEEP = [0xb3, 0xb7, VOID, CRC32];
  const CUEPOS_KEEP = [0xf7, 0xf1, 0xf0, 0xb2, 0x5378, 0xea, 0xdb, VOID, CRC32];
  /**
   * Masters under a TrackEntry, with the children kept in each ([leaves, masters]); anything else is voided.
   * Video: interlacing, field order, stereo, alpha, pixel/crop/display sizes, unit, aspect, FourCC, frame rate, Colour
   * (matrix, bit depth, subsampling, siting, range, transfer, primaries, MaxCLL/FALL, MasteringMetadata) and Projection.
   * Audio: sampling frequencies, channels, positions, bit depth, emphasis. ContentEncodings: compression only
   * (ContentEncryption is refused). BlockAdditionMapping: id, type and extra data (its Name is voided).
   */
  const TREE = new Map<number, [number[], number[]]>([
    [0xe0, [[0x9a, 0x9d, 0x53b8, 0x53c0, 0xb0, 0xba, 0x54aa, 0x54bb, 0x54cc, 0x54dd, 0x54b0, 0x54ba, 0x54b2, 0x54b3, 0x2eb524, 0x2fb523, 0x2383e3], [0x55b0, 0x7670]]],
    [0x55b0, [[0x55b1, 0x55b2, 0x55b3, 0x55b4, 0x55b5, 0x55b6, 0x55b7, 0x55b8, 0x55b9, 0x55ba, 0x55bb, 0x55bc, 0x55bd], [0x55d0]]],
    [0x55d0, [[0x55d1, 0x55d2, 0x55d3, 0x55d4, 0x55d5, 0x55d6, 0x55d7, 0x55d8, 0x55d9, 0x55da], []]],
    [0x7670, [[0x7671, 0x7672, 0x7673, 0x7674, 0x7675], []]],
    [0xe1, [[0xb5, 0x78b5, 0x9f, 0x7d7b, 0x6264, 0x52f1], []]],
    [0x6d80, [[], [0x6240]]],
    [0x6240, [[0x5031, 0x5032, 0x5033], [0x5034]]],
    [0x5034, [[0x4254, 0x4255], []]],
    [0x41e4, [[0x41f0, 0x41e7, 0x41ed], []]],
  ]);
  /** What can follow an unknown-size Cluster: any segment-level element, or a new EBML header / segment. */
  const CLUSTER_ENDS = [SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, 0x1254c367, 0x1043a770, 0x1941a469, EBML, SEGMENT];
  const SEGMENT_ENDS = [EBML, SEGMENT];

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
      ones = ones && b[p + i] === 0xff;
    }
    return { len, value, unknown: ones };
  }

  /** One element; `end` is -1 when its size is "unknown" (live-recorded files: Segment and Cluster only). */
  function element(b: Buffer, p: number, limit: number): El {
    const idv = vint(b, p, limit, 4);
    const id = b.readUIntBE(p, idv.len);
    const size = vint(b, p + idv.len, limit, 8);
    const data = p + idv.len + size.len;
    if (size.unknown) {
      if (id !== SEGMENT && id !== CLUSTER) fail("unknown size on a fixed-size element");
      return { id, start: p, data, end: -1 };
    }
    if (size.value > limit - data) fail("element overruns its parent");
    return { id, start: p, data, end: data + size.value };
  }

  /** Children of [from, to). With `stop`, the parent has an unknown size and ends before the first id in `stop`. */
  function elements(b: Buffer, from: number, to: number, stop?: number[]): { list: El[]; end: number } {
    const list: El[] = [];
    let p = from;
    while (p < to) {
      if (stop) {
        const idv = vint(b, p, to, 4);
        if (stop.indexOf(b.readUIntBE(p, idv.len)) >= 0) break;
      }
      const el = element(b, p, to);
      if (el.end === -1) {
        if (el.id !== CLUSTER) fail("unexpected unknown-size element");
        el.end = clusterEnd(b, el.data, to);
      }
      counted(list.length);
      list.push(el);
      p = el.end;
    }
    return { list, end: p };
  }

  /** End of an unknown-size Cluster: skips its children (without keeping them) up to the next top-level id. */
  function clusterEnd(b: Buffer, from: number, to: number) {
    let p = from;
    while (p < to) {
      const idv = vint(b, p, to, 4);
      if (CLUSTER_ENDS.indexOf(b.readUIntBE(p, idv.len)) >= 0) break;
      const el = element(b, p, to);
      if (el.end === -1) fail("unexpected unknown-size element");
      tick(1);
      p = el.end;
    }
    return p;
  }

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

  function uint(b: Buffer, el: El) {
    const len = el.end - el.data;
    if (len > 6) fail("integer too large");
    return len === 0 ? 0 : b.readUIntBE(el.data, len);
  }

  /** Zeroes a Void's payload: editors park old data (previous tags…) in Voids. */
  function wipe(b: Buffer, el: El) {
    b.fill(0, el.data, el.end);
  }

  /** Runs `fn` on a master's children, then voids its CRC-32 if any byte of the master changed. */
  function master(b: Buffer, el: El, fn: (kids: El[]) => void) {
    const before = Buffer.from(b.subarray(el.data, el.end));
    const kids = elements(b, el.data, el.end).list;
    fn(kids);
    if (!before.equals(b.subarray(el.data, el.end))) for (const k of kids) if (k.id === CRC32) voidOut(b, k);
  }

  /** Keeps the children in `keep` (Voids wiped, anything else voided); returns the kept ones that are not Void/CRC. */
  function keepEls(b: Buffer, kids: El[], keep: number[]) {
    const out: El[] = [];
    for (const k of kids) {
      if (k.id === VOID) wipe(b, k);
      else if (keep.indexOf(k.id) < 0) voidOut(b, k);
      else if (k.id !== CRC32) out.push(k);
    }
    return out;
  }

  /** Walks a TrackEntry master by TREE: kept leaves stay, kept masters are walked, the rest is voided. */
  function tree(b: Buffer, el: El) {
    const spec = TREE.get(el.id) as [number[], number[]];
    master(b, el, (kids) => {
      for (const k of kids) if (k.id === 0x5035) fail("encrypted media is not supported");
      for (const k of keepEls(b, kids, spec[0].concat(spec[1], [VOID, CRC32]))) if (spec[1].indexOf(k.id) >= 0) tree(b, k);
    });
  }

  /**
   * Vorbis CodecPrivate = Xiph-laced identification, comment and setup headers. The comment header keeps its length but
   * says "no vendor, no comment" (vendor length 0, 0 comments, framing bit), followed by zeros a decoder never reads.
   */
  function blankVorbisComment(b: Buffer, cp: El) {
    let p = cp.data;
    if (cp.end - p < 1 || b[p] !== 2) fail("bad Vorbis headers");
    p++;
    const sizes = [0, 0];
    for (let k = 0; k < 2; k++) {
      for (;;) {
        if (p >= cp.end) fail("bad Vorbis headers");
        const x = b[p++];
        sizes[k] += x;
        if (x < 255) break;
      }
    }
    const at = p + sizes[0];
    const end = at + sizes[1];
    if (end > cp.end || sizes[1] < 16 || b[at] !== 3 || b.toString("latin1", at + 1, at + 7) !== "vorbis") fail("bad Vorbis comment header");
    b.fill(0, at + 7, end);
    b[at + 15] = 1;
  }

  function stripMatroska(b: Buffer): Report {
    const header = element(b, 0, b.length);
    if (header.id !== EBML || header.end === -1) fail("no EBML header");
    let doc = "matroska";
    master(b, header, (kids) => {
      for (const k of keepEls(b, kids, HEADER_KEEP)) if (k.id === 0x4282) doc = b.toString("latin1", k.data, k.end).replace(/\0+$/, "");
    });
    if (doc !== "webm" && doc !== "matroska") fail(`unsupported document type ${doc}`);

    const tracks: Report["tracks"] = [];
    let duration: number | null = null;
    let clusters = 0;
    let p = header.end;
    while (p < b.length) {
      const el = element(b, p, b.length);
      if (el.id === SEGMENT) {
        const r = elements(b, el.data, el.end === -1 ? b.length : el.end, el.end === -1 ? SEGMENT_ENDS : undefined);
        el.end = r.end;
        const seg = stripSegment(b, r.list);
        for (const t of seg.tracks) tracks.push(t);
        if (duration === null) duration = seg.duration;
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
    return { container: "webm", tracks: tracks.map((t) => ({ kind: t.kind, durationSec: duration })), durationSec: duration };
  }

  function stripSegment(b: Buffer, list: El[]) {
    const tracks: Report["tracks"] = [];
    const dropped = new Set<number>();
    let duration: number | null = null;
    let scale = 1_000_000;
    let clusters = 0;
    // Tracks first: the clusters need to know which track numbers are removed.
    for (const el of list) {
      if (el.id !== TRACKS) continue;
      master(b, el, (kids) => {
        for (const k of keepEls(b, kids, [0xae, VOID, CRC32])) {
          let num = 0;
          let type = 0;
          let codec = "";
          let priv: El | undefined;
          master(b, k, (fields) => {
            for (const f of keepEls(b, fields, TRACK_KEEP)) {
              if (f.id === 0xd7) num = uint(b, f);
              else if (f.id === 0x83) type = uint(b, f);
              else if (TREE.has(f.id)) tree(b, f);
              else if (f.id === 0x86) codec = b.toString("latin1", f.data, f.end).replace(/\0+$/, "");
              else if (f.id === 0x63a2) priv = f;
            }
            if (codec === "A_VORBIS" && priv) blankVorbisComment(b, priv);
            if (codec === "A_FLAC" && priv) {
              if (priv.end - priv.data < 4 || b.toString("latin1", priv.data, priv.data + 4) !== "fLaC") fail("bad FLAC headers");
              blankFlacMetadata(b, priv.data + 4, priv.end);
            }
          });
          if (type === 1 || type === 2) tracks.push({ kind: type === 1 ? "video" : "audio", durationSec: null });
          else {
            dropped.add(num);
            voidOut(b, k);
          }
        }
      });
    }
    for (const el of list) {
      if (el.id === TRACKS) continue;
      if (el.id === VOID) wipe(b, el);
      else if (SEGMENT_KEEP.indexOf(el.id) < 0) voidOut(b, el);
      else if (el.id === INFO) {
        master(b, el, (kids) => {
          for (const k of kids) {
            if (k.id === 0x2ad7b1) scale = uint(b, k) || scale;
            else if (k.id === 0x4489) duration = k.end - k.data === 8 ? b.readDoubleBE(k.data) : k.end - k.data === 4 ? b.readFloatBE(k.data) : null;
            else if (k.id === 0x4d80 || k.id === 0x5741 || k.id === VOID) wipe(b, k);
            else if (INFO_KEEP.indexOf(k.id) < 0) voidOut(b, k);
          }
        });
      } else if (el.id === SEEKHEAD) {
        master(b, el, (kids) => {
          for (const k of keepEls(b, kids, [0x4dbb, VOID, CRC32])) {
            const target = elements(b, k.data, k.end).list.find((f) => f.id === 0x53ab);
            const len = target ? target.end - target.data : 0;
            const id = target && len >= 1 && len <= 4 ? b.readUIntBE(target.data, len) : 0;
            if (SEGMENT_KEEP.indexOf(id) < 0 || id === VOID || id === CRC32) voidOut(b, k);
          }
        });
      } else if (el.id === CUES) {
        master(b, el, (points) => {
          for (const cp of keepEls(b, points, [0xbb, VOID, CRC32])) {
            master(b, cp, (fields) => {
              for (const f of keepEls(b, fields, CUEPOINT_KEEP)) if (f.id === 0xb7) master(b, f, (pos) => void keepEls(b, pos, CUEPOS_KEEP));
            });
          }
        });
      } else if (el.id === CLUSTER) {
        clusters++;
        master(b, el, (kids) => {
          for (const k of keepEls(b, kids, CLUSTER_KEEP)) {
            if (k.id === 0xa3) {
              if (dropped.has(vint(b, k.data, k.end, 8).value)) voidOut(b, k);
            } else if (k.id === 0xa0) {
              let block: El | undefined;
              master(b, k, (fields) => {
                for (const f of keepEls(b, fields, BLOCKGROUP_KEEP)) if (f.id === 0xa1) block = block ? fail("block group with two blocks") : f;
              });
              if (!block) fail("block group without a block");
              if (dropped.has(vint(b, block.data, block.end, 8).value)) voidOut(b, k);
            }
          }
        });
      }
    }
    return { tracks, duration: duration === null ? null : (duration * scale) / 1e9, clusters };
  }

  return strip;
}
