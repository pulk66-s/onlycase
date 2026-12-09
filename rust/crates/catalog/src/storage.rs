//! Private media storage (`src/server/storage.ts`): a folder outside `public/` (`STORAGE_DIR`, `./storage` by default),
//! never served as is. Files only leave through routes that check access.
//!
//! Images are re-encoded as WebP (which strips EXIF/GPS metadata), resized to fit a box without enlargement; animated
//! GIF/WebP photos stay animated; videos (MP4/WebM, sniffed from their first bytes) are remuxed without re-encoding,
//! minus their metadata ([`crate::video_metadata`]), and refused when they can't be fully parsed. Grid thumbnails and
//! blurred teasers are derived files next to the original.
//!
//! sharp has no Rust twin: decoding, resizing (Lanczos 3) and blurring use the `image` crate, encoding uses libwebp
//! (the encoder sharp itself uses) with the same quality settings. Dimensions match sharp exactly; bytes differ.

use std::io::{Cursor, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use image::codecs::gif::GifDecoder;
use image::codecs::webp::WebPDecoder;
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbImage};
use platform::{Error, ErrorCode, Platform, Result};

pub const MAX_UPLOAD_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_VIDEO_BYTES: usize = 50 * 1024 * 1024;
pub const MAX_ZIP_BYTES: usize = 50 * 1024 * 1024;
/// Hard limit on cleaning one video (the parser's own budget is 8 s), like the TS worker's timeout.
const VIDEO_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
/// Videos cleaned at the same time (`MAX_WORKERS` in the TypeScript).
static VIDEO_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
/// sharp's `limitInputPixels`.
pub const LIMIT_INPUT_PIXELS: u64 = 50_000_000;

const THUMB: (u32, u32) = (420, 560);
const PREVIEW: (u32, u32) = (360, 480);
const PREVIEW_SHARP_UNTIL: f64 = 0.4;
const PREVIEW_BLURRED_FROM: f64 = 0.6;
const PREVIEW_BLUR: f32 = 24.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Photo,
    Cover,
}

impl Kind {
    fn dir(self) -> &'static str {
        match self {
            Kind::Photo => "photos",
            Kind::Cover => "covers",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    Full,
    Thumb,
    Preview,
}

fn root(p: &Platform) -> PathBuf {
    let dir = PathBuf::from(p.settings.storage_dir());
    if dir.is_absolute() {
        dir
    } else {
        std::env::current_dir().map(|c| c.join(&dir)).unwrap_or(dir)
    }
}

fn is_hex32(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `KEY_RE`: `^(photos|covers)/[0-9a-f]{32}\.(webp|mp4|webm)$`.
pub fn is_stored_key(key: &str) -> bool {
    let Some((dir, file)) = key.split_once('/') else { return false };
    let Some((name, ext)) = file.split_once('.') else { return false };
    matches!(dir, "photos" | "covers") && is_hex32(name) && matches!(ext, "webp" | "mp4" | "webm")
}

fn thumb_key(key: &str) -> String {
    match key.strip_suffix(".webp") {
        Some(base) => format!("{base}.t.webp"),
        None => key.to_string(),
    }
}

fn preview_key(key: &str) -> String {
    match key.strip_suffix(".webp") {
        Some(base) => format!("{base}.p.webp"),
        None => key.to_string(),
    }
}

/// `contentTypeOf`.
pub fn content_type_of(key: &str) -> &'static str {
    if key.ends_with(".mp4") {
        "video/mp4"
    } else if key.ends_with(".webm") {
        "video/webm"
    } else {
        "image/webp"
    }
}

/// Sniffs a video container from its first bytes (never trusts the file name or the declared type).
fn video_ext(b: &[u8]) -> Option<&'static str> {
    if b.len() > 12 && &b[4..8] == b"ftyp" {
        return Some("mp4");
    }
    if b.len() > 4 && b[..4] == [0x1a, 0x45, 0xdf, 0xa3] {
        return Some("webm");
    }
    None
}

/// Size of an image resized to fit `box_` (`fit: "inside", withoutEnlargement: true`), like sharp computes it.
pub fn fit_inside(width: u32, height: u32, box_: (u32, u32)) -> (u32, u32) {
    if width <= box_.0 && height <= box_.1 {
        return (width, height);
    }
    let (w, h) = (f64::from(width), f64::from(height));
    let (bw, bh) = (f64::from(box_.0), f64::from(box_.1));
    if w / h > bw / bh {
        (box_.0, ((h * bw / w).round() as u32).max(1))
    } else {
        (((w * bh / h).round() as u32).max(1), box_.1)
    }
}

