//! # Feature: two-factor authentication (flag `twoFactor`, `src/server/two-factor.test.ts`, `src/lib/totp.test.ts`)
//!
//! - TOTP of RFC 6238 (HMAC-SHA-1, 6 digits, 30 s) over HOTP of RFC 4226, base32 of RFC 4648: the RFCs' own vectors.
//! - Enrolment (`/api/me/two-factor`, `/setup`, `/enable`): a secret shown as base32 and as an otpauth:// URI, stored
//!   encrypted with `TWO_FACTOR_KEY`, activated by a first code, which gives the 10 recovery codes (stored hashed).
//!   Without the key: TWO_FACTOR_UNAVAILABLE (503), the rest keeps working.
//! - Sign-in: after the password (or Google), an account with 2FA gets `{ twoFactor: true }` and the `oc_2fa` cookie
//!   (path `/api/auth/two-factor`, 10 minutes) instead of a session; `POST /api/auth/two-factor` with a code opens it.
//!   Current step ±1, never a step already used (replay), recovery codes once; limited per account and per address.
//! - `requireAdmin` / `requireSuperAdmin`: with the flag on, a moderator whose SESSION did not pass 2FA gets
//!   TWO_FACTOR_REQUIRED (403) and member visibility everywhere (`may_moderate`); their member routes keep working. The
//!   super admin resets a member's 2FA, journaled (RESET_TWO_FACTOR).
//! - Turning it on or off needs the password again (or a fresh session without one); turning it on signs out the other
//!   sessions; the setup never overwrites an enabled secret; 30 code attempts per account and per day.
//! - Flag off (the default): sign-in answers byte for byte as before, the 2FA routes answer FEATURE_DISABLED.
//!
//! ## How
//! Real requests through the identity router (`Ctx::call`); codes computed with `identity::totp` from the secret the
//! setup route shows (or decrypted from the database).

mod common;

use axum::http::StatusCode;
use common::{req, settings, setup_with, Ctx, PASSWORD};
use identity::totp::{base32_decode, base32_encode, hotp, hotp_with, is_recovery_code, match_step, new_recovery_code, normalize_code, otpauth_uri, recovery_hash, time_step, totp, totp_with, Algorithm};
use identity::two_factor::{check_second_factor_at, confirm_enrolment, decrypt_secret, start_enrolment, two_factor_keyring, CODE_ATTEMPTS_PER_ACCOUNT, CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY, REAUTH_WINDOW_MS};
use serde_json::{json, Value};

const KEY: &str = "q2Xh3QeH4Yb2m1kU7Qz8cS0pV9wL6nR5tA3dF1gJ8kE=";
const IP: &str = "203.0.113.9";

/* ---------- TOTP, without a database ---------- */

#[test]
fn hotp_matches_rfc_4226() {
    let secret = b"12345678901234567890";
    let expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    for (i, e) in expected.iter().enumerate() {
        assert_eq!(hotp(secret, i as u64), *e);
    }
}

#[test]
fn totp_matches_rfc_6238() {
    let sha1 = b"12345678901234567890".as_slice();
    let sha256 = b"12345678901234567890123456789012".as_slice();
    let sha512 = b"1234567890123456789012345678901234567890123456789012345678901234".as_slice();
    let table: [(i64, &str, &str, &str); 6] = [
        (59, "94287082", "46119246", "90693936"),
        (1111111109, "07081804", "68084774", "25091201"),
        (1111111111, "14050471", "67062674", "99943326"),
        (1234567890, "89005924", "91819424", "93441116"),
        (2000000000, "69279037", "90698825", "38618901"),
        (20000000000, "65353130", "77737706", "47863826"),
    ];
    for (t, a, b, c) in table {
        assert_eq!(totp_with(sha1, t * 1000, 8, Algorithm::Sha1), a);
        assert_eq!(totp_with(sha256, t * 1000, 8, Algorithm::Sha256), b);
        assert_eq!(totp_with(sha512, t * 1000, 8, Algorithm::Sha512), c);
    }
    assert_eq!(totp(sha1, 59_000), "287082");
    assert_eq!(hotp_with(sha1, 1, 6, Algorithm::Sha1), "287082");
    assert_eq!(time_step(59_000), 1);
}

