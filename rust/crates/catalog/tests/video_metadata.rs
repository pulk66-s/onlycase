//! # Feature: video metadata stripping
//!
//! Uploaded videos lose their metadata before they are stored, without re-encoding: GPS (©xyz, QuickTime location
//! keys, XMP), device make/model, creation dates (mvhd/tkhd/mdhd, Matroska DateUTC), encoder and muxer names, titles,
//! comments, and every track that is neither video nor audio (subtitles, timed metadata, chapters). MP4s are moved to
//! "faststart" (moov first). A file that can't be fully parsed is refused, never stored.
//!
//! ## What is tested
//! `catalog::video_metadata` (src/video_metadata.rs): every test of `src/server/video-metadata.test.ts` but the
//! GStreamer playback check (the TS side runs it when GStreamer is installed): secrets gone, same size, video track of
//! the same duration, dates zeroed, subtitle track removed, moov before the media data, idempotent, and the same output
//! bytes as the TypeScript (sha256 digests in test/fixtures/video/stripped.sha256.json); damaged files refused; uploads
//! store the cleaned bytes, and a damaged upload is INVALID_IMAGE with nothing written.
//!
//! ## How
//! The fixtures of test/fixtures/video (2 s GStreamer videos with known tags, see make-fixtures.sh); outputs walked
//! again with a small independent box reader.

mod common;

use catalog::storage::{self, Kind, Size};
use catalog::video_metadata::{strip_video_metadata, strip_video_metadata_with, Limits, TrackKind};
use common::*;
use platform::ErrorCode;
use sha2::{Digest, Sha256};

const NAMES: [&str; 5] = ["meta.mov", "faststart.mov", "frag.mov", "meta.webm", "flac.mkv"];
const SECRETS: [&str; 18] = [
    "SecretTitle", "JaneDoe", "PrivateComment", "SecretEncoder", "AppleSecret", "iPhoneSecret", "48.8584", "2.2945", "SECRET-TRACK-TEXT",
    "com.apple.quicktime", "xmpmeta", "GStreamer", "VideoHandler", "SoundHandler", "2024-05-01", "Xiph.Org", "libVorbis", "libFLAC",
];

fn dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/video")
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(dir().join(name)).unwrap()
}

fn contains(hay: &[u8], needle: &str) -> bool {
    hay.windows(needle.len()).any(|w| w == needle.as_bytes())
}

/// Top-level box types, mvhd/tkhd/mdhd dates and mdia handler types.
fn mp4_facts(b: &[u8]) -> (Vec<String>, Vec<u32>, Vec<String>) {
    fn walk(b: &[u8], from: usize, to: usize, depth: usize, out: &mut (Vec<String>, Vec<u32>, Vec<String>)) {
        let mut p = from;
        while p + 8 <= to {
            let size = match u32::from_be_bytes(b[p..p + 4].try_into().unwrap()) as usize {
                0 => to - p,
                s => s,
            };
            let kind = String::from_utf8_lossy(&b[p + 4..p + 8]).to_string();
            let at = |o: usize| u32::from_be_bytes(b[p + o..p + o + 4].try_into().unwrap());
            if depth == 0 {
                out.0.push(kind.clone());
            }
            if ["mvhd", "tkhd", "mdhd"].contains(&kind.as_str()) {
                out.1.extend([at(12), at(16)]);
            }
            if kind == "hdlr" && depth == 3 {
                out.2.push(String::from_utf8_lossy(&b[p + 16..p + 20]).to_string());
            }
            if ["moov", "trak", "mdia"].contains(&kind.as_str()) {
                walk(b, p + 8, p + size, depth + 1, out);
            }
            p += size;
        }
    }
    let mut out = (Vec::new(), Vec::new(), Vec::new());
    walk(b, 0, b.len(), 0, &mut out);
    out
}

