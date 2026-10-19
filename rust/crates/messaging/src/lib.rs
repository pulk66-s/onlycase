//! Private messages between members and creators, blocks and message reports (`src/server/messages.ts`,
//! `src/server/message-safety.ts`), with their HTTP routes ([`http::router`]).

pub mod http;
pub mod message_safety;
pub mod messages;