/// A decoded upload: still image, or the frames of an animation with their durations (ms).
enum Decoded {
    Still(DynamicImage),
    Animated(Vec<(image::RgbaImage, i32)>),
}

fn format_of(input: &[u8]) -> Option<ImageFormat> {
    match image::guess_format(input).ok()? {
        f @ (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP | ImageFormat::Gif) => Some(f),
        _ => None,
    }
}

fn limits() -> Limits {
    let mut l = Limits::default();
    l.max_alloc = Some(1 << 31);
    l
}

/// Decodes an upload like sharp: format checked, pixel limit, EXIF orientation applied on still images, animation
/// kept when `keep_animation` and the file has more than one frame.
fn decode(input: &[u8], keep_animation: bool) -> std::result::Result<Decoded, String> {
    let format = format_of(input).ok_or("format")?;
    if keep_animation && matches!(format, ImageFormat::Gif | ImageFormat::WebP) {
        let frames: Option<Vec<image::Frame>> = match format {
            ImageFormat::Gif => {
                let d = GifDecoder::new(Cursor::new(input)).map_err(|e| e.to_string())?;
                let dims = d.dimensions();
                check_pixels(dims)?;
                Some(collect_frames_capped(d.into_frames(), dims)?)
            }
            _ => {
                let d = WebPDecoder::new(Cursor::new(input)).map_err(|e| e.to_string())?;
                let dims = d.dimensions();
                check_pixels(dims)?;
                if d.has_animation() {
                    Some(collect_frames_capped(d.into_frames(), dims)?)
                } else {
                    None
                }
            }
        };
        if let Some(frames) = frames.filter(|f| f.len() > 1) {
            return Ok(Decoded::Animated(
                frames
                    .into_iter()
                    .map(|f| {
                        let (n, d) = f.delay().numer_denom_ms();
                        let ms = n.checked_div(d).unwrap_or(0) as i32;
                        (f.into_buffer(), ms)
                    })
                    .collect(),
            ));
        }
    }
    let mut reader = ImageReader::new(Cursor::new(input));
    reader.set_format(format);
    reader.limits(limits());
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    check_pixels(decoder.dimensions())?;
    let orientation = decoder.orientation().map_err(|e| e.to_string())?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    Ok(Decoded::Still(img))
}

/// The frames of an animation, refused as soon as they add up past [`LIMIT_INPUT_PIXELS`]: sharp loads an animation as
/// one image of all its frames stacked, so its `limitInputPixels` counts every frame. Each frame decodes to the whole
/// canvas, however few bytes it takes in the file (a 56 KB GIF can hold 15 frames of 2000×2000): without this cap, a
/// small upload could make the server allocate gigabytes. At most one frame past the limit is ever decoded.
fn collect_frames_capped(frames: image::Frames, (w, h): (u32, u32)) -> std::result::Result<Vec<image::Frame>, String> {
    let per_frame = u64::from(w) * u64::from(h);
    let mut out = Vec::new();
    for frame in frames {
        out.push(frame.map_err(|e| e.to_string())?);
        if per_frame.saturating_mul(out.len() as u64) > LIMIT_INPUT_PIXELS {
            return Err("Input image exceeds pixel limit".into());
        }
    }
    Ok(out)
}

fn check_pixels((w, h): (u32, u32)) -> std::result::Result<(), String> {
    if u64::from(w) * u64::from(h) > LIMIT_INPUT_PIXELS {
        Err("Input image exceeds pixel limit".into())
    } else {
        Ok(())
    }
}

fn resize(img: &DynamicImage, box_: (u32, u32)) -> DynamicImage {
    let (w, h) = fit_inside(img.width(), img.height(), box_);
    if (w, h) == (img.width(), img.height()) {
        img.clone()
    } else {
        img.resize_exact(w, h, image::imageops::FilterType::Lanczos3)
    }
}