/// Port of "removes every identifying tag from <fixture> and keeps the video", for the four fixtures.
#[test]
fn every_identifying_tag_is_removed_and_the_video_kept() {
    let golden: serde_json::Value = serde_json::from_slice(&std::fs::read(dir().join("stripped.sha256.json")).unwrap()).unwrap();
    for name in NAMES {
        let input = fixture(name);
        for s in &SECRETS[..3] {
            assert!(contains(&input, s), "{s} in {name}");
        }
        let r = strip_video_metadata(&input).unwrap();
        assert!(r.changed, "{name}");
        for s in SECRETS {
            assert!(!contains(&r.output, s), "{s} left in {name}");
        }
        assert_eq!(r.output.len(), input.len());
        let video = r.report.tracks.iter().find(|t| t.kind == TrackKind::Video).unwrap();
        assert!((video.duration_sec.unwrap() - 2.0).abs() < 0.01, "{name}: {:?}", video.duration_sec);

        let again = strip_video_metadata(&r.output).unwrap();
        assert!(!again.changed, "{name} is not idempotent");
        assert_eq!(again.output, r.output);
        assert_eq!(again.report, r.report);
        assert_eq!(hex::encode(Sha256::digest(&r.output)), golden[name].as_str().unwrap(), "{name}: not the TypeScript bytes");

        if name.ends_with(".mov") {
            let (top, dates, mut handlers) = mp4_facts(&r.output);
            assert!(dates.iter().all(|d| *d == 0), "{name}: {dates:?}");
            handlers.sort();
            assert_eq!(handlers, ["soun", "vide"]);
            let media = if name == "frag.mov" { "moof" } else { "mdat" };
            let pos = |t: &str| top.iter().position(|x| x == t).unwrap();
            assert!(pos("moov") < pos(media), "{name}: {top:?}");
            assert_eq!(r.report.tracks.iter().map(|t| t.kind).collect::<Vec<_>>(), [TrackKind::Video, TrackKind::Audio]);
        }
    }
}

