//! HTTP routes of the catalogue (the `src/app/api/creator/**`, `creators`, `cases`, `photos`, `series/[slug]/cover`,
//! `search`, `top-creators`, `me/favourites`, `me/collections` and `age-verification` routes). Each handler checks in the order of its Next.js twin: flag, session, rate limit, body.
//!
//! Not served here: `GET /api/creator` (the studio adds subscription plans and streak goals) and
//! `GET /api/creators/{handle}` (adds plans and the member's streak): they need the engagement service, which builds
//! them from [`crate::creator::get_studio`] and [`crate::creator::get_creator_public`].

use std::collections::BTreeMap;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use platform::auth::{may_moderate, require_user};
use platform::http::json_body;
use platform::request_body::{CappedBody, KYC_WEBHOOK_MAX_BYTES};
use platform::media_url::{check_media_signature, MediaSize, MediaUrls};
use platform::ratelimit::rate_limit;
use platform::{AppState, Error, ErrorCode, Flag};
use serde_json::{json, Map, Value};

use crate::creator::{self, AddPhotoMeta, CaseInput, EnableCreatorInput, PityInput, TierInput, UpdateCaseInput, UpdatePhotoInput};
use crate::model_releases::{self, DepictedInput};
use crate::placeholder_art::{placeholder_cover, placeholder_svg};
use crate::storage::{self, Size};
use crate::upload_body::{read_upload, MULTIPART_ENVELOPE_BYTES};

type ApiResult = Result<Response, Error>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/creator/enable", post(enable))
        .route("/api/creator/disable", post(disable))
        .route("/api/creator/kyc", post(start_kyc))
        .route("/api/creator/kyc/refresh", post(refresh_kyc))
        .route("/api/kyc/webhook/{provider}", post(kyc_webhook))
        .route("/api/age-verification", post(start_age_verification))
        .route("/api/age-verification/refresh", post(refresh_age_verification))
        .route("/api/creator/dashboard", get(dashboard))
        .route("/api/creator/public-page", put(public_page))
        .route("/api/creator/series", post(create_series))
        .route("/api/creator/series/{id}", patch(update_series).delete(delete_series))
        .route("/api/creator/series/{id}/cases", post(create_case))
        .route("/api/creator/series/{id}/cover", post(set_cover))
        .route("/api/creator/series/{id}/photos", post(add_photo))
        .route("/api/creator/series/{id}/publish", post(publish).delete(withdraw))
        .route("/api/creator/series/{id}/depicted", put(attest_depicted))
        .route("/api/creator/series/{id}/depicted/{personId}/release", post(upload_release))
        .route("/api/creator/series/{id}/rarities", put(set_rarities))
        .route("/api/creator/cases/{id}", patch(update_case).delete(delete_case))
        .route("/api/creator/photos/{id}", patch(update_photo).delete(delete_photo))
        .route("/api/creators", get(search_creators))
        .route("/api/cases", get(list_cases))
        .route("/api/cases/recommended", get(recommended))
        .route("/api/photos/{id}/image", get(photo_image))
        .route("/api/photos/{id}/preview", get(photo_preview))
        .route("/api/photos/{id}/url", get(photo_url))
        .route("/api/series/{slug}/cover", get(series_cover))
        .route("/api/me/collections", get(my_collections))
        .route("/api/search", get(search))
        .route("/api/top-creators", get(top_creators))
        .route("/api/me/favourites", get(list_favourites))
        .route("/api/me/favourites/{slug}", put(add_favourite).delete(remove_favourite))
}

fn ok() -> Response {
    Json(json!({ "ok": true })).into_response()
}

/* ---------- zod-like body reading ---------- */

/// `z.object(...)`: the body must be a JSON object (unknown keys are ignored).
fn object(v: &Value) -> Result<&Map<String, Value>, Error> {
    v.as_object().ok_or_else(|| Error::invalid(&[], "Invalid input: expected object"))
}

fn too_big(key: &str, max: usize) -> Error {
    Error::invalid(&[key], format!("Too big: expected string to have <={max} characters"))
}