#[test]
fn base32_matches_rfc_4648_and_the_uri_is_what_apps_read() {
    for (plain, b32) in [("", ""), ("f", "MY"), ("fo", "MZXQ"), ("foo", "MZXW6"), ("foob", "MZXW6YQ"), ("fooba", "MZXW6YTB"), ("foobar", "MZXW6YTBOI")] {
        assert_eq!(base32_encode(plain.as_bytes()), b32);
        assert_eq!(base32_decode(b32).unwrap(), plain.as_bytes());
    }
    assert_eq!(base32_decode("gezd gnbv").unwrap(), base32_decode("GEZDGNBV").unwrap());
    assert!(base32_decode("MZ1W").is_none());
    assert_eq!(
        otpauth_uri(b"12345678901234567890", "jo+x@test.local"),
        "otpauth://totp/OnlyCase:jo%2Bx%40test.local?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=OnlyCase&algorithm=SHA1&digits=6&period=30"
    );
}

#[test]
fn match_step_accepts_the_neighbouring_steps_only() {
    let secret = b"12345678901234567890";
    let now = 1_700_000_000_000;
    let step = time_step(now);
    assert_eq!(match_step(secret, &totp(secret, now), now), Some(step));
    assert_eq!(match_step(secret, &totp(secret, now - 30_000), now), Some(step - 1));
    assert_eq!(match_step(secret, &totp(secret, now + 30_000), now), Some(step + 1));
    assert_eq!(match_step(secret, &totp(secret, now - 60_000), now), None);
    assert_eq!(match_step(secret, &totp(secret, now + 60_000), now), None);
    assert_eq!(match_step(secret, "12345", now), None);
}

#[test]
fn recovery_codes_are_unambiguous_and_normalized() {
    let re = regex::Regex::new(r"^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$").unwrap();
    let codes: Vec<String> = (0..200).map(|_| new_recovery_code()).collect();
    for c in &codes {
        assert!(re.is_match(c), "{c}");
        assert!(is_recovery_code(&normalize_code(c)));
    }
    assert_eq!(codes.iter().collect::<std::collections::HashSet<_>>().len(), 200);
    assert_eq!(recovery_hash("ABCDE-fghjk"), recovery_hash(" abcde fghjk "));
    // Same hash as src/lib/totp.ts recoveryHash (SHA-256 of the labelled, normalized code).
    assert_eq!(recovery_hash("abcde-fghjk"), platform::session::sha256("onlycase-2fa-recovery-v1:abcdefghjk"));
}

/* ---------- routes ---------- */

async fn ctx_with(extra: &[(&str, &str)]) -> Ctx {
    let mut s = settings().with("TWO_FACTOR_KEY", KEY);
    for (k, v) in extra {
        s = s.with(k, v);
    }
    setup_with(s).await
}

async fn ctx() -> Ctx {
    let c = ctx_with(&[]).await;
    c.set_flag("twoFactor", true).await;
    c
}

fn login_body(email: &str) -> Value {
    json!({ "email": email, "password": PASSWORD })
}

/// The `oc_2fa` token a response sets.
fn pending_token(res: &common::Res) -> Option<String> {
    res.set_cookies().iter().find_map(|c| c.strip_prefix("oc_2fa=").map(|v| v.split(';').next().unwrap().to_string())).filter(|t| !t.is_empty())
}

async fn login(c: &Ctx, email: &str) -> common::Res {
    c.call(req("POST", "/api/auth/login").json(login_body(email)).header("x-forwarded-for", IP)).await
}

async fn send_code(c: &Ctx, token: &str, code: &str, ip: &str) -> common::Res {
    c.call(req("POST", "/api/auth/two-factor").json(json!({ "code": code })).cookie(format!("oc_2fa={token}")).header("x-forwarded-for", ip.to_string())).await
}

