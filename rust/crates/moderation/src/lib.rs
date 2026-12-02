//! Moderation and admin tools: photo reports, hidden photos, suspended collections, review before publication, bans,
//! the journal, the admin dashboard, the flags admin and the broadcasts of the super admin.
//!
//! - [`moderation`] — `src/server/moderation.ts` (the journal writer itself is `platform::audit::log`).
//! - [`admin_dashboard`] — `src/server/admin-dashboard.ts`.
//! - [`broadcasts`] — `src/server/broadcasts.ts` (the email templates are in the `mail` crate).
//! - [`retention`] — `src/server/retention.ts`: the daily purge of data kept past its retention period.
//! - [`csp_report`] — `src/server/csp-report.ts`: the Content Security Policy violation reports.
//! - [`http`] — the routes under `/api/admin/*`, `/api/flags` and `/api/photos/{id}/report`.

pub mod admin_dashboard;
pub mod broadcasts;
pub mod csp_report;
pub mod http;
pub mod moderation;
pub mod retention;