/// `z.string().max(max).optional()`: absent → `None`; anything but a string (null included) is invalid.
fn opt_str(m: &Map<String, Value>, key: &str, max: usize) -> Result<Option<String>, Error> {
    match m.get(key) {
        None => Ok(None),
        Some(Value::String(s)) if platform::text::js_len(s) <= max => Ok(Some(s.clone())),
        Some(Value::String(_)) => Err(too_big(key, max)),
        Some(_) => Err(Error::invalid(&[key], "Invalid input: expected string")),
    }
}

fn req_str(m: &Map<String, Value>, key: &str, max: usize) -> Result<String, Error> {
    opt_str(m, key, max)?.ok_or_else(|| Error::invalid(&[key], "Invalid input: expected string, received undefined"))
}

/// `z.string().max(max).nullish()`: absent → `None`, null → `Some(None)`.
fn nullish_str(m: &Map<String, Value>, key: &str, max: usize) -> Result<Option<Option<String>>, Error> {
    match m.get(key) {
        Some(Value::Null) => Ok(Some(None)),
        _ => Ok(opt_str(m, key, max)?.map(Some)),
    }
}

fn opt_bool(m: &Map<String, Value>, key: &str) -> Result<Option<bool>, Error> {
    match m.get(key) {
        None => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(Error::invalid(&[key], "Invalid input: expected boolean")),
    }
}

fn req_bool(m: &Map<String, Value>, key: &str) -> Result<bool, Error> {
    opt_bool(m, key)?.ok_or_else(|| Error::invalid(&[key], "Invalid input: expected boolean, received undefined"))
}

/// `z.number().int()`.
fn int_value(v: &Value, key: &str) -> Result<f64, Error> {
    match v.as_f64() {
        Some(x) if v.is_number() && x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 => Ok(x),
        _ => Err(Error::invalid(&[key], "Invalid input: expected int")),
    }
}

fn opt_int(m: &Map<String, Value>, key: &str) -> Result<Option<f64>, Error> {
    m.get(key).map(|v| int_value(v, key)).transpose()
}

fn req_int(m: &Map<String, Value>, key: &str) -> Result<f64, Error> {
    opt_int(m, key)?.ok_or_else(|| Error::invalid(&[key], "Invalid input: expected number, received undefined"))
}

/// `z.array(z.number()).min(2).max(7).optional()`.
fn opt_rates(m: &Map<String, Value>) -> Result<Option<Vec<f64>>, Error> {
    match m.get("rates") {
        None => Ok(None),
        Some(Value::Array(a)) if (2..=7).contains(&a.len()) => {
            a.iter().map(|v| v.as_f64().filter(|_| v.is_number()).ok_or_else(|| Error::invalid(&["rates"], "Invalid input: expected number"))).collect::<Result<_, _>>().map(Some)
        }
        Some(_) => Err(Error::invalid(&["rates"], "Invalid input")),
    }
}

/// `pity: z.object({ topHard: z.number().int().nullable(), guaranteeEvery: z.number().int().nullable(), guaranteeFrom: z.number().int() }).optional()`.
fn opt_pity(m: &Map<String, Value>) -> Result<Option<PityInput>, Error> {
    let Some(v) = m.get("pity") else { return Ok(None) };
    let p = v.as_object().ok_or_else(|| Error::invalid(&["pity"], "Invalid input: expected object"))?;
    let nullable = |key: &str| -> Result<Option<f64>, Error> {
        match p.get(key) {
            Some(Value::Null) => Ok(None),
            Some(v) => int_value(v, key).map(Some),
            None => Err(Error::invalid(&["pity", key], "Invalid input: expected int, received undefined")),
        }
    };
    let guarantee_from = p.get("guaranteeFrom").ok_or_else(|| Error::invalid(&["pity", "guaranteeFrom"], "Invalid input"))?;
    Ok(Some(PityInput { top_hard: nullable("topHard")?, guarantee_every: nullable("guaranteeEvery")?, guarantee_from: int_value(guarantee_from, "guaranteeFrom")? }))
}

/* ---------- multipart (`await req.formData()`) ---------- */

struct FormField {
    name: String,
    file_name: Option<String>,
    data: Bytes,
}

