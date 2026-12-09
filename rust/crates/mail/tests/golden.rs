//! # Feature: every email reads exactly like the one Node sends
//!
//! The emails (verification, password reset, beta access, receipts, spending alerts, broadcasts…) are written in the
//! recipient's language, with dates and amounts formatted by `Intl`. After the migration, a member must receive the very
//! same subject, text and HTML, byte for byte.
//!
//! ## What is tested
//! Every template of `mails` (src/mails.rs) and `dsa_email` in English and French, the HTML helpers (`html_to_text`, `rich_text`, `esc`,
//! `personalize`, `broadcast_footer`, `broadcast_html`, `access_requested_html`, `decision_page_html`), the beta welcome
//! email and the signed decision tokens.
//!
//! ## How
//! `golden.json` is produced by running the TypeScript templates themselves
//! (`TZ=Europe/Paris APP_URL=https://onlycase.fr npx tsx rust/tools/mail-golden.ts`): nothing expected is written by
//! hand. The Rust side runs with the same `TZ` and `APP_URL` and compares whole strings. Regenerate after any change of
//! the TypeScript templates or of the French dictionary (then re-export it with `rust/tools/export-i18n.ts`).

mod common;

use common::{golden, golden_settings, offline};
use mail::access_email::{access_requested_html, decision_page_html, esc, sign_access_action, verify_access_action, AccessAction, AccessLinks, DecisionPage, RequestInfo};
use mail::beta_welcome_email::{beta_welcome_html, beta_welcome_text, BETA_WELCOME_SUBJECT};
use mail::dsa_email;
use mail::broadcast_email::{broadcast_footer, broadcast_html, html_to_text, personalize, rich_text};
use mail::mails::{self, BroadcastMessage, BroadcastRecipient, CancellationInfo, FeatureCommentInfo, FeatureRequestInfo, FeatureStatusInfo, LoginAlertInfo, Receipt, SellerSnapshot, SpendAlertLevel};
use mail::Mail;
use platform::{Locale, Settings};
use serde_json::{json, Value};

fn locale(v: &Value) -> Locale {
    Locale::parse(v.as_str().unwrap()).unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_else(|| panic!("{k} in {v}"))
}

fn from(v: &Value) -> serde_json::Value {
    v.clone()
}

fn date(v: &Value) -> chrono::NaiveDateTime {
    platform::time::from_millis(v.as_i64().unwrap())
}

fn as_mail_json(m: &Mail) -> Value {
    let mut j = json!({ "to": m.to, "kind": m.kind, "subject": m.subject, "text": m.text });
    if let Some(h) = &m.html {
        j["html"] = json!(h);
    }
    j
}