/// `synthetic()` of test/fixtures/video/synthetic.ts: a JPEG video track and a FLAC audio track whose `dfLa` has
/// VORBIS_COMMENT and PICTURE blocks, a `wave` with an unknown child, a compressor name and an unknown video extension.
fn synthetic_mp4(encrypted: bool) -> Vec<u8> {
    fn sbx(kind: &str, parts: &[&[u8]]) -> Vec<u8> {
        bx(kind, parts)
    }
    fn flac_block(last: bool, kind: u8, body: &[u8]) -> Vec<u8> {
        let n = body.len();
        [&[(if last { 0x80 } else { 0 }) | kind, (n >> 16) as u8, (n >> 8) as u8, n as u8][..], body].concat()
    }
    fn trak(id: u32, handler: &[u8; 4], entry: &[u8], chunk_offset: u32) -> Vec<u8> {
        let mut tkhd = vec![0; 80];
        tkhd[8..12].copy_from_slice(&id.to_be_bytes());
        let mut mdhd = vec![0; 20];
        mdhd[8..12].copy_from_slice(&1000u32.to_be_bytes());
        mdhd[12..16].copy_from_slice(&2000u32.to_be_bytes());
        let stbl = sbx(
            "stbl",
            &[
                &full("stsd", &[&u32b(1), entry]),
                &full("stts", &[&u32b(1), &u32b(1), &u32b(2000)]),
                &full("stsz", &[&u32b(4), &u32b(1)]),
                &full("stsc", &[&u32b(1), &u32b(1), &u32b(1), &u32b(1)]),
                &full("stco", &[&u32b(1), &u32b(chunk_offset)]),
            ],
        );
        let vide = handler == b"vide";
        let url = bx("url ", &[&u32b(1)]);
        let minf = sbx("minf", &[&full(if vide { "vmhd" } else { "smhd" }, &[&vec![0; if vide { 8 } else { 4 }]]), &sbx("dinf", &[&full("dref", &[&u32b(1), &url])]), &stbl]);
        sbx("trak", &[&full("tkhd", &[&tkhd]), &sbx("mdia", &[&full("mdhd", &[&mdhd]), &full("hdlr", &[&u32b(0), handler, &[0; 12]]), &minf])])
    }
    let ftyp = bx("ftyp", &[b"isom", &[0; 4], b"isom"]);
    let mut visual = vec![0u8; 78];
    visual[6..8].copy_from_slice(&1u16.to_be_bytes());
    visual[24..26].copy_from_slice(&64u16.to_be_bytes());
    visual[26..28].copy_from_slice(&48u16.to_be_bytes());
    visual[43..59].copy_from_slice(b"CompressorSecret");
    let video = bx("jpeg", &[&visual, &bx("pasp", &[&u32b(1), &u32b(1)]), &bx("junk", &[b"VisualSecret"])]);
    let mut sound = vec![0u8; 28];
    sound[6..8].copy_from_slice(&1u16.to_be_bytes());
    sound[16..18].copy_from_slice(&1u16.to_be_bytes());
    sound[18..20].copy_from_slice(&16u16.to_be_bytes());
    sound[24..28].copy_from_slice(&(44100u32 * 65536).to_be_bytes());
    let streaminfo: Vec<u8> = (0..34u32).map(|i| ((i * 7 + 3) & 255) as u8).collect();
    let flac = [flac_block(false, 0, &streaminfo), flac_block(false, 4, b"....reference libFLAC....TITLE=FlacSecret"), flac_block(true, 6, b"PictureSecret-image-bytes")].concat();
    let wave = bx("wave", &[&bx("frma", &[b"fLaC"]), &bx("junk", &[b"WaveSecret"]), &[0, 0, 0, 8, 0, 0, 0, 0]]);
    let sinf = if encrypted { bx("sinf", &[&bx("frma", &[b"fLaC"])]) } else { Vec::new() };
    let audio = bx("fLaC", &[&sound, &full("dfLa", &[&flac]), &wave, &sinf]);
    let moov_for = |offset: u32| bx("moov", &[&full("mvhd", &[&[0; 96]]), &trak(1, b"vide", &video, offset), &trak(2, b"soun", &audio, offset + 4)]);
    let head = (ftyp.len() + moov_for(0).len() + 8) as u32;
    [ftyp, moov_for(head), bx("mdat", &[&[1, 2, 3, 4, 5, 6, 7, 8]])].concat()
}

/// Port of "keeps only STREAMINFO of FLAC metadata, walks `wave`, blanks sample-entry names and extensions, refuses encryption".
#[test]
fn flac_tags_wave_and_sample_entry_extensions_are_blanked() {
    let golden: serde_json::Value = serde_json::from_slice(&std::fs::read(dir().join("stripped.sha256.json")).unwrap()).unwrap();
    let input = synthetic_mp4(false);
    let secrets = ["FlacSecret", "PictureSecret", "libFLAC", "WaveSecret", "VisualSecret", "CompressorSecret"];
    for s in secrets {
        assert!(contains(&input, s), "{s}");
    }
    let r = strip_video_metadata(&input).unwrap();
    for s in secrets {
        assert!(!contains(&r.output, s), "{s} left");
    }
    let streaminfo: Vec<u8> = (0..34u32).map(|i| ((i * 7 + 3) & 255) as u8).collect();
    let at = r.output.windows(34).position(|w| w == streaminfo).unwrap();
    assert_eq!((r.output[at - 4], r.output[at + 34], r.output[at + 34 + 4 + 41]), (0, 1, 0x81));
    assert!(!strip_video_metadata(&r.output).unwrap().changed);
    assert_eq!(hex::encode(Sha256::digest(&r.output)), golden["synthetic"].as_str().unwrap(), "not the TypeScript bytes");
    assert_eq!(strip_video_metadata(&synthetic_mp4(true)).unwrap_err().0, "encrypted media is not supported");
}

