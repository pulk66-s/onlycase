//! People depicted and model releases (`src/server/model-releases.ts`, `src/lib/model-releases.ts`, flag
//! `modelReleases`, docs/MODEL_RELEASES.md).
//!
//! While the flag is on, a creator lists who appears in a collection instead of ticking a single box, at every new
//! submission and with every photo added to a live collection; each attestation is stamped with the date and the
//! version of the text accepted (kept word for word in `ReleaseAttestationText`). A signed release can be attached to
//! each person: encrypted at once ([`crate::release_crypto`]), only a moderator opens it, with a reason, journaled twice.
//!
//! Retention (docs/MODEL_RELEASES.md): kept while any photo of the collection is still accessible, then 6 years; legal
//! holds win ([`releases_deletable`]).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use chrono::NaiveDateTime;
use platform::audit::log;
use platform::db::new_id;
use platform::i18n::{translate, Locale};
use platform::text::{js_len, js_trim};
use platform::time::iso;
use platform::{vars, Error, ErrorCode, Flag, Platform, Result, Vars};
use serde::Serialize;
use sqlx::PgConnection;

use crate::creator::owned_series;
use crate::release_crypto::{decrypt_release, encrypt_release, load_keyring, rewrap_data_key, Binding, Keyring};
use crate::storage::{delete_release_blob, read_release_blob, save_release_blob};

/// `ATTESTATION_VERSION` / `ATTESTATION_TEXT`: change the text → change the version.
pub const ATTESTATION_VERSION: &str = "2026-12-04";
pub const ATTESTATION_TEXT: &str = "I certify that I hold all rights to these photos, that every person listed is an adult and has given their written consent to this publication, and that nobody else can be recognized in them.";
pub const MAX_DEPICTED: usize = 20;
pub const MAX_ALIAS: usize = 60;
pub const MAX_RELEASE_BYTES: usize = 10 * 1024 * 1024;
/// `MAX_RELEASE_REQUEST_BYTES`: the file plus room for the multipart envelope (checked before the body is read).
pub const MAX_RELEASE_REQUEST_BYTES: usize = MAX_RELEASE_BYTES + 512 * 1024;
const MIN_REASON: usize = 5;
const MAX_REASON: usize = 300;

/// One person of a request (`depictedSchema`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DepictedInput {
    pub id: Option<String>,
    pub alias: String,
    pub is_creator: bool,
    pub adult: bool,
    pub consent: bool,
}

/// `sniffRelease`: PDF, JPEG or PNG from the first bytes, else `None`.
pub fn sniff_release(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"%PDF-") {
        Some("application/pdf")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else {
        None
    }
}

fn extension(mime: &str) -> &'static str {
    match mime {
        "application/pdf" => "pdf",
        "image/jpeg" => "jpg",
        "image/png" => "png",
        _ => "bin",
    }
}

static REPORTED: AtomicBool = AtomicBool::new(false);