fn render(name: &str, loc: Option<Locale>, input: &Value) -> Mail {
    let p = offline(golden_settings());
    let to = input["to"].as_str().unwrap_or("");
    match name {
        "verify" => mails::verify(to, s(input, "link"), loc.unwrap()),
        "reset" => mails::reset(to, s(input, "link"), loc.unwrap()),
        "accessGranted" => mails::access_granted(to, s(input, "link"), loc.unwrap()),
        "accessApproved" => mails::access_approved(to, s(input, "firstName"), s(input, "link"), loc.unwrap()),
        "accessRejected" => mails::access_rejected(to, s(input, "firstName"), loc.unwrap()),
        "accessRequested" => {
            let req: RequestInfo = serde_json::from_value(from(&input["req"])).unwrap();
            let links: AccessLinks = serde_json::from_value(from(&input["links"])).unwrap();
            mails::access_requested(to, &req, &links, loc.unwrap())
        }
        "featureRequested" => {
            let req: FeatureRequestInfo = serde_json::from_value(from(&input["req"])).unwrap();
            mails::feature_requested(to, &req, s(input, "link"), loc.unwrap())
        }
        "featureCommented" => {
            let c: FeatureCommentInfo = serde_json::from_value(from(&input["c"])).unwrap();
            mails::feature_commented(to, &c, s(input, "link"), loc.unwrap())
        }
        "featureStatusChanged" => {
            let c: FeatureStatusInfo = serde_json::from_value(from(&input["c"])).unwrap();
            mails::feature_status_changed(to, &c, s(input, "link"), loc.unwrap())
        }
        "selfExclusion" => mails::self_exclusion(&p, to, &date(&input["until"]), loc.unwrap()),
        "receipt" => {
            let r = &input["receipt"];
            let receipt = Receipt {
                invoice_id: s(r, "invoiceId").into(),
                number: s(r, "number").into(),
                issued_at: date(&r["issuedAt"]),
                waived_at: r["waivedAt"].as_i64().map(platform::time::from_millis),
                item: s(r, "item").into(),
                quantity: r["quantity"].as_i64().unwrap(),
                currency: s(r, "currency").into(),
                provider: s(r, "provider").into(),
                total_cents: r["totalCents"].as_i64().unwrap(),
                net_cents: r["netCents"].as_i64().unwrap(),
                vat_cents: r["vatCents"].as_i64().unwrap(),
                vat_rate_bps: r["vatRateBps"].as_i64().unwrap(),
                seller: serde_json::from_value::<SellerSnapshot>(from(&r["seller"])).unwrap(),
            };
            mails::receipt(&p, to, &receipt, loc.unwrap())
        }
        "spendAlert" => {
            let a = &input["alert"];
            let level = SpendAlertLevel::parse(s(a, "level")).unwrap();
            mails::spend_alert(&p, to, level, a["spentCents"].as_i64().unwrap(), a["limitCents"].as_i64(), loc.unwrap())
        }
        "loginAlert" => {
            let a = &input["alert"];
            let info = LoginAlertInfo {
                at: date(&a["at"]),
                browser: a["browser"].as_str().map(str::to_string),
                os: a["os"].as_str().map(str::to_string),
                method: s(a, "method").into(),
                two_factor: a["twoFactor"].as_bool().unwrap(),
            };
            mails::login_alert(&p, to, &info, loc.unwrap())
        }
        "subscriptionCancelled" => {
            let c = &input["cancellation"];
            let info = CancellationInfo {
                reference: s(c, "reference").into(),
                plan: s(c, "plan").into(),
                creator: s(c, "creator").into(),
                credits: c["credits"].as_i64().unwrap(),
                free: c["free"].as_bool().unwrap(),
                received_at: date(&c["receivedAt"]),
                effective_at: date(&c["effectiveAt"]),
                immediate: c["immediate"].as_bool().unwrap(),
            };
            mails::subscription_cancelled(&p, to, &info, loc.unwrap())
        }
        "broadcast" => {
            let to: BroadcastRecipient = serde_json::from_value(from(&input["to"])).unwrap();
            let msg: BroadcastMessage = serde_json::from_value(from(&input["msg"])).unwrap();
            mails::broadcast(&p, &to, &msg, loc.unwrap())
        }
        "betaWelcome" => mails::beta_welcome(&p, to),
        "toReview" => mails::to_review(to, &review_alert(&input["alert"]), s(input, "link"), loc.unwrap()),
        "dsaNoticeReceived" => dsa_email::notice_received(to, &serde_json::from_value(from(&input["n"])).unwrap(), s(input, "home"), loc.unwrap()),
        "dsaNoticeDecided" => dsa_email::notice_decided(to, &serde_json::from_value(from(&input["n"])).unwrap(), s(input, "home"), loc.unwrap()),
        "dsaStatement" => dsa_email::statement(to, &serde_json::from_value(from(&input["s"])).unwrap(), s(input, "home"), loc.unwrap()),
        "dsaComplaintDecided" => dsa_email::complaint_decided(to, &serde_json::from_value(from(&input["c"])).unwrap(), s(input, "home"), loc.unwrap()),
        other => panic!("unknown template {other}"),
    }
}

/// Rebuilds the alert the generator described as data: translated keys with their vars, raw lines, null lines.
fn review_alert(a: &Value) -> mail::review_alerts::ReviewAlert {
    fn vars_of(v: &Value) -> platform::Vars {
        let mut out = platform::Vars::new();
        for (k, v) in v.as_object().into_iter().flatten() {
            out = out.with(k, v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()));
        }
        out
    }
    let section = match a["section"].as_str().unwrap() {
        "feedback" => mail::review_alerts::ReviewSection::Feedback,
        "reports" => mail::review_alerts::ReviewSection::Reports,
        "collections" => mail::review_alerts::ReviewSection::Collections,
        "messages" => mail::review_alerts::ReviewSection::Messages,
        "budgets" => mail::review_alerts::ReviewSection::Budgets,
        "notices" => mail::review_alerts::ReviewSection::Notices,
        "complaints" => mail::review_alerts::ReviewSection::Complaints,
        _ => mail::review_alerts::ReviewSection::Review,
    };
    let kind: &'static str = Box::leak(a["kind"].as_str().unwrap().to_string().into_boxed_str());
    let (subject, lines) = (a["subject"].clone(), a["lines"].clone());
    mail::review_alerts::ReviewAlert {
        kind,
        section,
        subject: Box::new(move |l| platform::i18n::translate(l, subject["key"].as_str().unwrap(), &vars_of(&subject["vars"]))),
        lines: Box::new(move |l| {
            lines
                .as_array()
                .unwrap()
                .iter()
                .map(|line| match line {
                    Value::Null => None,
                    v if v.get("raw").is_some() => Some(v["raw"].as_str().unwrap().to_string()),
                    v => Some(platform::i18n::translate(l, v["key"].as_str().unwrap(), &vars_of(&v["vars"]))),
                })
                .collect()
        }),
    }
}