/// `await req.formData()`: a body that is not multipart throws in Node (500), so it is an internal error here too.
async fn form_data(headers: &HeaderMap, body: Bytes) -> Result<Vec<FormField>, Error> {
    let content_type = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let boundary = multer::parse_boundary(content_type).map_err(|e| Error::internal(format!("formData: {e}")))?;
    let stream = futures_util::stream::once(async move { Ok::<Bytes, std::io::Error>(body) });
    let mut multipart = multer::Multipart::new(stream, boundary);
    let mut fields = Vec::new();
    while let Some(field) = multipart.next_field().await.map_err(|e| Error::internal(format!("formData: {e}")))? {
        let name = field.name().unwrap_or("").to_string();
        let file_name = field.file_name().map(str::to_string);
        let data = field.bytes().await.map_err(|e| Error::internal(format!("formData: {e}")))?;
        fields.push(FormField { name, file_name, data });
    }
    Ok(fields)
}

/// `form.get(name)`: the first field of that name.
fn form_get<'a>(fields: &'a [FormField], name: &str) -> Option<&'a FormField> {
    fields.iter().find(|f| f.name == name)
}

/// `form.get("file") instanceof File`, else `INVALID_IMAGE` "No file received.".
fn form_file(fields: &[FormField]) -> Result<Vec<u8>, Error> {
    match form_get(fields, "file") {
        Some(f) if f.file_name.is_some() => Ok(f.data.to_vec()),
        _ => Err(Error::msg(ErrorCode::INVALID_IMAGE, "No file received.")),
    }
}

/// A text field read as `form.get(name) as string`: a file there fails the zod string check.
fn form_text(fields: &[FormField], name: &str, max: usize) -> Result<Option<String>, Error> {
    match form_get(fields, name) {
        None => Ok(None),
        Some(f) if f.file_name.is_some() => Err(Error::invalid(&[name], "Invalid input: expected string, received File")),
        Some(f) => {
            let s = String::from_utf8_lossy(&f.data).into_owned();
            if platform::text::js_len(&s) > max {
                Err(too_big(name, max))
            } else {
                Ok(Some(s))
            }
        }
    }
}

/* ---------- creator mode ---------- */

async fn enable(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Studio).await?;
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let input = EnableCreatorInput {
        handle: req_str(m, "handle", 40)?,
        display_name: req_str(m, "displayName", 80)?,
        bio: nullish_str(m, "bio", 400)?.flatten(),
        accept_terms: req_bool(m, "acceptTerms")?,
    };
    creator::enable_creator(&p, &user.id, input).await?;
    Ok(ok())
}

/// Starts the creator's identity verification: the browser is then sent to the provider's page (`url`).
async fn start_kyc(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::Studio).await?;
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::kyc::start_kyc(&p, &user.id, platform::i18n::request_locale(&p.flags, &headers).await?).await?).into_response())
}

/// Back from the provider's page: reads the outcome of the pending verification without waiting for the webhook.
async fn refresh_kyc(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::Studio).await?;
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::kyc::refresh_kyc(&p, &user.id).await?).into_response())
}

/// Called by the KYC provider when a verification changes (signed: see the provider's module).
async fn kyc_webhook(State(p): State<AppState>, Path(provider): Path<String>, headers: HeaderMap, body: CappedBody<KYC_WEBHOOK_MAX_BYTES>) -> ApiResult {
    crate::kyc::handle_kyc_webhook(&p, &provider, body.bytes()?, &headers).await?;
    Ok(ok())
}

/// Starts the member's age verification: the browser is then sent to the provider's page (`url`).
async fn start_age_verification(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::age_verification::start_age_verification(&p, &user.id, platform::i18n::request_locale(&p.flags, &headers).await?).await?).into_response())
}

/// Back from the provider's page: reads the outcome of the pending age check without waiting for the webhook.
async fn refresh_age_verification(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::age_verification::refresh_age_verification(&p, &user.id).await?).into_response())
}

async fn disable(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    creator::disable_creator(&p, &user.id).await?;
    Ok(ok())
}

/// Sales dashboard of the signed-in creator (30 days, compared with the 30 before).
async fn dashboard(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::creator_dashboard::creator_dashboard(&p, &user.id, 30).await?).into_response())
}

/// Shows or hides the creator's public web page (/creators/<handle>).
async fn public_page(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let enabled = req_bool(object(&v)?, "enabled")?;
    crate::public_creators::set_public_page(&p, &user.id, enabled).await?;
    Ok(ok())
}

