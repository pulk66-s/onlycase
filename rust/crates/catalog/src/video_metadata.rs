//! Video metadata stripping (`src/server/video-metadata.ts`): removes GPS, device, dates, encoder, titles and every
//! track that is neither video nor audio from an uploaded MP4/MOV or WebM/Matroska, without re-encoding, the equivalent
//! of `ffmpeg -map 0:v -map 0:a -map_metadata -1 -map_chapters -1 -c copy -fflags +bitexact -movflags +faststart`.
//!
//! Same algorithm as the TypeScript, byte for byte: what goes is blanked in place (MP4 boxes renamed `free`, Matroska
//! elements turned into `Void`, payloads zeroed), so samples, cues and seek positions never move; the only move is the
//! MP4 faststart (moov before mdat, chunk offsets shifted). Fail closed: at each level only what playback needs is kept.
//! Every mdat byte no kept sample points to is zeroed. A file that can't be fully parsed is an error: the upload is
//! refused, never stored as is. Metadata inside the codec bitstream (H.264/HEVC SEI user data) is not touched.
//!
//! Budgets against hostile files: every declared count is bounded by the bytes behind it, boxes/elements are capped
//! per container and in total ([`Limits`]), and a cooperative deadline is checked in every loop.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoError(pub String);

impl std::fmt::Display for VideoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for VideoError {}

type R<T> = std::result::Result<T, VideoError>;

