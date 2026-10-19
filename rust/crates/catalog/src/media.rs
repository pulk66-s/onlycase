//! Kind of a stored media (`src/lib/media.ts`).

/// Videos are stored as .mp4/.webm; everything else (images, animated GIFs converted to WebP) is an `<img>`.
pub fn media_kind_of(storage_key: &str) -> &'static str {
    if storage_key.ends_with(".mp4") || storage_key.ends_with(".webm") {
        "video"
    } else {
        "image"
    }
}