/* ---------- collections ---------- */

async fn create_series(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Studio).await?;
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let title = req_str(m, "title", 120)?;
    let description = nullish_str(m, "description", 1000)?.flatten();
    let (id, slug) = creator::create_series(&p, &user.id, &title, description.as_deref()).await?;
    Ok(Json(json!({ "id": id, "slug": slug })).into_response())
}

async fn update_series(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let title = opt_str(m, "title", 120)?;
    let description = nullish_str(m, "description", 1000)?;
    let combat_allowed = opt_bool(m, "combatAllowed")?;
    creator::update_series(&p, &user.id, &id, title.as_deref(), description.as_ref().map(|d| d.as_deref()), combat_allowed).await?;
    Ok(ok())
}

async fn delete_series(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    creator::delete_series(&p, &user.id, &id).await?;
    Ok(ok())
}

async fn create_case(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let input = CaseInput {
        name: req_str(m, "name", 120)?,
        price_cents: req_int(m, "priceCents")?,
        bundle_price_cents: req_int(m, "bundlePriceCents")?,
        rates: opt_rates(m)?,
        pity: opt_pity(m)?,
    };
    let (id, slug) = creator::create_case(&p, &user.id, &id, input).await?;
    Ok(Json(json!({ "id": id, "slug": slug })).into_response())
}

/// A body larger than the largest cover accepted (a 12 MB image) is refused before it is buffered.
async fn set_cover(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("upload:{}", user.id), 120, Duration::from_secs(3600)).await?;
    let too_big = || Error::msg(ErrorCode::INVALID_IMAGE, "Image is empty or too large (12 MB maximum).");
    let body = read_upload(&headers, body, storage::MAX_UPLOAD_BYTES + MULTIPART_ENVELOPE_BYTES, too_big).await?;
    let fields = form_data(&headers, body).await?;
    let file = form_file(&fields)?;
    creator::set_cover(&p, &user.id, &id, file).await?;
    Ok(ok())
}

/// Adds a photo (multipart: `file`, and optionally `title`, `rarity`, `isBonus`). One photo per request.
/// A body larger than the largest file accepted (a 50 MB video) is refused before it is buffered.
async fn add_photo(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("upload:{}", user.id), 120, Duration::from_secs(3600)).await?;
    let too_big = || Error::msg(ErrorCode::INVALID_IMAGE, "Video is empty or too large (50 MB maximum).");
    let body = read_upload(&headers, body, storage::MAX_VIDEO_BYTES + MULTIPART_ENVELOPE_BYTES, too_big).await?;
    let fields = form_data(&headers, body).await?;
    let file = form_file(&fields)?;
    let title = form_text(&fields, "title", 60)?;
    let rarity = form_text(&fields, "rarity", 24)?;
    let is_bonus = match form_text(&fields, "isBonus", usize::MAX)?.as_deref() {
        None => None,
        Some("true") => Some(true),
        Some("false") => Some(false),
        Some(_) => return Err(Error::invalid(&["isBonus"], "Invalid option: expected one of \"true\"|\"false\"")),
    };
    let depicted = match form_text(&fields, "depicted", 20_000)? {
        None => None,
        Some(raw) => {
            let v: Value = serde_json::from_str(&raw).map_err(|_| Error::msg(ErrorCode::INVALID_INPUT, "Invalid list of people depicted."))?;
            Some(depicted_list(&v, &[])?)
        }
    };
    let meta = AddPhotoMeta { title, rarity, is_bonus: Some(is_bonus == Some(true)) };
    let (id, number) = creator::add_photo_attested(&p, &user.id, &id, file, meta, depicted.as_deref()).await?;
    Ok(Json(json!({ "id": id, "number": number })).into_response())
}

