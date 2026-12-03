//! Identity (port of `src/server/{users,accounts,google,access-requests,account-deletion,profile,tips}.ts` and their routes):
//! accounts, sign-up and sign-in with a password or Google, email verification, password reset, the closed beta's access
//! requests and invitations, the member's profile and settings, data export and account deletion.

pub mod access_requests;
pub mod account_deletion;
pub mod accounts;
pub mod cookies;
pub mod export;
pub mod google;
pub mod http;
pub mod profile;
pub mod tips;
pub mod totp;
pub mod two_factor;
pub mod users;
pub mod validate;

pub use users::{create_user, NewUser};
