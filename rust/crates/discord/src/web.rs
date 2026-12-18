//! The bot's small web side, behind nginx under `/discord/` on the site's own domain (so the `oc_session` cookie of the
//! signed-in member comes with the request):
//!
//! - `GET /discord/lier?t=…&l=en` shows who is about to be linked; `POST /discord/lier` links (flag `discord`). In the
//!   member's language: `l` (their Discord's, set by the bot), else the browser's, else English;
//! - `POST /discord/github` receives the repository's webhook (#devlog drafts);
//! - `GET /discord/health` answers `ok` (monitoring).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Form, Router};
use platform::{Flag, Platform};
use serde::Deserialize;
use tokio::sync::mpsc::UnboundedSender;

use crate::config::Config;
use crate::lang::Lang;
use crate::link_token::{self, TokenError};
use crate::store::{self, DraftKind, LinkOutcome};
use crate::{github, BotEvent};

#[derive(Clone)]
pub struct WebState {
    pub platform: Arc<Platform>,
    pub config: Arc<Config>,
    pub events: UnboundedSender<BotEvent>,
}

pub fn router(state: WebState) -> Router {
    Router::new()
        .route("/discord/lier", get(link_page).post(link_confirm))
        .route("/discord/github", post(github_webhook))
        .route("/discord/health", get(|| async { "ok" }))
        .layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(state)
}

/* ---------- HTML ---------- */

fn escape(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '&' => "&amp;".into(),
            '<' => "&lt;".into(),
            '>' => "&gt;".into(),
            '"' => "&quot;".into(),
            '\'' => "&#39;".into(),
            c => c.to_string(),
        })
        .collect()
}

/// A self-contained page: no script, no external resource, never framed (the confirm button must not be clickjacked),
/// never cached, and the token in the address never leaves for another site in a Referer.
///
/// `same-origin`, not `no-referrer`: under `no-referrer` the browser sends `Origin: null` with the confirm form (Fetch
/// standard), and [`strict_same_origin`] then refuses every link (« Cette demande ne vient pas du site OnlyCase »).
const REFERRER_POLICY: &str = "same-origin";

fn page(lang: Lang, status: StatusCode, title: &str, body_html: &str) -> Response {
    let html = format!(
        r#"<!DOCTYPE html><html lang="{l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>{t} · OnlyCase</title>
<style>body{{font-family:system-ui,sans-serif;background:#0f0f14;color:#eee;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}}main{{max-width:30rem;padding:2rem;background:#1a1a22;border-radius:1rem}}h1{{font-size:1.3rem;margin-top:0}}button,.b{{background:#5865f2;color:#fff;border:0;border-radius:.5rem;padding:.7rem 1.2rem;font-size:1rem;cursor:pointer;text-decoration:none;display:inline-block}}.m{{color:#aaa;font-size:.9rem}}</style></head>
<body><main><h1>{t}</h1>{body_html}</main></body></html>"#,
        t = escape(title),
        l = lang.code()
    );
    let mut r = (status, html).into_response();
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static(REFERRER_POLICY));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"),
    );
    r
}

fn not_found(lang: Lang) -> Response {
    page(lang, StatusCode::NOT_FOUND, lang.pick("Page not found", "Page introuvable"), lang.pick("<p>This page doesn't exist.</p>", "<p>Cette page n'existe pas.</p>"))
}

fn token_error(lang: Lang, e: TokenError) -> Response {
    let why = match e {
        TokenError::Expired => lang.pick("This link has expired (it's valid for 15 minutes).", "Ce lien a expiré (il est valable 15 minutes)."),
        TokenError::Malformed | TokenError::BadSignature => lang.pick("This link isn't valid.", "Ce lien n'est pas valide."),
    };
    let again = lang.pick(
        "Type <b>/link</b> again on the OnlyCase Discord server to get a new one.",
        "Retape <b>/lier</b> sur le serveur Discord d'OnlyCase pour en recevoir un nouveau.",
    );
    page(lang, StatusCode::BAD_REQUEST, lang.pick("Invalid link", "Lien invalide"), &format!("<p>{why}</p><p>{again}</p>"))
}

fn internal(lang: Lang) -> Response {
    page(lang, StatusCode::INTERNAL_SERVER_ERROR, "Oops", lang.pick("<p>Something went wrong. Try again in a moment.</p>", "<p>Une erreur est survenue. Réessaie dans un instant.</p>"))
}

/// The `l` of the link (the member's Discord language), else the browser's.
fn lang_of(l: Option<&str>, headers: &HeaderMap) -> Lang {
    l.and_then(Lang::from_code)
        .unwrap_or_else(|| Lang::from_accept_language(headers.get(header::ACCEPT_LANGUAGE).and_then(|v| v.to_str().ok()).unwrap_or("")))
}

fn now_s(p: &Platform) -> i64 {
    p.clock.now().and_utc().timestamp()
}