async fn secret_of(c: &Ctx, user_id: &str) -> Vec<u8> {
    let (key_id, sealed): (String, Vec<u8>) = sqlx::query_as(r#"SELECT "keyId", "secret" FROM "TwoFactor" WHERE "userId" = $1"#).bind(user_id).fetch_one(c.pool()).await.unwrap();
    decrypt_secret(&key_id, &sealed, user_id, &two_factor_keyring(&c.p)).unwrap()
}

/// The next step's code (inside the ±1 window, after the step the activation used).
async fn next_code(c: &Ctx, user_id: &str) -> String {
    totp(&secret_of(c, user_id).await, c.p.clock.now_millis() + 30_000)
}

async fn forget_step(c: &Ctx, user_id: &str) {
    sqlx::query(r#"UPDATE "TwoFactor" SET "lastStep" = NULL WHERE "userId" = $1"#).bind(user_id).execute(c.pool()).await.unwrap();
}

fn with_password() -> Value {
    json!({ "password": PASSWORD })
}

/// Full enrolment through the routes (with the password); the recovery codes and the enrolling session (the only one left).
async fn enrol_session(c: &Ctx, user_id: &str) -> (Vec<String>, String) {
    let session = c.session_for(user_id).await;
    let setup = c.call(req("POST", "/api/me/two-factor/setup").json(with_password()).session(&session)).await;
    assert_eq!(setup.status, StatusCode::OK, "{}", setup.text());
    let secret = base32_decode(setup.json()["secret"].as_str().unwrap()).unwrap();
    let body = json!({ "code": totp(&secret, c.p.clock.now_millis()), "password": PASSWORD });
    let res = c.call(req("POST", "/api/me/two-factor/enable").json(body).session(&session)).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    (res.json()["recoveryCodes"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect(), session)
}

async fn enrol(c: &Ctx, user_id: &str) -> Vec<String> {
    enrol_session(c, user_id).await.0
}

/// A session that passed the code step (as `POST /api/auth/two-factor` opens it).
async fn passed_session(c: &Ctx, user_id: &str) -> String {
    let token = c.session_for(user_id).await;
    sqlx::query(r#"UPDATE "Session" SET "twoFactorAt" = now() WHERE "tokenHash" = $1"#).bind(platform::session::sha256(&token)).execute(c.pool()).await.unwrap();
    token
}

async fn make_admin(c: &Ctx, id: &str) {
    c.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{id}'"#)).await;
}

/// Flag off: sign-in answers exactly as before (same body, same cookies), even for an account that turned 2FA on; the
/// 2FA routes are off; a moderator without 2FA keeps the moderation routes.
#[tokio::test]
async fn with_the_flag_off_nothing_changes() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    c.set_flag("twoFactor", false).await;
    let res = login(&c, "member@test.local").await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(res.set_cookies().iter().map(|c| c.split('=').next().unwrap().to_string()).collect::<Vec<_>>(), ["oc_session", "oc_locale"]);
    assert_eq!(c.count("TwoFactorChallenge", "TRUE").await, 0);
    let session = c.session_for(&member.id).await;
    for r in [
        c.call(req("GET", "/api/me/two-factor").session(&session)).await,
        c.call(req("POST", "/api/me/two-factor/setup").session(&session)).await,
        send_code(&c, "x", "123456", IP).await,
    ] {
        assert_eq!((r.status, r.code()), (StatusCode::SERVICE_UNAVAILABLE, json!("FEATURE_DISABLED")));
    }
    let admin = c.member("boss", Some(PASSWORD)).await;
    c.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, admin.id)).await;
    let s = c.session_for(&admin.id).await;
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&s)).await.status, StatusCode::OK);
}

