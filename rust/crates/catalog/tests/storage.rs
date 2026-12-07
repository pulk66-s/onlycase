//! # Feature: private media storage
//!
//! Uploads live in `STORAGE_DIR`, outside anything served directly, under keys nobody can guess
//! (`photos|covers/<32 hex>.webp|mp4|webm`, `attachments/<32 hex>.webp|zip`). Images are re-encoded as WebP (which
//! strips EXIF/GPS metadata) and shrunk to fit a box, never enlarged; animated GIF/WebP photos stay animated; videos are
//! stripped of their metadata (see `video_metadata.rs`) and read by ranges; covers are still images only. Each photo gets a grid thumbnail, and a teaser
//! whose bottom part is blurred before encoding so the file holds nothing more than it shows. Feature-request
//! attachments are images (re-encoded) or zips (kept, never opened). Files are private to the service (mode 0600).
//!
//! ## What is tested
//! `catalog::storage` (src/storage.rs): every test of `src/server/storage.test.ts` and the storage parts of
//! `creator.test.ts` (animated GIF, MP4/WebM, cover refuses a video, blurred teaser), then sizes, limits and keys.
//!
//! ## How
//! A temporary `STORAGE_DIR` per test; images built with the `image` crate; outputs decoded back (frames counted with
//! libwebp, contrast measured as the standard deviation of grey levels).

mod common;

use std::os::unix::fs::PermissionsExt;

use catalog::storage::{self, Kind, Size};
use common::*;
use image::GenericImageView;
use platform::ErrorCode;

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/video").join(name)).unwrap()
}

/// A real (tiny) QuickTime video, already clean, padded with a zeroed top-level `free` box of `payload` bytes: uploads
/// are parsed and cleaned now, so random bytes behind an `ftyp` are refused.
fn mp4(payload: usize) -> Vec<u8> {
    let mut v = catalog::video_metadata::strip_video_metadata(&fixture("faststart.mov")).unwrap().output;
    let size = (payload + 8) as u32;
    v.extend_from_slice(&size.to_be_bytes());
    v.extend_from_slice(b"free");
    v.extend(std::iter::repeat_n(0, payload));
    v
}

fn webm() -> Vec<u8> {
    fixture("meta.webm")
}

fn dims(webp: &[u8]) -> (u32, u32) {
    image::load_from_memory_with_format(webp, image::ImageFormat::WebP).unwrap().dimensions()
}

fn frames(webp: &[u8]) -> usize {
    webp::AnimDecoder::new(webp).decode().unwrap().len()
}

fn gif(w: u16, h: u16, n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = image::codecs::gif::GifEncoder::new(&mut out);
        enc.set_repeat(image::codecs::gif::Repeat::Infinite).unwrap();
        for i in 0..n {
            let shade = if i % 2 == 0 { 30 } else { 200 };
            let frame = image::RgbaImage::from_pixel(u32::from(w), u32::from(h), image::Rgba([shade, shade, shade, 255]));
            enc.encode_frame(image::Frame::from_parts(frame, 0, 0, image::Delay::from_numer_denom_ms(100, 1))).unwrap();
        }
    }
    out
}

/// Port of "reads only the requested slice, clamped to the end of the file": an already clean video is stored unchanged.
#[tokio::test]
async fn video_byte_ranges_are_clamped_to_the_end_of_the_file() {
    let ctx = setup().await;
    let video = mp4(500);
    let key = storage::save_image(&ctx.p, video.clone(), Kind::Photo).await.unwrap();
    assert!(key.starts_with("photos/") && key.ends_with(".mp4"));
    assert_eq!(storage::stored_size(&ctx.p, &key).await.unwrap(), video.len() as u64);
    assert_eq!(storage::read_image_range(&ctx.p, &key, 100, 199).await.unwrap(), video[100..200]);
    let len = video.len() as u64;
    assert_eq!(storage::read_image_range(&ctx.p, &key, len - 10, len + 50).await.unwrap(), video[video.len() - 10..]);
    assert_eq!(storage::read_image(&ctx.p, &key, Size::Full).await.unwrap(), video);
    // No thumbnail for a video: the thumbnail size serves the original.
    assert_eq!(storage::read_image(&ctx.p, &key, Size::Thumb).await.unwrap(), video);
}

