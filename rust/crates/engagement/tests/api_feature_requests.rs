//! # Feature: the feature request routes
//!
//! `POST /api/feature-requests` (featureRequests flag, session, 10 an hour, multipart `title`, `description` and up to 8
//! non-empty `files`), `GET /api/feature-requests` (the board; flag except for admins),
//! `GET /api/feature-requests/attachments/{id}` (an image inline as WebP, a zip as a download named in ASCII and UTF-8,
//! private cache, nosniff), and the admin `POST|DELETE /api/admin/feature-requests/{id}`.
//!
//! ## What is tested
//! The feature request handlers of src/http.rs, including the multipart reading and the download headers.
//!
//! ## How
//! Multipart bodies built by hand; requests through the whole router.

mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use common::{err_code, png, setup, zip, Ctx};
use serde_json::json;

const BOUNDARY: &str = "XoCbOuNdArY";

/// A multipart body: text fields, then files (name, file name, bytes).
fn multipart(fields: &[(&str, &str)], files: &[(&str, &str, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    for (name, value) in fields {
        out.extend(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
    }
    for (name, file_name, data) in files {
        out.extend(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{file_name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
        out.extend(data);
        out.extend(b"\r\n");
    }
    out.extend(format!("--{BOUNDARY}--\r\n").as_bytes());
    out
}

async fn post(ctx: &Ctx, cookie: &str, body: Vec<u8>) -> (StatusCode, serde_json::Value) {
    let req = Request::builder()
        .method("POST")
        .uri("/api/feature-requests")
        .header("host", "localhost:4001")
        .header("cookie", cookie)
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap();
    let (status, body, _) = ctx.send(req).await;
    (status, body)
}

/// Posting with files, the board, and the downloads with their headers.
#[tokio::test]
async fn requests_with_files_and_their_downloads() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let body = multipart(&[("title", "Dark mode"), ("description", "Please.")], &[("files", "mockup.png", png(40, 30)), ("files", "Résumé v2+.zip", zip()), ("files", "empty.zip", vec![])]);
    let (status, created) = post(&ctx, &fan, body).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert!(created["id"].is_string());
    let (_, board, _) = ctx.call("GET", "/api/feature-requests", Some(&fan), None, &[]).await;
    let attachments = board["requests"][0]["attachments"].as_array().unwrap();
    assert_eq!(attachments.len(), 2, "the empty file is left out");
    let image_url = attachments[0]["url"].as_str().unwrap().to_string();
    let zip_url = attachments[1]["url"].as_str().unwrap().to_string();

    let (status, bytes, headers) = ctx.call_bytes("GET", &image_url, Some(&fan)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(&bytes[8..12], b"WEBP");
    assert_eq!((headers[header::CONTENT_TYPE].to_str().unwrap(), headers[header::CONTENT_DISPOSITION].to_str().unwrap()), ("image/webp", "inline"));
    assert_eq!((headers[header::CACHE_CONTROL].to_str().unwrap(), headers["x-content-type-options"].to_str().unwrap(), headers[header::VARY].to_str().unwrap()), ("private, max-age=3600", "nosniff", "Cookie"));
    let (status, bytes, headers) = ctx.call_bytes("GET", &zip_url, Some(&fan)).await;
    assert_eq!((status, bytes), (StatusCode::OK, zip()));
    assert_eq!(headers[header::CONTENT_TYPE].to_str().unwrap(), "application/zip");
    assert_eq!(headers[header::CONTENT_DISPOSITION].to_str().unwrap(), "attachment; filename=\"R_sum_ v2+.zip\"; filename*=UTF-8''R%C3%A9sum%C3%A9%20v2%2B.zip");

    // Another member sees the image, not the zip.
    let other = ctx.cookie(&ctx.member("o@test.local", "other", false).await).await;
    assert_eq!(ctx.call_bytes("GET", &image_url, Some(&other)).await.0, StatusCode::OK);
    assert_eq!(ctx.call_bytes("GET", &zip_url, Some(&other)).await.0, StatusCode::NOT_FOUND);
}

/// A missing title, a file as the title, too many files, a body that isn't multipart (500, like `req.formData()`).
#[tokio::test]
async fn bad_forms_are_refused() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body) = post(&ctx, &fan, multipart(&[("description", "Please.")], &[])).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, body) = post(&ctx, &fan, multipart(&[("description", "Please.")], &[("title", "t.txt", b"x".to_vec())])).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let nine: Vec<(&str, &str, Vec<u8>)> = (0..9).map(|_| ("files", "x.zip", zip())).collect();
    let (status, body) = post(&ctx, &fan, multipart(&[("title", "T"), ("description", "D")], &nine)).await;
    assert_eq!((status, body["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("At most 8 files.")));
    let (status, body, _) = ctx.call("POST", "/api/feature-requests", Some(&fan), Some(json!({ "title": "T" })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL"));
}

/// Upload audit (src/server/upload-audit.test.ts): a body declared larger than every file together may weigh (50 MB +
/// the multipart envelope) is refused before it is read (400 `INVALID_INPUT`), nothing created; the same form with its
/// real size goes through.
#[tokio::test]
async fn a_body_over_the_total_is_refused_unread() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let body = multipart(&[("title", "Dark mode"), ("description", "Please.")], &[("files", "mockup.png", png(40, 30))]);
    let send = |length: String| {
        Request::builder()
            .method("POST")
            .uri("/api/feature-requests")
            .header("host", "localhost:4001")
            .header("cookie", &fan)
            .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
            .header(header::CONTENT_LENGTH, length)
            .body(Body::from(body.clone()))
            .unwrap()
    };
    let over = engagement::feature_requests::MAX_TOTAL_BYTES + catalog::upload_body::MULTIPART_ENVELOPE_BYTES + 1;
    let (status, res, _) = ctx.send(send(over.to_string())).await;
    assert_eq!((status, err_code(&res), res["error"]["message"].clone()), (StatusCode::BAD_REQUEST, "INVALID_INPUT", json!("Attachments are too large (50 MB in total).")));
    assert_eq!(ctx.count("FeatureRequest", "").await, 0);
    let (status, res, _) = ctx.send(send(body.len().to_string())).await;
    assert_eq!(status, StatusCode::OK, "{res}");
    assert_eq!(ctx.count("FeatureRequestAttachment", "").await, 1);
}

/// Storage quota (flag `storageQuota`, src/server/storage-quota.test.ts): attachments count toward the member's daily
/// upload limit; over it, 409 `STORAGE_QUOTA_REACHED` with the message, nothing created; a request without files is
/// never refused. Flag off: the same request goes through and nothing is counted.
#[tokio::test]
async fn attachments_count_toward_the_storage_quota() {
    let ctx = common::setup_with(platform::Settings::development().with("STORAGE_QUOTA_DAILY_MB", "1")).await;
    let fan = ctx.cookie(&ctx.fan).await;
    ctx.exec(&format!(r#"INSERT INTO "StorageUpload" ("id", "userId", "kind", "bytes", "createdAt") VALUES ('u1', '{}', 'photo', 1048576, now() - interval '1 hour')"#, ctx.fan)).await;
    let with_file = || multipart(&[("title", "Dark mode"), ("description", "Please.")], &[("files", "mockup.png", png(40, 30))]);
    let (status, res) = post(&ctx, &fan, with_file()).await;
    assert_eq!(status, StatusCode::OK, "{res}");
    assert_eq!(ctx.count("StorageUpload", "").await, 1);

    ctx.set_flag("storageQuota", true).await;
    let (status, res) = post(&ctx, &fan, with_file()).await;
    assert_eq!((status, err_code(&res)), (StatusCode::CONFLICT, "STORAGE_QUOTA_REACHED"));
    assert!(res["error"]["message"].as_str().unwrap().starts_with("Daily upload limit reached: you have uploaded 1 MB of your 1 MB in the last 24 hours."), "{res}");
    assert_eq!(ctx.count("FeatureRequest", "").await, 1);
    assert_eq!(ctx.count("FeatureRequestAttachment", "").await, 1);
    let (status, res) = post(&ctx, &fan, multipart(&[("title", "Dark mode"), ("description", "Please.")], &[])).await;
    assert_eq!(status, StatusCode::OK, "{res}");
}

/// The flag: members are refused while it is off (posting even before the session), admins still see the board;
/// admins move and delete requests; members get 404 on admin routes.
#[tokio::test]
async fn flag_and_admin_routes() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let admin = ctx.cookie(&ctx.admin("admin@test.local", "admin").await).await;
    let (_, created) = post(&ctx, &fan, multipart(&[("title", "Dark mode"), ("description", "Please.")], &[])).await;
    let id = created["id"].as_str().unwrap().to_string();
    let uri = format!("/api/admin/feature-requests/{id}");
    let (status, body, _) = ctx.call("POST", &uri, Some(&admin), Some(json!({ "status": "DONE" })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    assert_eq!(ctx.call("POST", &uri, Some(&admin), Some(json!({ "status": "ACCEPTED", "response": null })), &[]).await.1, json!({ "ok": true }));
    assert_eq!(ctx.call("POST", &uri, Some(&fan), Some(json!({ "status": "ACCEPTED" })), &[]).await.0, StatusCode::NOT_FOUND);

    ctx.set_flag("featureRequests", false).await;
    assert_eq!(ctx.call("GET", "/api/feature-requests", Some(&fan), None, &[]).await.0, StatusCode::SERVICE_UNAVAILABLE);
    let (status, board, _) = ctx.call("GET", "/api/feature-requests", Some(&admin), None, &[]).await;
    assert_eq!((status, board["requests"][0]["status"].clone()), (StatusCode::OK, json!("ACCEPTED")));
    let req = Request::builder().method("POST").uri("/api/feature-requests").header("host", "localhost:4001").body(Body::empty()).unwrap();
    assert_eq!(ctx.send(req).await.0, StatusCode::SERVICE_UNAVAILABLE);

    assert_eq!(ctx.call("DELETE", &uri, Some(&admin), None, &[]).await.1, json!({ "ok": true }));
    assert_eq!(ctx.call("DELETE", &uri, Some(&admin), None, &[]).await.0, StatusCode::NOT_FOUND);
}

/// The download name: every non-printable-ASCII UTF-16 unit, quote or backslash becomes `_` (an emoji gives two), and
/// the UTF-8 name is percent-encoded like `encodeURIComponent`.
#[test]
fn download_names_are_safe() {
    use engagement::http::{ascii_file_name, encode_uri_component};
    assert_eq!(ascii_file_name("a\"b\\c.zip"), "a_b_c.zip");
    assert_eq!(ascii_file_name("😀.zip"), "__.zip");
    assert_eq!(encode_uri_component("a b/é!~*'()_-.zip"), "a%20b%2F%C3%A9!~*'()_-.zip");
}