/// Enrolment: text secret and otpauth URI, stored encrypted, activated by a first code; 10 hashed recovery codes.
#[tokio::test]
async fn enrolment_shows_the_secret_once_and_activates_on_a_first_code() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    let s = c.session_for(&member.id).await;
    let status = c.call(req("GET", "/api/me/two-factor").session(&s)).await.json();
    assert_eq!(status, json!({ "enabled": false, "enabledAt": null, "recoveryCodesLeft": 0, "available": true, "required": false }));
    let setup = c.call(req("POST", "/api/me/two-factor/setup").json(with_password()).session(&s)).await.json();
    let text = setup["secret"].as_str().unwrap();
    assert!(regex::Regex::new("^[A-Z2-7]{32}$").unwrap().is_match(text));
    assert_eq!(setup["uri"], format!("otpauth://totp/OnlyCase:member%40test.local?secret={text}&issuer=OnlyCase&algorithm=SHA1&digits=6&period=30"));
    let secret = base32_decode(text).unwrap();
    let (stored,): (Vec<u8>,) = sqlx::query_as(r#"SELECT "secret" FROM "TwoFactor" WHERE "userId" = $1"#).bind(&member.id).fetch_one(c.pool()).await.unwrap();
    assert!(!stored.windows(secret.len()).any(|w| w == secret.as_slice()));
    assert_eq!(secret_of(&c, &member.id).await, secret);

    let bad = c.call(req("POST", "/api/me/two-factor/enable").json(json!({ "code": "000000", "password": PASSWORD })).session(&s)).await;
    assert_eq!((bad.status, bad.code()), (StatusCode::BAD_REQUEST, json!("INVALID_CODE")));
    let ok = c.call(req("POST", "/api/me/two-factor/enable").json(json!({ "code": totp(&secret, c.p.clock.now_millis()), "password": PASSWORD })).session(&s)).await;
    assert_eq!(ok.status, StatusCode::OK);
    let codes: Vec<String> = ok.json()["recoveryCodes"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(codes.len(), 10);
    let mut hashes: Vec<String> = sqlx::query_scalar(r#"SELECT "codeHash" FROM "TwoFactorRecoveryCode" WHERE "userId" = $1"#).bind(&member.id).fetch_all(c.pool()).await.unwrap();
    let mut expected: Vec<String> = codes.iter().map(|c| recovery_hash(c)).collect();
    hashes.sort();
    expected.sort();
    assert_eq!(hashes, expected);
    let status = c.call(req("GET", "/api/me/two-factor").session(&s)).await.json();
    assert_eq!((status["enabled"].clone(), status["recoveryCodesLeft"].clone()), (json!(true), json!(10)));
    assert_eq!(c.call(req("POST", "/api/me/two-factor/setup").json(with_password()).session(&s)).await.status, StatusCode::BAD_REQUEST);
}

/// Without TWO_FACTOR_KEY: enrolment refused with a clear error; the rest works.
#[tokio::test]
async fn without_the_key_enrolment_is_refused() {
    let c = setup_with(settings()).await;
    c.set_flag("twoFactor", true).await;
    let member = c.member("member", Some(PASSWORD)).await;
    let s = c.session_for(&member.id).await;
    assert_eq!(c.call(req("GET", "/api/me/two-factor").session(&s)).await.json()["available"], json!(false));
    let res = c.call(req("POST", "/api/me/two-factor/setup").json(with_password()).session(&s)).await;
    assert_eq!((res.status, res.code()), (StatusCode::SERVICE_UNAVAILABLE, json!("TWO_FACTOR_UNAVAILABLE")));
    assert!(res.json()["error"]["message"].as_str().unwrap().contains("no encryption key"));
    assert_eq!(c.call(req("GET", "/api/me").session(&s)).await.status, StatusCode::OK);
}

/// Sign-in with 2FA: pending challenge, then the code; logged under the password method. Without 2FA: as before.
#[tokio::test]
async fn sign_in_asks_for_the_code_before_the_session() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    c.member("other", Some(PASSWORD)).await;
    let res = login(&c, "other@test.local").await;
    assert_eq!(res.json(), json!({ "ok": true }));
    assert!(res.session_token().is_some());

    enrol(&c, &member.id).await;
    let res = login(&c, "member@test.local").await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "twoFactor": true })));
    assert!(res.session_token().is_none());
    let cookie = res.set_cookies().into_iter().find(|c| c.starts_with("oc_2fa=")).unwrap();
    assert!(regex::Regex::new(r"^oc_2fa=[\w-]{43}; Path=/api/auth/two-factor; Expires=[^;]+ GMT; Max-Age=600; HttpOnly; SameSite=lax$").unwrap().is_match(&cookie), "{cookie}");
    let token = pending_token(&res).unwrap();
    let bad = send_code(&c, &token, "111111", IP).await;
    assert_eq!((bad.status, bad.code()), (StatusCode::BAD_REQUEST, json!("INVALID_CODE")));
    let ok = send_code(&c, &token, &next_code(&c, &member.id).await, IP).await;
    assert_eq!((ok.status, ok.json()), (StatusCode::OK, json!({ "ok": true })));
    assert!(ok.session_token().is_some());
    assert_eq!(ok.set_cookies()[0], "oc_2fa=; Path=/api/auth/two-factor; Max-Age=0; HttpOnly; SameSite=lax");
    assert_eq!(c.count("TwoFactorChallenge", "TRUE").await, 0);
    let log: Vec<(String, bool, Option<String>)> = sqlx::query_as(r#"SELECT "method", "success", "reason" FROM "ConnectionLog" WHERE "userId" = $1 ORDER BY "createdAt", "id""#)
        .bind(&member.id)
        .fetch_all(c.pool())
        .await
        .unwrap();
    assert_eq!(log, [("password".to_string(), false, Some("INVALID_CODE".to_string())), ("password".to_string(), true, None)]);
    // The token works once.
    let again = send_code(&c, &token, &next_code(&c, &member.id).await, IP).await;
    assert_eq!(again.code(), json!("INVALID_TOKEN"));
}

