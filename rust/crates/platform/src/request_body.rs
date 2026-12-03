//! `src/server/request-body.ts`: request bodies, never buffered past a cap.
//!
//! A declared Content-Length over the cap is refused before anything is read; a body sent without one (chunked) stops
//! being read past the cap. Handlers take a [`CappedBody`] (default cap [`JSON_BODY_MAX_BYTES`], or an explicit larger
//! one) instead of axum's `Bytes`, whose own limit is 2 MB (`DefaultBodyLimit`) and whose refusal is a plain-text 413.
//!
//! As in Node, where `readJson(req)` runs inside the handler (after `requireUser()`), the refusal only surfaces when the
//! handler reads the body ([`crate::http::json_body`], [`CappedBody::bytes`]): an oversized request without a session
//! still gets its 401 first.

use axum::body::{Body, Bytes};
use axum::extract::{FromRequest, Request};
use axum::http::{header, HeaderMap};

use crate::error::{Error, ErrorCode};

/// Default cap of a JSON (or URL-encoded, or text) body: the largest honest body of a default-capped route is under 4 KB.
pub const JSON_BODY_MAX_BYTES: usize = 64 * 1024;
/// Broadcasts (send and test): subject 200 + body 20,000 characters + up to 1,000 selected recipient ids ≈ 150 KB at worst.
pub const BROADCAST_BODY_MAX_BYTES: usize = 256 * 1024;
/// KYC provider webhook (signed, server to server): a full verification decision, tens of KB at most.
pub const KYC_WEBHOOK_MAX_BYTES: usize = 1024 * 1024;

/// `bodyTooLarge()`: 413 `PAYLOAD_TOO_LARGE`.
pub fn body_too_large() -> Error {
    Error::msg(ErrorCode::PAYLOAD_TOO_LARGE, "The request is too large.")
}

/// `readCappedBytes`: at most `max` bytes of the body. A declared Content-Length over `max` (or not a number) is refused
/// unread; a chunked body stops being read past `max` (a body cut short by the client gets `too_big()` too).
pub async fn read_capped(headers: &HeaderMap, body: Body, max: usize, too_big: impl Fn() -> Error) -> Result<Bytes, Error> {
    if let Some(v) = headers.get(header::CONTENT_LENGTH) {
        let declared = v.to_str().ok().filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())).and_then(|s| s.parse::<u64>().ok());
        if !declared.is_some_and(|n| n <= max as u64) {
            return Err(too_big());
        }
    }
    axum::body::to_bytes(body, max).await.map_err(|_| too_big())
}

/// A request body read capped at `MAX` bytes (`readJson(req, MAX)`). `None` inside: it was over the cap.
pub struct CappedBody<const MAX: usize = JSON_BODY_MAX_BYTES>(Option<Bytes>);

impl<const MAX: usize> CappedBody<MAX> {
    /// The bytes, or 413 `PAYLOAD_TOO_LARGE` when the body was over the cap.
    pub fn bytes(&self) -> Result<&Bytes, Error> {
        self.0.as_ref().ok_or_else(body_too_large)
    }
}

impl<S: Send + Sync, const MAX: usize> FromRequest<S> for CappedBody<MAX> {
    type Rejection = std::convert::Infallible;

    async fn from_request(req: Request, _state: &S) -> Result<Self, Self::Rejection> {
        let (parts, body) = req.into_parts();
        Ok(Self(read_capped(&parts.headers, body, MAX, body_too_large).await.ok()))
    }
}

/// What [`crate::http::json_body`] reads: raw bytes, or a [`CappedBody`] (whose refusal it returns).
pub trait BodyBytes {
    fn body_bytes(&self) -> Result<&[u8], Error>;
}

impl BodyBytes for Bytes {
    fn body_bytes(&self) -> Result<&[u8], Error> {
        Ok(self)
    }
}

