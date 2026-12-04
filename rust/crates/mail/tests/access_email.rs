//! # Feature: one-click decisions on a beta access request
//!
//! The moderator's "new access request" email carries signed links (HMAC-SHA256 with `EMAIL_ACTION_SECRET`, valid 14
//! days) to accept or decline. A link only opens a confirmation page (mail scanners fetch links), and a tampered, swapped
//! or expired link is refused with `INVALID_TOKEN`. Without a secret in production there are no links, only the panel;
//! in development a fixed fallback secret is used. What the requester typed is escaped in the HTML.
//!
//! ## What is tested
//! `sign_access_action`, `verify_access_action`, `access_requested_html`, `esc` (src/access_email.rs). The decide
//! route itself (`/api/access-requests/decide`) belongs to the identity service and is tested there.
//!
//! ## How
//! Port of the "signed decision links" tests of `src/server/access-email.test.ts`, plus the secret configuration and the
//! malformed payloads. Times are passed explicitly, as the TypeScript tests do.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use mail::access_email::{access_requested_html, sign_access_action, verify_access_action, AccessAction, AccessLinks, RequestInfo, LINK_TTL_MS};
use platform::{ErrorCode, Locale, Settings};

fn dev() -> Settings {
    Settings::development()
}

/// A token verifies back to its request and action; a forged payload with the real signature, an altered signature, an
/// expired token and garbage are all refused.
#[test]
fn round_trips_and_rejects_a_tampered_swapped_or_expired_token() {
    let token = sign_access_action(&dev(), "req1", AccessAction::Approve, 1_000).unwrap();
    assert_eq!(verify_access_action(&dev(), &token, 2_000).unwrap(), ("req1".to_string(), AccessAction::Approve));

    let (payload, sig) = token.split_once('.').unwrap();
    let forged = URL_SAFE_NO_PAD.encode(br#"{"id":"req1","a":"reject","exp":9000000000000000}"#);
    let invalid = |t: &str, now: i64| verify_access_action(&dev(), t, now).unwrap_err().code();
    assert_eq!(invalid(&format!("{forged}.{sig}"), 2_000), Some(ErrorCode::INVALID_TOKEN));
    assert_eq!(invalid(&format!("{payload}.{}xx", &sig[..sig.len() - 2]), 2_000), Some(ErrorCode::INVALID_TOKEN));
    assert_eq!(invalid(&token, 1_000 + 15 * 86_400_000), Some(ErrorCode::INVALID_TOKEN));
    assert_eq!(invalid("garbage", 2_000), Some(ErrorCode::INVALID_TOKEN));
}

/// A token is valid up to and including its expiry instant (14 days), not one millisecond after.
#[test]
fn expiry_is_inclusive() {
    let token = sign_access_action(&dev(), "r", AccessAction::Reject, 0).unwrap();
    assert!(verify_access_action(&dev(), &token, LINK_TTL_MS).is_ok());
    assert!(verify_access_action(&dev(), &token, LINK_TTL_MS + 1).is_err());
}

/// The refusal message is "This link is invalid or has expired." (400).
#[test]
fn the_refusal_is_invalid_token_with_its_message() {
    let e = verify_access_action(&dev(), "a.b", 0).unwrap_err();
    assert_eq!(e.message(), "This link is invalid or has expired.");
    assert_eq!(ErrorCode::INVALID_TOKEN.status(), 400);
}

/// In production without `EMAIL_ACTION_SECRET`, no link is signed and none verifies; with it, both work. In
/// development, a fallback secret is used; a token signed with another secret is refused.
#[test]
fn the_secret_comes_from_email_action_secret() {
    let prod = Settings::development().with("NODE_ENV", "production");
    assert_eq!(sign_access_action(&prod, "r", AccessAction::Approve, 0), None);
    let dev_token = sign_access_action(&dev(), "r", AccessAction::Approve, 0).unwrap();
    assert!(verify_access_action(&prod, &dev_token, 0).is_err());

    let with_secret = prod.clone().with("EMAIL_ACTION_SECRET", "s3cret");
    let token = sign_access_action(&with_secret, "r", AccessAction::Approve, 0).unwrap();
    assert!(verify_access_action(&with_secret, &token, 0).is_ok());
    assert!(verify_access_action(&dev(), &token, 0).is_err(), "signed with another secret");
    // An empty secret counts as none.
    assert_eq!(sign_access_action(&prod.with("EMAIL_ACTION_SECRET", ""), "r", AccessAction::Approve, 0), None);
}

/// Like `token.split(".")` destructured into two parts, anything after a second dot is ignored.
#[test]
fn extra_dot_separated_parts_are_ignored() {
    let token = sign_access_action(&dev(), "r", AccessAction::Approve, 0).unwrap();
    assert!(verify_access_action(&dev(), &format!("{token}.whatever"), 0).is_ok());
    assert!(verify_access_action(&dev(), &format!(".{token}"), 0).is_err());
}

fn signed(payload_json: &str) -> String {
    // Re-signs an arbitrary payload with the development secret, as an attacker who knew it could.
    use hmac::{Hmac, Mac};
    let payload = URL_SAFE_NO_PAD.encode(payload_json.as_bytes());
    let mut m = Hmac::<sha2::Sha256>::new_from_slice(b"dev-only-email-action-secret").unwrap();
    m.update(payload.as_bytes());
    format!("{payload}.{}", URL_SAFE_NO_PAD.encode(m.finalize().into_bytes()))
}

/// A correctly signed payload must still be a JSON object with a string id, approve/reject and a numeric expiry; a JSON
/// `null` payload is an uncaught error in Node (500), kept as such.
#[test]
fn a_signed_but_malformed_payload_is_refused() {
    for bad in [r#"{"id":1,"a":"approve","exp":9e15}"#, r#"{"id":"x","a":"delete","exp":9e15}"#, r#"{"id":"x","a":"approve","exp":"9e15"}"#, "[1]", "\"text\"", "not json"] {
        assert_eq!(verify_access_action(&dev(), &signed(bad), 0).unwrap_err().code(), Some(ErrorCode::INVALID_TOKEN), "{bad}");
    }
    assert!(verify_access_action(&dev(), &signed(r#"{"id":"x","a":"reject","exp":5}"#), 0).is_ok());
    let null = verify_access_action(&dev(), &signed("null"), 0).unwrap_err();
    assert_eq!(null.code(), None, "500 INTERNAL");
}

/// What the requester typed (name, message) is escaped in the email, and so are the link URLs.
#[test]
fn escapes_what_the_requester_typed_in_the_email() {
    let html = access_requested_html(
        &RequestInfo { email: "a@b.c".into(), first_name: "<script>x</script>".into(), last_name: "Doe".into(), username: Some("x_<b>".into()), creator: true, message: Some("\"><img src=x onerror=alert(1)>".into()), created_at: None, referrer: None },
        &AccessLinks { panel: "http://app.test".into(), approve: Some("http://app.test/a?t=1&x=2".into()), reject: Some("http://app.test/r".into()) },
        Locale::EN,
    );
    assert!(!html.contains("<script>x"));
    assert!(!html.contains("<img src=x"));
    assert!(html.contains("&lt;script&gt;"));
    assert!(html.contains(r#"href="http://app.test/a?t=1&amp;x=2""#));
}

/// Without signed links, the email has no Accept/Decline buttons, only the panel link.
#[test]
fn no_buttons_without_signed_links() {
    let req = RequestInfo { email: "a@b.c".into(), first_name: "Ana".into(), last_name: "Martin".into(), username: None, creator: false, message: None, created_at: None, referrer: None };
    let html = access_requested_html(&req, &AccessLinks { panel: "http://app.test/p".into(), approve: None, reject: None }, Locale::EN);
    assert!(!html.contains("#16a34a"));
    assert!(html.contains(r#"href="http://app.test/p""#));
    assert!(html.contains("No message"));
}