/// Lossy WebP, alpha kept when the image has some.
fn encode_webp(img: &DynamicImage, quality: f32) -> Vec<u8> {
    if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        webp::Encoder::from_rgba(rgba.as_raw(), rgba.width(), rgba.height()).encode(quality).to_vec()
    } else {
        let rgb = img.to_rgb8();
        webp::Encoder::from_rgb(rgb.as_raw(), rgb.width(), rgb.height()).encode(quality).to_vec()
    }
}

fn encode_animation(frames: &[(image::RgbaImage, i32)], box_: (u32, u32), quality: f32) -> std::result::Result<Vec<u8>, String> {
    let resized: Vec<(image::RgbaImage, i32)> = frames
        .iter()
        .map(|(f, ms)| {
            let (w, h) = fit_inside(f.width(), f.height(), box_);
            let img = if (w, h) == f.dimensions() { f.clone() } else { image::imageops::resize(f, w, h, image::imageops::FilterType::Lanczos3) };
            (img, *ms)
        })
        .collect();
    let (w, h) = resized[0].0.dimensions();
    let mut config = webp::WebPConfig::new().map_err(|_| "webp config")?;
    config.quality = quality;
    let mut encoder = webp::AnimEncoder::new(w, h, &config);
    let mut t = 0;
    for (img, ms) in &resized {
        encoder.add_frame(webp::AnimFrame::from_rgba(img.as_raw(), img.width(), img.height(), t));
        t += ms;
    }
    encoder.try_encode().map(|m| m.to_vec()).map_err(|e| format!("{e:?}"))
}

/// Grid thumbnail: first frame, 420×560 box, quality 72.
fn make_thumb(original: &[u8]) -> std::result::Result<Vec<u8>, String> {
    let Decoded::Still(img) = decode(original, false)? else { unreachable!() };
    Ok(encode_webp(&resize(&img, THUMB), 72.0))
}

/// Teaser of a photo, built here so the original never leaves the server: small, lossy, the top part readable and the
/// bottom part blurred hard enough that nothing can be recovered (blur applied BEFORE encoding).
fn make_preview(original: &[u8]) -> std::result::Result<Vec<u8>, String> {
    let Decoded::Still(img) = decode(original, false)? else { unreachable!() };
    // removeAlpha: the alpha channel is dropped (not flattened).
    let crisp: RgbImage = {
        let resized = resize(&img, PREVIEW);
        let rgba = resized.to_rgba8();
        RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
            let p = rgba.get_pixel(x, y);
            image::Rgb([p[0], p[1], p[2]])
        })
    };
    let soft = image::imageops::blur(&crisp, PREVIEW_BLUR);
    let (w, h) = crisp.dimensions();
    let mut out = RgbImage::new(w, h);
    for y in 0..h {
        let t = (f64::from(y) / f64::from(h) - PREVIEW_SHARP_UNTIL) / (PREVIEW_BLURRED_FROM - PREVIEW_SHARP_UNTIL);
        let k = t.clamp(0.0, 1.0);
        for x in 0..w {
            let (a, b) = (crisp.get_pixel(x, y), soft.get_pixel(x, y));
            let mix = |i: usize| crate::util::js_round(f64::from(a[i]) * (1.0 - k) + f64::from(b[i]) * k) as u8;
            out.put_pixel(x, y, image::Rgb([mix(0), mix(1), mix(2)]));
        }
    }
    Ok(webp::Encoder::from_rgb(out.as_raw(), w, h).encode(55.0).to_vec())
}

fn random_name() -> String {
    hex::encode(rand::random::<[u8; 16]>())
}

/// `writeFile(path, bytes, { mode: 0o600 })`.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    f.write_all(bytes)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(f).await.expect("storage task")
}

