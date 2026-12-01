//! Demo media (`src/server/demo-media.ts`): a polite downloader with a local cache, and the real pictures, GIFs and
//! videos of the Golden Hour demo series.
//!
//! The sources can be pointed elsewhere (tests use a local server): `DEMO_MDN_URL`, `DEMO_GIF_URL`, `DEMO_PICSUM_URL`
//! and `DEMO_COMMONS_API` (see `demo_creators`), each defaulting to the URL of the TypeScript code.
//! `DEMO_FETCH_SPACING_MS` (700 by default) spaces the requests.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use catalog::storage::{save_image, Kind};
use platform::{AppState, Error, Platform, Result};
use sha1::{Digest, Sha1};

const MDN: &str = "https://interactive-examples.mdn.mozilla.net/media/cc0-videos";
const GIF: &str = "https://upload.wikimedia.org/wikipedia/commons/2/2c/Rotating_earth_%28large%29.gif";
const PICSUM: &str = "https://picsum.photos";

fn setting(p: &Platform, key: &str, default: &str) -> String {
    p.settings.var(key).unwrap_or(default).to_string()
}

/// `picsum(seed, w, h)`.
pub fn picsum(p: &Platform, seed: &str, w: u32, h: u32) -> String {
    format!("{}/seed/{seed}/{w}/{h}", setting(p, "DEMO_PICSUM_URL", PICSUM))
}

/// Demo photo number → animated / video source (everything else is a still image). Covers every media kind the app
/// supports.
pub fn special(p: &Platform, number: i32) -> Option<String> {
    let mdn = setting(p, "DEMO_MDN_URL", MDN);
    let gif = setting(p, "DEMO_GIF_URL", GIF);
    match number {
        12 | 18 => Some(gif),
        16 => Some(format!("{mdn}/flower.mp4")),
        17 => Some(format!("{mdn}/flower.webm")),
        _ => None,
    }
}

fn cache_dir(p: &Platform) -> PathBuf {
    let root = PathBuf::from(p.settings.storage_dir());
    let root = if root.is_absolute() { root } else { std::env::current_dir().unwrap_or_default().join(root) };
    root.join("_demo-cache")
}

/// Cache file name of a URL (`cacheFile`): readable for short ones, hashed for long ones (whose tails may be identical).
pub fn cache_name(url: &str) -> String {
    // url.replace(/[^a-z0-9]+/gi, "_")
    let mut name = String::new();
    let mut in_run = false;
    for c in url.chars() {
        if c.is_ascii_alphanumeric() {
            name.push(c);
            in_run = false;
        } else if !in_run {
            name.push('_');
            in_run = true;
        }
    }
    if name.len() <= 120 {
        return name;
    }
    let hash = hex::encode(Sha1::digest(url.as_bytes()));
    format!("{}_{}", &name[name.len() - 80..], &hash[..16])
}

fn cache_file(p: &Platform, url: &str) -> PathBuf {
    cache_dir(p).join(cache_name(url))
}

/// Requests are spaced out by 700 ms, across the whole process (`lastFetchAt`). `DEMO_FETCH_SPACING_MS` changes the
/// spacing (tests set it to 0 so they do not wait for nothing).
static LAST_FETCH: Mutex<Option<Instant>> = Mutex::new(None);

fn spacing(p: &Platform) -> Duration {
    let ms = p.settings.var("DEMO_FETCH_SPACING_MS").and_then(|v| v.parse::<u64>().ok()).unwrap_or(700);
    Duration::from_millis(ms)
}

async fn wait_turn(spacing: Duration) {
    let wait = {
        let mut last = LAST_FETCH.lock().unwrap();
        let now = Instant::now();
        let at = match *last {
            Some(prev) if prev + spacing > now => prev + spacing,
            _ => now,
        };
        *last = Some(at);
        at - now
    };
    tokio::time::sleep(wait).await;
}

