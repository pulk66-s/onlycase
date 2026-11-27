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
use catalog::video_metadata::{strip_video_metadata, TrackKind};
use common::*;
use platform::ErrorCode;
use sha2::{Digest, Sha256};

const NAMES: [&str; 4] = ["meta.mov", "faststart.mov", "frag.mov", "meta.webm"];
const SECRETS: [&str; 15] = [
    "SecretTitle", "JaneDoe", "PrivateComment", "SecretEncoder", "AppleSecret", "iPhoneSecret", "48.8584", "2.2945", "SECRET-TRACK-TEXT",
    "com.apple.quicktime", "xmpmeta", "GStreamer", "VideoHandler", "SoundHandler", "2024-05-01",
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
        for s in &SECRETS[..4] {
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

/// Mutated and truncated fixtures never panic (a panic in the upload's blocking task would be a 500, not a 400):
/// every outcome is a clean result or an error, and a result is always idempotent.
#[test]
fn mutated_files_never_panic() {
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut rand = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for name in NAMES {
        let input = fixture(name);
        for cut in (0..input.len()).step_by(97) {
            let _ = strip_video_metadata(&input[..cut]);
        }
        for _ in 0..1500 {
            let mut m = input.clone();
            for _ in 0..1 + rand() % 4 {
                let at = (rand() % m.len() as u64) as usize;
                m[at] = rand() as u8;
            }
            if let Ok(r) = strip_video_metadata(&m) {
                assert!(!strip_video_metadata(&r.output).unwrap().changed, "{name}: not idempotent after a mutation");
            }
        }
    }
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
