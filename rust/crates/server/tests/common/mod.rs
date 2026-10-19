//! Shared setup of the server tests. No logic under test lives here: a database, the composed application, a request
//! helper that keeps cookies like a browser, and the inventory of the Next.js routes.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use platform::{AppState, Platform, Settings};
use serde_json::Value;
use test_support::TestDb;
use tower::ServiceExt;

pub struct Ctx {
    pub p: AppState,
    pub storage: tempfile::TempDir,
    pub db: TestDb,
}

pub async fn setup_with(extra: &[(&str, &str)]) -> Ctx {
    let db = TestDb::new().await;
    let storage = tempfile::tempdir().unwrap();
    let mut settings = Settings::development().with("STORAGE_DIR", storage.path().to_str().unwrap()).with("APP_URL", "http://app.test");
    for (k, v) in extra {
        settings = settings.with(k, v);
    }
    Ctx { p: Arc::new(Platform::for_tests(db.pool.clone(), settings)), storage, db }
}

pub async fn setup() -> Ctx {
    setup_with(&[]).await
}

/// Status the test fallback answers with: a request that reaches it was not routed by any service.
pub const UNROUTED: u16 = 599;

/// The composed application of `services`, with a fallback that tells unrouted requests apart.
pub fn app(p: &AppState, services: &[&str]) -> Router {
    server::app(p.clone(), services).fallback(|| async { StatusCode::from_u16(UNROUTED).unwrap() })
}

pub struct Res {
    pub status: StatusCode,
    pub headers: axum::http::HeaderMap,
    pub body: Vec<u8>,
}

impl Res {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// A browser: keeps the cookies the server sets.
pub struct Browser {
    pub app: Router,
    pub cookies: HashMap<String, String>,
}

impl Browser {
    pub fn new(app: Router) -> Self {
        Self { app, cookies: HashMap::new() }
    }

    pub async fn send(&mut self, method: &str, uri: &str, body: Option<(Vec<u8>, &str)>, headers: &[(&str, &str)]) -> Res {
        let mut req = Request::builder().method(method).uri(uri).header("host", "app.test");
        if !self.cookies.is_empty() {
            let cookie: Vec<String> = self.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
            req = req.header("cookie", cookie.join("; "));
        }
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let req = match body {
            Some((bytes, content_type)) => req.header("content-type", content_type).body(Body::from(bytes)).unwrap(),
            None => req.body(Body::empty()).unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        for set in headers.get_all("set-cookie") {
            let set = set.to_str().unwrap();
            let pair = set.split(';').next().unwrap();
            let (k, v) = pair.split_once('=').unwrap();
            if v.is_empty() || set.contains("Max-Age=0") {
                self.cookies.remove(k);
            } else {
                self.cookies.insert(k.to_string(), v.to_string());
            }
        }
        let body = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        Res { status, headers, body }
    }

    pub async fn get(&mut self, uri: &str) -> Res {
        self.send("GET", uri, None, &[]).await
    }

    pub async fn json(&mut self, method: &str, uri: &str, body: Value) -> Res {
        self.send(method, uri, Some((body.to_string().into_bytes(), "application/json")), &[]).await
    }
}

/// Every exported handler of `src/app/api/**/route.ts`: (method, path with `[param]` as `{param}`).
pub fn next_routes() -> Vec<(String, String)> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../src/app/api");
    let mut out = Vec::new();
    let handler = regex::Regex::new(r"export\s+(?:const|async\s+function)\s+(GET|POST|PUT|PATCH|DELETE)\b").unwrap();
    fn walk(dir: &Path, files: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let path = e.unwrap().path();
            if path.is_dir() {
                walk(&path, files);
            } else if path.file_name().is_some_and(|n| n == "route.ts") {
                files.push(path);
            }
        }
    }
    let mut files = Vec::new();
    walk(&root, &mut files);
    for f in files {
        let rel = f.parent().unwrap().strip_prefix(root.parent().unwrap()).unwrap().to_string_lossy().replace('\\', "/");
        let path = format!("/{rel}").replace('[', "{").replace(']', "}");
        for m in handler.captures_iter(&std::fs::read_to_string(&f).unwrap()) {
            out.push((m[1].to_string(), path.clone()));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// A concrete URL for a route path (`{id}` → `x-test`).
pub fn concrete(path: &str) -> String {
    regex::Regex::new(r"\{[^}]+\}").unwrap().replace_all(path, "x-test").into_owned()
}

/// A small PNG.
pub fn png(w: u32, h: u32, seed: u8) -> Vec<u8> {
    let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x as u8).wrapping_add(seed), (y as u8).wrapping_mul(3), seed]));
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// A multipart body with text fields and one file.
pub fn multipart(fields: &[(&str, &str)], file: (&str, &str, &[u8])) -> (Vec<u8>, String) {
    let boundary = "XyZboundary42";
    let mut body = Vec::new();
    for (k, v) in fields {
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n").as_bytes());
    }
    let (name, filename, bytes) = file;
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\nContent-Type: image/png\r\n\r\n").as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (body, format!("multipart/form-data; boundary={boundary}"))
}
