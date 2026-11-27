//! Media URLs (`src/lib/media-signature.ts`, `src/server/media-url.ts`): the one place photo, preview and cover URLs are built.
//!
//! While the `privateMedia` flag is on, photo URLs (`/api/photos/{id}/image[?size=thumb]`) are signed for the member they are
//! handed to: `?exp=<unix seconds>&sig=<base64url HMAC-SHA256(kind|id|size|userId|exp)>`. The key is derived from
//! SEED_MASTER_KEY with a labelled HMAC (never the master key itself). `exp` is rounded up to hour buckets: every URL signed
//! during the same hour is the same (the browser cache keeps working), and stays valid 1 to 2 hours. The photo route checks the
//! signature after the session and before the ownership check. Flag off, URLs are plain and the route behaves as before.
//! Previews and covers are public by nature behind the login: never signed.

use hmac::{Hmac, Mac};
use sha2::Sha256;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

use crate::error::{Error, ErrorCode, Result};
use crate::{Flag, Platform};

/// Width of an expiry bucket, in seconds.
pub const MEDIA_URL_BUCKET_S: i64 = 3600;
const KEY_LABEL: &[u8] = b"onlycase-media-url-v1";
/// Cache of a photo while the flag is off: a photo never changes, so the private browser cache keeps it.
pub const LEGACY_CACHE: &str = "private, max-age=86400, immutable";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaSize {
    Full,
    Thumb,
}

impl MediaSize {
    fn as_str(self) -> &'static str {
        match self {
            MediaSize::Full => "full",
            MediaSize::Thumb => "thumb",
        }
    }
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

/// `deriveMediaKey`: HMAC-SHA256(master secret, label).
pub fn derive_media_key(master_secret: &str) -> Vec<u8> {
    hmac(master_secret.as_bytes(), KEY_LABEL)
}

/// `mediaUrlExpiry`: the end of the next hour bucket (unix seconds), between 1 and 2 hours after `now_ms`.
pub fn media_url_expiry(now_ms: i64) -> i64 {
    (now_ms.div_euclid(1000).div_euclid(MEDIA_URL_BUCKET_S) + 2) * MEDIA_URL_BUCKET_S
}

/// `mediaSignature`.
pub fn media_signature(key: &[u8], kind: &str, id: &str, size: MediaSize, user_id: &str, exp: i64) -> String {
    URL_SAFE_NO_PAD.encode(hmac(key, format!("{kind}|{id}|{}|{user_id}|{exp}", size.as_str()).as_bytes()))
}

/// Constant-time equality of two byte strings of the same length (`timingSafeEqual`): every byte is looked at.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `verifyMediaSignature`: `sig` signs this media for this member, and `exp` is ahead (but no further than two buckets).
#[allow(clippy::too_many_arguments)]
pub fn verify_media_signature(key: &[u8], kind: &str, id: &str, size: MediaSize, user_id: &str, exp: Option<&str>, sig: Option<&str>, now_ms: i64) -> bool {
    let (Some(exp), Some(sig)) = (exp, sig) else { return false };
    if exp.is_empty() || exp.len() > 12 || !exp.bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let e: i64 = exp.parse().expect("digits");
    let now = now_ms.div_euclid(1000);
    if e <= now || e > now + 2 * MEDIA_URL_BUCKET_S {
        return false;
    }
    constant_time_eq(media_signature(key, kind, id, size, user_id, e).as_bytes(), sig.as_bytes())
}

/// `signedMaxAge`: what is left of the URL's validity, one hour at most.
pub fn signed_max_age(exp: i64, now_ms: i64) -> i64 {
    (exp - now_ms.div_euclid(1000)).clamp(0, MEDIA_URL_BUCKET_S)
}

fn photo_path(id: &str, size: MediaSize) -> String {
    match size {
        MediaSize::Full => format!("/api/photos/{id}/image"),
        MediaSize::Thumb => format!("/api/photos/{id}/image?size=thumb"),
    }
}