/// `depictedSchema`: `z.array(z.object({ id: z.string().max(40).optional(), alias: z.string().max(200), isCreator, adult,
/// consent: z.boolean() })).max(100)`; `path` is where the array sits in the body (for the issues).
fn depicted_list(v: &Value, path: &[&str]) -> Result<Vec<DepictedInput>, Error> {
    let a = v.as_array().filter(|a| a.len() <= 100).ok_or_else(|| Error::invalid(path, "Invalid input"))?;
    a.iter()
        .map(|item| {
            let m = item.as_object().ok_or_else(|| Error::invalid(path, "Invalid input: expected object"))?;
            Ok(DepictedInput {
                id: opt_str(m, "id", 40)?,
                alias: req_str(m, "alias", 200)?,
                is_creator: req_bool(m, "isCreator")?,
                adult: req_bool(m, "adult")?,
                consent: req_bool(m, "consent")?,
            })
        })
        .collect()
}

/// `depicted`: the people depicted, required while the `modelReleases` flag is on (ignored otherwise).
async fn publish(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let attest = req_bool(m, "attestRights")?;
    let depicted = m.get("depicted").map(|d| depicted_list(d, &["depicted"])).transpose()?;
    creator::publish_series_with(&p, &user.id, &id, attest, depicted.as_deref()).await?;
    Ok(ok())
}

/// Replaces the list of the people depicted in a collection, attested again (flag `modelReleases`).
async fn attest_depicted(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let list = match object(&v)?.get("depicted") {
        Some(d) => depicted_list(d, &["depicted"])?,
        None => return Err(Error::invalid(&["depicted"], "Invalid input: expected array, received undefined")),
    };
    model_releases::attest_depicted(&p, &user.id, &id, Some(&list)).await?;
    Ok(ok())
}

/// Attaches a signed model release (multipart `file`: PDF, JPEG or PNG) to one person depicted. Stored encrypted.
/// The declared size is checked before the body is read: no Content-Length, or more than the limit, is refused at once.
async fn upload_release(State(p): State<AppState>, Path((id, person_id)): Path<(String, String)>, headers: HeaderMap, body: Body) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let too_big = || Error::msg(ErrorCode::INVALID_IMAGE, "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum).");
    let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()));
    match declared.and_then(|v| v.parse::<usize>().ok()) {
        Some(n) if n <= model_releases::MAX_RELEASE_REQUEST_BYTES => {}
        _ => return Err(too_big()),
    }
    rate_limit(&p, &format!("upload:{}", user.id), 120, Duration::from_secs(3600)).await?;
    let body = axum::body::to_bytes(body, model_releases::MAX_RELEASE_REQUEST_BYTES).await.map_err(|_| too_big())?;
    let fields = form_data(&headers, body).await?;
    let file = form_file(&fields)?;
    let release = model_releases::upload_release(&p, &user.id, &id, &person_id, file).await?;
    Ok(Json(json!({ "id": release })).into_response())
}

/// Takes the collection back from review, to change it.
async fn withdraw(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    creator::withdraw_series(&p, &user.id, &id).await?;
    Ok(Json(json!({ "ok": true })).into_response())
}

/// Replaces a draft collection's rarities (name, color, shards, order).
async fn set_rarities(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let tiers = match m.get("tiers") {
        Some(Value::Array(a)) if (2..=7).contains(&a.len()) => a
            .iter()
            .map(|t| {
                let t = t.as_object().ok_or_else(|| Error::invalid(&["tiers"], "Invalid input: expected object"))?;
                Ok(TierInput { key: opt_str(t, "key", 24)?, label: req_str(t, "label", 40)?, color: req_str(t, "color", 7)?, shards: req_int(t, "shards")? })
            })
            .collect::<Result<Vec<_>, Error>>()?,
        _ => return Err(Error::invalid(&["tiers"], "Invalid input")),
    };
    let reassign: BTreeMap<String, String> = match m.get("reassign") {
        None => BTreeMap::new(),
        Some(Value::Object(r)) => r
            .iter()
            .map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())).ok_or_else(|| Error::invalid(&["reassign", k], "Invalid input: expected string")))
            .collect::<Result<_, _>>()?,
        Some(_) => return Err(Error::invalid(&["reassign"], "Invalid input: expected record")),
    };
    let reset = creator::set_rarities(&p, &user.id, &id, &tiers, &reassign).await?;
    Ok(Json(json!({ "ratesReset": reset })).into_response())
}

