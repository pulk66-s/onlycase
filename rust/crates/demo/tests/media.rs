//! # Feature: demo media, downloaded politely once and kept locally
//!
//! The demo seeds fetch real pictures, GIFs and videos from public sources. Each URL is downloaded once and then read
//! from a cache under `STORAGE_DIR/_demo-cache` (so re-seeding works offline); requests are spaced out by 700 ms and a
//! 429/503 is retried after the delay the server asks for, so public APIs are not hammered. `seedDemoMedia`
//! (development only) replaces the placeholder art of the Golden Hour series with real media through the regular
//! upload pipeline (stills, a GIF, an MP4 and a WebM) and gives each series a cover. A downloaded JPEG/PNG/WebP is
//! stripped of its metadata (EXIF, GPS, XMP, IPTC, comments; orientation applied) before it is cached.
//!
//! ## What is tested
//! `cache_name`, `retry_delay`, `download` (bounded: 15 MB, timeout, 3 https redirects), `redirect_allowed`,
//! `seed_demo_media` (src/demo_media.rs), `still_format`,
//! `has_image_metadata`, `strip_still_image` (src/demo_exif.rs).
//!
//! ## How
//! A local fake media server (tests/common) stands in for picsum, MDN and Wikimedia, through `DEMO_PICSUM_URL`,
//! `DEMO_MDN_URL` and `DEMO_GIF_URL`; it counts its hits and can answer 429 with `Retry-After: 1`. Downloads are not
//! spaced out (`DEMO_FETCH_SPACING_MS=0`) except in the test of the spacing itself.

mod common;