/// Port of "refuses damaged, truncated or foreign files".
#[test]
fn damaged_truncated_or_foreign_files_are_refused() {
    let mov = fixture("meta.mov");
    let webm = fixture("meta.webm");
    let mut broken = mov.clone();
    broken[20..24].copy_from_slice(&0xffff_fff0u32.to_be_bytes());
    let mut no_video = webm.clone();
    let at = webm.windows(3).position(|w| w == [0x83, 0x81, 0x01]).unwrap();
    no_video[at + 2] = 0x11;
    let mut garbage = mov[..20].to_vec();
    garbage.extend_from_slice(b"garbage!");
    let cases: Vec<Vec<u8>> = vec![mov[..30_000].to_vec(), broken, webm[..5_000].to_vec(), no_video, garbage, b"\x1a\x45\xdf\xa3 not really".to_vec()];
    for (i, c) in cases.iter().enumerate() {
        assert!(strip_video_metadata(c).is_err(), "case {i} accepted");
    }
}

/// Seeded fuzzing (30 s cap): mutated and truncated fixtures never panic (a panic in the upload's blocking task would
/// be a 500, not a 400), every outcome is a clean result or an error, quickly, and a result is always idempotent.
#[test]
fn mutated_files_never_panic() {
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut rand = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let stop_at = std::time::Instant::now() + std::time::Duration::from_secs(30);
    for name in NAMES {
        let input = fixture(name);
        for cut in (0..input.len()).step_by(97) {
            let _ = strip_video_metadata(&input[..cut]);
        }
        for i in 0..1500 {
            if std::time::Instant::now() > stop_at {
                break;
            }
            let mut m = input.clone();
            for _ in 0..1 + rand() % 4 {
                let at = (rand() % m.len() as u64) as usize;
                m[at] = rand() as u8;
            }
            let t = std::time::Instant::now();
            if let Ok(r) = strip_video_metadata(&m) {
                assert!(!strip_video_metadata(&r.output).unwrap().changed, "{name}: not idempotent after a mutation");
            }
            assert!(t.elapsed() < std::time::Duration::from_secs(1), "{name} #{i} took {:?}", t.elapsed());
        }
    }
}

// ---------------------------------------------------------------- hostile inputs (security review)

fn u32b(n: u32) -> Vec<u8> {
    n.to_be_bytes().to_vec()
}

fn bx(kind: &str, parts: &[&[u8]]) -> Vec<u8> {
    let body = parts.concat();
    [u32b(body.len() as u32 + 8), kind.as_bytes().to_vec(), body].concat()
}

fn full(kind: &str, parts: &[&[u8]]) -> Vec<u8> {
    let mut all: Vec<&[u8]> = vec![&[0, 0, 0, 0]];
    all.extend_from_slice(parts);
    bx(kind, &all)
}

fn trak(id: u32, stbl: &[u8]) -> Vec<u8> {
    let mut tk = vec![0; 80];
    tk[8..12].copy_from_slice(&id.to_be_bytes());
    let mut md = vec![0; 20];
    md[8..12].copy_from_slice(&1000u32.to_be_bytes());
    let hdlr = full("hdlr", &[&[0; 4], b"vide", &[0; 12]]);
    bx("trak", &[&full("tkhd", &[&tk]), &bx("mdia", &[&full("mdhd", &[&md]), &hdlr, &bx("minf", &[stbl])])])
}

fn chunk_offsets(n: usize, offset: impl Fn(usize) -> u32) -> Vec<u8> {
    let mut stco = vec![0; 8 + 4 * n];
    stco[4..8].copy_from_slice(&(n as u32).to_be_bytes());
    for i in 0..n {
        stco[8 + 4 * i..12 + 4 * i].copy_from_slice(&offset(i).to_be_bytes());
    }
    stco
}

/// `n` one-byte samples, one per chunk, at the offsets of `stco`.
fn one_byte_samples(n: usize, stco: &[u8]) -> Vec<u8> {
    bx("stbl", &[&full("stsz", &[&u32b(1), &u32b(n as u32)]), &full("stsc", &[&u32b(1), &u32b(1), &u32b(1), &u32b(1)]), &bx("stco", &[stco])])
}