async fn update_case(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let input = UpdateCaseInput {
        rates: opt_rates(m)?,
        pity: opt_pity(m)?,
        name: opt_str(m, "name", 120)?,
        price_cents: opt_int(m, "priceCents")?,
        bundle_price_cents: opt_int(m, "bundlePriceCents")?,
        active: opt_bool(m, "active")?,
        opening_fx: m.get("openingFx").cloned(),
    };
    creator::update_case(&p, &user.id, &id, input).await?;
    Ok(ok())
}

async fn delete_case(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    creator::delete_case(&p, &user.id, &id).await?;
    Ok(ok())
}

async fn update_photo(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let m = object(&v)?;
    let input = UpdatePhotoInput {
        title: opt_str(m, "title", 60)?,
        rarity: opt_str(m, "rarity", 24)?,
        is_bonus: opt_bool(m, "isBonus")?,
        is_preview: opt_bool(m, "isPreview")?,
    };
    creator::update_photo(&p, &user.id, &id, input).await?;
    Ok(ok())
}

async fn delete_photo(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    creator::delete_photo(&p, &user.id, &id).await?;
    Ok(ok())
}

/* ---------- catalogue ---------- */

async fn search_creators(State(p): State<AppState>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    require_user(&p, &headers).await?;
    // `searchParams.get("q") ?? ""` (an empty value stays empty).
    let q = url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == "q").map(|(_, v)| v.into_owned()).unwrap_or_default();
    Ok(Json(json!({ "creators": creator::search_creators(&p, &q).await? })).into_response())
}

/// All drops on sale, from every creator.
async fn list_cases(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_user(&p, &headers).await?;
    Ok(Json(json!({ "cases": creator::list_marketplace(&p).await? })).into_response())
}

/// Drops suggested to the signed-in member, each with the reason it was picked.
async fn recommended(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(json!({ "recommendations": crate::recommendations::recommend_cases(&p, &user.id, 6).await? })).into_response())
}

/// My collections; with `?first=1`, also the details of the most recent one.
async fn my_collections(State(p): State<AppState>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let collections = creator::list_my_collections(&p, &user.id).await?;
    let wants_first = url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == "first").is_some_and(|(_, v)| v == "1");
    let first = match collections.first() {
        Some(c) if wants_first => Some(economy::Economy::new(p.clone()).get_collection(&user.id, &c.slug).await?),
        _ => None,
    };
    Ok(Json(json!({ "collections": collections, "first": first })).into_response())
}

/// Explorer search: creators, series and cases on sale (or the member's favourites), filtered and sorted.
async fn search(State(p): State<AppState>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("search:{}", user.id), crate::search::SEARCHES_PER_MINUTE, Duration::from_secs(60)).await?;
    let filters = crate::search::parse_search_params(query.as_deref())?;
    Ok(Json(crate::search::search_catalog(&p, &user.id, &filters).await?).into_response())
}

/// « Top créateurs »: `?tab=collected|liked|new&period=7d|30d|all`, read from the in-memory rankings.
async fn top_creators(State(p): State<AppState>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    require_user(&p, &headers).await?;
    let (tab, period) = crate::top_creators::parse_top_params(query.as_deref())?;
    Ok(Json(crate::top_creators::get_top_creators(&p, tab, period).await?).into_response())
}

/// My favourite cases, starred last first (those no longer on sale included).
async fn list_favourites(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::search::list_favourites(&p, &user.id).await?).into_response())
}

/// Stars a case (idempotent): `{ favourite, count }`.
async fn add_favourite(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("favourite:{}", user.id), 300, Duration::from_secs(3600)).await?;
    Ok(Json(crate::search::add_favourite(&p, &user.id, &slug).await?).into_response())
}

/// Un-stars a case (idempotent): `{ favourite, count }`.
async fn remove_favourite(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("favourite:{}", user.id), 300, Duration::from_secs(3600)).await?;
    Ok(Json(crate::search::remove_favourite(&p, &user.id, &slug).await?).into_response())
}