/// `unknownStoredKeyIds`: stored key ids no configured key matches (those releases can't be read until it is back).
pub async fn unknown_stored_key_ids(p: &Platform, keys: &Keyring) -> Result<Vec<String>> {
    let ids: Vec<String> = sqlx::query_scalar(r#"SELECT DISTINCT "keyId" FROM "ModelRelease" ORDER BY "keyId""#).fetch_all(&p.pool).await?;
    Ok(ids.into_iter().filter(|id| keys.get(id).is_none()).collect())
}

/// `reportKeyring`: what is wrong with the keyring, ids and positions only (never key material): a missing or bad
/// current key, skipped previous keys, stored releases wrapped by a key that is not configured. Start-up and first load.
pub async fn report_keyring(p: &Platform, keys: &Keyring) -> Result<Vec<String>> {
    let mut lines = Vec::new();
    let unknown = unknown_stored_key_ids(p, keys).await?;
    // No key at all is the normal state while the feature is unused: only worth a line once it is on or releases exist.
    let unused = keys.current.is_none() && keys.keys.is_empty() && unknown.is_empty() && !p.flags.is_enabled(Flag::ModelReleases).await?;
    if let Some(problem) = &keys.problem {
        if !(unused && problem == "MODEL_RELEASE_KEY is not set") {
            lines.push(format!("{problem}: release uploads are refused."));
        }
    }
    if !keys.skipped.is_empty() {
        let list: Vec<String> = keys.skipped.iter().map(|i| i.to_string()).collect();
        lines.push(format!("MODEL_RELEASE_KEYS_PREVIOUS entry {} ignored (malformed or weak key).", list.join(", ")));
    }
    if !unknown.is_empty() {
        lines.push(format!(
            "Releases wrapped by key id(s) {} can't be read: that key is in neither MODEL_RELEASE_KEY nor MODEL_RELEASE_KEYS_PREVIOUS.",
            unknown.join(", ")
        ));
    }
    for l in &lines {
        eprintln!("[model-releases] {l}");
    }
    Ok(lines)
}

/// The server's keyring; checked (and any problem logged) on the first load.
async fn keyring(p: &Platform) -> Keyring {
    let k = load_keyring(&p.settings);
    if !REPORTED.swap(true, Ordering::Relaxed) {
        let _ = report_keyring(p, &k).await;
    }
    k
}

/// `checkDepicted`: an alias each, one "me" at most, all adults who consented.
pub fn check_depicted(input: Option<&[DepictedInput]>) -> Result<Vec<DepictedInput>> {
    let input = input.unwrap_or_default();
    if input.is_empty() {
        return Err(Error::msg(ErrorCode::CONSENT_REQUIRED, "List the people depicted in these photos (at least one)."));
    }
    if input.len() > MAX_DEPICTED {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} people depicted per collection.", vars! { "max" => MAX_DEPICTED }));
    }
    let list: Vec<DepictedInput> = input.iter().map(|p| DepictedInput { alias: js_trim(&p.alias).to_string(), ..p.clone() }).collect();
    if list.iter().any(|p| p.alias.is_empty() || js_len(&p.alias) > MAX_ALIAS) {
        return Err(Error::with_vars(
            ErrorCode::INVALID_INPUT,
            "Each person depicted needs an alias or a name ({max} characters at most).",
            vars! { "max" => MAX_ALIAS },
        ));
    }
    if list.iter().filter(|p| p.is_creator).count() > 1 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Only one person depicted can be you."));
    }
    if !list.iter().all(|p| p.adult && p.consent) {
        return Err(Error::msg(ErrorCode::CONSENT_REQUIRED, "Certify that every person depicted is an adult and has consented."));
    }
    Ok(list)
}