/// `Number(retry-after) || 10` seconds, plus half a second.
pub fn retry_delay(retry_after: Option<&str>) -> Duration {
    let n = match retry_after {
        None => 0.0,
        Some(v) => platform::http::js_number(v).unwrap_or(f64::NAN),
    };
    let secs = if n == 0.0 || n.is_nan() { 10.0 } else { n };
    Duration::from_millis((secs * 1000.0 + 500.0).max(0.0) as u64)
}

fn write_cache(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(path.parent().expect("cache dir"))?;
    std::fs::write(path, bytes)
}

/// `download(url, headers)`: downloads once, then reads from the local cache (so re-running the seed works offline).
/// A 429/503 is retried (up to 6 times) after the delay the server asks for. A JPEG/PNG/WebP is stripped of its
/// metadata (`demo_exif::strip_still_image`) before it is cached.
pub async fn download(p: &Platform, url: &str, headers: &[(&str, &str)]) -> Result<Vec<u8>> {
    let file = cache_file(p, url);
    if let Ok(bytes) = std::fs::read(&file) {
        return Ok(bytes);
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(|e| Error::internal(e.to_string()))?;
    let mut attempt = 0;
    loop {
        wait_turn(spacing(p)).await;
        let mut req = client.get(url);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let res = req.send().await.map_err(|e| Error::internal(format!("{url}: {e}")))?;
        let status = res.status().as_u16();
        if (status == 429 || status == 503) && attempt < 6 {
            let delay = retry_delay(res.headers().get("retry-after").and_then(|v| v.to_str().ok()));
            tokio::time::sleep(delay).await;
            attempt += 1;
            continue;
        }
        if !res.status().is_success() {
            return Err(Error::internal(format!("{url}: HTTP {status}")));
        }
        let bytes = res.bytes().await.map_err(|e| Error::internal(format!("{url}: {e}")))?.to_vec();
        let bytes = tokio::task::spawn_blocking(move || crate::demo_exif::strip_still_image(bytes))
            .await
            .map_err(|e| Error::internal(e.to_string()))?
            .map_err(|e| Error::internal(format!("{url}: {e}")))?;
        write_cache(&file, &bytes).map_err(|e| Error::internal(e.to_string()))?;
        return Ok(bytes);
    }
}

/// `seedDemoMedia` (development only): replaces the placeholder art of the demo series (storage keys under `demo/`)
/// with real photos, GIFs and videos stored through the regular upload pipeline, and gives each demo series a cover.
/// Returns how many photos were replaced.
pub async fn seed_demo_media(p: &AppState) -> Result<usize> {
    if p.production() {
        return Err(Error::internal("Demo media is reserved for development."));
    }
    let series: Vec<(String, Option<String>)> =
        sqlx::query_as(r#"SELECT "id", "coverKey" FROM "Series" WHERE "slug" LIKE 'golden-hour%' ORDER BY "id""#).fetch_all(&p.pool).await?;
    let mut done = 0;
    for (series_id, cover_key) in series {
        let photos: Vec<(String, i32, String)> = sqlx::query_as(r#"SELECT "id", "number", "storageKey" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "id""#)
            .bind(&series_id)
            .fetch_all(&p.pool)
            .await?;
        for (photo_id, number, key) in photos {
            if !key.starts_with("demo/") {
                continue;
            }
            let src = special(p, number).unwrap_or_else(|| picsum(p, &format!("onlycase-{number}"), 900, 1200));
            let key = save_image(p, download(p, &src, &[]).await?, Kind::Photo).await?;
            sqlx::query(r#"UPDATE "Photo" SET "storageKey" = $2 WHERE "id" = $1"#).bind(&photo_id).bind(&key).execute(&p.pool).await?;
            done += 1;
        }
        if cover_key.is_none() {
            let cover = save_image(p, download(p, &picsum(p, "onlycase-cover", 1200, 1200), &[]).await?, Kind::Cover).await?;
            sqlx::query(r#"UPDATE "Series" SET "coverKey" = $2 WHERE "id" = $1"#).bind(&series_id).bind(&cover).execute(&p.pool).await?;
        }
    }
    Ok(done)
}
