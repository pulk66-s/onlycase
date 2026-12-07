//! `src/server/upload-body.ts`: the body of an upload route, never buffered past the largest upload it accepts.

use axum::body::{Body, Bytes};
use axum::http::HeaderMap;
use platform::Error;

/// Room for the multipart envelope (boundaries, part headers, text fields) on top of the largest file a route accepts.
pub const MULTIPART_ENVELOPE_BYTES: usize = 512 * 1024;

/// `readUploadForm`'s read ([`platform::request_body::read_capped`]): a declared Content-Length over `max` (or not a
/// number) is refused before anything is read, and a body sent without one (chunked) stops being read past `max`; either
/// way `too_big()` is the error (as for the release upload, a body cut short by the client gets it too). The bytes are
/// then parsed as multipart by the route, like `req.formData()`.
pub async fn read_upload(headers: &HeaderMap, body: Body, max: usize, too_big: impl Fn() -> Error) -> Result<Bytes, Error> {
    platform::request_body::read_capped(headers, body, max, too_big).await
}
