//! `sendMail`, `appUrl` and the development outbox (`src/server/mail.ts`).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use platform::mail_transport::OutgoingMail;
use platform::{Error, ErrorCode, Platform, Result};
use regex::Regex;

use crate::email_log::{record_email, EmailEntry, EmailStatus};

/// `kind` names the template in the email log (admin panel, "Email log" tab).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Mail {
    pub to: String,
    pub kind: String,
    pub subject: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
}

/// `appUrl()`: `APP_URL` (default `http://localhost:3000`) without its trailing slash.
pub fn app_url(p: &Platform) -> String {
    p.settings.app_url()
}

/// Development only (`MAIL_DEV_LINKS=1`, not in production): the latest link emailed per recipient.
pub fn dev_links_enabled(p: &Platform) -> bool {
    p.settings.is("MAIL_DEV_LINKS", "1") && !p.settings.production()
}

/// The process-wide outbox (`globalThis.devOutbox`).
fn outbox() -> &'static Mutex<HashMap<String, String>> {
    static OUTBOX: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    OUTBOX.get_or_init(Mutex::default)
}

/// `devLinkFor(email)`: the latest link emailed to this address (trimmed, lowercased), if any.
pub fn dev_link_for(email: &str) -> Option<String> {
    outbox().lock().unwrap().get(&platform::text::js_trim(email).to_lowercase()).cloned()
}

fn first_link(text: &str) -> Option<&str> {
    static LINK: OnceLock<Regex> = OnceLock::new();
    LINK.get_or_init(|| Regex::new(r"https?://\S+").unwrap()).find(text).map(|m| m.as_str())
}

/// Sends an email via the platform transport (SMTP_URL). Without SMTP configured, the message is printed to the console
/// in development and refused (`MAIL_UNAVAILABLE`) in production. Every attempt is recorded in the email log (SENT or
/// FAILED with its error), and a failure is returned to the caller.
pub async fn send_mail(p: &Platform, mail: Mail) -> Result<()> {
    if dev_links_enabled(p) {
        if let Some(link) = first_link(&mail.text) {
            outbox().lock().unwrap().insert(platform::text::js_trim(&mail.to).to_lowercase(), link.to_string());
        }
    }
    let entry = |status, error| EmailEntry { to: mail.to.clone(), kind: mail.kind.clone(), subject: mail.subject.clone(), status, error };
    let outcome: Result<()> = if !p.mailer.is_configured() {
        if p.settings.production() {
            Err(Error::msg(ErrorCode::MAIL_UNAVAILABLE, "No SMTP configured"))
        } else {
            println!("\n📧 [dev mail] to {} — {}\n{}\n", mail.to, mail.subject, mail.text);
            Ok(())
        }
    } else {
        let from = p.settings.var("MAIL_FROM").unwrap_or("OnlyCase <no-reply@onlycase.local>").to_string();
        p.mailer
            .deliver(OutgoingMail { from, to: mail.to.clone(), subject: mail.subject.clone(), text: mail.text.clone(), html: mail.html.clone() })
            .await
            .map_err(Error::Internal)
    };
    match outcome {
        Err(e) => {
            record_email(p, entry(EmailStatus::Failed, Some(e.message()))).await;
            Err(e)
        }
        Ok(()) => {
            record_email(p, entry(EmailStatus::Sent, None)).await;
            Ok(())
        }
    }
}