fn ebml_el(id: &[u8], d: &[u8]) -> Vec<u8> {
    let mut size = vec![1, 0, 0, 0, 0, 0, 0, 0];
    size[2..8].copy_from_slice(&(d.len() as u64).to_be_bytes()[2..8]);
    [id, &size, d].concat()
}

fn mkv(clusters: usize, voids_per_cluster: usize) -> Vec<u8> {
    let header = ebml_el(&[0x1a, 0x45, 0xdf, 0xa3], &ebml_el(&[0x42, 0x82], b"webm"));
    let tracks = ebml_el(&[0x16, 0x54, 0xae, 0x6b], &ebml_el(&[0xae], &[ebml_el(&[0xd7], &[1]), ebml_el(&[0x83], &[1])].concat()));
    let cluster = ebml_el(&[0x1f, 0x43, 0xb6, 0x75], &[0xec, 0x80].repeat(voids_per_cluster));
    let mut seg = tracks;
    for _ in 0..clusters {
        seg.extend_from_slice(&cluster);
    }
    [header, ebml_el(&[0x18, 0x53, 0x80, 0x67], &seg)].concat()
}

/// The hostile inputs of `test/fixtures/video/dos.ts`, built the same way.
fn dos_inputs() -> Vec<(&'static str, Vec<u8>)> {
    let ftyp = bx("ftyp", &[b"isom", &[0; 4], b"isom"]);
    let mvhd = full("mvhd", &[&[0; 96]]);
    let mut out = Vec::new();

    let stbl = bx("stbl", &[&full("stsz", &[&u32b(1), &u32b(0xffff_ffff)]), &full("stsc", &[&u32b(1), &u32b(1), &u32b(0xffff_ffff), &u32b(1)]), &full("stco", &[&u32b(1), &u32b(0)])]);
    let traks: Vec<u8> = (1..=16).flat_map(|i| trak(i, &stbl)).collect();
    out.push(("stsz fixed size, 2^32 samples x16 tracks", [ftyp.clone(), bx("moov", &[&mvhd, &traks]), bx("mdat", &[&[0; 16]])].concat()));

    let stbl = bx("stbl", &[&full("stsz", &[&u32b(0), &u32b(0)]), &full("stsc", &[&u32b(0)]), &full("stco", &[&u32b(0)])]);
    let trun = full("trun", &[&u32b(0xffff_ffff)]);
    let tfhd = [u32b(20), b"tfhd".to_vec(), u32b(0x10), u32b(1), u32b(0)].concat();
    let moof = bx("moof", &[&full("mfhd", &[&u32b(1)]), &bx("traf", &[&tfhd, &trun.repeat(8)])]);
    let moov = bx("moov", &[&mvhd, &trak(1, &stbl), &bx("mvex", &[&full("trex", &[&u32b(1), &[0; 16]])])]);
    out.push(("trun of 2^32 samples x8", [ftyp.clone(), moov, moof, bx("mdat", &[&[0; 16]])].concat()));

    let n = 160_000;
    let moov_len = bx("moov", &[&mvhd, &trak(1, &one_byte_samples(n, &chunk_offsets(n, |_| 0)))]).len();
    let first = ftyp.len() + moov_len;
    let stco = chunk_offsets(n, |i| (first + 9 * i + 8) as u32);
    let mut mdats = Vec::with_capacity(9 * n);
    for _ in 0..n {
        mdats.extend_from_slice(&[0, 0, 0, 9, b'm', b'd', b'a', b't', 0]);
    }
    out.push(("160k chunks in 160k mdats", [ftyp.clone(), bx("moov", &[&mvhd, &trak(1, &one_byte_samples(n, &stco))]), mdats].concat()));

    let n = 1_500_000;
    let moov_len = bx("moov", &[&mvhd, &trak(1, &one_byte_samples(n, &chunk_offsets(n, |_| 0)))]).len();
    let data = ftyp.len() + moov_len + 8;
    let stco = chunk_offsets(n, |i| (data + 2 * (n - 1 - i)) as u32);
    out.push(("1.5M scattered samples listed backwards", [ftyp.clone(), bx("moov", &[&mvhd, &trak(1, &one_byte_samples(n, &stco))]), bx("mdat", &[&vec![0; 2 * n]])].concat()));

    let mut tiny = ftyp.clone();
    for _ in 0..6_500_000 {
        tiny.extend_from_slice(&[0, 0, 0, 8, b'f', b'r', b'e', b'e']);
    }
    out.push(("6.5M tiny top-level boxes", tiny));

    let bytes = 50_000_000usize;
    let stbl = bx("stbl", &[&full("stz2", &[&[0, 0, 0, 4], &u32b((bytes * 2) as u32), &vec![0; bytes]]), &full("stsc", &[&u32b(0)]), &full("stco", &[&u32b(0)])]);
    out.push(("50 MB 4-bit stz2", [ftyp.clone(), bx("moov", &[&mvhd, &trak(1, &stbl)]), bx("mdat", &[&[0; 16]])].concat()));

    out.push(("many elements: 26M Voids in one cluster", mkv(1, 26_000_000)));
    out.push(("25M Voids over 250 clusters", mkv(250, 100_000)));
    out
}

