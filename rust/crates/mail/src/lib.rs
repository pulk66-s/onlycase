//! Emails (`src/server/mail.ts` and its templates): building every email in both languages, sending it through the
//! platform transport, and the email log of the admin panel.
//!
//! - [`send_mail`] and [`app_url`]: `sendMail`, `appUrl` (with the development "dev links" outbox).
//! - [`mails`]: one function per template of the `mails` object.
//! - [`access_email`], [`beta_welcome_email`], [`broadcast_email`]: the HTML parts and helpers.
//! - [`dsa_email`]: the Digital Services Act e-mails (`src/server/dsa-email.ts`).
//! - [`email_log`]: `recordEmail`, `listEmailLog`.
//! - [`review_alerts`]: `reviewRecipients`, `notifyReview` (emails to the moderators).
//! - [`intl`]: the few `Intl` formats the emails use (dates, amounts), reproduced byte for byte.

pub mod access_email;
pub mod beta_welcome_email;
pub mod broadcast_email;
pub mod dsa_email;
pub mod email_log;
pub mod http;
pub mod intl;
pub mod mails;
pub mod review_alerts;
mod send;

pub use send::{app_url, dev_link_for, dev_links_enabled, send_mail, Mail};
