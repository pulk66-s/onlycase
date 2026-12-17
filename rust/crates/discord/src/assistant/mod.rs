//! The assistant: members ask questions in plain language (`/question`, a mention of the bot, a new ticket) and Claude
//! answers from the help guide of the site, the server's layout and, in private only, the asker's own linked account.
//! Flag `discordAssistant` (off by default) and `ANTHROPIC_API_KEY` in the bot's environment. See docs/DISCORD.md.
//!
//! The rules live here without Discord (`knowledge`, `prompt`, `quota`, `reply`); `claude` calls the API;
//! `bot::assistant` is the Discord side.

pub mod claude;
pub mod knowledge;
pub mod prompt;
pub mod quota;
pub mod reply;