/// Each hostile input of the security review is refused, or cleaned, in under a second.
#[test]
fn hostile_inputs_are_refused_fast() {
    for (name, input) in dos_inputs() {
        let t = std::time::Instant::now();
        let r = strip_video_metadata(&input);
        let took = t.elapsed();
        println!("{name}: {} bytes, {took:?}, {}", input.len(), r.as_ref().map_or_else(|e| format!("refused: {e}"), |_| "ok".to_string()));
        assert!(took < std::time::Duration::from_secs(1), "{name} took {took:?}");
    }
}

/// The cooperative time budget stops a long parse.
#[test]
fn the_time_budget_stops_a_long_parse() {
    let (_, input) = dos_inputs().into_iter().find(|(n, _)| n.starts_with("1.5M")).unwrap();
    let err = strip_video_metadata_with(&input, Limits { time: std::time::Duration::ZERO, ..Limits::default() }).unwrap_err();
    assert_eq!(err.0, "time budget exceeded");
}

/// Port of "stores the cleaned file, never the original".
#[tokio::test]
async fn uploads_store_the_cleaned_file() {
    let ctx = setup().await;
    let key = storage::save_image(&ctx.p, fixture("meta.mov"), Kind::Photo).await.unwrap();
    assert!(key.starts_with("photos/") && key.ends_with(".mp4"));
    let stored = storage::read_image(&ctx.p, &key, Size::Full).await.unwrap();
    assert_eq!(stored, strip_video_metadata(&fixture("meta.mov")).unwrap().output);
    let w = storage::save_image(&ctx.p, fixture("meta.webm"), Kind::Photo).await.unwrap();
    assert!(w.ends_with(".webm"));
    assert!(!contains(&storage::read_image(&ctx.p, &w, Size::Full).await.unwrap(), "SecretTitle"));
}

/// Port of "refuses a damaged video with INVALID_IMAGE and writes nothing".
#[tokio::test]
async fn a_damaged_upload_is_refused_and_nothing_is_written() {
    let ctx = setup().await;
    let photos = std::path::PathBuf::from(ctx.p.settings.storage_dir()).join("photos");
    let listing = || std::fs::read_dir(&photos).map(|d| d.count()).unwrap_or(0);
    let before = listing();
    let err = storage::save_image(&ctx.p, fixture("meta.mov")[..30_000].to_vec(), Kind::Photo).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_IMAGE), "Unreadable or damaged video: upload a valid MP4 or WebM file.".into()));
    let mut bare = vec![0, 0, 0, 24];
    bare.extend_from_slice(b"ftypisom");
    bare.extend_from_slice(&[0; 32]);
    assert_eq!(storage::save_image(&ctx.p, bare, Kind::Photo).await.unwrap_err().code(), Some(ErrorCode::INVALID_IMAGE));
    assert_eq!(listing(), before);
}