/// `saveImage(input, kind)`: checks the upload and stores it, returns its key. Photos accept JPEG/PNG/WebP/GIF images
/// and MP4/WebM videos; covers are still images only.
pub async fn save_image(p: &Platform, input: Vec<u8>, kind: Kind) -> Result<String> {
    let video = if kind == Kind::Photo { video_ext(&input) } else { None };
    let max = if video.is_some() { MAX_VIDEO_BYTES } else { MAX_UPLOAD_BYTES };
    if input.is_empty() || input.len() > max {
        return Err(Error::msg(
            ErrorCode::INVALID_IMAGE,
            if video.is_some() { "Video is empty or too large (50 MB maximum)." } else { "Image is empty or too large (12 MB maximum)." },
        ));
    }
    let root = root(p);
    let dir = kind.dir();
    // A video is cleaned on its own blocking task first, at most VIDEO_SLOTS at a time (like the TS worker pool). The
    // real limit is the parser's cooperative budget (8 s, checked in every loop: it returns an error by itself). The
    // timeout here only bounds the request: a blocking task can't be cancelled, so a late one keeps its thread until
    // its own budget stops it, but its result is dropped and nothing is written.
    let (input, video) = match video {
        Some(ext) => {
            let unreadable = || Error::msg(ErrorCode::INVALID_IMAGE, "Unreadable or damaged video: upload a valid MP4 or WebM file.");
            let _slot = VIDEO_SLOTS.acquire().await.map_err(|_| unreadable())?;
            let task = tokio::task::spawn_blocking(move || crate::video_metadata::strip_video_metadata(&input));
            let clean = tokio::time::timeout(VIDEO_TIMEOUT, task).await.map_err(|_| unreadable())?.map_err(|_| unreadable())?.map_err(|_| unreadable())?;
            (clean.output, Some(ext))
        }
        None => (input, None),
    };
    blocking(move || {
        let (out, ext) = match video {
            Some(ext) => (input, ext),
            None => {
                let box_ = if kind == Kind::Cover { (1400, 1400) } else { (1600, 2400) };
                let encoded = decode(&input, kind == Kind::Photo).and_then(|d| match d {
                    Decoded::Still(img) => Ok(encode_webp(&resize(&img, box_), 82.0)),
                    Decoded::Animated(frames) => encode_animation(&frames, box_, 82.0),
                });
                let out = encoded.map_err(|_| {
                    Error::msg(ErrorCode::INVALID_IMAGE, "Unreadable file: upload a JPEG, PNG, WebP or GIF image, or an MP4/WebM video.")
                })?;
                (out, "webp")
            }
        };
        let key = format!("{dir}/{}.{ext}", random_name());
        std::fs::create_dir_all(root.join(dir)).map_err(|e| Error::internal(e.to_string()))?;
        // Thumbnail for the grids (static first frame for animations; none for videos).
        store_files(&root, &key, &out, kind == Kind::Photo && video.is_none())?;
        Ok(key)
    })
    .await
}

/// Writes a processed upload under `key`, and its grid thumbnail when `thumb`. A thumbnail that can't be made or
/// written takes the original (and any partial thumbnail) with it: nothing points at the key yet, so no orphan file
/// is left behind. Public for the tests only.
#[doc(hidden)]
pub fn store_files(root: &Path, key: &str, out: &[u8], thumb: bool) -> Result<()> {
    write_private(&root.join(key), out).map_err(|e| Error::internal(e.to_string()))?;
    if thumb {
        let written = make_thumb(out).and_then(|t| write_private(&root.join(thumb_key(key)), &t).map_err(|e| e.to_string()));
        if let Err(e) = written {
            for k in [key.to_string(), thumb_key(key)] {
                let _ = std::fs::remove_file(root.join(k));
            }
            return Err(Error::internal(e));
        }
    }
    Ok(())
}

/// `readImage(key, size)`: the original, its thumbnail or its teaser (derived files are built once if missing).
pub async fn read_image(p: &Platform, key: &str, size: Size) -> Result<Vec<u8>> {
    if !is_stored_key(key) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let root = root(p);
    let key = key.to_string();
    blocking(move || {
        let original = || std::fs::read(root.join(&key));
        let derived = |derived_key: String, make: fn(&[u8]) -> std::result::Result<Vec<u8>, String>| -> std::result::Result<Vec<u8>, ()> {
            if let Ok(b) = std::fs::read(root.join(&derived_key)) {
                return Ok(b);
            }
            let made = make(&original().map_err(|_| ())?).map_err(|_| ())?;
            let _ = write_private(&root.join(&derived_key), &made);
            Ok(made)
        };
        let result = match size {
            Size::Preview => derived(preview_key(&key), make_preview),
            Size::Thumb if key.ends_with(".webp") => derived(thumb_key(&key), make_thumb),
            _ => original().map_err(|_| ()),
        };
        result.map_err(|_| Error::app(ErrorCode::NOT_FOUND))
    })
    .await
}

/// `storedSize(key)`: size in bytes of a stored original.
pub async fn stored_size(p: &Platform, key: &str) -> Result<u64> {
    if !is_stored_key(key) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    tokio::fs::metadata(root(p).join(key)).await.map(|m| m.len()).map_err(|_| Error::app(ErrorCode::NOT_FOUND))
}

