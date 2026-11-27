//! Video metadata stripping (`src/server/video-metadata.ts`): removes GPS, device, dates, encoder, titles and every
//! track that is neither video nor audio from an uploaded MP4/MOV or WebM/Matroska, without re-encoding, the equivalent
//! of `ffmpeg -map 0:v -map 0:a -map_metadata -1 -map_chapters -1 -c copy -fflags +bitexact -movflags +faststart`.
//!
//! Same algorithm as the TypeScript, byte for byte: what goes is blanked in place (MP4 boxes renamed `free`, Matroska
//! elements turned into `Void`, payloads zeroed), so samples, cues and seek positions never move; the only move is the
//! MP4 faststart (moov before mdat, chunk offsets shifted). Every mdat byte no kept sample points to is zeroed. A file
//! that can't be fully parsed is an error: the upload is refused, never stored as is.

use std::collections::{HashMap, HashSet};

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

/// `stripVideoMetadata(input)`: cleans a copy of `input` and describes what is left.
pub fn strip_video_metadata(input: &[u8]) -> R<StripResult> {
    let mut b = input.to_vec();
    let (report, output) = if input.len() >= 8 && &input[4..8] == b"ftyp" {
        strip_mp4(&mut b)?
    } else if input.len() >= 4 && be(input, 0, 4) == u64::from(EBML) {
        let report = strip_matroska(&mut b)?;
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

fn boxes(b: &[u8], from: usize, to: usize) -> R<Vec<Box>> {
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

/// Turns a box into `free` with a zeroed payload (its size field is kept, so nothing around it moves).
fn blank(b: &mut [u8], bx: &Box) {
    b[bx.start + 4..bx.start + 8].copy_from_slice(b"free");
    b[bx.start + bx.size_len..bx.end].fill(0);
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

const TOP_KEEP: [&[u8; 4]; 8] = [b"ftyp", b"moov", b"mdat", b"moof", b"mfra", b"sidx", b"ssix", b"styp"];
const MOOV_KEEP: [&[u8; 4]; 3] = [b"mvhd", b"trak", b"mvex"];
const TRAK_KEEP: [&[u8; 4]; 6] = [b"tkhd", b"tref", b"trgr", b"edts", b"mdia", b"tapt"];
const MDIA_KEEP: [&[u8; 4]; 4] = [b"mdhd", b"hdlr", b"minf", b"elng"];
const MINF_KEEP: [&[u8; 4]; 9] = [b"vmhd", b"smhd", b"hmhd", b"nmhd", b"sthd", b"gmhd", b"hdlr", b"dinf", b"stbl"];

fn keeps(list: &[&[u8; 4]], bx: &Box) -> bool {
    list.iter().any(|t| bx.is(t))
}

fn is_av(h: &[u8; 4]) -> bool {
    h == b"vide" || h == b"soun"
}

fn strip_mp4(b: &mut Vec<u8>) -> R<(VideoReport, Vec<u8>)> {
    let top = boxes(b, 0, b.len())?;
    let moovs: Vec<Box> = top.iter().filter(|x| x.is(b"moov")).copied().collect();
    if moovs.len() != 1 {
        return fail("expected exactly one moov box");
    }
    let moov = moovs[0];
    for bx in &top {
        if !keeps(&TOP_KEEP, bx) {
            blank(b, bx);
        }
    }

    let moov_kids = boxes(b, moov.data, moov.end)?;
    let Some(mvhd) = moov_kids.iter().find(|x| x.is(b"mvhd")).copied() else { return fail("no mvhd box") };
    zero_dates(b, &mvhd)?;
    let mut tracks = Vec::new();
    let mut mvex = None;
    for bx in &moov_kids {
        if !keeps(&MOOV_KEEP, bx) {
            blank(b, bx);
        } else if bx.is(b"mvex") {
            mvex = Some(*bx);
        } else if bx.is(b"trak") {
            tracks.push(read_trak(b, bx)?);
        }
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
    let mut ranges: Vec<Range> = Vec::new();
    let mut trex: HashMap<u32, Box> = HashMap::new();
    if let Some(mvex) = mvex {
        for bx in boxes(b, mvex.data, mvex.end)? {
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
            ranges.extend(sample_ranges(b, stbl)?);
        }
    }
    let moofs: Vec<Box> = top.iter().filter(|x| x.is(b"moof")).copied().collect();
    for moof in &moofs {
        ranges.extend(fragment_ranges(b, moof, &dropped, &trex, &mut frag_duration)?);
    }
    let mdats: Vec<Range> = top.iter().filter(|x| x.is(b"mdat")).map(|m| (m.data, m.end)).collect();
    for (s, e) in &ranges {
        if !mdats.iter().any(|(ms, me)| s >= ms && e <= me) {
            return fail("sample data outside mdat");
        }
    }
    zero_unreferenced(b, &mdats, &ranges);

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
    let output = if moofs.is_empty() { faststart(b, &top, &moov, &kept)? } else { std::mem::take(b) };
    Ok((report, output))
}

fn read_trak(b: &mut [u8], trak: &Box) -> R<Mp4Track> {
    let mut id = 0;
    let mut handler = None;
    let mut timescale = 0;
    let mut duration = 0u64;
    let mut stbl = None;
    for bx in boxes(b, trak.data, trak.end)? {
        if !keeps(&TRAK_KEEP, &bx) {
            blank(b, &bx);
        } else if bx.is(b"tkhd") {
            zero_dates(b, &bx)?;
            let v1 = b[bx.data] == 1;
            need(&bx, if v1 { 24 } else { 16 })?;
            id = be(b, bx.data + if v1 { 20 } else { 12 }, 4) as u32;
        } else if bx.is(b"mdia") {
            for m in boxes(b, bx.data, bx.end)? {
                if !keeps(&MDIA_KEEP, &m) {
                    blank(b, &m);
                } else if m.is(b"mdhd") {
                    zero_dates(b, &m)?;
                    let v1 = b[m.data] == 1;
                    need(&m, if v1 { 32 } else { 20 })?;
                    timescale = be(b, m.data + if v1 { 20 } else { 12 }, 4) as u32;
                    duration = if v1 { be(b, m.data + 24, 8) } else { be(b, m.data + 16, 4) };
                    if !v1 && duration == 0xffff_ffff {
                        duration = 0;
                    }
                } else if m.is(b"hdlr") {
                    handler = Some(hdlr(b, &m)?);
                } else if m.is(b"minf") {
                    for n in boxes(b, m.data, m.end)? {
                        if !keeps(&MINF_KEEP, &n) {
                            blank(b, &n);
                        } else if n.is(b"hdlr") {
                            hdlr(b, &n)?;
                        } else if n.is(b"dinf") {
                            check_dinf(b, &n)?;
                        } else if n.is(b"stbl") {
                            stbl = Some(n);
                        }
                    }
                }
            }
        }
    }
    let Some(handler) = handler else { return fail("track without a handler") };
    Ok(Mp4Track { id, handler, timescale, duration, stbl, trak: *trak })
}

/// Returns the handler type and blanks the rest (manufacturer and name, e.g. "Core Media Video" / "appl").
fn hdlr(b: &mut [u8], bx: &Box) -> R<[u8; 4]> {
    need(bx, 12)?;
    b[bx.data + 12..bx.end].fill(0);
    Ok(b[bx.data + 8..bx.data + 12].try_into().unwrap())
}

/// Every data reference must be "self-contained" (flag 1): a path or URL to another file is refused.
fn check_dinf(b: &mut [u8], dinf: &Box) -> R<()> {
    for dref in boxes(b, dinf.data, dinf.end)? {
        if !dref.is(b"dref") {
            continue;
        }
        need(&dref, 8)?;
        for entry in boxes(b, dref.data + 8, dref.end)? {
            need(&entry, 4)?;
            if be(b, entry.data, 4) & 1 == 0 {
                return fail("the video refers to external media");
            }
            b[entry.data + 4..entry.end].fill(0);
        }
    }
    Ok(())
}

/// Byte ranges of a classic (non-fragmented) track, chunk by chunk, from stsz/stz2 + stsc + stco/co64.
fn sample_ranges(b: &[u8], stbl: &Box) -> R<Vec<Range>> {
    let kids = boxes(b, stbl.data, stbl.end)?;
    let find = |t: &[u8; 4]| kids.iter().find(|k| k.is(t)).copied();
    let (stsz, stz2, stsc, stco, co64) = (find(b"stsz"), find(b"stz2"), find(b"stsc"), find(b"stco"), find(b"co64"));
    let (Some(stsc), Some(offsets)) = (stsc, stco.or(co64)) else { return fail("incomplete sample table") };
    let is64 = stco.is_none();

    let count;
    let mut sizes: Vec<u64> = Vec::new();
    let mut fixed = 0u64;
    if let Some(z) = stsz {
        need(&z, 12)?;
        fixed = be(b, z.data + 4, 4);
        count = u32_at(b, z.data + 8);
        if fixed == 0 {
            need(&z, 12 + 4 * count)?;
            sizes = (0..count).map(|i| be(b, z.data + 12 + 4 * i, 4)).collect();
        }
    } else if let Some(z) = stz2 {
        need(&z, 12)?;
        let field = b[z.data + 7];
        count = u32_at(b, z.data + 8);
        if ![4, 8, 16].contains(&field) {
            return fail("bad stz2 field size");
        }
        need(&z, 12 + (usize::from(field) * count).div_ceil(8))?;
        let at = z.data + 12;
        sizes = (0..count)
            .map(|i| match field {
                16 => be(b, at + 2 * i, 2),
                8 => u64::from(b[at + i]),
                _ => u64::from(if i % 2 == 1 { b[at + (i >> 1)] & 15 } else { b[at + (i >> 1)] >> 4 }),
            })
            .collect();
    } else {
        return fail("incomplete sample table");
    }
    let size_of = |i: usize| if fixed != 0 { fixed } else { sizes[i] };

    need(&stsc, 8)?;
    let runs = u32_at(b, stsc.data + 4);
    need(&stsc, 8 + 12 * runs)?;
    need(&offsets, 8)?;
    let chunks = u32_at(b, offsets.data + 4);
    need(&offsets, 8 + if is64 { 8 } else { 4 } * chunks)?;
    let chunk_offset = |c: usize| if is64 { be(b, offsets.data + 8 + 8 * c, 8) } else { be(b, offsets.data + 8 + 4 * c, 4) };

    let mut out = Vec::new();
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
            let mut len = 0u64;
            for _ in 0..per_chunk {
                len += size_of(sample);
                sample += 1;
            }
            let off = chunk_offset(c - 1);
            if len != 0 {
                out.push((off as usize, off.saturating_add(len) as usize));
            }
        }
    }
    Ok(out)
}

/// Byte ranges of the kept tracks' samples in a movie fragment; trafs of removed tracks are blanked.
fn fragment_ranges(b: &mut [u8], moof: &Box, dropped: &HashSet<u32>, trex: &HashMap<u32, Box>, durations: &mut HashMap<u32, u64>) -> R<Vec<Range>> {
    let mut out = Vec::new();
    let mut prev_end = moof.start as i64;
    let mut first_traf = true;
    for traf in boxes(b, moof.data, moof.end)? {
        if traf.is(b"mfhd") {
            continue;
        }
        if !traf.is(b"traf") {
            blank(b, &traf);
            continue;
        }
        let kids = boxes(b, traf.data, traf.end)?;
        let Some(tfhd) = kids.iter().find(|k| k.is(b"tfhd")).copied() else { return fail("traf without tfhd") };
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
            for _ in 0..n {
                let mut r = q;
                if tf & 0x100 != 0 {
                    duration = duration.saturating_add(be(b, r, 4));
                    r += 4;
                } else {
                    duration = duration.saturating_add(def_duration);
                }
                len += if tf & 0x200 != 0 { be(b, r, 4) } else { def_size };
                q += per;
            }
            if pos < 0 {
                return fail("negative sample offset");
            }
            if len != 0 {
                own.push((pos as usize, (pos as usize).saturating_add(len as usize)));
            }
            pos = pos.saturating_add(len as i64);
        }
        prev_end = pos;
        if dropped.contains(&id) {
            blank(b, &traf);
        } else {
            out.extend(own);
            let total = durations.entry(id).or_insert(0);
            *total = total.saturating_add(duration);
        }
    }
    Ok(out)
}

/// Zeroes every mdat byte outside `keep` (removed tracks' samples, padding, whatever a camera parked there).
fn zero_unreferenced(b: &mut [u8], mdats: &[Range], keep: &[Range]) {
    let mut sorted = keep.to_vec();
    sorted.sort_by_key(|r| r.0);
    for &(ms, me) in mdats {
        let mut p = ms;
        for &(s, e) in &sorted {
            if e <= p || s >= me {
                continue;
            }
            if s > p {
                b[p..s].fill(0);
            }
            p = p.max(e);
        }
        if p < me {
            b[p..me].fill(0);
        }
    }
}

/// Moves moov before the first mdat (ffmpeg's +faststart), shifting the chunk offsets of the kept tracks.
fn faststart(b: &mut Vec<u8>, top: &[Box], moov: &Box, kept: &[&Mp4Track]) -> R<Vec<u8>> {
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
        for bx in boxes(b, stbl.data, stbl.end)? {
            let is64 = bx.is(b"co64");
            if !is64 && !bx.is(b"stco") {
                continue;
            }
            need(&bx, 8)?;
            let n = u32_at(b, bx.data + 4);
            need(&bx, 8 + n * if is64 { 8 } else { 4 })?;
            for i in 0..n {
                let src = bx.data + 8 + i * if is64 { 8 } else { 4 };
                let rel = src - moov.start;
                let off = be(b, src, if is64 { 8 } else { 4 }) as usize;
                let next = if off >= from && off < moov.start { off + shift } else { off };
                if is64 {
                    moved[rel..rel + 8].copy_from_slice(&(next as u64).to_be_bytes());
                } else if next > 0xffff_ffff {
                    return Ok(std::mem::take(b)); // would need co64: keep the original layout
                } else {
                    moved[rel..rel + 4].copy_from_slice(&(next as u32).to_be_bytes());
                }
            }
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
const SEGMENT_KEEP: [u32; 7] = [SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, VOID, CRC32];
const DOC_TYPE: u32 = 0x4282;
const SEEK: u32 = 0x4dbb;
const SEEK_ID: u32 = 0x53ab;
const TIMESTAMP_SCALE: u32 = 0x2a_d7b1;
const DURATION: u32 = 0x4489;
const MUXING_APP: u32 = 0x4d80;
const WRITING_APP: u32 = 0x5741;
const TRACK_ENTRY: u32 = 0xae;
const TRACK_NUMBER: u32 = 0xd7;
const TRACK_TYPE: u32 = 0x83;
const TRACK_NAME: u32 = 0x536e;
const CODEC_NAME: u32 = 0x25_8688;
const SIMPLE_BLOCK: u32 = 0xa3;
const BLOCK_GROUP: u32 = 0xa0;
const BLOCK: u32 = 0xa1;
/// Info children kept as they are (everything else, DateUTC, Title, SegmentUUID, file names, family, is voided).
const INFO_KEEP: [u32; 4] = [TIMESTAMP_SCALE, DURATION, VOID, CRC32];
const CLUSTER_KEEP: [u32; 9] = [0xe7, 0x5854, 0xa7, 0xab, SIMPLE_BLOCK, BLOCK_GROUP, 0xaf, VOID, CRC32];
/// What can follow an unknown-size Cluster: any segment-level element, or a new EBML header / segment.
const CLUSTER_ENDS: [u32; 10] = [SEEKHEAD, INFO, TRACKS, CLUSTER, CUES, 0x1254_c367, 0x1043_a770, 0x1941_a469, EBML, SEGMENT];
const SEGMENT_ENDS: [u32; 2] = [EBML, SEGMENT];

/// An element: `end` is None while its size is "unknown" (live-recorded files: Segment and Cluster only).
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

/// One element; an unknown size comes back as `end == usize::MAX`.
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
fn elements(b: &[u8], from: usize, to: usize, stop: Option<&[u32]>) -> R<(Vec<El>, usize)> {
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
            el.end = elements(b, el.data, to, Some(&CLUSTER_ENDS))?.1;
        }
        list.push(el);
        p = el.end;
    }
    Ok((list, p))
}

fn kids(b: &[u8], el: &El) -> R<Vec<El>> {
    Ok(elements(b, el.data, el.end, None)?.0)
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
fn master(b: &mut [u8], el: &El, f: impl FnOnce(&mut [u8], &[El]) -> R<()>) -> R<()> {
    let before = b[el.data..el.end].to_vec();
    let list = kids(b, el)?;
    f(b, &list)?;
    if before[..] != b[el.data..el.end] {
        for k in list.iter().filter(|k| k.id == CRC32) {
            void_out(b, k);
        }
    }
    Ok(())
}

fn strip_matroska(b: &mut [u8]) -> R<VideoReport> {
    let len = b.len();
    let header = element(b, 0, len)?;
    if header.id != EBML || header.end == usize::MAX {
        return fail("no EBML header");
    }
    let doc = match kids(b, &header)?.iter().find(|e| e.id == DOC_TYPE) {
        Some(d) => String::from_utf8_lossy(&b[d.data..d.end]).trim_end_matches('\0').to_string(),
        None => "matroska".to_string(),
    };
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
            let (list, end) = elements(b, el.data, if unknown { len } else { el.end }, if unknown { Some(&SEGMENT_ENDS[..]) } else { None })?;
            el.end = end;
            let seg = strip_segment(b, &list)?;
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

fn strip_segment(b: &mut [u8], list: &[El]) -> R<(Vec<VideoTrack>, Option<f64>, usize)> {
    let mut tracks = Vec::new();
    let mut dropped: HashSet<u64> = HashSet::new();
    let mut duration: Option<f64> = None;
    let mut scale = 1_000_000u64;
    let mut clusters = 0;
    // Tracks first: the clusters need to know which track numbers are removed.
    for el in list.iter().filter(|e| e.id == TRACKS) {
        master(b, el, |b, entries| {
            for k in entries {
                if k.id == VOID {
                    wipe(b, k);
                } else if k.id == TRACK_ENTRY {
                    let (mut num, mut kind) = (0, 0);
                    master(b, k, |b, fields| {
                        for f in fields {
                            match f.id {
                                TRACK_NUMBER => num = uint(b, f)?,
                                TRACK_TYPE => kind = uint(b, f)?,
                                TRACK_NAME | CODEC_NAME => void_out(b, f),
                                VOID => wipe(b, f),
                                _ => {}
                            }
                        }
                        Ok(())
                    })?;
                    match kind {
                        1 => tracks.push(VideoTrack { kind: TrackKind::Video, duration_sec: None }),
                        2 => tracks.push(VideoTrack { kind: TrackKind::Audio, duration_sec: None }),
                        _ => {
                            dropped.insert(num);
                            void_out(b, k);
                        }
                    }
                } else if k.id != CRC32 {
                    void_out(b, k);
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
            master(b, el, |b, fields| {
                for k in fields {
                    match k.id {
                        TIMESTAMP_SCALE => scale = Some(uint(b, k)?).filter(|s| *s != 0).unwrap_or(scale),
                        DURATION => {
                            duration = match k.end - k.data {
                                8 => Some(f64::from_be_bytes(b[k.data..k.end].try_into().unwrap())),
                                4 => Some(f64::from(f32::from_be_bytes(b[k.data..k.end].try_into().unwrap()))),
                                _ => None,
                            }
                        }
                        MUXING_APP | WRITING_APP | VOID => wipe(b, k),
                        id if !INFO_KEEP.contains(&id) => void_out(b, k),
                        _ => {}
                    }
                }
                Ok(())
            })?;
        } else if el.id == SEEKHEAD {
            master(b, el, |b, entries| {
                for k in entries {
                    if k.id == VOID {
                        wipe(b, k);
                    } else if k.id == SEEK {
                        let target = kids(b, k)?.into_iter().find(|f| f.id == SEEK_ID);
                        let id = match target {
                            Some(t) if (1..=4).contains(&(t.end - t.data)) => be(b, t.data, t.end - t.data) as u32,
                            _ => 0,
                        };
                        if !SEGMENT_KEEP.contains(&id) || id == VOID || id == CRC32 {
                            void_out(b, k);
                        }
                    } else if k.id != CRC32 {
                        void_out(b, k);
                    }
                }
                Ok(())
            })?;
        } else if el.id == CLUSTER {
            clusters += 1;
            master(b, el, |b, blocks| {
                for k in blocks {
                    if k.id == VOID {
                        wipe(b, k);
                    } else if !CLUSTER_KEEP.contains(&k.id) {
                        void_out(b, k);
                    } else if k.id == SIMPLE_BLOCK || k.id == BLOCK_GROUP {
                        let block = if k.id == SIMPLE_BLOCK { Some(*k) } else { kids(b, k)?.into_iter().find(|f| f.id == BLOCK) };
                        let Some(block) = block else { return fail("block group without a block") };
                        if dropped.contains(&vint(b, block.data, block.end, 8)?.value) {
                            void_out(b, k);
                        }
                    }
                }
                Ok(())
            })?;
        }
    }
    Ok((tracks, duration.map(|d| d * scale as f64 / 1e9), clusters))
}