/// The same code never works twice; the window is the current step ±1.
#[tokio::test]
async fn replay_is_refused_and_the_window_is_one_step() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    let code = next_code(&c, &member.id).await;
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    assert_eq!(send_code(&c, &t, &code, IP).await.status, StatusCode::OK);
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    assert_eq!(send_code(&c, &t, &code, IP).await.code(), json!("INVALID_CODE"));

    let secret = secret_of(&c, &member.id).await;
    let keyring = two_factor_keyring(&c.p);
    let now = c.p.clock.now_millis();
    for offset in [-30_000, 0, 30_000] {
        forget_step(&c, &member.id).await;
        check_second_factor_at(&c.p, &member.id, &totp(&secret, now + offset), &keyring, now).await.unwrap();
    }
    for offset in [-60_000, 60_000] {
        forget_step(&c, &member.id).await;
        assert_eq!(common::code(check_second_factor_at(&c.p, &member.id, &totp(&secret, now + offset), &keyring, now).await), platform::ErrorCode::INVALID_CODE);
    }
    forget_step(&c, &member.id).await;
    check_second_factor_at(&c.p, &member.id, &totp(&secret, now), &keyring, now).await.unwrap();
    let (last,): (Option<i64>,) = sqlx::query_as(r#"SELECT "lastStep" FROM "TwoFactor" WHERE "userId" = $1"#).bind(&member.id).fetch_one(c.pool()).await.unwrap();
    assert_eq!(last, Some(time_step(now)));
    assert_eq!(common::code(check_second_factor_at(&c.p, &member.id, &totp(&secret, now - 30_000), &keyring, now).await), platform::ErrorCode::INVALID_CODE);
}

/// A recovery code signs in once, typed in any case, with or without its dash.
#[tokio::test]
async fn a_recovery_code_works_once() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    let codes = enrol(&c, &member.id).await;
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    assert_eq!(send_code(&c, &t, &format!(" {} ", codes[0].to_uppercase().replace('-', "")), IP).await.status, StatusCode::OK);
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    assert_eq!(send_code(&c, &t, &codes[0], IP).await.code(), json!("INVALID_CODE"));
    assert_eq!(send_code(&c, &t, &codes[1], IP).await.status, StatusCode::OK);
    let s = c.session_for(&member.id).await;
    assert_eq!(c.call(req("GET", "/api/me/two-factor").session(&s)).await.json()["recoveryCodesLeft"], json!(8));
}

/// Code attempts: 8 per 15 minutes per account (whatever the address), 30 per address.
#[tokio::test]
async fn code_attempts_are_limited_per_account_and_per_address() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    c.exec(r#"DELETE FROM "RateLimitHit""#).await;
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    for i in 0..CODE_ATTEMPTS_PER_ACCOUNT {
        assert_eq!(send_code(&c, &t, "000000", &format!("198.51.100.{i}")).await.status, StatusCode::BAD_REQUEST);
    }
    let res = send_code(&c, &t, &next_code(&c, &member.id).await, "198.51.100.200").await;
    assert_eq!((res.status, res.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
    c.exec(r#"DELETE FROM "RateLimitHit""#).await;
    c.exec(&format!(r#"INSERT INTO "RateLimitHit" ("key") SELECT '2fa-ip:{IP}' FROM generate_series(1, 30)"#)).await;
    assert_eq!(send_code(&c, &t, &next_code(&c, &member.id).await, IP).await.status, StatusCode::TOO_MANY_REQUESTS);
}

/// No pending sign-in (no cookie, expired): INVALID_TOKEN, « Log in again ».
#[tokio::test]
async fn an_expired_or_missing_challenge_asks_to_log_in_again() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    let res = c.call(req("POST", "/api/auth/two-factor").json(json!({ "code": "123456" }))).await;
    assert_eq!((res.status, res.code()), (StatusCode::BAD_REQUEST, json!("INVALID_TOKEN")));
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    c.exec(r#"UPDATE "TwoFactorChallenge" SET "expiresAt" = now() - interval '1 second'"#).await;
    assert_eq!(send_code(&c, &t, &next_code(&c, &member.id).await, IP).await.code(), json!("INVALID_TOKEN"));
}

/// A member turns 2FA off with a current code; sign-in is back to the password alone.
#[tokio::test]
async fn a_member_turns_it_off_with_a_code() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    let s = c.session_for(&member.id).await;
    assert_eq!(c.call(req("POST", "/api/me/two-factor/disable").json(json!({ "code": "000000", "password": PASSWORD })).session(&s)).await.status, StatusCode::BAD_REQUEST);
    let code = next_code(&c, &member.id).await;
    // A valid code alone is not enough: the password too.
    let alone = c.call(req("POST", "/api/me/two-factor/disable").json(json!({ "code": code })).session(&s)).await;
    assert_eq!((alone.status, alone.code()), (StatusCode::FORBIDDEN, json!("REAUTHENTICATION_REQUIRED")));
    assert_eq!(c.call(req("POST", "/api/me/two-factor/disable").json(json!({ "code": code, "password": PASSWORD })).session(&s)).await.json(), json!({ "ok": true }));
    assert_eq!(c.count("TwoFactor", "TRUE").await, 0);
    assert_eq!(c.count("TwoFactorRecoveryCode", "TRUE").await, 0);
    assert_eq!(login(&c, "member@test.local").await.json(), json!({ "ok": true }));
}

/// With the flag on, moderators need 2FA for the moderation routes (TWO_FACTOR_REQUIRED, 403); member routes still work;
/// a member keeps the 404.
#[tokio::test]
async fn moderators_must_turn_it_on_to_moderate() {
    let c = ctx().await;
    let admin = c.member("boss", Some(PASSWORD)).await;
    c.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, admin.id)).await;
    let s = c.session_for(&admin.id).await;
    let res = c.call(req("GET", "/api/admin/access-requests").session(&s)).await;
    assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("TWO_FACTOR_REQUIRED")));
    assert!(res.json()["error"]["message"].as_str().unwrap().contains("Account settings"));
    assert_eq!(c.call(req("GET", "/api/me").session(&s)).await.status, StatusCode::OK);
    assert_eq!(c.call(req("GET", "/api/me/two-factor").session(&s)).await.json()["required"], json!(true));
    let member = c.member("member", Some(PASSWORD)).await;
    let m = c.session_for(&member.id).await;
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&m)).await.status, StatusCode::NOT_FOUND);
    let (_, enrolled) = enrol_session(&c, &admin.id).await;
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&enrolled)).await.status, StatusCode::OK);
}