use std::io::{Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{exif_fixture, fake_media, setup, setup_with};
use demo::demo::create_demo_series;
use demo::demo_exif::{has_image_metadata, still_format, strip_still_image, StillFormat};
use demo::demo_media::{cache_name, download, redirect_allowed, retry_delay, seed_demo_media, MAX_DOWNLOAD_BYTES, MAX_REDIRECTS};

/// Short URLs: every run of non-alphanumeric characters becomes "_"; long ones keep their last 80 characters and a
/// SHA-1 prefix, so two long URLs with the same tail do not collide.
#[test]
fn cache_names_are_readable_for_short_urls_and_hashed_for_long_ones() {
    assert_eq!(cache_name("https://picsum.photos/seed/onlycase-1/900/1200"), "https_picsum_photos_seed_onlycase_1_900_1200");
    assert_eq!(cache_name("a--b..c/é"), "a_b_c_");
    let long = format!("https://example.org/{}?q=1", "x".repeat(150));
    let other = format!("https://example.com/{}?q=1", "x".repeat(150));
    let name = cache_name(&long);
    assert_eq!(name.len(), 80 + 1 + 16);
    assert!(name.starts_with(&"x".repeat(75)));
    assert_ne!(name, cache_name(&other));
}

/// `Number(Retry-After) || 10` seconds plus half a second: missing, empty, zero or garbage mean 10 s.
#[test]
fn the_retry_delay_follows_retry_after() {
    assert_eq!(retry_delay(Some("1")), Duration::from_millis(1500));
    assert_eq!(retry_delay(Some("2.5")), Duration::from_millis(3000));
    for v in [None, Some(""), Some("0"), Some("soon")] {
        assert_eq!(retry_delay(v), Duration::from_millis(10_500), "{v:?}");
    }
}

/// The first call downloads and caches; the second reads the cache without any request.
#[tokio::test]
async fn downloads_once_then_reads_the_cache() {
    let ctx = setup().await;
    let (server, base) = fake_media().await;
    let url = format!("{base}/seed/abc/100/100");
    let first = download(&ctx.p, &url, &[]).await.unwrap();
    assert_eq!(server.hits.load(Ordering::SeqCst), 1);
    assert_eq!(download(&ctx.p, &url, &[]).await.unwrap(), first);
    assert_eq!(server.hits.load(Ordering::SeqCst), 1);
    assert!(ctx.storage.path().join("_demo-cache").join(cache_name(&url)).is_file());
}

/// Shown upright (orientation 6 applied: 20×40, red on top, blue below) and without any metadata left.
fn assert_clean(bytes: &[u8], format: StillFormat) {
    assert_eq!(still_format(bytes), Some(format));
    assert!(!has_image_metadata(bytes, format));
    for s in [&b"SecretCam"[..], b"SecretOwner", b"SecretAuthor", b"Exif", b"GPS"] {
        assert!(!bytes.windows(s.len()).any(|w| w == s), "{}", String::from_utf8_lossy(s));
    }
    let img = image::load_from_memory(bytes).unwrap().to_rgb8();
    assert_eq!(img.dimensions(), (20, 40));
    let (top, bottom) = (img.get_pixel(10, 5), img.get_pixel(10, 35));
    assert!(top[0] > 200 && top[2] < 60, "{top:?}");
    assert!(bottom[2] > 200 && bottom[0] < 60, "{bottom:?}");
}

/// A JPEG/PNG/WebP with EXIF (GPS included), XMP and an orientation is re-encoded in the same format, upright and
/// clean; a clean one, a GIF or anything else comes back byte for byte.
#[test]
fn still_images_are_stripped_of_their_metadata() {
    for (name, format) in [("gps.jpg", StillFormat::Jpeg), ("gps.png", StillFormat::Png), ("gps.webp", StillFormat::WebP)] {
        let input = exif_fixture(name);
        assert_eq!(still_format(&input), Some(format));
        assert!(has_image_metadata(&input, format), "{name}");
        let out = strip_still_image(input).unwrap();
        assert_clean(&out, format);
        assert_eq!(strip_still_image(out.clone()).unwrap(), out, "{name}: a clean image is left alone");
    }
    let clean = common::png(8, 8);
    assert!(!has_image_metadata(&clean, StillFormat::Png));
    for other in [b"GIF89a....".to_vec(), br#"{"query":{}}"#.to_vec()] {
        assert_eq!(strip_still_image(other.clone()).unwrap(), other);
    }
    // IPTC (APP13) and comments (COM) count; a colour profile (APP2 ICC_PROFILE) alone does not.
    let jpeg = strip_still_image(exif_fixture("gps.jpg")).unwrap();
    let with = |marker: u8, payload: &[u8]| {
        let mut out = jpeg[..2].to_vec();
        out.extend([0xff, marker]);
        out.extend(((payload.len() + 2) as u16).to_be_bytes());
        out.extend(payload);
        out.extend(&jpeg[2..]);
        out
    };
    assert!(has_image_metadata(&with(0xed, b"Photoshop 3.0\0 8BIM"), StillFormat::Jpeg));
    assert!(has_image_metadata(&with(0xfe, b"SecretComment"), StillFormat::Jpeg));
    assert!(!has_image_metadata(&with(0xe2, b"ICC_PROFILE\0\x01\x01"), StillFormat::Jpeg));
}

/// A downloaded image is cached (and returned) without its metadata.
#[tokio::test]
async fn downloaded_images_are_cached_without_their_metadata() {
    let ctx = setup().await;
    let (_, base) = fake_media().await;
    for (name, format) in [("gps.jpg", StillFormat::Jpeg), ("gps.png", StillFormat::Png), ("gps.webp", StillFormat::WebP)] {
        let url = format!("{base}/exif/{name}");
        let got = download(&ctx.p, &url, &[]).await.unwrap();
        assert_clean(&got, format);
        assert_eq!(std::fs::read(ctx.storage.path().join("_demo-cache").join(cache_name(&url))).unwrap(), got);
    }
}

/// Consecutive requests are at least 700 ms apart (the default spacing).
#[tokio::test]
async fn requests_are_spaced_out() {
    let ctx = setup_with(&[("DEMO_FETCH_SPACING_MS", "700")]).await;
    let (_, base) = fake_media().await;
    let start = Instant::now();
    download(&ctx.p, &format!("{base}/seed/s1/10/10"), &[]).await.unwrap();
    download(&ctx.p, &format!("{base}/seed/s2/10/10"), &[]).await.unwrap();
    download(&ctx.p, &format!("{base}/seed/s3/10/10"), &[]).await.unwrap();
    assert!(start.elapsed() >= Duration::from_millis(1400), "{:?}", start.elapsed());
}

/// A 429 is retried after Retry-After (1 s + 0.5 s); an HTTP error is an error naming the URL and the status, and is
/// not cached.
#[tokio::test]
async fn retries_on_429_and_fails_on_http_errors() {
    let ctx = setup().await;
    let (server, base) = fake_media().await;
    server.busy.store(2, Ordering::SeqCst);
    let start = Instant::now();
    assert_eq!(download(&ctx.p, &format!("{base}/busy"), &[]).await.unwrap(), b"finally");
    assert!(start.elapsed() >= Duration::from_millis(3000));
    assert_eq!(server.hits.load(Ordering::SeqCst), 3);

    let missing = format!("{base}/missing");
    assert_eq!(download(&ctx.p, &missing, &[]).await.unwrap_err().to_string(), format!("{missing}: HTTP 404"));
    assert!(!ctx.storage.path().join("_demo-cache").join(cache_name(&missing)).exists());
}

/// Golden Hour's placeholder art is replaced through the upload pipeline: stills (picsum), a GIF for 12 and 18, an MP4
/// for 16, a WebM for 17; the series gets a cover; a second run has nothing left to replace.
#[tokio::test]
async fn seed_demo_media_replaces_the_placeholders_and_adds_a_cover() {
    let (_, base) = fake_media().await;
    let ctx = setup_with(&[("DEMO_PICSUM_URL", &base), ("DEMO_MDN_URL", &base), ("DEMO_GIF_URL", &format!("{base}/earth.gif"))]).await;
    create_demo_series(&ctx.p, "", None).await.unwrap();
    assert_eq!(seed_demo_media(&ctx.p).await.unwrap(), 19);
    let keys: Vec<(i32, String)> = sqlx::query_as(r#"SELECT "number", "storageKey" FROM "Photo" ORDER BY "number""#).fetch_all(ctx.pool()).await.unwrap();
    assert!(keys.iter().all(|(_, k)| !k.starts_with("demo/")));
    let ext = |n: i32| keys.iter().find(|(x, _)| *x == n).unwrap().1.rsplit('.').next().unwrap().to_string();
    assert_eq!((ext(16).as_str(), ext(17).as_str()), ("mp4", "webm"));
    assert_eq!(ext(1), ext(12));
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Series" WHERE "coverKey" IS NOT NULL"#).await, 1);
    assert_eq!(seed_demo_media(&ctx.p).await.unwrap(), 0);
}

/// Demo media is reserved for development.
#[tokio::test]
async fn seed_demo_media_is_refused_in_production() {
    let ctx = setup_with(&[("NODE_ENV", "production")]).await;
    assert_eq!(seed_demo_media(&ctx.p).await.unwrap_err().to_string(), "Demo media is reserved for development.");
}

/* ---------- Bounded downloads (src/server/demo-media.test.ts) ---------- */

/// A raw HTTP server on threads, on the loopback (never the network): `/declared` announces 16 MB, `/endless` streams
/// 1 MiB chunks without a size until the client hangs up, `/slow` never answers, `/to-http` redirects to `/target` over
/// plain http. Returns the base URL, the chunks written and the hits on `/target`.
fn raw_server() -> (String, Arc<AtomicUsize>, Arc<AtomicUsize>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (chunks, target) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (c, t, b) = (chunks.clone(), target.clone(), base.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let (c, t, b) = (c.clone(), t.clone(), b.clone());
            std::thread::spawn(move || {
                let mut req = Vec::new();
                let mut buf = [0u8; 1024];
                while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => return,
                        Ok(n) => req.extend_from_slice(&buf[..n]),
                    }
                }
                let path = String::from_utf8_lossy(&req).split_whitespace().nth(1).unwrap_or("").to_string();
                let chunk = vec![0u8; 1024 * 1024];
                match path.as_str() {
                    "/declared" => {
                        let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", 16 * 1024 * 1024).as_bytes());
                        let _ = s.write_all(&chunk);
                        std::thread::sleep(Duration::from_secs(5));
                    }
                    "/endless" => {
                        let _ = s.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n");
                        let mut next = || s.write_all(format!("{:x}\r\n", chunk.len()).as_bytes()).and_then(|_| s.write_all(&chunk)).and_then(|_| s.write_all(b"\r\n"));
                        while next().is_ok() && c.fetch_add(1, Ordering::SeqCst) < 200 {}
                    }
                    "/slow" => std::thread::sleep(Duration::from_secs(10)),
                    "/to-http" => {
                        let _ = s.write_all(format!("HTTP/1.1 302 Found\r\nLocation: {b}/target\r\nContent-Length: 0\r\n\r\n").as_bytes());
                    }
                    _ => {
                        t.fetch_add(1, Ordering::SeqCst);
                        let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
                    }
                }
            });
        }
    });
    (base, chunks, target)
}