/// `readImageRange(key, start, end)`: bytes `start..=end` of a stored original (a video seek reads only that slice).
pub async fn read_image_range(p: &Platform, key: &str, start: u64, end: u64) -> Result<Vec<u8>> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    if !is_stored_key(key) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let not_found = |_| Error::app(ErrorCode::NOT_FOUND);
    let mut f = tokio::fs::File::open(root(p).join(key)).await.map_err(not_found)?;
    f.seek(std::io::SeekFrom::Start(start)).await.map_err(not_found)?;
    let mut buf = Vec::new();
    f.take(end.saturating_sub(start) + 1).read_to_end(&mut buf).await.map_err(not_found)?;
    Ok(buf)
}

/* ---------- Feature request attachments ---------- */

/// `ATTACHMENT_RE`: `^attachments/[0-9a-f]{32}\.(webp|zip)$`, a key space of its own.
pub fn is_attachment_key(key: &str) -> bool {
    let Some(file) = key.strip_prefix("attachments/") else { return false };
    let Some((name, ext)) = file.split_once('.') else { return false };
    is_hex32(name) && matches!(ext, "webp" | "zip")
}

/// `attachmentIsImage`.
pub fn attachment_is_image(key: &str) -> bool {
    key.ends_with(".webp")
}

/// PK\x03\x04 (local file header) or PK\x05\x06 (empty archive): the only zips accepted.
fn is_zip(b: &[u8]) -> bool {
    b.len() >= 4 && b[0] == 0x50 && b[1] == 0x4b && ((b[2] == 3 && b[3] == 4) || (b[2] == 5 && b[3] == 6))
}

/// `saveAttachment(input)`: a zip is kept as is (never opened), anything else must be a JPEG/PNG/WebP/GIF image and is
/// re-encoded as WebP (2400×2400 box, quality 85). Returns the key and the stored size.
pub async fn save_attachment(p: &Platform, input: Vec<u8>) -> Result<(String, usize)> {
    let root = root(p);
    blocking(move || {
        let (out, ext) = if is_zip(&input) {
            if input.len() > MAX_ZIP_BYTES {
                return Err(Error::msg(ErrorCode::INVALID_IMAGE, "Zip file too large (50 MB maximum)."));
            }
            (input, "zip")
        } else {
            if input.is_empty() || input.len() > MAX_UPLOAD_BYTES {
                return Err(Error::msg(ErrorCode::INVALID_IMAGE, "Image is empty or too large (12 MB maximum)."));
            }
            let encoded = decode(&input, true).and_then(|d| match d {
                Decoded::Still(img) => Ok(encode_webp(&resize(&img, (2400, 2400)), 85.0)),
                Decoded::Animated(frames) => encode_animation(&frames, (2400, 2400), 85.0),
            });
            let out = encoded.map_err(|_| Error::msg(ErrorCode::INVALID_IMAGE, "Unsupported file: attach JPEG, PNG, WebP or GIF images, or a zip archive."))?;
            (out, "webp")
        };
        let key = format!("attachments/{}.{ext}", random_name());
        std::fs::create_dir_all(root.join("attachments")).map_err(|e| Error::internal(e.to_string()))?;
        write_private(&root.join(&key), &out).map_err(|e| Error::internal(e.to_string()))?;
        Ok((key, out.len()))
    })
    .await
}

/// `readAttachment(key)`.
pub async fn read_attachment(p: &Platform, key: &str) -> Result<Vec<u8>> {
    if !is_attachment_key(key) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    tokio::fs::read(root(p).join(key)).await.map_err(|_| Error::app(ErrorCode::NOT_FOUND))
}

/// `deleteAttachment(key)`: silently ignores unknown keys and missing files.
pub async fn delete_attachment(p: &Platform, key: &str) {
    if is_attachment_key(key) {
        let _ = tokio::fs::remove_file(root(p).join(key)).await;
    }
}

/* ---------- Requisition files (`moderation::legal`) ---------- */

/// `MAX_LEGAL_FILE_BYTES`.
pub const MAX_LEGAL_FILE_BYTES: usize = 20 * 1024 * 1024;