/// Port of "refuses keys outside the photo store": path traversal and unknown key shapes are NOT_FOUND.
#[tokio::test]
async fn keys_outside_the_store_are_refused() {
    let ctx = setup().await;
    assert_eq!(code(storage::stored_size(&ctx.p, "../.env").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(storage::read_image_range(&ctx.p, "photos/../../.env", 0, 10).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(storage::read_image(&ctx.p, "attachments/0123456789abcdef0123456789abcdef.webp", Size::Full).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(storage::read_attachment(&ctx.p, "photos/0123456789abcdef0123456789abcdef.webp").await), ErrorCode::NOT_FOUND);
    // A well-formed key that does not exist.
    assert_eq!(code(storage::read_image(&ctx.p, "photos/0123456789abcdef0123456789abcdef.webp", Size::Full).await), ErrorCode::NOT_FOUND);
    assert!(storage::is_stored_key("covers/0123456789abcdef0123456789abcdef.webm"));
    for bad in ["photos/0123456789ABCDEF0123456789abcdef.webp", "photos/abc.webp", "videos/0123456789abcdef0123456789abcdef.mp4", "photos/0123456789abcdef0123456789abcdef.png"] {
        assert!(!storage::is_stored_key(bad), "{bad}");
    }
}

/// Port of "accepts animated GIFs (kept animated) and MP4/WebM videos for photos, but not for covers".
#[tokio::test]
async fn animated_gifs_stay_animated_and_videos_are_photos_only() {
    let ctx = setup().await;
    let key = storage::save_image(&ctx.p, gif(40, 50, 2), Kind::Photo).await.unwrap();
    assert!(key.ends_with(".webp"));
    assert_eq!(frames(&storage::read_image(&ctx.p, &key, Size::Full).await.unwrap()), 2);
    // Its thumbnail is the first frame only.
    assert_eq!(dims(&storage::read_image(&ctx.p, &key, Size::Thumb).await.unwrap()), (40, 50));
    let w = storage::save_image(&ctx.p, webm(), Kind::Photo).await.unwrap();
    assert!(w.ends_with(".webm"));
    assert_eq!(storage::content_type_of(&w), "video/webm");
    let err = storage::save_image(&ctx.p, mp4(32), Kind::Cover).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_IMAGE), "Unreadable file: upload a JPEG, PNG, WebP or GIF image, or an MP4/WebM video.".into()));
    // A one-frame GIF is a still image.
    let still = storage::save_image(&ctx.p, gif(30, 30, 1), Kind::Photo).await.unwrap();
    assert!(webp::AnimDecoder::new(&storage::read_image(&ctx.p, &still, Size::Full).await.unwrap()).decode().map(|a| a.len()).unwrap_or(1) <= 1);
}

/// Photos fit 1600×2400, covers 1400×1400, thumbnails 420×560, never enlarged; output is WebP.
#[tokio::test]
async fn images_are_reencoded_and_shrunk_to_their_box() {
    let ctx = setup().await;
    let big = storage::save_image(&ctx.p, png_sized(3200, 2400, [10, 200, 30]), Kind::Photo).await.unwrap();
    let full = storage::read_image(&ctx.p, &big, Size::Full).await.unwrap();
    assert_eq!(&full[..4], b"RIFF");
    assert_eq!(dims(&full), (1600, 1200));
    assert_eq!(dims(&storage::read_image(&ctx.p, &big, Size::Thumb).await.unwrap()), (420, 315));
    let cover = storage::save_image(&ctx.p, png_sized(2000, 3000, [1, 2, 3]), Kind::Cover).await.unwrap();
    assert!(cover.starts_with("covers/"));
    assert_eq!(dims(&storage::read_image(&ctx.p, &cover, Size::Full).await.unwrap()), (933, 1400));
    let small = storage::save_image(&ctx.p, png(0), Kind::Photo).await.unwrap();
    assert_eq!(dims(&storage::read_image(&ctx.p, &small, Size::Full).await.unwrap()), (60, 80));
    // JPEG input works too.
    let mut jpeg = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(50, 40, image::Rgb([90, 90, 90])).write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
    storage::save_image(&ctx.p, jpeg.into_inner(), Kind::Photo).await.unwrap();
}

