//! Moderation and admin tools: photo reports, hidden photos, suspended collections, review before publication, bans,
//! the journal, the admin dashboard, the flags admin and the broadcasts of the super admin.
//!
//! - [`moderation`] — `src/server/moderation.ts` (the journal writer itself is `platform::audit::log`).
//! - [`admin_dashboard`] — `src/server/admin-dashboard.ts`.
//! - [`broadcasts`] — `src/server/broadcasts.ts` (the email templates are in the `mail` crate).
//! - [`dsa`] — `src/server/dsa.ts`: Digital Services Act notices, statements of reasons and internal complaints.
//! - [`dsa_transparency`] — `src/server/dsa-transparency.ts`: the DSA transparency report (art. 15 and 24).
//! - [`retention`] — `src/server/retention.ts`: the daily purge of data kept past its retention period (legal holds excepted).
//! - [`legal`] — `src/server/legal.ts`: emergency takedown, legal holds, register of requisitions, export for an authority.
//! - [`csp_report`] — `src/server/csp-report.ts`: the Content Security Policy violation reports.
//! - [`client_errors`] — `src/server/client-errors.ts`: the browser error reports (flag `clientErrors`).
//! - [`http`] — the routes under `/api/admin/*`, `/api/flags`, `/api/photos/{id}/report` and `/api/client-errors`.

pub mod admin_dashboard;
pub mod broadcasts;
pub mod client_errors;
pub mod csp_report;
pub mod dsa;
pub mod dsa_transparency;
pub mod http;
pub mod legal;
pub mod moderation;
pub mod retention;