/// `signedMediaUrl`: `…/image[?size=thumb]&exp=…&sig=…`.
pub fn signed_media_url(key: &[u8], id: &str, size: MediaSize, user_id: &str, now_ms: i64) -> String {
    let exp = media_url_expiry(now_ms);
    let sep = if size == MediaSize::Thumb { '&' } else { '?' };
    format!("{}{sep}exp={exp}&sig={}", photo_path(id, size), media_signature(key, "photo", id, size, user_id, exp))
}

/// Key of the signatures, derived from SEED_MASTER_KEY (dev fallback key in development, like the draws).
pub fn media_key(p: &Platform) -> Result<Vec<u8>> {
    Ok(derive_media_key(&p.settings.seed_master_key()?))
}

/// `mediaUrls(userId)`: URL builder for the member a response is for, signed when `privateMedia` is on.
#[derive(Debug, Clone)]
pub struct MediaUrls {
    signed: Option<(Vec<u8>, String, i64)>,
}

impl MediaUrls {
    pub async fn for_user(p: &Platform, user_id: &str) -> Result<Self> {
        let signed = if p.flags.is_enabled(Flag::PrivateMedia).await? { Some((media_key(p)?, user_id.to_string(), p.clock.now_millis())) } else { None };
        Ok(Self { signed })
    }

    /// Plain URLs (flag off).
    pub fn plain() -> Self {
        Self { signed: None }
    }

    pub fn photo_sized(&self, id: &str, size: MediaSize) -> String {
        match &self.signed {
            Some((key, user, now)) => signed_media_url(key, id, size, user, *now),
            None => photo_path(id, size),
        }
    }

    /// Full-size photo or video.
    pub fn photo(&self, id: &str) -> String {
        self.photo_sized(id, MediaSize::Full)
    }

    /// Thumbnail of an image.
    pub fn thumb(&self, id: &str) -> String {
        self.photo_sized(id, MediaSize::Thumb)
    }
}

/// `photoPreviewUrl`: never signed.
pub fn photo_preview_url(id: &str) -> String {
    format!("/api/photos/{id}/preview")
}

/// `seriesCoverUrl`: never signed.
pub fn series_cover_url(slug: &str) -> String {
    format!("/api/series/{slug}/cover")
}

/// `mediaGraceUntil`: PRIVATE_MEDIA_GRACE_UNTIL (RFC 3339) in milliseconds; unset or unreadable: no grace.
pub fn media_grace_until(p: &Platform) -> Option<i64> {
    let raw = p.settings.var("PRIVATE_MEDIA_GRACE_UNTIL").map(str::trim).filter(|s| !s.is_empty())?;
    chrono::DateTime::parse_from_rfc3339(raw).ok().map(|d| d.timestamp_millis())
}