/// `releasesDeletable`: hook for a future retention purge (nothing calls it yet). Kept while any photo of the collection
/// is still accessible (LIVE, IN_REVIEW, ARCHIVED, SUSPENDED), then 6 years; a legal hold must always win.
pub async fn releases_deletable(p: &Platform, series_id: &str) -> Result<bool> {
    let status: Option<String> = sqlx::query_scalar(r#"SELECT "status"::text FROM "Series" WHERE "id" = $1"#).bind(series_id).fetch_optional(&p.pool).await?;
    // TODO(legal holds): when the authority-requests branch lands, false while a hold covers this collection.
    // TODO(retention): once photos of a published collection can be deleted for good, deletable 6 years after that date.
    Ok(status.is_none_or(|s| s == "DRAFT"))
}

/// `saveDepicted`: every listed person gets a new, never-modified `DepictedAttestation` row (who, when, which text
/// version, what was certified); `DepictedPerson` mirrors the latest one. Matched by id; the name of a person with a
/// release on file is frozen (a rename is refused). People left out are removed, except those with a release on file.
pub async fn save_depicted(conn: &mut PgConnection, series_id: &str, list: &[DepictedInput], attested_by: &str, now: NaiveDateTime) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO "ReleaseAttestationText" ("version", "textEn", "textFr", "createdAt") VALUES ($1, $2, $3, $4) ON CONFLICT ("version") DO NOTHING"#,
    )
    .bind(ATTESTATION_VERSION)
    .bind(ATTESTATION_TEXT)
    .bind(translate(Locale::FR, ATTESTATION_TEXT, &Vars::new()))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    let existing: Vec<(String, String, i64)> = sqlx::query_as(
        r#"SELECT d."id", d."alias", (SELECT count(*) FROM "ModelRelease" r WHERE r."depictedPersonId" = d."id") FROM "DepictedPerson" d WHERE d."seriesId" = $1"#,
    )
    .bind(series_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut kept: Vec<String> = Vec::new();
    for p in list {
        let before = p.id.as_ref().filter(|id| !kept.contains(id)).and_then(|id| existing.iter().find(|e| &e.0 == id));
        if let Some((_, alias, releases)) = before {
            if *releases > 0 && alias != &p.alias {
                return Err(Error::msg(ErrorCode::INVALID_INPUT, "A person whose release is on file keeps their name: list them under it, or add a new person."));
            }
        }
        match before.map(|e| &e.0) {
            Some(id) => {
                sqlx::query(
                    r#"UPDATE "DepictedPerson" SET "alias" = $2, "isCreator" = $3, "adultAttested" = $4, "consentAttested" = $5, "attestedAt" = $6, "attestationVersion" = $7
                       WHERE "id" = $1"#,
                )
                .bind(id)
                .bind(&p.alias)
                .bind(p.is_creator)
                .bind(p.adult)
                .bind(p.consent)
                .bind(now)
                .bind(ATTESTATION_VERSION)
                .execute(&mut *conn)
                .await?;
                kept.push(id.clone());
            }
            None => {
                let id = new_id();
                sqlx::query(
                    r#"INSERT INTO "DepictedPerson" ("id", "seriesId", "alias", "isCreator", "adultAttested", "consentAttested", "attestedAt", "attestationVersion", "createdAt")
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)"#,
                )
                .bind(&id)
                .bind(series_id)
                .bind(&p.alias)
                .bind(p.is_creator)
                .bind(p.adult)
                .bind(p.consent)
                .bind(now)
                .bind(ATTESTATION_VERSION)
                .bind(platform::time::now_ms())
                .execute(&mut *conn)
                .await?;
                kept.push(id);
            }
        }
        sqlx::query(
            r#"INSERT INTO "DepictedAttestation" ("id", "seriesId", "personId", "alias", "isCreator", "adultAttested", "consentAttested", "attestationVersion", "attestedAt", "attestedById")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)"#,
        )
        .bind(new_id())
        .bind(series_id)
        .bind(kept.last())
        .bind(&p.alias)
        .bind(p.is_creator)
        .bind(p.adult)
        .bind(p.consent)
        .bind(ATTESTATION_VERSION)
        .bind(now)
        .bind(attested_by)
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query(
        r#"DELETE FROM "DepictedPerson" d WHERE d."seriesId" = $1 AND NOT (d."id" = ANY($2))
           AND NOT EXISTS (SELECT 1 FROM "ModelRelease" r WHERE r."depictedPersonId" = d."id")"#,
    )
    .bind(series_id)
    .bind(&kept)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// `attestDepicted`: the creator updates who is depicted (and re-attests) outside a submission.
pub async fn attest_depicted(p: &Platform, user_id: &str, series_id: &str, input: Option<&[DepictedInput]>) -> Result<()> {
    p.flags.require(Flag::ModelReleases).await?;
    let (_, series) = owned_series(p, user_id, series_id).await?;
    if series.status == "SUSPENDED" {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This collection is suspended."));
    }
    // What the moderator reviews must not change under them.
    if series.status == "IN_REVIEW" {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This collection is being reviewed: withdraw it from review to change it."));
    }
    let list = check_depicted(input)?;
    let mut tx = p.pool.begin().await?;
    save_depicted(&mut tx, series_id, &list, user_id, p.now()).await?;
    tx.commit().await?;
    Ok(())
}

/// A person as the studio shows it: how many releases are on file, never their content.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioDepicted {
    pub id: String,
    pub alias: String,
    pub is_creator: bool,
    #[serde(with = "iso")]
    pub attested_at: NaiveDateTime,
    pub attestation_version: String,
    pub releases: i64,
}

