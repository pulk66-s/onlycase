//! `src/server/upload-body.ts`: the body of an upload route, never buffered past the largest upload it accepts.

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderMap};
use http_body_util::BodyExt;
use platform::Error;

/// Room for the multipart envelope (boundaries, part headers, text fields) on top of the largest file a route accepts.
pub const MULTIPART_ENVELOPE_BYTES: usize = 512 * 1024;

/// `readUploadForm`'s read: a declared Content-Length over `max` (or not a number) is refused before anything is read, and
/// a body sent without one (chunked) stops being read past `max`; either way `too_big()` is the error. The bytes are then
/// parsed as multipart by the route, like `req.formData()`.
pub async fn read_upload(headers: &HeaderMap, mut body: Body, max: usize, too_big: impl Fn() -> Error) -> Result<Bytes, Error> {
    if let Some(v) = headers.get(header::CONTENT_LENGTH) {
        let declared = v.to_str().ok().filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())).and_then(|s| s.parse::<u64>().ok());
        if !declared.is_some_and(|n| n <= max as u64) {
            return Err(too_big());
        }
    }
    let mut out = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|e| Error::internal(format!("formData: {e}")))?;
        if let Ok(data) = frame.into_data() {
            if out.len() + data.len() > max {
                return Err(too_big());
            }
            out.extend_from_slice(&data);
        }
    }
    Ok(Bytes::from(out))
}