fn fail<T>(why: &str) -> R<T> {
    Err(VideoError(why.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrackKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VideoTrack {
    pub kind: TrackKind,
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VideoReport {
    /// "mp4" or "webm".
    pub container: &'static str,
    pub tracks: Vec<VideoTrack>,
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct StripResult {
    pub output: Vec<u8>,
    pub changed: bool,
    pub report: VideoReport,
}

/// `VIDEO_LIMITS`: time budget, boxes/elements in the whole file, in one container.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub time: Duration,
    pub max_nodes: usize,
    pub max_children: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { time: Duration::from_secs(8), max_nodes: 2_000_000, max_children: 200_000 }
    }
}

/// Counters shared by the whole parse.
struct Ctx {
    nodes: usize,
    ticks: u64,
    deadline: Instant,
    limits: Limits,
    samples: u64,
    mdat_bytes: u64,
}

impl Ctx {
    fn tick(&mut self, n: u64) -> R<()> {
        self.ticks += n;
        if self.ticks >= 65_536 {
            self.ticks = 0;
            if Instant::now() > self.deadline {
                return fail("time budget exceeded");
            }
        }
        Ok(())
    }

    /// Called for each box/element read: caps the total and the size of one container.
    fn counted(&mut self, siblings: usize) -> R<()> {
        self.nodes += 1;
        if self.nodes > self.limits.max_nodes {
            return fail("too many boxes or elements");
        }
        if siblings >= self.limits.max_children {
            return fail("too many children in one container");
        }
        self.tick(1)
    }

    /// Every sample takes at least one byte of mdat: more samples than that is a lie, refused before any loop.
    fn samples(&mut self, n: u64) -> R<()> {
        self.samples += n;
        if self.samples > self.mdat_bytes {
            return fail("more samples than media bytes");
        }
        Ok(())
    }
}

/// `stripVideoMetadata(input)` with the default limits.
pub fn strip_video_metadata(input: &[u8]) -> R<StripResult> {
    strip_video_metadata_with(input, Limits::default())
}

pub fn strip_video_metadata_with(input: &[u8], limits: Limits) -> R<StripResult> {
    let mut ctx = Ctx { nodes: 0, ticks: 0, deadline: Instant::now() + limits.time, limits, samples: 0, mdat_bytes: 0 };
    let mut b = input.to_vec();
    let (report, output) = if input.len() >= 8 && &input[4..8] == b"ftyp" {
        strip_mp4(&mut ctx, &mut b)?
    } else if input.len() >= 4 && be(input, 0, 4) == u64::from(EBML) {
        let report = strip_matroska(&mut ctx, &mut b)?;
        (report, b)
    } else {
        return fail("not an MP4 or WebM file");
    };
    let changed = output != input;
    Ok(StripResult { output, changed, report })
}

fn be(b: &[u8], at: usize, len: usize) -> u64 {
    b[at..at + len].iter().fold(0u64, |acc, x| (acc << 8) | u64::from(*x))
}

fn u32_at(b: &[u8], at: usize) -> usize {
    be(b, at, 4) as usize
}

/* ------------------------------------------------------------ MP4 / MOV ------------------------------------------------------------ */

#[derive(Debug, Clone, Copy)]
struct Box {
    kind: [u8; 4],
    start: usize,
    /// Size field length: 8, or 16 with a 64-bit size.
    size_len: usize,
    data: usize,
    end: usize,
}

impl Box {
    fn is(&self, t: &[u8; 4]) -> bool {
        &self.kind == t
    }
}

fn boxes(ctx: &mut Ctx, b: &[u8], from: usize, to: usize) -> R<Vec<Box>> {
    let mut out = Vec::new();
    let mut p = from;
    while p < to {
        if to - p < 8 {
            // QuickTime lets a container end with a 32-bit zero terminator; anything else is truncation.
            if b[p..to].iter().all(|x| *x == 0) {
                break;
            }
            return fail("truncated box header");
        }
        let mut size = u32_at(b, p);
        let kind: [u8; 4] = b[p + 4..p + 8].try_into().unwrap();
        let mut size_len = 8;
        if size == 1 {
            if to - p < 16 {
                return fail("truncated box header");
            }
            let big = be(b, p + 8, 8);
            if big > (to - p) as u64 {
                return fail("box overruns its parent");
            }
            size = big as usize;
            size_len = 16;
        } else if size == 0 {
            size = to - p;
        }
        let data = p + size_len + if &kind == b"uuid" { 16 } else { 0 };
        if size < data - p || p + size > to {
            return fail("box overruns its parent");
        }
        ctx.counted(out.len())?;
        out.push(Box { kind, start: p, size_len, data, end: p + size });
        p += size;
    }
    Ok(out)
}

fn need(bx: &Box, bytes: usize) -> R<()> {
    if bx.end - bx.data < bytes {
        return fail("box is too short");
    }
    Ok(())
}

/// The only box of `kind` among `list`; two of them is refused, players disagree on which wins.
fn single(list: &[Box], kind: &[u8; 4]) -> R<Option<Box>> {
    let mut found = None;
    for x in list.iter().filter(|x| x.is(kind)) {
        if found.is_some() {
            return fail("duplicate box");
        }
        found = Some(*x);
    }
    Ok(found)
}

/// Turns a box into `free` with a zeroed payload (its size field is kept, so nothing around it moves).
fn blank(b: &mut [u8], bx: &Box) {
    b[bx.start + 4..bx.start + 8].copy_from_slice(b"free");
    b[bx.start + bx.size_len..bx.end].fill(0);
}

/// Blanks every child of [from, to) whose type is not in `keep`; returns the kept children.
fn keep_only(ctx: &mut Ctx, b: &mut [u8], from: usize, to: usize, keep: &[&[u8; 4]]) -> R<Vec<Box>> {
    let kids = boxes(ctx, b, from, to)?;
    let mut out = Vec::new();
    for k in kids {
        if keep.iter().any(|t| k.is(t)) {
            out.push(k);
        } else {
            blank(b, &k);
        }
    }
    Ok(out)
}

/// Zeroes the creation and modification times of an mvhd/tkhd/mdhd box.
fn zero_dates(b: &mut [u8], bx: &Box) -> R<()> {
    need(bx, 4)?;
    let len = if b[bx.data] == 1 { 16 } else { 8 };
    need(bx, 4 + len)?;
    b[bx.data + 4..bx.data + 4 + len].fill(0);
    Ok(())
}

struct Mp4Track {
    id: u32,
    handler: [u8; 4],
    timescale: u32,
    duration: u64,
    stbl: Option<Box>,
    trak: Box,
}

type Range = (usize, usize);

/// Sample byte ranges, merged when contiguous (`rangeList`).
struct Ranges {
    list: Vec<Range>,
}

impl Ranges {
    fn add(&mut self, ctx: &mut Ctx, s: usize, e: usize) -> R<()> {
        if e <= s {
            return Ok(());
        }
        if let Some(last) = self.list.last_mut() {
            if last.1 == s {
                last.1 = e;
                return Ok(());
            }
        }
        if self.list.len() >= ctx.limits.max_nodes {
            return fail("too many sample ranges");
        }
        self.list.push((s, e));
        ctx.tick(1)
    }
}

const TOP_KEEP: &[&[u8; 4]] = &[b"ftyp", b"moov", b"mdat", b"moof", b"mfra", b"sidx", b"ssix", b"styp"];
const MOOV_KEEP: &[&[u8; 4]] = &[b"mvhd", b"trak", b"mvex"];
const MVEX_KEEP: &[&[u8; 4]] = &[b"mehd", b"trex", b"leva"];
const TRAK_KEEP: &[&[u8; 4]] = &[b"tkhd", b"tref", b"trgr", b"edts", b"mdia", b"tapt"];
const MDIA_KEEP: &[&[u8; 4]] = &[b"mdhd", b"hdlr", b"minf", b"elng"];
const MINF_KEEP: &[&[u8; 4]] = &[b"vmhd", b"smhd", b"hmhd", b"nmhd", b"sthd", b"gmhd", b"hdlr", b"dinf", b"stbl"];
const STBL_KEEP: &[&[u8; 4]] = &[
    b"stsd", b"stts", b"ctts", b"cslg", b"stss", b"stsh", b"stps", b"sdtp", b"sbgp", b"sgpd", b"subs", b"saiz", b"saio", b"stsz", b"stz2", b"stsc", b"stco",
    b"co64", b"padb", b"stdp",
];
const MOOF_KEEP: &[&[u8; 4]] = &[b"mfhd", b"traf"];
const TRAF_KEEP: &[&[u8; 4]] = &[b"tfhd", b"tfdt", b"trun", b"sbgp", b"sgpd", b"subs", b"saiz", b"saio", b"senc"];
/// Codec configuration and display boxes a video / audio sample entry may carry; anything else in it is blanked.
const VISUAL_KEEP: &[&[u8; 4]] = &[
    b"avcC", b"hvcC", b"lhvC", b"av1C", b"vpcC", b"vvcC", b"esds", b"dvcC", b"dvvC", b"dvwC", b"pasp", b"colr", b"clap", b"btrt", b"fiel", b"gama", b"chrm",
    b"mdcv", b"clli", b"cclv", b"amve", b"st3d", b"sv3d", b"vexu", b"hfov", b"glbl", b"ccst",
];
const AUDIO_KEEP: &[&[u8; 4]] =
    &[b"esds", b"dOps", b"dfLa", b"dac3", b"dec3", b"dac4", b"alac", b"chnl", b"chan", b"btrt", b"wave", b"SA3D", b"mhaC", b"pcmC", b"srat", b"dmlp", b"ddts"];
/// QuickTime `wave` (decompression parameters): format, codec config and channel layout; "\0\0\0\0" is its terminator.
const WAVE_KEEP: &[&[u8; 4]] = &[b"frma", b"mp4a", b"esds", b"enda", b"chan", b"alac", b"dOps", b"dfLa", b"\0\0\0\0"];

fn is_av(h: &[u8; 4]) -> bool {
    h == b"vide" || h == b"soun"
}

fn strip_mp4(ctx: &mut Ctx, b: &mut Vec<u8>) -> R<(VideoReport, Vec<u8>)> {
    let top = boxes(ctx, b, 0, b.len())?;
    let moovs: Vec<Box> = top.iter().filter(|x| x.is(b"moov")).copied().collect();
    if moovs.len() != 1 {
        return fail("expected exactly one moov box");
    }
    let moov = moovs[0];
    for bx in &top {
        if !TOP_KEEP.iter().any(|t| bx.is(t)) {
            blank(b, bx);
        }
    }
    let mdats: Vec<Box> = top.iter().filter(|x| x.is(b"mdat")).copied().collect();
    ctx.mdat_bytes = mdats.iter().map(|m| (m.end - m.data) as u64).sum();

    let moov_kids = keep_only(ctx, b, moov.data, moov.end, MOOV_KEEP)?;
    let Some(mvhd) = single(&moov_kids, b"mvhd")? else { return fail("no mvhd box") };
    zero_dates(b, &mvhd)?;
    let mvex = single(&moov_kids, b"mvex")?;
    let mut tracks = Vec::new();
    for bx in moov_kids.iter().filter(|x| x.is(b"trak")) {
        tracks.push(read_trak(ctx, b, bx)?);
    }
    let dropped: HashSet<u32> = tracks.iter().filter(|t| !is_av(&t.handler)).map(|t| t.id).collect();
    for t in &tracks {
        if dropped.contains(&t.id) {
            blank(b, &t.trak);
        }
    }
    let kept: Vec<&Mp4Track> = tracks.iter().filter(|t| is_av(&t.handler)).collect();
    if !kept.iter().any(|t| &t.handler == b"vide") {
        return fail("no video track");
    }

    // Sample data of the kept tracks; every other mdat byte is zeroed below.
    let mut ranges = Ranges { list: Vec::new() };
    let mut trex: HashMap<u32, Box> = HashMap::new();
    if let Some(mvex) = mvex {
        for bx in keep_only(ctx, b, mvex.data, mvex.end, MVEX_KEEP)? {
            if !bx.is(b"trex") {
                continue;
            }
            need(&bx, 24)?;
            let id = be(b, bx.data + 4, 4) as u32;
            if dropped.contains(&id) {
                blank(b, &bx);
            } else {
                trex.insert(id, bx);
            }
        }
    }
    let mut frag_duration: HashMap<u32, u64> = HashMap::new();
    for t in &kept {
        if let Some(stbl) = &t.stbl {
            sample_ranges(ctx, b, stbl, &mut ranges)?;
        }
    }
    let moofs: Vec<Box> = top.iter().filter(|x| x.is(b"moof")).copied().collect();
    for moof in &moofs {
        fragment_ranges(ctx, b, moof, &dropped, &trex, &mut frag_duration, &mut ranges)?;
    }
    zero_unreferenced(b, &mdats, ranges.list)?;

    let tracks_out: Vec<VideoTrack> = kept
        .iter()
        .map(|t| {
            let d = if t.duration != 0 { t.duration } else { frag_duration.get(&t.id).copied().unwrap_or(0) };
            VideoTrack {
                kind: if &t.handler == b"vide" { TrackKind::Video } else { TrackKind::Audio },
                duration_sec: if t.timescale != 0 { Some(d as f64 / f64::from(t.timescale)) } else { None },
            }
        })
        .collect();
    let longest = tracks_out.iter().filter_map(|t| t.duration_sec).fold(0.0, f64::max);
    let report = VideoReport { container: "mp4", tracks: tracks_out, duration_sec: if longest > 0.0 { Some(longest) } else { None } };
    let output = if moofs.is_empty() { faststart(ctx, b, &top, &moov, &kept)? } else { std::mem::take(b) };
    Ok((report, output))
}

fn read_trak(ctx: &mut Ctx, b: &mut [u8], trak: &Box) -> R<Mp4Track> {
    let kids = keep_only(ctx, b, trak.data, trak.end, TRAK_KEEP)?;
    let Some(tkhd) = single(&kids, b"tkhd")? else { return fail("track without tkhd") };
    zero_dates(b, &tkhd)?;
    let v1 = b[tkhd.data] == 1;
    need(&tkhd, if v1 { 24 } else { 16 })?;
    let id = be(b, tkhd.data + if v1 { 20 } else { 12 }, 4) as u32;
    if let Some(edts) = single(&kids, b"edts")? {
        keep_only(ctx, b, edts.data, edts.end, &[b"elst"])?;
    }
    if let Some(tapt) = single(&kids, b"tapt")? {
        keep_only(ctx, b, tapt.data, tapt.end, &[b"clef", b"prof", b"enof"])?;
    }
    // tref / trgr hold track ids only.
    let Some(mdia) = single(&kids, b"mdia")? else { return fail("track without mdia") };
    let m = keep_only(ctx, b, mdia.data, mdia.end, MDIA_KEEP)?;
    let Some(mdhd) = single(&m, b"mdhd")? else { return fail("track without mdhd") };
    zero_dates(b, &mdhd)?;
    let mv1 = b[mdhd.data] == 1;
    need(&mdhd, if mv1 { 32 } else { 20 })?;
    let timescale = be(b, mdhd.data + if mv1 { 20 } else { 12 }, 4) as u32;
    let mut duration = if mv1 { be(b, mdhd.data + 24, 8) } else { be(b, mdhd.data + 16, 4) };
    if !mv1 && duration == 0xffff_ffff {
        duration = 0;
    }
    let Some(h) = single(&m, b"hdlr")? else { return fail("track without a handler") };
    let handler = hdlr(b, &h)?;
    let mut stbl = None;
    if let Some(minf) = single(&m, b"minf")? {
        let n = keep_only(ctx, b, minf.data, minf.end, MINF_KEEP)?;
        if let Some(h) = single(&n, b"hdlr")? {
            hdlr(b, &h)?;
        }
        if let Some(dinf) = single(&n, b"dinf")? {
            check_dinf(ctx, b, &dinf)?;
        }
        stbl = single(&n, b"stbl")?;
        if let (Some(s), true) = (stbl, is_av(&handler)) {
            let kids = keep_only(ctx, b, s.data, s.end, STBL_KEEP)?;
            if let Some(stsd) = single(&kids, b"stsd")? {
                sample_entries(ctx, b, &stsd, &handler)?;
            }
        }
    }
    if is_av(&handler) && stbl.is_none() {
        return fail("track without a sample table");
    }
    Ok(Mp4Track { id, handler, timescale, duration, stbl, trak: *trak })
}

/// Returns the handler type and blanks the rest (manufacturer and name, e.g. "Core Media Video" / "appl").
fn hdlr(b: &mut [u8], bx: &Box) -> R<[u8; 4]> {
    need(bx, 12)?;
    b[bx.data + 12..bx.end].fill(0);
    Ok(b[bx.data + 8..bx.data + 12].try_into().unwrap())
}

/// Every data reference must be "self-contained" (flag 1): a path or URL to another file is refused.
fn check_dinf(ctx: &mut Ctx, b: &mut [u8], dinf: &Box) -> R<()> {
    for dref in keep_only(ctx, b, dinf.data, dinf.end, &[b"dref"])? {
        need(&dref, 8)?;
        for entry in boxes(ctx, b, dref.data + 8, dref.end)? {
            need(&entry, 4)?;
            if be(b, entry.data, 4) & 1 == 0 {
                return fail("the video refers to external media");
            }
            b[entry.data + 4..entry.end].fill(0);
        }
    }
    Ok(())
}

/// Sample entries: the vendor and compressor name are blanked, and so is any extension box that is not codec
/// configuration or display information (`sampleEntries`).
fn sample_entries(ctx: &mut Ctx, b: &mut [u8], stsd: &Box, handler: &[u8; 4]) -> R<()> {
    need(stsd, 8)?;
    let count = u32_at(b, stsd.data + 4);
    let entries = boxes(ctx, b, stsd.data + 8, stsd.end)?;
    if entries.len() != count {
        return fail("bad sample description count");
    }
    for e in entries {
        let at = if handler == b"vide" {
            need(&e, 78)?;
            b[e.data + 8..e.data + 24].fill(0);
            b[e.data + 42..e.data + 74].fill(0);
            e.data + 78
        } else {
            need(&e, 28)?;
            let version = be(b, e.data + 8, 2);
            b[e.data + 10..e.data + 16].fill(0);
            let at = e.data + match version {
                1 => 44,
                2 => 64,
                _ => 28,
            };
            need(&e, at - e.data)?;
            at
        };
        extensions(ctx, b, at, e.end, if handler == b"vide" { VISUAL_KEEP } else { AUDIO_KEEP })?;
    }
    Ok(())
}

/// Sample-entry extensions: whitelisted, `wave` walked, FLAC tags blanked; encrypted media (`sinf`) is refused.
fn extensions(ctx: &mut Ctx, b: &mut [u8], from: usize, to: usize, keep: &[&[u8; 4]]) -> R<()> {
    if boxes(ctx, b, from, to)?.iter().any(|x| x.is(b"sinf")) {
        return fail("encrypted media is not supported");
    }
    for x in keep_only(ctx, b, from, to, keep)? {
        if x.is(b"wave") {
            extensions(ctx, b, x.data, x.end, WAVE_KEEP)?;
        } else if x.is(b"dfLa") {
            need(&x, 4)?;
            blank_flac_metadata(ctx, b, x.data + 4, x.end)?;
        }
    }
    Ok(())
}

/// FLAC metadata blocks: STREAMINFO kept, every other block becomes a zeroed PADDING block of the same length, the
/// last-block flag untouched (`blankFlacMetadata`).
fn blank_flac_metadata(ctx: &mut Ctx, b: &mut [u8], from: usize, to: usize) -> R<()> {
    let mut p = from;
    let mut first = true;
    loop {
        if p + 4 > to {
            return fail("bad FLAC metadata");
        }
        let last = b[p] & 0x80;
        let kind = b[p] & 0x7f;
        let len = be(b, p + 1, 3) as usize;
        if p + 4 + len > to || (first && kind != 0) {
            return fail("bad FLAC metadata");
        }
        if kind != 0 {
            b[p] = last | 1;
            b[p + 4..p + 4 + len].fill(0);
        }
        first = false;
        p += 4 + len;
        ctx.tick(1)?;
        if last != 0 {
            break;
        }
    }
    if p != to {
        return fail("bad FLAC metadata");
    }
    Ok(())
}

/// Byte ranges of a classic (non-fragmented) track, chunk by chunk, from stsz/stz2 + stsc + stco/co64.
fn sample_ranges(ctx: &mut Ctx, b: &[u8], stbl: &Box, out: &mut Ranges) -> R<()> {
    let kids = boxes(ctx, b, stbl.data, stbl.end)?;
    let (stsz, stz2, stsc, stco, co64) = (single(&kids, b"stsz")?, single(&kids, b"stz2")?, single(&kids, b"stsc")?, single(&kids, b"stco")?, single(&kids, b"co64")?);
    let (Some(stsc), Some(offsets)) = (stsc, stco.or(co64)) else { return fail("incomplete sample table") };
    if (stsz.is_none() && stz2.is_none()) || (stsz.is_some() && stz2.is_some()) || (stco.is_some() && co64.is_some()) {
        return fail("incomplete sample table");
    }
    let is64 = stco.is_none();

    // Sample sizes read lazily from the table (never collected: a 4-bit stz2 can list 100 million).
    let (count, fixed, table, field) = if let Some(z) = stsz {
        need(&z, 12)?;
        let fixed = be(b, z.data + 4, 4);
        let count = u32_at(b, z.data + 8);
        if fixed == 0 {
            need(&z, 12 + 4 * count)?;
        }
        (count, fixed, z.data + 12, 32u8)
    } else {
        let z = stz2.unwrap();
        need(&z, 12)?;
        let field = b[z.data + 7];
        let count = u32_at(b, z.data + 8);
        if ![4, 8, 16].contains(&field) {
            return fail("bad stz2 field size");
        }
        need(&z, 12 + (usize::from(field) * count).div_ceil(8))?;
        (count, 0, z.data + 12, field)
    };
    let size_of = |i: usize| -> u64 {
        match field {
            32 => be(b, table + 4 * i, 4),
            16 => be(b, table + 2 * i, 2),
            8 => u64::from(b[table + i]),
            _ => u64::from(if i % 2 == 1 { b[table + (i >> 1)] & 15 } else { b[table + (i >> 1)] >> 4 }),
        }
    };
    ctx.samples(count as u64)?;

    need(&stsc, 8)?;
    let runs = u32_at(b, stsc.data + 4);
    need(&stsc, 8 + 12 * runs)?;
    need(&offsets, 8)?;
    let chunks = u32_at(b, offsets.data + 4);
    need(&offsets, 8 + if is64 { 8 } else { 4 } * chunks)?;
    let chunk_offset = |c: usize| if is64 { be(b, offsets.data + 8 + 8 * c, 8) } else { be(b, offsets.data + 8 + 4 * c, 4) };

    let mut sample = 0usize;
    for r in 0..runs {
        let first = u32_at(b, stsc.data + 8 + 12 * r);
        let per_chunk = u32_at(b, stsc.data + 12 + 12 * r);
        let next = if r + 1 < runs { u32_at(b, stsc.data + 8 + 12 * (r + 1)) } else { chunks + 1 };
        if first < 1 || next < first || next > chunks + 1 {
            return fail("bad sample-to-chunk table");
        }
        for c in first..next {
            if sample + per_chunk > count {
                return fail("sample table runs past its samples");
            }
            let len = if fixed != 0 {
                sample += per_chunk;
                ctx.tick(1)?;
                per_chunk as u64 * fixed
            } else {
                let mut len = 0u64;
                for _ in 0..per_chunk {
                    len += size_of(sample);
                    sample += 1;
                }
                ctx.tick(per_chunk as u64 + 1)?;
                len
            };
            let off = chunk_offset(c - 1);
            out.add(ctx, off as usize, off.saturating_add(len) as usize)?;
        }
    }
    Ok(())
}

/// Byte ranges of the kept tracks' samples in a movie fragment; trafs of removed tracks are blanked.
fn fragment_ranges(ctx: &mut Ctx, b: &mut [u8], moof: &Box, dropped: &HashSet<u32>, trex: &HashMap<u32, Box>, durations: &mut HashMap<u32, u64>, out: &mut Ranges) -> R<()> {
    let mut prev_end = moof.start as i64;
    let mut first_traf = true;
    for traf in keep_only(ctx, b, moof.data, moof.end, MOOF_KEEP)? {
        if !traf.is(b"traf") {
            continue;
        }
        let kids = keep_only(ctx, b, traf.data, traf.end, TRAF_KEEP)?;
        let Some(tfhd) = single(&kids, b"tfhd")? else { return fail("traf without tfhd") };
        need(&tfhd, 8)?;
        let flags = be(b, tfhd.data, 4) & 0xff_ffff;
        let id = be(b, tfhd.data + 4, 4) as u32;
        let mut p = tfhd.data + 8;
        let mut field = |flag: u64, bytes: usize| -> R<Option<u64>> {
            if flags & flag == 0 {
                return Ok(None);
            }
            if p + bytes > tfhd.end {
                return fail("tfhd is too short");
            }
            let v = be(b, p, bytes);
            p += bytes;
            Ok(Some(v))
        };
        let base_offset = field(0x01, 8)?;
        field(0x02, 4)?;
        let ex = trex.get(&id);
        let def_duration = match field(0x08, 4)? {
            Some(v) => v,
            None => ex.map_or(0, |e| be(b, e.data + 12, 4)),
        };
        let def_size = match field(0x10, 4)? {
            Some(v) => v,
            None => ex.map_or(0, |e| be(b, e.data + 16, 4)),
        };
        // ISO 14496-12 8.8.7: explicit base, else the moof (default-base-is-moof, or the first traf), else where the previous traf's data ended.
        let base = match base_offset {
            Some(v) => v as i64,
            None if flags & 0x02_0000 != 0 || first_traf => moof.start as i64,
            None => prev_end,
        };
        let mut pos = base;
        first_traf = false;
        let mut own = Vec::new();
        let mut duration = 0u64;
        for trun in kids.iter().filter(|k| k.is(b"trun")) {
            need(trun, 8)?;
            let tf = be(b, trun.data, 4) & 0xff_ffff;
            let n = u32_at(b, trun.data + 4);
            ctx.samples(n as u64)?;
            let mut q = trun.data + 8;
            if tf & 0x01 != 0 {
                need(trun, 12)?;
                pos = base.saturating_add(i64::from(be(b, q, 4) as u32 as i32));
                q += 4;
            }
            if tf & 0x04 != 0 {
                q += 4;
            }
            let per = [0x100, 0x200, 0x400, 0x800].iter().filter(|f| tf & **f != 0).count() * 4;
            if q + per * n > trun.end {
                return fail("trun is too short");
            }
            let mut len = 0u64;
            if tf & 0x100 == 0 {
                duration = duration.saturating_add((n as u64).saturating_mul(def_duration));
            }
            if tf & 0x200 == 0 {
                len = (n as u64).saturating_mul(def_size);
            }
            if tf & 0x300 != 0 {
                for _ in 0..n {
                    let mut r = q;
                    if tf & 0x100 != 0 {
                        duration = duration.saturating_add(be(b, r, 4));
                        r += 4;
                    }
                    if tf & 0x200 != 0 {
                        len += be(b, r, 4);
                    }
                    q += per;
                }
                ctx.tick(n as u64 + 1)?;
            }
            if pos < 0 {
                return fail("negative sample offset");
            }
            own.push((pos as usize, (pos as usize).saturating_add(len as usize)));
            pos = pos.saturating_add(len as i64);
        }
        prev_end = pos;
        if dropped.contains(&id) {
            blank(b, &traf);
        } else {
            for (s, e) in own {
                out.add(ctx, s, e)?;
            }
            let total = durations.entry(id).or_insert(0);
            *total = total.saturating_add(duration);
        }
    }
    Ok(())
}

/// One sweep over the sorted ranges and the mdats (file order): each range must sit inside one mdat, and every mdat
/// byte outside the ranges (removed tracks' samples, padding, whatever a camera parked there) is zeroed.
fn zero_unreferenced(b: &mut [u8], mdats: &[Box], mut ranges: Vec<Range>) -> R<()> {
    if !ranges.windows(2).all(|w| w[0].0 <= w[1].0) {
        ranges.sort_by_key(|r| r.0);
    }
    let mut k = 0;
    for m in mdats {
        let mut p = m.data;
        while k < ranges.len() && ranges[k].0 < m.end {
            let (s, e) = ranges[k];
            if s < m.data || e > m.end {
                return fail("sample data outside mdat");
            }
            if s > p {
                b[p..s].fill(0);
            }
            p = p.max(e);
            k += 1;
        }
        if p < m.end {
            b[p..m.end].fill(0);
        }
    }
    if k < ranges.len() {
        return fail("sample data outside mdat");
    }
    Ok(())
}

/// Moves moov before the first mdat (ffmpeg's +faststart), shifting the chunk offsets of the kept tracks.
fn faststart(ctx: &mut Ctx, b: &mut Vec<u8>, top: &[Box], moov: &Box, kept: &[&Mp4Track]) -> R<Vec<u8>> {
    let Some(at) = top.iter().position(|x| x.is(b"mdat")) else { return Ok(std::mem::take(b)) };
    let moov_index = top.iter().position(|x| x.start == moov.start).unwrap();
    if moov_index < at {
        return Ok(std::mem::take(b));
    }
    let from = top[at].start;
    let shift = moov.end - moov.start;
    let mut moved = b[moov.start..moov.end].to_vec();
    for t in kept {
        let Some(stbl) = &t.stbl else { continue };
        for bx in boxes(ctx, b, stbl.data, stbl.end)? {
            let is64 = bx.is(b"co64");
            if !is64 && !bx.is(b"stco") {
                continue;
            }
            let w = if is64 { 8 } else { 4 };
            need(&bx, 8)?;
            let n = u32_at(b, bx.data + 4);
            need(&bx, 8 + n * w)?;
            for i in 0..n {
                let src = bx.data + 8 + i * w;
                let rel = src - moov.start;
                let off = be(b, src, w) as usize;
                let next = if off >= from && off < moov.start { off + shift } else { off };
                if is64 {
                    moved[rel..rel + 8].copy_from_slice(&(next as u64).to_be_bytes());
                } else if next > 0xffff_ffff {
                    return Ok(std::mem::take(b)); // would need co64: keep the original layout
                } else {
                    moved[rel..rel + 4].copy_from_slice(&(next as u32).to_be_bytes());
                }
            }
            ctx.tick(n as u64)?;
        }
    }
    let mut out = Vec::with_capacity(b.len());
    out.extend_from_slice(&b[..from]);
    out.extend_from_slice(&moved);
    out.extend_from_slice(&b[from..moov.start]);
    out.extend_from_slice(&b[moov.end..]);
    Ok(out)
}

/* ------------------------------------------------------------ WebM / Matroska ------------------------------------------------------------ */

const EBML: u32 = 0x1a45_dfa3;
const SEGMENT: u32 = 0x1853_8067;
const VOID: u32 = 0xec;
const CRC32: u32 = 0xbf;
const SEEKHEAD: u32 = 0x114d_9b74;
const INFO: u32 = 0x1549_a966;
const TRACKS: u32 = 0x1654_ae6b;
const CLUSTER: u32 = 0x1f43_b675;
const CUES: u32 = 0x1c53_bb6b;
const SEGMENT_KEEP: &[u32] = &[SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, VOID, CRC32];
/// EBMLVersion, EBMLReadVersion, EBMLMaxIDLength, EBMLMaxSizeLength, DocType, DocTypeVersion, DocTypeReadVersion, DocTypeExtension.
const HEADER_KEEP: &[u32] = &[0x4286, 0x42f7, 0x42f2, 0x42f3, 0x4282, 0x4287, 0x4285, 0x4281, VOID, CRC32];
/// Info children kept as they are (everything else, DateUTC, Title, SegmentUUID, file names, family, is voided).
const INFO_KEEP: &[u32] = &[0x2a_d7b1, 0x4489, VOID, CRC32];
/// TrackEntry fields needed to play (see `TRACK_KEEP` in the TypeScript); Name, CodecName, links, URLs… are voided.
const TRACK_KEEP: &[u32] = &[
    0xd7, 0x73c5, 0x83, 0xb9, 0x88, 0x55aa, 0x55ab, 0x55ac, 0x55ad, 0x55ae, 0x55af, 0x9c, 0x6de7, 0x6df8, 0x23_e383, 0x23_4e7a, 0x23_314f, 0x55ee, 0x41e4,
    0x22_b59c, 0x22_b59d, 0x86, 0x63a2, 0x56aa, 0x56bb, 0xaa, 0xe0, 0xe1, 0x6d80, VOID, CRC32,
];
const CLUSTER_KEEP: &[u32] = &[0xe7, 0x5854, 0xa7, 0xab, 0xa3, 0xa0, 0xaf, VOID, CRC32];
/// Block, BlockDuration, ReferencePriority, ReferenceBlock, CodecState, DiscardPadding (BlockAdditions is voided).
const BLOCKGROUP_KEEP: &[u32] = &[0xa1, 0x9b, 0xfa, 0xfb, 0xa4, 0x75a2, VOID, CRC32];
const CUEPOINT_KEEP: &[u32] = &[0xb3, 0xb7, VOID, CRC32];
const CUEPOS_KEEP: &[u32] = &[0xf7, 0xf1, 0xf0, 0xb2, 0x5378, 0xea, 0xdb, VOID, CRC32];
/// Masters under a TrackEntry with the children kept in each (leaves, masters), as `TREE` in the TypeScript: Video,
/// Colour, MasteringMetadata, Projection, Audio, ContentEncodings (compression only), BlockAdditionMapping.
const TREE: &[(u32, &[u32], &[u32])] = &[
    (0xe0, &[0x9a, 0x9d, 0x53b8, 0x53c0, 0xb0, 0xba, 0x54aa, 0x54bb, 0x54cc, 0x54dd, 0x54b0, 0x54ba, 0x54b2, 0x54b3, 0x2e_b524, 0x2f_b523, 0x23_83e3], &[0x55b0, 0x7670]),
    (0x55b0, &[0x55b1, 0x55b2, 0x55b3, 0x55b4, 0x55b5, 0x55b6, 0x55b7, 0x55b8, 0x55b9, 0x55ba, 0x55bb, 0x55bc, 0x55bd], &[0x55d0]),
    (0x55d0, &[0x55d1, 0x55d2, 0x55d3, 0x55d4, 0x55d5, 0x55d6, 0x55d7, 0x55d8, 0x55d9, 0x55da], &[]),
    (0x7670, &[0x7671, 0x7672, 0x7673, 0x7674, 0x7675], &[]),
    (0xe1, &[0xb5, 0x78b5, 0x9f, 0x7d7b, 0x6264, 0x52f1], &[]),
    (0x6d80, &[], &[0x6240]),
    (0x6240, &[0x5031, 0x5032, 0x5033], &[0x5034]),
    (0x5034, &[0x4254, 0x4255], &[]),
    (0x41e4, &[0x41f0, 0x41e7, 0x41ed], &[]),
];

fn tree_spec(id: u32) -> Option<(&'static [u32], &'static [u32])> {
    TREE.iter().find(|t| t.0 == id).map(|t| (t.1, t.2))
}

/// Walks a TrackEntry master by TREE: kept leaves stay, kept masters are walked, the rest is voided.
fn tree(ctx: &mut Ctx, b: &mut [u8], el: &El) -> R<()> {
    let (leaves, masters) = tree_spec(el.id).unwrap();
    master(ctx, b, el, |ctx, b, kids| {
        if kids.iter().any(|k| k.id == 0x5035) {
            return fail("encrypted media is not supported");
        }
        let keep: Vec<u32> = leaves.iter().chain(masters).copied().chain([VOID, CRC32]).collect();
        for k in keep_els(b, kids, &keep) {
            if masters.contains(&k.id) {
                tree(ctx, b, &k)?;
            }
        }
        Ok(())
    })
}
/// What can follow an unknown-size Cluster: any segment-level element, or a new EBML header / segment.
const CLUSTER_ENDS: &[u32] = &[SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, 0x1254_c367, 0x1043_a770, 0x1941_a469, EBML, SEGMENT];
const SEGMENT_ENDS: &[u32] = &[EBML, SEGMENT];

/// An element; `end == usize::MAX` while its size is "unknown" (live-recorded files: Segment and Cluster only).
#[derive(Debug, Clone, Copy)]
struct El {
    id: u32,
    start: usize,
    data: usize,
    end: usize,
}

struct Vint {
    len: usize,
    value: u64,
    unknown: bool,
}

fn vint(b: &[u8], p: usize, limit: usize, max_len: usize) -> R<Vint> {
    if p >= limit {
        return fail("truncated element");
    }
    let first = b[p];
    if first == 0 {
        return fail("invalid EBML number");
    }
    let len = first.leading_zeros() as usize + 1;
    if len > max_len || p + len > limit {
        return fail("invalid EBML number");
    }
    let mask = (0xffu16 >> len) as u8;
    let mut value = u64::from(first & mask);
    let mut ones = first & mask == mask;
    for i in 1..len {
        value = (value << 8) | u64::from(b[p + i]);
        ones &= b[p + i] == 0xff;
    }
    Ok(Vint { len, value, unknown: ones })
}

fn element(b: &[u8], p: usize, limit: usize) -> R<El> {
    let idv = vint(b, p, limit, 4)?;
    let id = be(b, p, idv.len) as u32;
    let size = vint(b, p + idv.len, limit, 8)?;
    let data = p + idv.len + size.len;
    if size.unknown {
        if id != SEGMENT && id != CLUSTER {
            return fail("unknown size on a fixed-size element");
        }
        return Ok(El { id, start: p, data, end: usize::MAX });
    }
    if size.value > (limit - data) as u64 {
        return fail("element overruns its parent");
    }
    Ok(El { id, start: p, data, end: data + size.value as usize })
}

/// Children of [from, to). With `stop`, the parent has an unknown size and ends before the first id in `stop`.
fn elements(ctx: &mut Ctx, b: &[u8], from: usize, to: usize, stop: Option<&[u32]>) -> R<(Vec<El>, usize)> {
    let mut list = Vec::new();
    let mut p = from;
    while p < to {
        if let Some(stop) = stop {
            let idv = vint(b, p, to, 4)?;
            if stop.contains(&(be(b, p, idv.len) as u32)) {
                break;
            }
        }
        let mut el = element(b, p, to)?;
        if el.end == usize::MAX {
            if el.id != CLUSTER {
                return fail("unexpected unknown-size element");
            }
            el.end = cluster_end(ctx, b, el.data, to)?;
        }
        ctx.counted(list.len())?;
        list.push(el);
        p = el.end;
    }
    Ok((list, p))
}

/// End of an unknown-size Cluster: skips its children (without keeping them) up to the next top-level id.
fn cluster_end(ctx: &mut Ctx, b: &[u8], from: usize, to: usize) -> R<usize> {
    let mut p = from;
    while p < to {
        let idv = vint(b, p, to, 4)?;
        if CLUSTER_ENDS.contains(&(be(b, p, idv.len) as u32)) {
            break;
        }
        let el = element(b, p, to)?;
        if el.end == usize::MAX {
            return fail("unexpected unknown-size element");
        }
        ctx.tick(1)?;
        p = el.end;
    }
    Ok(p)
}

fn kids(ctx: &mut Ctx, b: &[u8], el: &El) -> R<Vec<El>> {
    Ok(elements(ctx, b, el.data, el.end, None)?.0)
}

/// Rewrites an element as a Void of the same total length with a zeroed payload.
fn void_out(b: &mut [u8], el: &El) {
    let total = el.end - el.start;
    let n = if total >= 10 { 8 } else { total - 1 }; // size field length; total >= 2 always (id + size)
    b[el.start] = VOID as u8;
    b[el.start + 1..el.end].fill(0);
    b[el.start + 1] = 1 << (8 - n);
    let mut payload = total - 1 - n;
    let mut i = n - 1;
    while i >= 1 && payload > 0 {
        b[el.start + 1 + i] = (payload % 256) as u8;
        payload /= 256;
        i -= 1;
    }
}

/// Zeroes a Void's payload: editors park old data (previous tags…) in Voids.
fn wipe(b: &mut [u8], el: &El) {
    b[el.data..el.end].fill(0);
}

fn uint(b: &[u8], el: &El) -> R<u64> {
    let len = el.end - el.data;
    if len > 6 {
        return fail("integer too large");
    }
    Ok(if len == 0 { 0 } else { be(b, el.data, len) })
}

/// Runs `f` on a master's children, then voids its CRC-32 if any byte of the master changed.
fn master(ctx: &mut Ctx, b: &mut [u8], el: &El, f: impl FnOnce(&mut Ctx, &mut [u8], &[El]) -> R<()>) -> R<()> {
    let before = b[el.data..el.end].to_vec();
    let list = kids(ctx, b, el)?;
    f(ctx, b, &list)?;
    if before[..] != b[el.data..el.end] {
        for k in list.iter().filter(|k| k.id == CRC32) {
            void_out(b, k);
        }
    }
    Ok(())
}

/// Keeps the children in `keep` (Voids wiped, anything else voided); returns the kept ones that are not Void/CRC.
fn keep_els(b: &mut [u8], kids: &[El], keep: &[u32]) -> Vec<El> {
    let mut out = Vec::new();
    for k in kids {
        if k.id == VOID {
            wipe(b, k);
        } else if !keep.contains(&k.id) {
            void_out(b, k);
        } else if k.id != CRC32 {
            out.push(*k);
        }
    }
    out
}

/// Vorbis CodecPrivate: the comment header keeps its length but says "no vendor, no comment" (`blankVorbisComment`).
fn blank_vorbis_comment(b: &mut [u8], cp: &El) -> R<()> {
    let mut p = cp.data;
    if cp.end - p < 1 || b[p] != 2 {
        return fail("bad Vorbis headers");
    }
    p += 1;
    let mut sizes = [0usize; 2];
    for size in &mut sizes {
        loop {
            if p >= cp.end {
                return fail("bad Vorbis headers");
            }
            let x = b[p];
            p += 1;
            *size += usize::from(x);
            if x < 255 {
                break;
            }
        }
    }
    let at = p + sizes[0];
    let end = at + sizes[1];
    if end > cp.end || sizes[1] < 16 || b[at] != 3 || &b[at + 1..at + 7] != b"vorbis" {
        return fail("bad Vorbis comment header");
    }
    b[at + 7..end].fill(0);
    b[at + 15] = 1;
    Ok(())
}

fn strip_matroska(ctx: &mut Ctx, b: &mut [u8]) -> R<VideoReport> {
    let len = b.len();
    let header = element(b, 0, len)?;
    if header.id != EBML || header.end == usize::MAX {
        return fail("no EBML header");
    }
    let mut doc = "matroska".to_string();
    master(ctx, b, &header, |_, b, kids| {
        for k in keep_els(b, kids, HEADER_KEEP) {
            if k.id == 0x4282 {
                doc = String::from_utf8_lossy(&b[k.data..k.end]).trim_end_matches('\0').to_string();
            }
        }
        Ok(())
    })?;
    if doc != "webm" && doc != "matroska" {
        return fail("unsupported document type");
    }

    let mut tracks = Vec::new();
    let mut duration = None;
    let mut clusters = 0;
    let mut p = header.end;
    while p < len {
        let mut el = element(b, p, len)?;
        if el.id == SEGMENT {
            let unknown = el.end == usize::MAX;
            let (list, end) = elements(ctx, b, el.data, if unknown { len } else { el.end }, if unknown { Some(SEGMENT_ENDS) } else { None })?;
            el.end = end;
            let seg = strip_segment(ctx, b, &list)?;
            tracks.extend(seg.0);
            duration = duration.or(seg.1);
            clusters += seg.2;
        } else if el.end == usize::MAX {
            return fail("unknown size at the top level");
        } else if el.id == VOID {
            wipe(b, &el);
        } else {
            void_out(b, &el);
        }
        p = el.end;
    }
    if !tracks.iter().any(|t: &VideoTrack| t.kind == TrackKind::Video) {
        return fail("no video track");
    }
    if clusters == 0 {
        return fail("no video data");
    }
    let tracks = tracks.into_iter().map(|t| VideoTrack { duration_sec: duration, ..t }).collect();
    Ok(VideoReport { container: "webm", tracks, duration_sec: duration })
}

fn strip_segment(ctx: &mut Ctx, b: &mut [u8], list: &[El]) -> R<(Vec<VideoTrack>, Option<f64>, usize)> {
    let mut tracks = Vec::new();
    let mut dropped: HashSet<u64> = HashSet::new();
    let mut duration: Option<f64> = None;
    let mut scale = 1_000_000u64;
    let mut clusters = 0;
    // Tracks first: the clusters need to know which track numbers are removed.
    for el in list.iter().filter(|e| e.id == TRACKS) {
        master(ctx, b, el, |ctx, b, entries| {
            for k in keep_els(b, entries, &[0xae, VOID, CRC32]) {
                let (mut num, mut kind) = (0, 0);
                master(ctx, b, &k, |ctx, b, fields| {
                    let mut codec = String::new();
                    let mut private = None;
                    for f in keep_els(b, fields, TRACK_KEEP) {
                        match f.id {
                            0xd7 => num = uint(b, &f)?,
                            0x83 => kind = uint(b, &f)?,
                            0x86 => codec = String::from_utf8_lossy(&b[f.data..f.end]).trim_end_matches('\0').to_string(),
                            0x63a2 => private = Some(f),
                            id if tree_spec(id).is_some() => tree(ctx, b, &f)?,
                            _ => {}
                        }
                    }
                    match (private, codec.as_str()) {
                        (Some(cp), "A_VORBIS") => blank_vorbis_comment(b, &cp)?,
                        (Some(cp), "A_FLAC") => {
                            if cp.end - cp.data < 4 || &b[cp.data..cp.data + 4] != b"fLaC" {
                                return fail("bad FLAC headers");
                            }
                            blank_flac_metadata(ctx, b, cp.data + 4, cp.end)?;
                        }
                        _ => {}
                    }
                    Ok(())
                })?;
                match kind {
                    1 => tracks.push(VideoTrack { kind: TrackKind::Video, duration_sec: None }),
                    2 => tracks.push(VideoTrack { kind: TrackKind::Audio, duration_sec: None }),
                    _ => {
                        dropped.insert(num);
                        void_out(b, &k);
                    }
                }
            }
            Ok(())
        })?;
    }
    for el in list.iter().filter(|e| e.id != TRACKS) {
        if el.id == VOID {
            wipe(b, el);
        } else if !SEGMENT_KEEP.contains(&el.id) {
            void_out(b, el);
        } else if el.id == INFO {
            master(ctx, b, el, |_, b, fields| {
                for k in fields {
                    match k.id {
                        0x2a_d7b1 => scale = Some(uint(b, k)?).filter(|s| *s != 0).unwrap_or(scale),
                        0x4489 => {
                            duration = match k.end - k.data {
                                8 => Some(f64::from_be_bytes(b[k.data..k.end].try_into().unwrap())),
                                4 => Some(f64::from(f32::from_be_bytes(b[k.data..k.end].try_into().unwrap()))),
                                _ => None,
                            }
                        }
                        0x4d80 | 0x5741 | VOID => wipe(b, k),
                        id if !INFO_KEEP.contains(&id) => void_out(b, k),
                        _ => {}
                    }
                }
                Ok(())
            })?;
        } else if el.id == SEEKHEAD {
            master(ctx, b, el, |ctx, b, entries| {
                for k in keep_els(b, entries, &[0x4dbb, VOID, CRC32]) {
                    let target = kids(ctx, b, &k)?.into_iter().find(|f| f.id == 0x53ab);
                    let id = match target {
                        Some(t) if (1..=4).contains(&(t.end - t.data)) => be(b, t.data, t.end - t.data) as u32,
                        _ => 0,
                    };
                    if !SEGMENT_KEEP.contains(&id) || id == VOID || id == CRC32 {
                        void_out(b, &k);
                    }
                }
                Ok(())
            })?;
        } else if el.id == CUES {
            master(ctx, b, el, |ctx, b, points| {
                for cp in keep_els(b, points, &[0xbb, VOID, CRC32]) {
                    master(ctx, b, &cp, |ctx, b, fields| {
                        for f in keep_els(b, fields, CUEPOINT_KEEP) {
                            if f.id == 0xb7 {
                                master(ctx, b, &f, |_, b, pos| {
                                    keep_els(b, pos, CUEPOS_KEEP);
                                    Ok(())
                                })?;
                            }
                        }
                        Ok(())
                    })?;
                }
                Ok(())
            })?;
        } else if el.id == CLUSTER {
            clusters += 1;
            master(ctx, b, el, |ctx, b, blocks| {
                for k in keep_els(b, blocks, CLUSTER_KEEP) {
                    if k.id == 0xa3 {
                        if dropped.contains(&vint(b, k.data, k.end, 8)?.value) {
                            void_out(b, &k);
                        }
                    } else if k.id == 0xa0 {
                        let mut block = None;
                        master(ctx, b, &k, |_, b, fields| {
                            for f in keep_els(b, fields, BLOCKGROUP_KEEP) {
                                if f.id == 0xa1 {
                                    if block.is_some() {
                                        return fail("block group with two blocks");
                                    }
                                    block = Some(f);
                                }
                            }
                            Ok(())
                        })?;
                        let Some(block) = block else { return fail("block group without a block") };
                        if dropped.contains(&vint(b, block.data, block.end, 8)?.value) {
                            void_out(b, &k);
                        }
                    }
                }
                Ok(())
            })?;
        }
    }
    Ok((tracks, duration.map(|d| d * scale as f64 / 1e9), clusters))
}
