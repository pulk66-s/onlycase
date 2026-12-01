//! Metadata of the still images cached in `STORAGE_DIR/_demo-cache` (`src/server/demo-exif.ts`): `download` strips a
//! JPEG/PNG/WebP (EXIF, GPS, XMP, IPTC, comments; orientation applied) before caching it. The one-off cleanup of files
//! cached earlier (`npm run media:strip-demo-exif`) is TypeScript only, like the video metadata backfill.

use std::io::Cursor;

use image::codecs::webp::WebPDecoder;
use image::metadata::Orientation;
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader};

/// `StillFormat`, sniffed from the first bytes (cache files have no extension).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StillFormat {
    Jpeg,
    Png,
    WebP,
}

/// `stillFormat(bytes)`.
pub fn still_format(b: &[u8]) -> Option<StillFormat> {
    if b.len() > 3 && b[..3] == [0xff, 0xd8, 0xff] {
        Some(StillFormat::Jpeg)
    } else if b.len() > 8 && b[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] {
        Some(StillFormat::Png)
    } else if b.len() > 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some(StillFormat::WebP)
    } else {
        None
    }
}

/// PNG chunks that carry EXIF, text (XMP, comments, authors…) or a timestamp.
const PNG_META: [&[u8]; 5] = [b"eXIf", b"tEXt", b"zTXt", b"iTXt", b"tIME"];

/// `hasImageMetadata(bytes, format)`: whether the file still carries EXIF (orientation, camera, GPS…), XMP, IPTC or
/// comments. A colour profile alone doesn't count. Walks the container structure; an unparsable one counts as dirty.
pub fn has_image_metadata(b: &[u8], format: StillFormat) -> bool {
    scan(b, format).unwrap_or(true)
}

fn be16(b: &[u8], i: usize) -> Option<usize> {
    Some(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?) as usize)
}

fn be32(b: &[u8], i: usize) -> Option<usize> {
    Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?) as usize)
}

fn le32(b: &[u8], i: usize) -> Option<usize> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?) as usize)
}

fn scan(b: &[u8], format: StillFormat) -> Option<bool> {
    match format {
        StillFormat::Jpeg => {
            let mut i = 2;
            while i + 4 <= b.len() {
                if b[i] != 0xff {
                    return Some(true);
                }
                let marker = b[i + 1];
                if marker == 0xff {
                    i += 1; // fill byte
                    continue;
                }
                if marker == 0xd9 || marker == 0xda {
                    return Some(false); // end of image / start of scan: no more headers
                }
                if (0xd0..=0xd7).contains(&marker) || marker == 0x01 {
                    i += 2;
                    continue;
                }
                let len = be16(b, i + 2)?;
                if len < 2 || marker == 0xfe {
                    return Some(true); // COM
                }
                // APP1 (Exif, XMP), APP13 (IPTC)… Only a colour profile (APP2 ICC_PROFILE) and Adobe's colour flag (APP14) are kept.
                if (0xe1..=0xef).contains(&marker) {
                    let sig = &b[(i + 4).min(b.len())..(i + 16).min(b.len())];
                    let benign = (marker == 0xe2 && sig.starts_with(b"ICC_PROFILE")) || (marker == 0xee && sig.starts_with(b"Adobe"));
                    if !benign {
                        return Some(true);
                    }
                }
                i += 2 + len;
            }
            Some(true)
        }
        StillFormat::Png => {
            let mut i = 8;
            while i + 8 <= b.len() {
                let len = be32(b, i)?;
                let kind = &b[i + 4..i + 8];
                if PNG_META.contains(&kind) {
                    return Some(true);
                }
                if kind == b"IEND" {
                    return Some(false);
                }
                i = i.checked_add(12)?.checked_add(len)?;
            }
            Some(true)
        }
        StillFormat::WebP => {
            let mut i = 12;
            while i + 8 <= b.len() {
                let kind = &b[i..i + 4];
                if kind == b"EXIF" || kind == b"XMP " {
                    return Some(true);
                }
                let len = le32(b, i + 4)?;
                i = i.checked_add(8)?.checked_add(len)?.checked_add(len % 2)?;
            }
            Some(false)
        }
    }
}

fn webp_still(img: &DynamicImage) -> Vec<u8> {
    if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        webp::Encoder::from_rgba(rgba.as_raw(), rgba.width(), rgba.height()).encode(90.0).to_vec()
    } else {
        let rgb = img.to_rgb8();
        webp::Encoder::from_rgb(rgb.as_raw(), rgb.width(), rgb.height()).encode(90.0).to_vec()
    }
}

fn webp_animation(input: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let d = WebPDecoder::new(Cursor::new(input)).map_err(|e| e.to_string())?;
    if !d.has_animation() {
        return Ok(None);
    }
    let frames = d.into_frames().collect_frames().map_err(|e| e.to_string())?;
    let (w, h) = frames.first().ok_or("no frame")?.buffer().dimensions();
    let mut config = webp::WebPConfig::new().map_err(|_| "webp config")?;
    config.quality = 90.0;
    let mut encoder = webp::AnimEncoder::new(w, h, &config);
    let mut t = 0;
    for f in &frames {
        encoder.add_frame(webp::AnimFrame::from_rgba(f.buffer().as_raw(), w, h, t));
        let (n, d) = f.delay().numer_denom_ms();
        t += n.checked_div(d).unwrap_or(0) as i32;
    }
    encoder.try_encode().map(|m| Some(m.to_vec())).map_err(|e| format!("{e:?}"))
}

/// `stripStillImage(bytes)`: a JPEG/PNG/WebP that carries metadata is re-encoded in the same format, orientation
/// applied, every piece of metadata dropped (JPEG quality 90, PNG, WebP quality 90; an animated WebP keeps its frames).
/// Anything else (GIF, video, JSON, an already clean image) comes back unchanged. Fails if it can't be decoded.
pub fn strip_still_image(input: Vec<u8>) -> Result<Vec<u8>, String> {
    let Some(format) = still_format(&input) else { return Ok(input) };
    if !has_image_metadata(&input, format) {
        return Ok(input);
    }
    if format == StillFormat::WebP {
        if let Some(out) = webp_animation(&input)? {
            return Ok(out);
        }
    }
    let mut reader = ImageReader::new(Cursor::new(&input));
    reader.set_format(match format {
        StillFormat::Jpeg => ImageFormat::Jpeg,
        StillFormat::Png => ImageFormat::Png,
        StillFormat::WebP => ImageFormat::WebP,
    });
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if u64::from(w) * u64::from(h) > catalog::storage::LIMIT_INPUT_PIXELS {
        return Err("Input image exceeds pixel limit".into());
    }
    // Some writers (libwebp through sharp) keep the "Exif\0\0" header inside a WebP EXIF chunk, which the decoder
    // doesn't skip: read the orientation past it, as sharp does.
    let exif = decoder.exif_metadata().map_err(|e| e.to_string())?;
    let orientation = match exif.as_deref() {
        Some(chunk) => Orientation::from_exif_chunk(chunk.strip_prefix(b"Exif\0\0").unwrap_or(chunk)).unwrap_or(Orientation::NoTransforms),
        None => Orientation::NoTransforms,
    };
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    let mut out = Vec::new();
    match format {
        StillFormat::Jpeg => DynamicImage::ImageRgb8(img.to_rgb8())
            .write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90))
            .map_err(|e| e.to_string())?,
        StillFormat::Png => img.write_with_encoder(image::codecs::png::PngEncoder::new(&mut out)).map_err(|e| e.to_string())?,
        StillFormat::WebP => out = webp_still(&img),
    }
    Ok(out)
}