/// `LEGAL_RE`: `^legal/[0-9a-f]{32}\.(pdf|jpg|png)$`, a key space of its own.
pub fn is_legal_key(key: &str) -> bool {
    let Some(file) = key.strip_prefix("legal/") else { return false };
    let Some((name, ext)) = file.split_once('.') else { return false };
    is_hex32(name) && matches!(ext, "pdf" | "jpg" | "png")
}

/// `legalContentType`.
pub fn legal_content_type(key: &str) -> &'static str {
    if key.ends_with(".pdf") {
        "application/pdf"
    } else if key.ends_with(".png") {
        "image/png"
    } else {
        "image/jpeg"
    }
}

/// `legalFileExt`: sniffed from the first bytes (never the name or the declared type): PDF, JPEG or PNG only.
pub fn legal_file_ext(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"%PDF-") {
        Some("pdf")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpg")
    } else if b.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("png")
    } else {
        None
    }
}

/// `saveLegalFile(input)`: stored byte for byte (evidence, never re-encoded). Returns the key and the size.
pub async fn save_legal_file(p: &Platform, input: Vec<u8>) -> Result<(String, usize)> {
    if input.is_empty() || input.len() > MAX_LEGAL_FILE_BYTES {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "File is empty or too large (20 MB maximum)."));
    }
    let Some(ext) = legal_file_ext(&input) else { return Err(Error::msg(ErrorCode::INVALID_INPUT, "Unsupported file: attach a PDF, JPEG or PNG file.")) };
    let root = root(p);
    blocking(move || {
        let key = format!("legal/{}.{ext}", random_name());
        let dir = root.join("legal");
        std::fs::create_dir_all(&dir).map_err(|e| Error::internal(e.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        write_private(&root.join(&key), &input).map_err(|e| Error::internal(e.to_string()))?;
        Ok((key, input.len()))
    })
    .await
}

/// `readLegalFile(key)`.
pub async fn read_legal_file(p: &Platform, key: &str) -> Result<Vec<u8>> {
    if !is_legal_key(key) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    tokio::fs::read(root(p).join(key)).await.map_err(|_| Error::app(ErrorCode::NOT_FOUND))
}

/// `deleteLegalFile(key)`.
pub async fn delete_legal_file(p: &Platform, key: &str) {
    if is_legal_key(key) {
        let _ = tokio::fs::remove_file(root(p).join(key)).await;
    }
}

/* ---------- Model releases (encrypted, see crate::release_crypto) ---------- */

/// `RELEASE_RE`: `^releases/[0-9a-f]{32}\.bin$`, a key space of its own; only ever ciphertext.
pub fn is_release_key(key: &str) -> bool {
    key.strip_prefix("releases/").and_then(|r| r.strip_suffix(".bin")).is_some_and(is_hex32)
}

/// `saveReleaseBlob(ciphertext)`: stores an already encrypted release (0600, in a 0700 folder, never overwriting).
pub async fn save_release_blob(p: &Platform, ciphertext: Vec<u8>) -> Result<String> {
    let root = root(p);
    blocking(move || {
        let key = format!("releases/{}.bin", random_name());
        let dir = root.join("releases");
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).map_err(|e| Error::internal(e.to_string()))?;
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(root.join(&key)).map_err(|e| Error::internal(e.to_string()))?;
        f.write_all(&ciphertext).map_err(|e| Error::internal(e.to_string()))?;
        Ok(key)
    })
    .await
}

/// `readReleaseBlob(key)`.
pub async fn read_release_blob(p: &Platform, key: &str) -> Result<Vec<u8>> {
    if !is_release_key(key) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    tokio::fs::read(root(p).join(key)).await.map_err(|_| Error::app(ErrorCode::NOT_FOUND))
}

/// `deleteReleaseBlob(key)`: silently ignores unknown keys and missing files.
pub async fn delete_release_blob(p: &Platform, key: &str) {
    if is_release_key(key) {
        let _ = tokio::fs::remove_file(root(p).join(key)).await;
    }
}

/// `deleteImage(key)`: the original, its thumbnail and its teaser.
pub async fn delete_image(p: &Platform, key: Option<&str>) {
    if let Some(key) = key.filter(|k| is_stored_key(k)) {
        let root = root(p);
        for k in [key.to_string(), thumb_key(key), preview_key(key)] {
            let _ = tokio::fs::remove_file(root.join(k)).await;
        }
    }
}