/// 15 MB at most: a declared size over it is refused unread, a streamed body stops being read past it; neither is
/// cached.
#[tokio::test]
async fn downloads_over_15_mb_are_refused() {
    let ctx = setup().await;
    let (base, chunks, _) = raw_server();
    let start = Instant::now();
    for path in ["/declared", "/endless"] {
        let url = format!("{base}{path}");
        let err = download(&ctx.p, &url, &[]).await.unwrap_err().to_string();
        assert_eq!(err, format!("{url}: larger than {MAX_DOWNLOAD_BYTES} bytes"));
        assert!(!ctx.storage.path().join("_demo-cache").join(cache_name(&url)).exists());
    }
    // The declared one is not waited for (its server holds the line 5 s); the endless one stops near 15 MiB.
    assert!(start.elapsed() < Duration::from_secs(4), "{:?}", start.elapsed());
    assert!(chunks.load(Ordering::SeqCst) < 100, "{} chunks written", chunks.load(Ordering::SeqCst));
}

/// A server that never answers times out (`DEMO_FETCH_TIMEOUT_MS`, 30 s by default).
#[tokio::test]
async fn a_server_that_never_answers_times_out() {
    let ctx = setup_with(&[("DEMO_FETCH_TIMEOUT_MS", "300")]).await;
    let (base, _, _) = raw_server();
    let start = Instant::now();
    assert!(download(&ctx.p, &format!("{base}/slow"), &[]).await.is_err());
    assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
}

/// Redirects: at most 3, each to an https URL; a redirect to plain http is not followed.
#[tokio::test]
async fn redirects_are_limited_and_https_only() {
    let https = url::Url::parse("https://cdn.example/a.jpg").unwrap();
    assert_eq!(MAX_REDIRECTS, 3);
    for followed in 0..MAX_REDIRECTS {
        assert_eq!(redirect_allowed(&https, followed), Ok(()));
    }
    assert_eq!(redirect_allowed(&https, MAX_REDIRECTS), Err("too many redirects"));
    assert_eq!(redirect_allowed(&url::Url::parse("http://cdn.example/a.jpg").unwrap(), 0), Err("redirect to a non-https URL refused"));

    let ctx = setup().await;
    let (base, _, target) = raw_server();
    assert!(download(&ctx.p, &format!("{base}/to-http"), &[]).await.is_err());
    assert_eq!(target.load(Ordering::SeqCst), 0);
}