/// The super admin resets a member's 2FA (needs 2FA themself), journaled; anyone else gets a 404.
#[tokio::test]
async fn the_super_admin_resets_a_members_two_factor() {
    let c = ctx_with(&[("SUPER_ADMIN_EMAIL", "boss@test.local")]).await;
    c.set_flag("twoFactor", true).await;
    let admin = c.member("boss", Some(PASSWORD)).await;
    c.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, admin.id)).await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    let s = c.session_for(&admin.id).await;
    let reset = |id: String| req("DELETE", format!("/api/admin/users/{id}/two-factor"));
    assert_eq!(c.call(reset(member.id.clone()).session(&s)).await.status, StatusCode::FORBIDDEN);
    let (_, s) = enrol_session(&c, &admin.id).await;
    assert_eq!(c.call(reset(member.id.clone()).session(&s)).await.json(), json!({ "reset": true }));
    assert_eq!(c.call(reset(member.id.clone()).session(&s)).await.json(), json!({ "reset": false }));
    assert_eq!(c.count("TwoFactor", &format!(r#""userId" = '{}'"#, member.id)).await, 0);
    let rows: Vec<(Option<String>, String, String, String)> =
        sqlx::query_as(r#"SELECT "adminId", "targetType", "targetId", "targetLabel" FROM "ModerationLog" WHERE "action" = 'RESET_TWO_FACTOR'"#).fetch_all(c.pool()).await.unwrap();
    assert_eq!(rows, [(Some(admin.id.clone()), "user".to_string(), member.id.clone(), "member".to_string())]);
    let m = c.session_for(&member.id).await;
    assert_eq!(c.call(reset(admin.id.clone()).session(&m)).await.status, StatusCode::NOT_FOUND);
}

/// The gate is per session: a session opened before the enrolment (stolen) is signed out by it; a session that did not
/// pass the code step gets « Log in again »; the code step's session moderates; a reset locks every session again.
#[tokio::test]
async fn the_moderation_gate_is_per_session() {
    let c = ctx().await;
    let admin = c.member("boss", Some(PASSWORD)).await;
    make_admin(&c, &admin.id).await;
    let stolen = c.session_for(&admin.id).await;
    let (_, enrolled) = enrol_session(&c, &admin.id).await;
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&enrolled)).await.status, StatusCode::OK);
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&stolen)).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(c.count("Session", &format!(r#""userId" = '{}'"#, admin.id)).await, 1);

    let plain = c.session_for(&admin.id).await;
    let res = c.call(req("GET", "/api/admin/access-requests").session(&plain)).await;
    assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("TWO_FACTOR_REQUIRED")));
    assert_eq!(res.json()["error"]["message"], json!("Log in again with your two-factor code to use the moderation tools."));

    let t = pending_token(&login(&c, "boss@test.local").await).unwrap();
    let opened = send_code(&c, &t, &next_code(&c, &admin.id).await, IP).await;
    let token = opened.session_token().unwrap();
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&token)).await.status, StatusCode::OK);

    c.exec(&format!(r#"DELETE FROM "TwoFactor" WHERE "userId" = '{}'"#, admin.id)).await;
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&token)).await.code(), json!("TWO_FACTOR_REQUIRED"));
}