fn with_headers(status: StatusCode, body: impl Into<Body>, headers: &[(&'static str, String)]) -> Response {
    let mut res = Response::new(body.into());
    *res.status_mut() = status;
    for (k, v) in headers {
        res.headers_mut().insert(*k, HeaderValue::from_str(v).expect("header value"));
    }
    res
}

/// Most bytes sent for an open-ended range request.
const RANGE_CHUNK: f64 = 1024.0 * 1024.0;

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ServedPhoto {
    number: i32,
    rarity: String,
    is_bonus: bool,
    storage_key: String,
}

/// `bytes=(\d*)-(\d*)`.
fn parse_range(h: &str) -> Option<(String, String)> {
    let rest = h.strip_prefix("bytes=")?;
    let (a, b) = rest.split_once('-')?;
    let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
    (digits(a) && digits(b)).then(|| (a.to_string(), b.to_string()))
}

/// Serves a photo to its owner or to the creator of its collection (moderators: any photo, hidden ones included).
/// Checks, in order: session (401); while `privateMedia` is on, the URL's signature (403: expired, tampered, made for another
/// account, or missing after the grace period, see [`platform::media_url`]); then the right to see the photo (404, the same
/// answer as "doesn't exist"). Videos are served by byte ranges.
async fn photo_image(State(p): State<AppState>, Path(id): Path<String>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    // `searchParams.get`: the first occurrence, an empty value included.
    let param = |key: &str| url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
    let thumb = param("size").as_deref() == Some("thumb");
    let size = if thumb { MediaSize::Thumb } else { MediaSize::Full };
    let cache_control = check_media_signature(&p, param("exp").as_deref(), param("sig").as_deref(), &id, size, &user.id).await?;
    let photo: Option<ServedPhoto> = if may_moderate(&p, &user) {
        sqlx::query_as(r#"SELECT "number", "rarity", "isBonus", "storageKey" FROM "Photo" WHERE "id" = $1"#).bind(&id).fetch_optional(&p.pool).await?
    } else {
        sqlx::query_as(
            r#"SELECT ph."number", ph."rarity", ph."isBonus", ph."storageKey" FROM "Photo" ph
               WHERE ph."id" = $1 AND ph."hiddenAt" IS NULL AND (
                 EXISTS (SELECT 1 FROM "InventoryItem" i WHERE i."photoId" = ph."id" AND i."userId" = $2)
                 OR EXISTS (SELECT 1 FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."id" = ph."seriesId" AND c."userId" = $2))"#,
        )
        .bind(&id)
        .bind(&user.id)
        .fetch_optional(&p.pool)
        .await?
    };
    let photo = photo.ok_or(Error::app(ErrorCode::NOT_FOUND))?;

    if !storage::is_stored_key(&photo.storage_key) {
        // Placeholder only: never cached, so the real image shows up as soon as it replaces it.
        let svg = placeholder_svg(i64::from(photo.number), photo.rarity == "LEGENDARY" || photo.is_bonus);
        return Ok(with_headers(StatusCode::OK, svg, &[("content-type", "image/svg+xml".into()), ("cache-control", "no-store".into()), ("vary", "Cookie".into())]));
    }
    let mut base: Vec<(&'static str, String)> = vec![
        ("content-type", storage::content_type_of(&photo.storage_key).into()),
        ("cache-control", cache_control),
        ("x-content-type-options", "nosniff".into()),
        ("vary", "Cookie".into()),
        ("accept-ranges", "bytes".into()),
    ];
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(parse_range);
    if let Some((a, b)) = range.filter(|(a, b)| !thumb && (!a.is_empty() || !b.is_empty())) {
        let total = storage::stored_size(&p, &photo.storage_key).await? as f64;
        let num = |s: &str| s.parse::<f64>().unwrap_or(f64::INFINITY);
        let start = if !a.is_empty() { num(&a) } else { (total - num(&b)).max(0.0) };
        let end = if !a.is_empty() && !b.is_empty() {
            num(&b).min(total - 1.0)
        } else if !a.is_empty() {
            (start + RANGE_CHUNK - 1.0).min(total - 1.0)
        } else {
            total - 1.0
        };
        if start > end || start >= total {
            return Ok(with_headers(StatusCode::RANGE_NOT_SATISFIABLE, Body::empty(), &[("content-range", format!("bytes */{total}"))]));
        }
        let slice = storage::read_image_range(&p, &photo.storage_key, start as u64, end as u64).await?;
        base.push(("content-range", format!("bytes {start}-{}/{total}", start as u64 + slice.len() as u64 - 1)));
        base.push(("content-length", slice.len().to_string()));
        return Ok(with_headers(StatusCode::PARTIAL_CONTENT, slice, &base));
    }
    let body = storage::read_image(&p, &photo.storage_key, if thumb { Size::Thumb } else { Size::Full }).await?;
    base.push(("content-length", body.len().to_string()));
    Ok(with_headers(StatusCode::OK, body, &base))
}

/// `{ url }`: a fresh URL of the photo (`?size=thumb`: the thumbnail) for the signed-in member, signed while `privateMedia`
/// is on; what a page shows again when a signed URL expired. Reads nothing else: the image route still checks the rights.
async fn photo_url(State(p): State<AppState>, Path(id): Path<String>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let thumb = url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == "size").is_some_and(|(_, v)| v == "thumb");
    let urls = MediaUrls::for_user(&p, &user.id).await?;
    let url = urls.photo_sized(&id, if thumb { MediaSize::Thumb } else { MediaSize::Full });
    let mut res = Json(json!({ "url": url })).into_response();
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

/// Teaser of a photo the creator marked as a preview: open to any signed-in member while the collection is on sale
/// (and to its creator); the full photo is still only served to its owners.
async fn photo_preview(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let photo: Option<ServedPhoto> = sqlx::query_as(
        r#"SELECT ph."number", ph."rarity", ph."isBonus", ph."storageKey" FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId" JOIN "Creator" c ON c."id" = s."creatorId"
           WHERE ph."id" = $1 AND ph."isPreview" = true AND ph."hiddenAt" IS NULL AND ph."pendingAt" IS NULL
             AND ($3 OR (s."status" = 'LIVE' AND c."active" = true) OR c."userId" = $2)"#,
    )
    .bind(&id)
    .bind(&user.id)
    .bind(may_moderate(&p, &user))
    .fetch_optional(&p.pool)
    .await?;
    let photo = photo.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if storage::is_stored_key(&photo.storage_key) {
        let body = storage::read_image(&p, &photo.storage_key, Size::Preview).await?;
        return Ok(with_headers(
            StatusCode::OK,
            body,
            &[("content-type", "image/webp".into()), ("cache-control", "private, max-age=3600".into()), ("x-content-type-options", "nosniff".into()), ("vary", "Cookie".into())],
        ));
    }
    // Seeded demo data has no stored image: the placeholder is already abstract art.
    let svg = placeholder_svg(i64::from(photo.number), photo.rarity == "LEGENDARY" || photo.is_bonus);
    Ok(with_headers(StatusCode::OK, svg, &[("content-type", "image/svg+xml".into()), ("cache-control", "private, max-age=3600".into()), ("vary", "Cookie".into())]))
}

/// Cover of a collection (signed-in members; a draft only for its creator, one in review only for its creator and the
/// moderators). A suspended collection keeps the
/// placeholder for everyone except its creator and moderators.
async fn series_cover(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let series: Option<(String, String, Option<String>, String, bool)> = sqlx::query_as(
        r#"SELECT s."slug", s."status"::text, s."coverKey", c."userId", s."takenDownAt" IS NOT NULL FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."slug" = $1"#,
    )
    .bind(&slug)
    .fetch_optional(&p.pool)
    .await?;
    let (slug, status, cover_key, creator_user, taken_down) = match series {
        Some(s) if !(s.1 == "DRAFT" && s.3 != user.id) && !platform::auth::hidden_in_review(&p, &s.1, &s.3, Some(&user)) => s,
        _ => return Err(Error::app(ErrorCode::NOT_FOUND)),
    };
    // Taken down in an emergency (`moderation::legal`): the placeholder for everyone but the moderators.
    let cover_visible = may_moderate(&p, &user) || (!taken_down && (status != "SUSPENDED" || creator_user == user.id));
    if let Some(key) = cover_key.filter(|k| cover_visible && storage::is_stored_key(k)) {
        let body = storage::read_image(&p, &key, Size::Full).await?;
        return Ok(with_headers(
            StatusCode::OK,
            body,
            &[("content-type", "image/webp".into()), ("cache-control", "private, max-age=300".into()), ("x-content-type-options", "nosniff".into())],
        ));
    }
    Ok(with_headers(StatusCode::OK, placeholder_cover(&slug), &[("content-type", "image/svg+xml".into()), ("cache-control", "private, max-age=300".into())]))
}
