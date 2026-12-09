//! # Feature: rate limiting
//!
//! Brute force and spam are slowed down by a sliding window counted in the database, so limits hold across instances
//! and services and survive restarts. A per-key advisory lock makes "count then record" atomic. Openings of any kind are
//! limited to 500 per hour and 30 per minute per member. The client address is the last `X-Forwarded-For` entry (the
//! one the reverse proxy appended), else `X-Real-IP`, else "local". Rate-limit keys use its bucket: an IPv6 address
//! counts for its whole /64 (a subscriber gets at least that many addresses), an IPv4-mapped one as its IPv4 address.
//!
//! ## What is tested
//! `rate_limit`, `limit_openings`, `client_ip`, `ip_bucket`, `limit_ip` (src/ratelimit.rs).
//!
//! ## How
//! A real database; hits aged in SQL to leave the window; concurrency with spawned calls; `client_ip` compared with the
//! TypeScript `clientIp` on 9 header sets and `ip_bucket` with `ipBucket` on 38 addresses (golden vectors).

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{golden, headers, platform};
use platform::ratelimit::{client_ip, ip_bucket, limit_ip, limit_openings, rate_limit, OPENINGS_PER_HOUR, OPENINGS_PER_MINUTE};
use platform::{ErrorCode, Settings};

/// Up to the maximum within the window, then 429 RATE_LIMITED "Too many attempts…"; other keys are independent; hits
/// that left the window no longer count.
#[tokio::test]
async fn refuses_beyond_the_maximum_within_the_window() {
    let (db, p) = platform(Settings::development()).await;
    for _ in 0..3 {
        rate_limit(&p, "k", 3, Duration::from_secs(60)).await.unwrap();
    }
    let e = rate_limit(&p, "k", 3, Duration::from_secs(60)).await.unwrap_err();
    assert_eq!((e.code(), e.message().as_str()), (Some(ErrorCode::RATE_LIMITED), "Too many attempts. Try again in a few minutes."));
    assert!(rate_limit(&p, "other", 3, Duration::from_secs(60)).await.is_ok());
    sqlx::query(r#"UPDATE "RateLimitHit" SET "at" = "at" - interval '61 seconds'"#).execute(&db.pool).await.unwrap();
    assert!(rate_limit(&p, "k", 3, Duration::from_secs(60)).await.is_ok());
    let hits: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "RateLimitHit" WHERE "key" = 'k'"#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(hits, 4, "a refused attempt is not recorded");
}

/// Ten simultaneous calls on a limit of four: exactly four pass.
#[tokio::test]
async fn holds_under_concurrency() {
    let (_db, p) = platform(Settings::development()).await;
    let tasks: Vec<_> = (0..10)
        .map(|_| {
            let p = Arc::clone(&p);
            tokio::spawn(async move { rate_limit(&p, "race", 4, Duration::from_secs(60)).await.is_ok() })
        })
        .collect();
    let mut ok = 0;
    for t in tasks {
        ok += usize::from(t.await.unwrap());
    }
    assert_eq!(ok, 4);
}

/// Openings: 30 per minute (the 31st refused); the hourly window (500) is checked first and counts every attempt.
#[tokio::test]
async fn openings_are_limited_per_minute_and_per_hour() {
    let (db, p) = platform(Settings::development()).await;
    assert_eq!((OPENINGS_PER_MINUTE, OPENINGS_PER_HOUR), (30, 500));
    for _ in 0..30 {
        limit_openings(&p, "u1").await.unwrap();
    }
    assert_eq!(limit_openings(&p, "u1").await.unwrap_err().code(), Some(ErrorCode::RATE_LIMITED));
    assert!(limit_openings(&p, "u2").await.is_ok());
    let count = |key: &'static str| {
        let pool = db.pool.clone();
        async move { sqlx::query_scalar::<_, i64>(r#"SELECT count(*) FROM "RateLimitHit" WHERE "key" = $1"#).bind(key).fetch_one(&pool).await.unwrap() }
    };
    assert_eq!((count("opening-h:u1").await, count("opening-m:u1").await), (31, 30));
    sqlx::query(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'opening-h:u3', now() FROM generate_series(1, 500)"#).execute(&db.pool).await.unwrap();
    assert_eq!(limit_openings(&p, "u3").await.unwrap_err().code(), Some(ErrorCode::RATE_LIMITED));
    assert_eq!(count("opening-m:u3").await, 0, "the hourly refusal comes before the per-minute count");
}

/// The client address is chosen like `clientIp` in TypeScript.
#[test]
fn client_ip_matches_typescript() {
    for v in golden()["ips"].as_array().unwrap() {
        let pairs: Vec<(String, String)> = v["headers"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
        let refs: Vec<(&str, &str)> = pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(client_ip(&headers(&refs)), v["out"].as_str().unwrap(), "{v}");
    }
}

/// Rate-limit buckets are computed like `ipBucket` in TypeScript: IPv6 cut to its /64 whatever its spelling, IPv4-mapped
/// addresses as IPv4, anything that isn't an address kept as it is.
#[test]
fn ip_buckets_match_typescript() {
    let vectors = golden()["ipBuckets"].as_array().unwrap().clone();
    assert!(vectors.len() >= 30);
    for v in vectors {
        assert_eq!(ip_bucket(v["ip"].as_str().unwrap()), v["out"].as_str().unwrap(), "{v}");
    }
    assert_eq!(limit_ip(&headers(&[("x-forwarded-for", "1.1.1.1, 2001:db8:a:b:c:d:e:f")])), "2001:db8:a:b::/64");
    assert_eq!(limit_ip(&headers(&[("x-forwarded-for", "203.0.113.7")])), "203.0.113.7");
}