/// `checkMediaSignature`: signature check of the photo route; returns the Cache-Control of the answer.
/// Flag off: `exp`/`sig` are ignored. Flag on: a valid signature for this member is required (FORBIDDEN otherwise), except an
/// unsigned URL during the grace period (served, not cached).
pub async fn check_media_signature(p: &Platform, exp: Option<&str>, sig: Option<&str>, id: &str, size: MediaSize, user_id: &str) -> Result<String> {
    if !p.flags.is_enabled(Flag::PrivateMedia).await? {
        return Ok(LEGACY_CACHE.to_string());
    }
    let now = p.clock.now_millis();
    if exp.is_none() && sig.is_none() {
        if media_grace_until(p).is_some_and(|g| now < g) {
            return Ok("private, no-store".to_string());
        }
    } else if verify_media_signature(&media_key(p)?, "photo", id, size, user_id, exp, sig, now) {
        let e: i64 = exp.expect("verified").parse().expect("verified");
        return Ok(format!("private, max-age={}", signed_max_age(e, now)));
    }
    Err(Error::msg(ErrorCode::FORBIDDEN, "This media link has expired. Reload the page."))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MASTER: &str = "0000000000000000000000000000000000000000000000000000000000000000";
    const H: i64 = MEDIA_URL_BUCKET_S;
    // 2026-11-27 10:15:00 UTC.
    const NOW: i64 = 1_795_774_500_000;

    #[test]
    fn same_signature_as_node() {
        let key = derive_media_key(MASTER);
        assert_ne!(key, hex::decode(MASTER).unwrap());
        // Same vector as src/lib/media-signature.test.ts.
        assert_eq!(media_signature(&key, "photo", "ph1", MediaSize::Full, "u1", 1_800_000_000), "HVfGuvy-JHXtFXg4aUIwum6bX0Khw5ROb3GY8BPVqlk");
    }

    #[test]
    fn expiry_rounds_up_to_hour_buckets() {
        let start = NOW / 1000 / H * H;
        assert_eq!(media_url_expiry(NOW), start + 2 * H);
        assert_eq!(media_url_expiry(start * 1000), start + 2 * H);
        assert_eq!(media_url_expiry((start + H) * 1000 - 1), start + 2 * H);
        assert_eq!(media_url_expiry((start + H) * 1000), start + 3 * H);
        for t in [start * 1000, NOW, (start + H) * 1000 - 1] {
            let left = media_url_expiry(t) - t / 1000;
            assert!((H..=2 * H).contains(&left), "{left}");
        }
    }

    #[test]
    fn verifies_only_the_same_media_size_member_and_expiry() {
        let key = derive_media_key(MASTER);
        let exp = media_url_expiry(NOW);
        let sig = media_signature(&key, "photo", "ph1", MediaSize::Full, "u1", exp);
        let e = exp.to_string();
        let ok = |id: &str, size, user: &str, e: Option<&str>, s: Option<&str>, now| verify_media_signature(&key, "photo", id, size, user, e, s, now);
        assert!(ok("ph1", MediaSize::Full, "u1", Some(&e), Some(&sig), NOW));
        assert!(!ok("ph2", MediaSize::Full, "u1", Some(&e), Some(&sig), NOW));
        assert!(!ok("ph1", MediaSize::Thumb, "u1", Some(&e), Some(&sig), NOW));
        assert!(!ok("ph1", MediaSize::Full, "u2", Some(&e), Some(&sig), NOW));
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&(exp + H).to_string()), Some(&sig), NOW));
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&e), Some(&format!("{}x", &sig[..sig.len() - 1])), NOW));
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&e), Some(&sig[1..]), NOW));
        assert!(!ok("ph1", MediaSize::Full, "u1", None, Some(&sig), NOW));
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&e), None, NOW));
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&format!("{e}.0")), Some(&sig), NOW));
        // Expired at `exp`, and an expiry further than two buckets was never handed out.
        assert!(ok("ph1", MediaSize::Full, "u1", Some(&e), Some(&sig), exp * 1000 - 1));
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&e), Some(&sig), exp * 1000));
        let far = exp + 2 * H;
        let far_sig = media_signature(&key, "photo", "ph1", MediaSize::Full, "u1", far);
        assert!(!ok("ph1", MediaSize::Full, "u1", Some(&far.to_string()), Some(&far_sig), NOW));
        assert!(!verify_media_signature(&derive_media_key(&"1".repeat(64)), "photo", "ph1", MediaSize::Full, "u1", Some(&e), Some(&sig), NOW));
    }

    #[test]
    fn constant_time_comparison() {
        assert!(constant_time_eq(b"abcd", b"abcd"));
        // A difference anywhere, first or last byte, is found (every byte is folded in, no early exit).
        assert!(!constant_time_eq(b"xbcd", b"abcd"));
        assert!(!constant_time_eq(b"abcx", b"abcd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn signed_urls_and_max_age() {
        let key = derive_media_key(MASTER);
        let url = signed_media_url(&key, "ph1", MediaSize::Thumb, "u1", NOW);
        assert!(url.starts_with(&format!("/api/photos/ph1/image?size=thumb&exp={}&sig=", media_url_expiry(NOW))), "{url}");
        assert!(signed_media_url(&key, "ph1", MediaSize::Full, "u1", NOW).starts_with("/api/photos/ph1/image?exp="));
        assert_eq!(MediaUrls::plain().thumb("ph1"), "/api/photos/ph1/image?size=thumb");
        let exp = media_url_expiry(NOW);
        assert_eq!(signed_max_age(exp, NOW), H);
        assert_eq!(signed_max_age(exp, (exp - 600) * 1000), 600);
        assert_eq!(signed_max_age(exp, exp * 1000 + 5000), 0);
    }
}