/// `depictedForStudio`: per collection, its people in the order they were listed.
pub async fn depicted_for_studio(p: &Platform, series_ids: &[String]) -> Result<HashMap<String, Vec<StudioDepicted>>> {
    let rows: Vec<(String, String, String, bool, NaiveDateTime, String, i64)> = sqlx::query_as(
        r#"SELECT d."seriesId", d."id", d."alias", d."isCreator", d."attestedAt", d."attestationVersion",
                  (SELECT count(*) FROM "ModelRelease" r WHERE r."depictedPersonId" = d."id")
           FROM "DepictedPerson" d WHERE d."seriesId" = ANY($1) ORDER BY d."createdAt" ASC, d."alias" ASC"#,
    )
    .bind(series_ids)
    .fetch_all(&p.pool)
    .await?;
    let mut by: HashMap<String, Vec<StudioDepicted>> = HashMap::new();
    for (series_id, id, alias, is_creator, attested_at, attestation_version, releases) in rows {
        by.entry(series_id).or_default().push(StudioDepicted { id, alias, is_creator, attested_at, attestation_version, releases });
    }
    Ok(by)
}

/// `uploadRelease`: refused while the flag is off, and cleanly (503 `RELEASE_KEY_UNAVAILABLE`) without a valid key.
/// Sniffed (PDF, JPEG, PNG, 10 MB), encrypted in memory; only the ciphertext reaches the disk. Returns the release id.
pub async fn upload_release(p: &Platform, user_id: &str, series_id: &str, person_id: &str, file: Vec<u8>) -> Result<String> {
    p.flags.require(Flag::ModelReleases).await?;
    let keys = keyring(p).await;
    if keys.current.is_none() {
        return Err(Error::msg(ErrorCode::RELEASE_KEY_UNAVAILABLE, "Releases can't be stored right now (no encryption key is configured). Try again later."));
    }
    owned_series(p, user_id, series_id).await?;
    let found: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "DepictedPerson" WHERE "id" = $1 AND "seriesId" = $2"#)
        .bind(person_id)
        .bind(series_id)
        .fetch_optional(&p.pool)
        .await?;
    if found.is_none() {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let mime = if !file.is_empty() && file.len() <= MAX_RELEASE_BYTES { sniff_release(&file) } else { None };
    let Some(mime) = mime else {
        return Err(Error::msg(ErrorCode::INVALID_IMAGE, "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum)."));
    };
    let quota = crate::storage_quota::open_upload(p, user_id, "release", file.len() as i64).await?;
    let id = new_id();
    let binding = Binding { release_id: id.clone(), series_id: series_id.to_string(), person_id: person_id.to_string() };
    let sealed = encrypt_release(&file, &binding, &keys).ok_or_else(|| Error::internal("no current model release key"))?;
    let size = file.len() as i32;
    drop(file);
    let blob_len = sealed.blob.len() as i64;
    let storage_key = save_release_blob(p, sealed.blob).await?;
    if let Some(gate) = &quota {
        if let Err(e) = gate.commit(p, blob_len).await {
            delete_release_blob(p, &storage_key).await;
            return Err(e);
        }
    }
    let inserted = sqlx::query(
        r#"INSERT INTO "ModelRelease" ("id", "depictedPersonId", "seriesId", "storageKey", "mimeType", "sizeBytes", "keyId", "wrappedKey", "uploadedById", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)"#,
    )
    .bind(&id)
    .bind(person_id)
    .bind(series_id)
    .bind(&storage_key)
    .bind(mime)
    .bind(size)
    .bind(&sealed.key_id)
    .bind(&sealed.wrapped_key)
    .bind(user_id)
    .bind(p.now())
    .execute(&p.pool)
    .await;
    if let Err(e) = inserted {
        delete_release_blob(p, &storage_key).await;
        return Err(e.into());
    }
    Ok(id)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseMeta {
    pub id: String,
    pub mime_type: String,
    pub size_bytes: i32,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub views: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModerationDepicted {
    pub id: String,
    pub alias: String,
    pub is_creator: bool,
    pub adult: bool,
    pub consent: bool,
    #[serde(with = "iso")]
    pub attested_at: NaiveDateTime,
    pub attestation_version: String,
    pub releases: Vec<ReleaseMeta>,
}

/// `listDepictedForModeration`: the people of a collection with their releases (metadata) and how often each was opened.
pub async fn list_depicted_for_moderation(p: &Platform, series_id: &str) -> Result<Vec<ModerationDepicted>> {
    let people: Vec<(String, String, bool, bool, bool, NaiveDateTime, String)> = sqlx::query_as(
        r#"SELECT "id", "alias", "isCreator", "adultAttested", "consentAttested", "attestedAt", "attestationVersion"
           FROM "DepictedPerson" WHERE "seriesId" = $1 ORDER BY "createdAt" ASC, "alias" ASC"#,
    )
    .bind(series_id)
    .fetch_all(&p.pool)
    .await?;
    let releases: Vec<(String, String, String, i32, NaiveDateTime, i64)> = sqlx::query_as(
        r#"SELECT r."depictedPersonId", r."id", r."mimeType", r."sizeBytes", r."createdAt",
                  (SELECT count(*) FROM "ReleaseAccessLog" l WHERE l."releaseId" = r."id")
           FROM "ModelRelease" r WHERE r."seriesId" = $1 ORDER BY r."createdAt" ASC, r."id" ASC"#,
    )
    .bind(series_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(people
        .into_iter()
        .map(|(id, alias, is_creator, adult, consent, attested_at, attestation_version)| ModerationDepicted {
            releases: releases
                .iter()
                .filter(|r| r.0 == id)
                .map(|r| ReleaseMeta { id: r.1.clone(), mime_type: r.2.clone(), size_bytes: r.3, created_at: r.4, views: r.5 })
                .collect(),
            id,
            alias,
            is_creator,
            adult,
            consent,
            attested_at,
            attestation_version,
        })
        .collect())
}

/// A decrypted release, for one response.
#[derive(Debug)]
pub struct OpenedRelease {
    pub body: Vec<u8>,
    pub mime_type: String,
    pub filename: String,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ReleaseRow {
    series_id: String,
    depicted_person_id: String,
    storage_key: String,
    mime_type: String,
    key_id: String,
    wrapped_key: Vec<u8>,
    alias: String,
    title: String,
}

/// `openRelease`: reason required; the access goes to `ReleaseAccessLog` and the moderation journal before anything
/// is read; then the file is decrypted in memory. Every failure to read it is the same `RELEASE_UNREADABLE`.
pub async fn open_release(p: &Platform, admin_id: &str, release_id: &str, raw_reason: &str) -> Result<OpenedRelease> {
    let reason = js_trim(raw_reason);
    if js_len(reason) < MIN_REASON || js_len(reason) > MAX_REASON {
        return Err(Error::with_vars(
            ErrorCode::INVALID_INPUT,
            "Give a reason to open this release ({min} to {max} characters).",
            vars! { "min" => MIN_REASON, "max" => MAX_REASON },
        ));
    }
    let r: Option<ReleaseRow> = sqlx::query_as(
        r#"SELECT r."seriesId", r."depictedPersonId", r."storageKey", r."mimeType", r."keyId", r."wrappedKey", d."alias", s."title"
           FROM "ModelRelease" r JOIN "DepictedPerson" d ON d."id" = r."depictedPersonId" JOIN "Series" s ON s."id" = d."seriesId"
           WHERE r."id" = $1"#,
    )
    .bind(release_id)
    .fetch_optional(&p.pool)
    .await?;
    let r = r.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"INSERT INTO "ReleaseAccessLog" ("id", "releaseId", "adminId", "reason", "createdAt") VALUES ($1, $2, $3, $4, $5)"#)
        .bind(new_id())
        .bind(release_id)
        .bind(admin_id)
        .bind(reason)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    log(&mut tx, Some(admin_id), "VIEW_MODEL_RELEASE", "release", release_id, &format!("{} — {}", r.title, r.alias), Some(reason), now).await?;
    tx.commit().await?;
    let unreadable = || Error::msg(ErrorCode::RELEASE_UNREADABLE, "This release can't be read.");
    // Only the sniffed types are ever served (a tampered mimeType must not turn the download into something else).
    if extension(&r.mime_type) == "bin" {
        return Err(unreadable());
    }
    let blob = read_release_blob(p, &r.storage_key).await.map_err(|_| unreadable())?;
    let binding = Binding { release_id: release_id.to_string(), series_id: r.series_id, person_id: r.depicted_person_id };
    let body = decrypt_release(&blob, &r.key_id, &r.wrapped_key, &binding, &keyring(p).await).map_err(|_| unreadable())?;
    Ok(OpenedRelease { body, filename: format!("release-{release_id}.{}", extension(&r.mime_type)), mime_type: r.mime_type })
}

/// Deletes the release files of a collection being deleted (the rows go with it, by cascade).
pub async fn delete_release_files(p: &Platform, storage_keys: &[String]) {
    for k in storage_keys {
        delete_release_blob(p, k).await;
    }
}

/// `RotationReport`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RotationReport {
    pub from: String,
    pub to: String,
    pub dry_run: bool,
    pub total: usize,
    pub rewrapped: usize,
    pub failed: Vec<String>,
}

/// `rotateReleaseKeys`: re-wraps the data key of every release under `from` with `to` (both in the keyring); files
/// untouched; idempotent; a dry run unwraps each data key to prove it can, and writes nothing.
pub async fn rotate_release_keys(p: &Platform, keys: &Keyring, from: &str, to: &str, dry_run: bool) -> Result<RotationReport> {
    if from == to {
        return Err(Error::internal("--from and --to name the same key"));
    }
    for k in [from, to] {
        if keys.get(k).is_none() {
            return Err(Error::internal(format!("Key {k} is not configured (MODEL_RELEASE_KEY or MODEL_RELEASE_KEYS_PREVIOUS)")));
        }
    }
    let rows: Vec<(String, String, String, String, Vec<u8>)> = sqlx::query_as(
        r#"SELECT "id", "seriesId", "depictedPersonId", "keyId", "wrappedKey" FROM "ModelRelease" WHERE "keyId" = $1 ORDER BY "id" ASC"#,
    )
    .bind(from)
    .fetch_all(&p.pool)
    .await?;
    let mut report = RotationReport { from: from.into(), to: to.into(), dry_run, total: rows.len(), rewrapped: 0, failed: Vec::new() };
    for (id, series_id, person_id, key_id, wrapped) in rows {
        let binding = Binding { release_id: id.clone(), series_id, person_id };
        let Ok((next_id, next_wrapped)) = rewrap_data_key(&key_id, &wrapped, &binding, keys, to) else {
            report.failed.push(id);
            continue;
        };
        if !dry_run {
            let done = sqlx::query(r#"UPDATE "ModelRelease" SET "keyId" = $3, "wrappedKey" = $4 WHERE "id" = $1 AND "keyId" = $2"#)
                .bind(&id)
                .bind(from)
                .bind(&next_id)
                .bind(&next_wrapped)
                .execute(&p.pool)
                .await?;
            if done.rows_affected() == 0 {
                continue;
            }
        }
        report.rewrapped += 1;
    }
    Ok(report)
}