/* ---------- Linking ---------- */

#[derive(Deserialize)]
struct TokenParam {
    t: Option<String>,
    l: Option<String>,
}

async fn flag_on(p: &Platform) -> bool {
    p.flags.is_enabled(Flag::Discord).await.unwrap_or(false)
}

async fn link_page(State(s): State<WebState>, headers: HeaderMap, Query(q): Query<TokenParam>) -> Response {
    let p = &s.platform;
    let lang = lang_of(q.l.as_deref(), &headers);
    if !flag_on(p).await {
        return not_found(lang);
    }
    let request = match link_token::verify(&s.config.link_secret, q.t.as_deref().unwrap_or(""), now_s(p)) {
        Ok(r) => r,
        Err(e) => return token_error(lang, e),
    };
    let user = match platform::auth::current_user(p, &headers).await {
        Ok(u) => u,
        Err(_) => return internal(lang),
    };
    let name = escape(&request.discord_name);
    let Some(user) = user else {
        let app = escape(&format!("{}{}", s.config.app_url, lang.pick("/", "/fr")));
        let body = match lang {
            Lang::En => format!(r#"<p>To link your Discord account <b>{name}</b>, sign in to OnlyCase in this browser, then reload this page.</p><p><a class="b" href="{app}" target="_blank" rel="noopener noreferrer">Open OnlyCase</a></p>"#),
            Lang::Fr => format!(r#"<p>Pour lier ton compte Discord <b>{name}</b>, connecte-toi à OnlyCase dans ce navigateur, puis recharge cette page.</p><p><a class="b" href="{app}" target="_blank" rel="noopener noreferrer">Ouvrir OnlyCase</a></p>"#),
        };
        return page(lang, StatusCode::OK, lang.pick("Sign in first", "Connecte-toi d'abord"), &body);
    };
    let (user, t, l) = (escape(&user.username), escape(q.t.as_deref().unwrap_or("")), lang.code());
    let body = match lang {
        Lang::En => format!(
            r#"<p>Link the Discord account <b>{name}</b> to your OnlyCase account <b>{user}</b>?</p>
<p class="m">The bot will give this Discord account your account's roles (member, creator, beta level). It sees neither your photos, nor your purchases, nor your e-mail address. You can undo the link at any time with <b>/unlink</b>.</p>
<p class="m">If you didn't type <b>/link</b> yourself on Discord, close this page.</p>
<form method="post" action="/discord/lier"><input type="hidden" name="t" value="{t}"><input type="hidden" name="l" value="{l}"><button type="submit">Link my accounts</button></form>"#
        ),
        Lang::Fr => format!(
            r#"<p>Lier le compte Discord <b>{name}</b> à ton compte OnlyCase <b>{user}</b> ?</p>
<p class="m">Le bot donnera à ce compte Discord les rôles de ton compte (membre, créateur, niveau bêta). Il ne voit ni tes photos, ni tes achats, ni ton adresse e-mail. Tu pourras défaire la liaison à tout moment avec <b>/delier</b>.</p>
<p class="m">Si tu n'as pas tapé <b>/lier</b> toi-même sur Discord, ferme cette page.</p>
<form method="post" action="/discord/lier"><input type="hidden" name="t" value="{t}"><input type="hidden" name="l" value="{l}"><button type="submit">Lier mes comptes</button></form>"#
        ),
    };
    page(lang, StatusCode::OK, lang.pick("Link your Discord account", "Lier ton compte Discord"), &body)
}

/// The confirmation must come from a page of the site itself: a missing Origin is refused too (stricter than the
/// common check), so another site can't link a signed-in member to the attacker's Discord account.
fn strict_same_origin(headers: &HeaderMap, app_url: &str) -> bool {
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).unwrap_or("");
    !origin.is_empty() && platform::http::url_host(origin).is_some() && platform::http::url_host(origin) == platform::http::url_host(app_url) && origin.trim_end_matches('/') == app_url.trim_end_matches('/')
}

async fn link_confirm(State(s): State<WebState>, headers: HeaderMap, Form(form): Form<TokenParam>) -> Response {
    let p = &s.platform;
    let lang = lang_of(form.l.as_deref(), &headers);
    if !flag_on(p).await {
        return not_found(lang);
    }
    if !strict_same_origin(&headers, &s.config.app_url) {
        return page(
            lang,
            StatusCode::FORBIDDEN,
            lang.pick("Request refused", "Requête refusée"),
            lang.pick("<p>This request doesn't come from the OnlyCase site.</p>", "<p>Cette demande ne vient pas du site OnlyCase.</p>"),
        );
    }
    let request = match link_token::verify(&s.config.link_secret, form.t.as_deref().unwrap_or(""), now_s(p)) {
        Ok(r) => r,
        Err(e) => return token_error(lang, e),
    };
    let Ok(user) = platform::auth::current_user(p, &headers).await else { return internal(lang) };
    let Some(user) = user else {
        return page(
            lang,
            StatusCode::UNAUTHORIZED,
            lang.pick("Sign in first", "Connecte-toi d'abord"),
            lang.pick(
                "<p>Your session has expired: sign in to OnlyCase, then reload this page.</p>",
                "<p>Ta session a expiré : connecte-toi à OnlyCase, puis recharge cette page.</p>",
            ),
        );
    };
    match store::link(p, &user.id, &request.discord_id, &request.discord_name).await {
        Ok(LinkOutcome::DiscordTaken) => page(
            lang,
            StatusCode::CONFLICT,
            lang.pick("Already linked", "Déjà lié"),
            lang.pick(
                "<p>This Discord account is already linked to another OnlyCase account. Type <b>/unlink</b> on Discord, then start again.</p>",
                "<p>Ce compte Discord est déjà lié à un autre compte OnlyCase. Tape <b>/delier</b> sur Discord, puis recommence.</p>",
            ),
        ),
        Ok(LinkOutcome::Linked { replaced }) => {
            let _ = s.events.send(BotEvent::Linked { discord_id: request.discord_id.clone(), replaced });
            let standing = match (store::role_rules(p).await, store::linked_by_discord(p, &request.discord_id).await) {
                (Ok(rules), Ok(Some(l))) => crate::roles::in_good_standing(&l.state, rules),
                _ => true,
            };
            let note = match (standing, lang) {
                (true, Lang::En) => "<p>Your roles arrive on Discord in a few seconds. You can close this page.</p>",
                (true, Lang::Fr) => "<p>Tes rôles arrivent sur Discord dans quelques secondes. Tu peux fermer cette page.</p>",
                (false, Lang::En) => "<p>The members' channels open as soon as your age is verified on OnlyCase (Profile → Verify my age). You can close this page.</p>",
                (false, Lang::Fr) => "<p>Les salons des membres s'ouvriront dès que ton âge sera vérifié sur OnlyCase (Profil → Vérifier mon âge). Tu peux fermer cette page.</p>",
            };
            let (name, user) = (escape(&request.discord_name), escape(&user.username));
            let done = match lang {
                Lang::En => format!("<p>Your Discord account <b>{name}</b> is linked to <b>{user}</b>.</p>{note}"),
                Lang::Fr => format!("<p>Ton compte Discord <b>{name}</b> est lié à <b>{user}</b>.</p>{note}"),
            };
            page(lang, StatusCode::OK, lang.pick("Done!", "C'est fait !"), &done)
        }
        Err(_) => internal(lang),
    }
}

/* ---------- GitHub ---------- */

async fn github_webhook(State(s): State<WebState>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(secret) = s.config.github_secret.as_deref() else { return StatusCode::NOT_FOUND.into_response() };
    let signature = headers.get("x-hub-signature-256").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !github::verify_signature(secret, &body, signature) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let event = headers.get("x-github-event").and_then(|v| v.to_str().ok()).unwrap_or("");
    let Some(d) = github::devlog_draft(event, &body) else { return StatusCode::NO_CONTENT.into_response() };
    match store::create_draft(&s.platform, DraftKind::Devlog, &d.source_ref, &d.title, &d.body).await {
        Ok(Some(draft)) => {
            let _ = s.events.send(BotEvent::Draft(draft.id));
            StatusCode::CREATED.into_response()
        }
        Ok(None) => StatusCode::OK.into_response(), // delivered twice
        Err(e) => {
            tracing::error!("github webhook: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escaping() {
        assert_eq!(escape(r#"<b>"x" & 'y'</b>"#), "&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;");
    }

    #[test]
    fn the_confirm_form_keeps_its_origin() {
        // Under `no-referrer` (or `origin`-less policies) browsers send `Origin: null` with a form post, which
        // strict_same_origin refuses: the link could never be confirmed.
        assert_eq!(REFERRER_POLICY, "same-origin");
        let r = page(Lang::En, StatusCode::OK, "t", "");
        assert_eq!(r.headers().get(header::REFERRER_POLICY).unwrap(), "same-origin");
    }

    #[test]
    fn strict_origin() {
        let mut h = HeaderMap::new();
        assert!(!strict_same_origin(&h, "https://onlycase.fr"));
        h.insert(header::ORIGIN, HeaderValue::from_static("https://evil.example"));
        assert!(!strict_same_origin(&h, "https://onlycase.fr"));
        h.insert(header::ORIGIN, HeaderValue::from_static("http://onlycase.fr"));
        assert!(!strict_same_origin(&h, "https://onlycase.fr"));
        h.insert(header::ORIGIN, HeaderValue::from_static("null"));
        assert!(!strict_same_origin(&h, "https://onlycase.fr"));
        h.insert(header::ORIGIN, HeaderValue::from_static("https://onlycase.fr"));
        assert!(strict_same_origin(&h, "https://onlycase.fr/"));
    }
}