impl<const MAX: usize> BodyBytes for CappedBody<MAX> {
    fn body_bytes(&self) -> Result<&[u8], Error> {
        Ok(self.bytes()?)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use super::*;
    use crate::http::{json_body, optional_json_body};

    fn request(body: Body, length: Option<&str>) -> Request {
        let mut b = axum::http::Request::builder().method("POST").uri("/x").header("content-type", "application/json");
        if let Some(l) = length {
            b = b.header("content-length", l);
        }
        b.body(body).unwrap()
    }

    async fn extract<const MAX: usize>(req: Request) -> CappedBody<MAX> {
        let Ok(b) = CappedBody::<MAX>::from_request(req, &()).await;
        b
    }

    /// A body that fails if anything reads it.
    fn untouchable() -> Body {
        Body::from_stream(futures_util::stream::once(async { Err::<Bytes, _>(std::io::Error::other("the body was read")) }))
    }

    fn code(e: Error) -> &'static str {
        match e {
            Error::App { code, .. } => code.as_str(),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_declared_size_over_the_cap_is_refused_unread() {
        let b = extract::<JSON_BODY_MAX_BYTES>(request(untouchable(), Some(&(JSON_BODY_MAX_BYTES + 1).to_string()))).await;
        let e = json_body(&b).unwrap_err();
        assert_eq!(code(e), "PAYLOAD_TOO_LARGE");
        assert_eq!(ErrorCode::PAYLOAD_TOO_LARGE.status(), 413);
        let b = extract::<100>(request(untouchable(), Some("12abc"))).await;
        assert!(b.bytes().is_err());
    }

    #[tokio::test]
    async fn a_chunked_body_stops_being_read_past_the_cap() {
        let pulled = Arc::new(AtomicUsize::new(0));
        let counter = pulled.clone();
        let chunks = futures_util::stream::repeat_with(move || {
            counter.fetch_add(1, Ordering::SeqCst);
            Ok::<_, std::io::Error>(Bytes::from(vec![b' '; 1024 * 1024]))
        });
        let b = extract::<JSON_BODY_MAX_BYTES>(request(Body::from_stream(chunks), None)).await;
        assert_eq!(code(json_body(&b).unwrap_err()), "PAYLOAD_TOO_LARGE");
        assert!(pulled.load(Ordering::SeqCst) <= 2, "{} chunks read", pulled.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn an_honest_body_of_exactly_the_cap_is_read() {
        let json = serde_json::json!({ "message": "é".repeat(1000) });
        let mut text = json.to_string();
        text.push_str(&" ".repeat(JSON_BODY_MAX_BYTES - text.len()));
        let b = extract::<JSON_BODY_MAX_BYTES>(request(Body::from(text.clone()), Some(&text.len().to_string()))).await;
        assert_eq!(json_body(&b).unwrap(), json);
        let (head, tail) = text.as_bytes().split_at(1000);
        let parts = vec![Ok::<_, std::io::Error>(Bytes::copy_from_slice(head)), Ok(Bytes::copy_from_slice(tail))];
        let b = extract::<JSON_BODY_MAX_BYTES>(request(Body::from_stream(futures_util::stream::iter(parts)), None)).await;
        assert_eq!(json_body(&b).unwrap(), json);
        text.push(' ');
        let b = extract::<JSON_BODY_MAX_BYTES>(request(Body::from(text), None)).await;
        assert!(b.bytes().is_err());
    }

    #[tokio::test]
    async fn a_body_that_is_not_json_is_400_invalid_json() {
        let b = extract::<JSON_BODY_MAX_BYTES>(request(Body::from("{nope"), None)).await;
        let e = json_body(&b).unwrap_err();
        assert_eq!(code(e), "INVALID_JSON");
        assert_eq!(ErrorCode::INVALID_JSON.status(), 400);
        assert_eq!(optional_json_body(&b).unwrap(), serde_json::json!({}));
        let b = extract::<JSON_BODY_MAX_BYTES>(request(untouchable(), Some("70000"))).await;
        assert_eq!(code(optional_json_body(&b).unwrap_err()), "PAYLOAD_TOO_LARGE");
    }
}