/// EXIF orientation is applied (the `rotate()` of sharp): a JPEG tagged "rotate 90°" comes out portrait.
#[tokio::test]
async fn exif_orientation_is_applied() {
    let ctx = setup().await;
    let mut jpeg = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(80, 40, image::Rgb([200, 10, 10])).write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
    let jpeg = jpeg.into_inner();
    // APP1 Exif segment with Orientation = 6 (rotate 90° clockwise), inserted after SOI.
    let tiff: [u8; 26] = [b'M', b'M', 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    let mut app1 = vec![0xff, 0xe1];
    let len = (2 + 6 + tiff.len()) as u16;
    app1.extend_from_slice(&len.to_be_bytes());
    app1.extend_from_slice(b"Exif\0\0");
    app1.extend_from_slice(&tiff);
    let tagged = [&jpeg[..2], &app1[..], &jpeg[2..]].concat();
    let key = storage::save_image(&ctx.p, tagged, Kind::Photo).await.unwrap();
    assert_eq!(dims(&storage::read_image(&ctx.p, &key, Size::Full).await.unwrap()), (40, 80));
}

/// Empty or oversized uploads are refused with the matching message (12 MB images, 50 MB videos).
#[tokio::test]
async fn size_limits() {
    let ctx = setup().await;
    let err = storage::save_image(&ctx.p, Vec::new(), Kind::Photo).await.unwrap_err();
    assert_eq!(err.message(), "Image is empty or too large (12 MB maximum).");
    let mut huge = png(0);
    huge.resize(storage::MAX_UPLOAD_BYTES + 1, 0);
    assert_eq!(storage::save_image(&ctx.p, huge, Kind::Photo).await.unwrap_err().message(), "Image is empty or too large (12 MB maximum).");
    let err = storage::save_image(&ctx.p, mp4(storage::MAX_VIDEO_BYTES), Kind::Photo).await.unwrap_err();
    assert_eq!(err.message(), "Video is empty or too large (50 MB maximum).");
    // Between 12 and 50 MB a video is fine.
    storage::save_image(&ctx.p, mp4(13 * 1024 * 1024), Kind::Photo).await.unwrap();
}

/// An image larger than 50 million pixels is refused (`limitInputPixels`).
#[tokio::test]
async fn the_pixel_limit_is_enforced() {
    let ctx = setup().await;
    // 8000 × 6251 = 50 008 000 pixels, a tiny file once PNG-compressed.
    let mut out = std::io::Cursor::new(Vec::new());
    image::GrayImage::new(8000, 6251).write_to(&mut out, image::ImageFormat::Png).unwrap();
    assert_eq!(code(storage::save_image(&ctx.p, out.into_inner(), Kind::Photo).await), ErrorCode::INVALID_IMAGE);
}

/// Port of "builds a small preview whose bottom half is blurred, distinct from the original".
#[tokio::test]
async fn the_teaser_is_small_with_its_bottom_blurred() {
    let ctx = setup().await;
    let (w, h) = (400u32, 600u32);
    let stripes = image::RgbImage::from_fn(w, h, |x, _| if (x / 4) % 2 == 1 { image::Rgb([255, 255, 255]) } else { image::Rgb([0, 0, 0]) });
    let mut png_bytes = std::io::Cursor::new(Vec::new());
    stripes.write_to(&mut png_bytes, image::ImageFormat::Png).unwrap();
    let key = storage::save_image(&ctx.p, png_bytes.into_inner(), Kind::Photo).await.unwrap();
    let preview = storage::read_image(&ctx.p, &key, Size::Preview).await.unwrap();
    let full = storage::read_image(&ctx.p, &key, Size::Full).await.unwrap();
    assert_ne!(preview, full);
    let img = image::load_from_memory(&preview).unwrap().to_luma8();
    let (pw, ph) = img.dimensions();
    assert!(pw <= 360 && ph <= 480);
    let stdev = |top: u32| {
        let band: Vec<f64> = (top..top + ph / 4).flat_map(|y| (0..pw).map(move |x| (x, y))).map(|(x, y)| f64::from(img.get_pixel(x, y)[0])).collect();
        let mean = band.iter().sum::<f64>() / band.len() as f64;
        (band.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / band.len() as f64).sqrt()
    };
    let crisp = stdev(0);
    assert!(crisp > 80.0, "{crisp}");
    assert!(stdev(ph - ph / 4) < crisp / 4.0);
    // Built once, then read back from disk.
    assert!(ctx.storage.path().join(key.replace(".webp", ".p.webp")).exists());
    assert_eq!(storage::read_image(&ctx.p, &key, Size::Preview).await.unwrap(), preview);
}

/// A thumbnail missing on disk (photo uploaded before thumbnails existed) is rebuilt once and kept.
#[tokio::test]
async fn missing_thumbnails_are_rebuilt() {
    let ctx = setup().await;
    let key = storage::save_image(&ctx.p, png_sized(900, 1200, [5, 5, 5]), Kind::Photo).await.unwrap();
    let thumb_path = ctx.storage.path().join(key.replace(".webp", ".t.webp"));
    std::fs::remove_file(&thumb_path).unwrap();
    assert_eq!(dims(&storage::read_image(&ctx.p, &key, Size::Thumb).await.unwrap()), (420, 560));
    assert!(thumb_path.exists());
}

/// Stored files are readable by the service only (mode 0600); deleting an image removes its thumbnail and teaser.
#[tokio::test]
async fn files_are_private_and_deleted_with_their_derivatives() {
    let ctx = setup().await;
    let key = storage::save_image(&ctx.p, png(1), Kind::Photo).await.unwrap();
    storage::read_image(&ctx.p, &key, Size::Preview).await.unwrap();
    let root = ctx.storage.path();
    let mode = std::fs::metadata(root.join(&key)).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let derived = [key.clone(), key.replace(".webp", ".t.webp"), key.replace(".webp", ".p.webp")];
    assert!(derived.iter().all(|k| root.join(k).exists()));
    storage::delete_image(&ctx.p, Some(&key)).await;
    assert!(derived.iter().all(|k| !root.join(k).exists()));
    // Unknown keys, missing files and None are ignored.
    storage::delete_image(&ctx.p, Some("../.env")).await;
    storage::delete_image(&ctx.p, Some(&key)).await;
    storage::delete_image(&ctx.p, None).await;
}

/// Attachments: a zip is kept as is (50 MB max), an image is re-encoded (2400×2400 box), anything else is refused.
#[tokio::test]
async fn feature_request_attachments() {
    let ctx = setup().await;
    let zip = [b"PK\x03\x04".as_slice(), &[1, 2, 3, 4, 5]].concat();
    let (key, size) = storage::save_attachment(&ctx.p, zip.clone()).await.unwrap();
    assert!(key.starts_with("attachments/") && key.ends_with(".zip") && storage::is_attachment_key(&key));
    assert!(!storage::attachment_is_image(&key));
    assert_eq!((size, storage::read_attachment(&ctx.p, &key).await.unwrap()), (zip.len(), zip));
    let (empty_zip, _) = storage::save_attachment(&ctx.p, b"PK\x05\x06".to_vec()).await.unwrap();
    assert!(empty_zip.ends_with(".zip"));
    let mut big_zip = b"PK\x03\x04".to_vec();
    big_zip.resize(storage::MAX_ZIP_BYTES + 1, 0);
    assert_eq!(storage::save_attachment(&ctx.p, big_zip).await.unwrap_err().message(), "Zip file too large (50 MB maximum).");

    let (img, size) = storage::save_attachment(&ctx.p, png_sized(4800, 1200, [1, 1, 1])).await.unwrap();
    assert!(storage::attachment_is_image(&img));
    let bytes = storage::read_attachment(&ctx.p, &img).await.unwrap();
    assert_eq!((bytes.len(), dims(&bytes)), (size, (2400, 600)));
    let err = storage::save_attachment(&ctx.p, b"MZ not an image".to_vec()).await.unwrap_err();
    assert_eq!(err.message(), "Unsupported file: attach JPEG, PNG, WebP or GIF images, or a zip archive.");
    assert_eq!(storage::save_attachment(&ctx.p, Vec::new()).await.unwrap_err().message(), "Image is empty or too large (12 MB maximum).");
    let (anim, _) = storage::save_attachment(&ctx.p, gif(20, 20, 3)).await.unwrap();
    assert_eq!(frames(&storage::read_attachment(&ctx.p, &anim).await.unwrap()), 3);

    storage::delete_attachment(&ctx.p, &key).await;
    assert_eq!(code(storage::read_attachment(&ctx.p, &key).await), ErrorCode::NOT_FOUND);
    storage::delete_attachment(&ctx.p, "../../etc/passwd").await;
}

/// Upload audit (src/server/upload-audit.test.ts): an animation is limited in total pixels, every frame counted, like
/// sharp's `limitInputPixels` on an animation. 15 frames of 2000×2000 fit in 56 KB but decode to 60 Mpx: refused, for a
/// photo and for an attachment, without decoding them all; an ordinary 3-frame GIF is still accepted and stays animated.
#[tokio::test]
async fn animations_are_limited_in_total_pixels() {
    let ctx = setup().await;
    let image_fixture = |name: &str| std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/image").join(name)).unwrap();
    let bomb = image_fixture("frames-bomb.gif");
    assert!(bomb.len() < 100_000);
    assert_eq!(code(storage::save_image(&ctx.p, bomb.clone(), Kind::Photo).await), ErrorCode::INVALID_IMAGE);
    assert_eq!(code(storage::save_attachment(&ctx.p, bomb).await), ErrorCode::INVALID_IMAGE);
    assert!(!ctx.storage.path().join("photos").exists() && !ctx.storage.path().join("attachments").exists());

    let key = storage::save_image(&ctx.p, image_fixture("anim-3.gif"), Kind::Photo).await.unwrap();
    assert_eq!(frames(&storage::read_image(&ctx.p, &key, Size::Full).await.unwrap()), 3);
}

/// A photo whose thumbnail can't be written (here a folder stands in its way) takes the original with it: no orphan
/// file. Without a thumbnail to write, the same file is stored.
#[test]
fn a_thumbnail_that_cannot_be_written_takes_the_original_with_it() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("photos/0123456789abcdef0123456789abcdef.t.webp")).unwrap();
    let key = "photos/0123456789abcdef0123456789abcdef.webp";
    assert!(storage::store_files(root.path(), key, &png(1), true).is_err());
    assert!(!root.path().join(key).exists());
    storage::store_files(root.path(), key, &png(1), false).unwrap();
    assert!(root.path().join(key).is_file());
}
