//! The OnlyCase Discord bot (docs/DISCORD.md).
//!
//! Community management (welcome, linked accounts and their roles, moderation, tickets) and the public echo of the work
//! on OnlyCase (#devlog and #announcements drafts a moderator publishes, incidents in #status). English first, French
//! as well (`lang`). The bot never shows a photo
//! and never sells, opens or crafts anything: everything that touches money or draws stays on the site.
//!
//! The rules live in modules without Discord (`roles`, `link_token`, `sensitive`, `health`, `github`, `guard`,
//! `flags_watch`) and in `store` (the database); `bot` is the thin Discord layer on top, `web` the link page and the
//! GitHub webhook.

pub mod bot;
pub mod config;
pub mod flags_watch;
pub mod cases;
pub mod game;
pub mod github;
pub mod guard;
pub mod health;
pub mod lang;
pub mod link_token;
pub mod roles;
pub mod sensitive;
pub mod store;
pub mod web;

/// What the web side tells the Discord side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotEvent {
    /// An account was linked: give the roles now (and clear those of the Discord account it replaced).
    Linked { discord_id: String, replaced: Option<String> },
    /// A new draft (by id) to show in the staff channel.
    Draft(String),
}
