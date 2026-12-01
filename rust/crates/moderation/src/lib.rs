//! Moderation and admin tools: photo reports, hidden photos, suspended collections, review before publication, bans,
//! the journal, the admin dashboard, the flags admin and the broadcasts of the super admin.
//!
//! - [`moderation`] — `src/server/moderation.ts` (the journal writer itself is `platform::audit::log`).
//! - [`admin_dashboard`] — `src/server/admin-dashboard.ts`.
//! - [`broadcasts`] — `src/server/broadcasts.ts` (the email templates are in the `mail` crate).
//! - [`dsa`] — `src/server/dsa.ts`: Digital Services Act notices, statements of reasons and internal complaints.
//! - [`retention`] — `src/server/retention.ts`: the daily purge of data kept past its retention period (legal holds excepted).
//! - [`legal`] — `src/server/legal.ts`: emergency takedown, legal holds, register of requisitions, export for an authority.
//! - [`http`] — the routes under `/api/admin/*`, `/api/flags` and `/api/photos/{id}/report`.

pub mod admin_dashboard;
pub mod broadcasts;
pub mod dsa;
pub mod http;
pub mod legal;
pub mod moderation;
pub mod retention;