/// A moderator session that did not pass 2FA sees what a member sees: `may_moderate` is false for it (review visibility,
/// photos, feature requests…); flag off, nothing is read.
#[tokio::test]
async fn a_locked_moderator_session_has_member_visibility() {
    let c = ctx().await;
    let admin = c.member("boss", Some(PASSWORD)).await;
    make_admin(&c, &admin.id).await;
    let cookie = |t: &str| {
        let mut h = axum::http::HeaderMap::new();
        h.insert("cookie", format!("oc_session={t}").parse().unwrap());
        h
    };
    let locked = platform::auth::current_user(&c.p, &cookie(&c.session_for(&admin.id).await)).await.unwrap().unwrap();
    assert!(locked.two_factor_locked);
    assert!(!platform::auth::may_moderate(&c.p, &locked));
    assert!(platform::auth::hidden_in_review(&c.p, "IN_REVIEW", "someone", Some(&locked)));
    enrol(&c, &admin.id).await;
    let verified = platform::auth::current_user(&c.p, &cookie(&passed_session(&c, &admin.id).await)).await.unwrap().unwrap();
    assert!(platform::auth::may_moderate(&c.p, &verified));
    assert!(!platform::auth::hidden_in_review(&c.p, "IN_REVIEW", "someone", Some(&verified)));
    c.set_flag("twoFactor", false).await;
    let off = platform::auth::current_user(&c.p, &cookie(&c.session_for(&admin.id).await)).await.unwrap().unwrap();
    assert!(platform::auth::may_moderate(&c.p, &off));
}

/// Someone holding a moderator's session but not the password can't enrol their own authenticator.
#[tokio::test]
async fn enrolment_needs_the_password_again() {
    let c = ctx().await;
    let admin = c.member("boss", Some(PASSWORD)).await;
    make_admin(&c, &admin.id).await;
    let s = c.session_for(&admin.id).await;
    for body in [json!({}), json!({ "password": "wrong-password-0" })] {
        let res = c.call(req("POST", "/api/me/two-factor/setup").json(body).session(&s)).await;
        assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("REAUTHENTICATION_REQUIRED")));
        assert_eq!(res.json()["error"]["message"], json!("Incorrect password."));
    }
    let setup = c.call(req("POST", "/api/me/two-factor/setup").json(with_password()).session(&s)).await.json();
    let code = totp(&base32_decode(setup["secret"].as_str().unwrap()).unwrap(), c.p.clock.now_millis());
    let res = c.call(req("POST", "/api/me/two-factor/enable").json(json!({ "code": code })).session(&s)).await;
    assert_eq!(res.code(), json!("REAUTHENTICATION_REQUIRED"));
    assert_eq!(c.count("TwoFactor", r#""enabledAt" IS NOT NULL"#).await, 0);
}

/// An account without a password (Google) needs a session opened less than 10 minutes ago.
#[tokio::test]
async fn a_google_account_needs_a_fresh_session() {
    let c = ctx().await;
    let member = c.member("member", None).await;
    let old = c.session_for(&member.id).await;
    sqlx::query(r#"UPDATE "Session" SET "createdAt" = $1"#).bind(c.p.now() - chrono::Duration::milliseconds(REAUTH_WINDOW_MS + 1000)).execute(c.pool()).await.unwrap();
    let res = c.call(req("POST", "/api/me/two-factor/setup").json(json!({})).session(&old)).await;
    assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("REAUTHENTICATION_REQUIRED")));
    assert!(res.json()["error"]["message"].as_str().unwrap().contains("log in again"));
    let fresh = c.session_for(&member.id).await;
    let setup = c.call(req("POST", "/api/me/two-factor/setup").json(json!({})).session(&fresh)).await;
    assert_eq!(setup.status, StatusCode::OK, "{}", setup.text());
    let code = totp(&base32_decode(setup.json()["secret"].as_str().unwrap()).unwrap(), c.p.clock.now_millis());
    assert_eq!(c.call(req("POST", "/api/me/two-factor/enable").json(json!({ "code": code })).session(&fresh)).await.status, StatusCode::OK);
}