/// Every template, in both languages and with several inputs (129 emails): same `to`, `kind`, `subject`, `text`, `html`.
#[tokio::test]
async fn every_template_matches_the_typescript_email() {
    let g = golden();
    assert_eq!((g["tz"].as_str(), g["appUrl"].as_str()), (Some("Europe/Paris"), Some("https://onlycase.fr")));
    let templates = g["templates"].as_array().unwrap();
    assert_eq!(templates.len(), 129);
    for t in templates {
        let name = s(t, "name");
        let loc = t["locale"].as_str().map(|l| Locale::parse(l).unwrap());
        let mail = render(name, loc, &t["input"]);
        assert_eq!(as_mail_json(&mail), t["mail"], "{name} {loc:?} {}", t["input"]);
    }
}

/// `betaWelcomeText` / `betaWelcomeHtml` with another home URL (the host shown without its scheme).
#[test]
fn beta_welcome_matches() {
    let g = &golden()["betaWelcome"];
    assert_eq!(BETA_WELCOME_SUBJECT, s(g, "subject"));
    assert_eq!(beta_welcome_text("http://localhost:3000"), s(g, "text"));
    assert_eq!(beta_welcome_html("http://localhost:3000"), s(g, "html"));
}

/// `htmlToText` on hidden blocks, comments, links (label vs URL), line breaks, lists, entities (named, decimal, hex,
/// unknown) and white space.
#[test]
fn html_to_text_matches() {
    for v in golden()["htmlToText"].as_array().unwrap() {
        assert_eq!(html_to_text(s(v, "html")), s(v, "text"), "{}", v["html"]);
    }
}

/// `richText`, `esc` and `personalize` on links at the end of sentences, inside brackets and quotes.
#[test]
fn rich_text_esc_and_personalize_match() {
    let g = golden();
    for v in g["richText"].as_array().unwrap() {
        assert_eq!(rich_text(s(v, "text")), s(v, "html"), "{}", v["text"]);
    }
    for v in g["esc"].as_array().unwrap() {
        assert_eq!(esc(s(v, "text")), s(v, "escaped"));
    }
    for v in g["personalize"].as_array().unwrap() {
        assert_eq!(personalize(s(v, "text"), s(v, "username")), s(v, "out"));
    }
}

/// The broadcast footer and frame in both languages.
#[test]
fn broadcast_footer_and_frame_match() {
    for v in golden()["footers"].as_array().unwrap() {
        let loc = locale(&v["locale"]);
        assert_eq!(broadcast_footer(loc, "https://onlycase.fr"), s(v, "footer"));
        assert_eq!(broadcast_html("S <x>", "Body https://a.fr/b.", loc, "https://onlycase.fr"), s(v, "html"));
    }
}

/// The access-request notification HTML, with and without the one-click buttons, in both languages (date of the
/// request in Paris time).
#[test]
fn access_request_html_matches() {
    for v in golden()["accessHtml"].as_array().unwrap() {
        let req: RequestInfo = serde_json::from_value(v["req"].clone()).unwrap();
        let links: AccessLinks = serde_json::from_value(v["links"].clone()).unwrap();
        assert_eq!(access_requested_html(&req, &links, locale(&v["locale"])), s(v, "html"));
    }
}

/// The confirmation / result page of a decision link: with the request, a note, an approve or reject form.
#[test]
fn decision_pages_match() {
    for v in golden()["decisionPages"].as_array().unwrap() {
        let body: DecisionPage = serde_json::from_value(v["body"].clone()).unwrap();
        assert_eq!(decision_page_html(locale(&v["locale"]), &body), s(v, "html"));
    }
}

/// Tokens signed by Node and by Rust are the same string, and Rust verifies them with the same outcome (valid, expired at
/// the 14-day boundary, forged, truncated signature, garbage, extra dot-separated parts, empty).
#[test]
fn signed_tokens_match() {
    let g = golden();
    for v in g["tokens"].as_array().unwrap() {
        let settings = Settings::development().with("EMAIL_ACTION_SECRET", s(v, "secret"));
        let action = if s(v, "action") == "approve" { AccessAction::Approve } else { AccessAction::Reject };
        assert_eq!(sign_access_action(&settings, s(v, "id"), action, v["now"].as_i64().unwrap()).as_deref(), Some(s(v, "token")));
    }
    for v in g["verifications"].as_array().unwrap() {
        let settings = Settings::development().with("EMAIL_ACTION_SECRET", s(v, "secret"));
        let got = match verify_access_action(&settings, s(v, "token"), v["now"].as_i64().unwrap()) {
            Ok((id, action)) => json!({ "id": id, "action": action.as_str() }),
            Err(e) => json!({ "error": e.code().map(|c| c.as_str()).unwrap_or("THROW") }),
        };
        assert_eq!(got, v["result"], "{}", v["token"]);
    }
}
