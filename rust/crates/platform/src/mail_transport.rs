//! How an email leaves the service. Building and logging emails is the `mail` crate's job (`src/server/mail.ts`);
//! this only delivers them: SMTP (`SMTP_URL`), nothing configured, or captured in memory for tests.

use std::sync::{Arc, Mutex};

use lettre::message::{header::ContentType, MultiPart, SinglePart};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::settings::Settings;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutgoingMail {
    pub from: String,
    pub to: String,
    pub subject: String,
    pub text: String,
    pub html: Option<String>,
}

#[derive(Clone)]
pub enum MailTransport {
    Smtp(AsyncSmtpTransport<Tokio1Executor>),
    /// No `SMTP_URL`: the mail crate prints the message in development and refuses in production.
    Unconfigured,
    /// Tests: every delivered email is kept here.
    Memory(Arc<Mutex<Vec<OutgoingMail>>>),
    /// Tests: every delivery fails with this message.
    Failing(String),
}

impl MailTransport {
    pub fn from_settings(settings: &Settings) -> Self {
        match settings.var("SMTP_URL").filter(|u| !u.is_empty()) {
            Some(url) => match AsyncSmtpTransport::<Tokio1Executor>::from_url(url) {
                // 20 s instead of lettre's 60: a stuck SMTP server fails the copy instead of holding a broadcast.
                Ok(builder) => Self::Smtp(builder.timeout(Some(std::time::Duration::from_secs(20))).build()),
                Err(e) => Self::Failing(format!("invalid SMTP_URL: {e}")),
            },
            None => Self::Unconfigured,
        }
    }

    pub fn memory() -> Self {
        Self::Memory(Arc::default())
    }

    /// Emails delivered so far (memory transport only).
    pub fn sent(&self) -> Vec<OutgoingMail> {
        match self {
            Self::Memory(sent) => sent.lock().unwrap().clone(),
            _ => Vec::new(),
        }
    }

    pub fn clear(&self) {
        if let Self::Memory(sent) = self {
            sent.lock().unwrap().clear();
        }
    }

    pub fn is_configured(&self) -> bool {
        !matches!(self, Self::Unconfigured)
    }

    /// Delivers one email. `Err` carries the error message recorded in the email log.
    pub async fn deliver(&self, mail: OutgoingMail) -> Result<(), String> {
        match self {
            Self::Smtp(transport) => {
                let builder = Message::builder()
                    .from(mail.from.parse().map_err(|e| format!("{e}"))?)
                    .to(mail.to.parse().map_err(|e| format!("{e}"))?)
                    .subject(&mail.subject);
                let message = match &mail.html {
                    Some(html) => builder.multipart(
                        MultiPart::alternative()
                            .singlepart(SinglePart::builder().header(ContentType::TEXT_PLAIN).body(mail.text.clone()))
                            .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(html.clone())),
                    ),
                    None => builder.header(ContentType::TEXT_PLAIN).body(mail.text.clone()),
                }
                .map_err(|e| e.to_string())?;
                transport.send(message).await.map(|_| ()).map_err(|e| e.to_string())
            }
            Self::Unconfigured => Err("No SMTP configured".into()),
            Self::Memory(sent) => {
                sent.lock().unwrap().push(mail);
                Ok(())
            }
            Self::Failing(message) => Err(message.clone()),
        }
    }
}