/// The setup never overwrites an enabled secret; two activations racing with the same code: exactly one wins.
#[tokio::test]
async fn enrolment_is_atomic() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    let before: (Vec<u8>, Option<chrono::NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "secret", "enabledAt" FROM "TwoFactor" WHERE "userId" = $1"#).bind(&member.id).fetch_one(c.pool()).await.unwrap();
    let user = c.user("member@test.local").await;
    assert_eq!(common::code(start_enrolment(&c.p, &user).await), platform::ErrorCode::INVALID_INPUT);
    let after: (Vec<u8>, Option<chrono::NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "secret", "enabledAt" FROM "TwoFactor" WHERE "userId" = $1"#).bind(&member.id).fetch_one(c.pool()).await.unwrap();
    assert_eq!(before, after);

    let other = c.member("other", Some(PASSWORD)).await;
    let user = c.user("other@test.local").await;
    let setup = start_enrolment(&c.p, &user).await.unwrap();
    let code = totp(&base32_decode(setup["secret"].as_str().unwrap()).unwrap(), c.p.clock.now_millis());
    let (a, b) = tokio::join!(confirm_enrolment(&c.p, &other.id, &code, None), confirm_enrolment(&c.p, &other.id, &code, None));
    assert_eq!([a.is_ok(), b.is_ok()].iter().filter(|ok| **ok).count(), 1);
    assert_eq!(c.count("TwoFactorRecoveryCode", &format!(r#""userId" = '{}'"#, other.id)).await, 10);
}

/// On top of the 8 per 15 minutes: 30 code attempts per account and per day, with the same error.
#[tokio::test]
async fn code_attempts_are_capped_per_day() {
    let c = ctx().await;
    let member = c.member("member", Some(PASSWORD)).await;
    enrol(&c, &member.id).await;
    c.exec(r#"DELETE FROM "RateLimitHit""#).await;
    c.exec(&format!(
        r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT '2fa-day:{}', now() - interval '1 hour' FROM generate_series(1, {CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY})"#,
        member.id
    ))
    .await;
    let t = pending_token(&login(&c, "member@test.local").await).unwrap();
    let res = send_code(&c, &t, &next_code(&c, &member.id).await, "198.51.100.7").await;
    assert_eq!((res.status, res.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
}

/// The first password of a Google account: flag off, as before (any session); flag on, a session opened less than 10
/// minutes ago (else a stolen session could set a password, then turn 2FA on with it).
#[tokio::test]
async fn the_first_password_of_a_google_account_needs_a_recent_sign_in() {
    let c = ctx_with(&[]).await;
    let set = |s: &str| req("PUT", "/api/me/password").json(json!({ "password": "another-strong-pass-77" })).session(s);
    let early = c.member("early", None).await;
    let old = aged_session(&c, &early.id).await;
    assert_eq!(c.call(set(&old)).await.status, StatusCode::OK);

    c.set_flag("twoFactor", true).await;
    let member = c.member("member", None).await;
    let old = aged_session(&c, &member.id).await;
    let res = c.call(set(&old)).await;
    assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("REAUTHENTICATION_REQUIRED")));
    assert_eq!(c.count("User", r#""username" = 'member' AND "passwordHash" IS NULL"#).await, 1);
    let fresh = c.session_for(&member.id).await;
    assert_eq!(c.call(set(&fresh)).await.status, StatusCode::OK);
}

/// A password change keeps the session's two-factor mark: the moderator keeps moderating on this device.
#[tokio::test]
async fn a_password_change_keeps_the_two_factor_mark() {
    let c = ctx().await;
    let admin = c.member("boss", Some(PASSWORD)).await;
    make_admin(&c, &admin.id).await;
    let (_, s) = enrol_session(&c, &admin.id).await;
    let res = c.call(req("PUT", "/api/me/password").json(json!({ "current": PASSWORD, "password": "another-strong-pass-77" })).session(&s)).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    let token = res.session_token().unwrap();
    assert_eq!(c.call(req("GET", "/api/admin/access-requests").session(&token)).await.status, StatusCode::OK);
}

/// A session opened just over 10 minutes ago.
async fn aged_session(c: &Ctx, user_id: &str) -> String {
    let token = c.session_for(user_id).await;
    sqlx::query(r#"UPDATE "Session" SET "createdAt" = $2 WHERE "tokenHash" = $1"#)
        .bind(platform::session::sha256(&token))
        .bind(c.p.now() - chrono::Duration::milliseconds(REAUTH_WINDOW_MS + 1000))
        .execute(c.pool())
        .await
        .unwrap();
    token
}
