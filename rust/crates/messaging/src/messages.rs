//! Conversations between a member and a creator (`src/server/messages.ts`).

use std::collections::HashMap;

use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::error::{Error, ErrorCode, Result};
use platform::ratelimit::rate_limit;
use platform::text::{js_len, js_slice, js_trim};
use platform::time::iso;
use platform::{vars, Platform};
use serde::Serialize;

use crate::message_safety::{
    block_state_for, block_user, is_blocked_between, other_user_id, report_message, reported_message_ids, unblock_user, ConvSides, ReportInput, Reported,
};

pub const MAX_MESSAGE_LENGTH: usize = 2000;
const PAGE: i64 = 100;

/// Which side of the conversation `me` is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// The member who started the conversation.
    User,
    /// The creator.
    Creator,
}

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ConvRow {
    id: String,
    user_id: String,
    creator_id: String,
    creator_user_id: String,
    creator_handle: String,
    creator_display_name: String,
    user_username: String,
}

impl ConvRow {
    fn side(&self, me: &str) -> Option<Side> {
        if self.user_id == me {
            Some(Side::User)
        } else if self.creator_user_id == me {
            Some(Side::Creator)
        } else {
            None
        }
    }

    fn sides(&self) -> ConvSides {
        ConvSides { id: self.id.clone(), user_id: self.user_id.clone(), creator_user_id: self.creator_user_id.clone() }
    }

    fn with(&self, side: Side) -> With {
        match side {
            Side::User => With { name: self.creator_display_name.clone(), handle: Some(self.creator_handle.clone()) },
            Side::Creator => With { name: self.user_username.clone(), handle: None },
        }
    }
}

const CONV_SELECT: &str = r#"SELECT c."id", c."userId", c."creatorId", cr."userId" AS "creatorUserId", cr."handle" AS "creatorHandle",
    cr."displayName" AS "creatorDisplayName", u."username" AS "userUsername"
    FROM "Conversation" c JOIN "Creator" cr ON cr."id" = c."creatorId" JOIN "User" u ON u."id" = c."userId""#;

/// Conversations with an account taken down in an emergency (`moderation::legal`) disappear for the other side.
const NO_TAKEDOWN: &str = r#"u."takenDownAt" IS NULL AND NOT EXISTS (SELECT 1 FROM "User" cu WHERE cu."id" = cr."userId" AND cu."takenDownAt" IS NOT NULL)"#;

/// The conversation and `me`'s side: NOT_FOUND whether it does not exist or is not yours.
async fn participant(p: &Platform, me: &str, conversation_id: &str) -> Result<(ConvRow, Side)> {
    let conv: Option<ConvRow> = sqlx::query_as(&format!(r#"{CONV_SELECT} WHERE c."id" = $1 AND {NO_TAKEDOWN}"#)).bind(conversation_id).fetch_optional(&p.pool).await?;
    match conv {
        Some(conv) => match conv.side(me) {
            Some(side) => Ok((conv, side)),
            None => Err(Error::app(ErrorCode::NOT_FOUND)),
        },
        None => Err(Error::app(ErrorCode::NOT_FOUND)),
    }
}

/// The other party, as shown to `me`: the creator's display name and handle, or the member's username.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct With {
    pub name: String,
    pub handle: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Opened {
    pub id: String,
}

/// `openConversation`: finds or creates the conversation between the user and a creator (active, never yourself).
pub async fn open_conversation(p: &Platform, user_id: &str, handle: &str) -> Result<Opened> {
    let creator: Option<(String, String, bool)> = sqlx::query_as(r#"SELECT "id", "userId", "active" FROM "Creator" WHERE "handle" = $1"#)
        .bind(handle.to_lowercase())
        .fetch_optional(&p.pool)
        .await?;
    let (creator_id, creator_user_id) = match creator {
        Some((id, uid, true)) => (id, uid),
        _ => return Err(Error::app(ErrorCode::NOT_FOUND)),
    };
    if creator_user_id == user_id {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "You cannot message yourself."));
    }
    let now = p.now();
    sqlx::query(
        r#"INSERT INTO "Conversation" ("id", "userId", "creatorId", "lastMessageAt", "userReadAt", "creatorReadAt", "createdAt")
           VALUES ($1, $2, $3, $4, $4, $4, $4) ON CONFLICT ("userId", "creatorId") DO NOTHING"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(&creator_id)
    .bind(now)
    .execute(&p.pool)
    .await?;
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "Conversation" WHERE "userId" = $1 AND "creatorId" = $2"#)
        .bind(user_id)
        .bind(&creator_id)
        .fetch_one(&p.pool)
        .await?;
    Ok(Opened { id })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageOut {
    pub id: String,
    pub mine: bool,
    pub body: String,
    pub created_at: String,
}

/// `sendMessage`.
pub async fn send_message(p: &Platform, user_id: &str, conversation_id: &str, raw_body: &str) -> Result<MessageOut> {
    let body = js_trim(raw_body);
    if body.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Message is empty."));
    }
    if js_len(body) > MAX_MESSAGE_LENGTH {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "Message is too long ({max} characters max).", vars! { "max" => MAX_MESSAGE_LENGTH }));
    }
    let (conv, side) = participant(p, user_id, conversation_id).await?;
    // Same answer whoever blocked, so the blocked person is not told.
    if is_blocked_between(p, user_id, &other_user_id(&conv.sides(), user_id)).await? {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Messaging is unavailable in this conversation."));
    }
    // Writing to a creator who switched off creator mode is not possible; the creator can still answer old threads.
    if side == Side::User {
        let active: bool = sqlx::query_scalar(r#"SELECT "active" FROM "Creator" WHERE "id" = $1"#).bind(&conv.creator_id).fetch_one(&p.pool).await?;
        if !active {
            return Err(Error::app(ErrorCode::NOT_FOUND));
        }
    }
    rate_limit(p, &format!("msg:{user_id}"), 20, std::time::Duration::from_secs(60)).await?;
    let now = p.now();
    let id = new_id();
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body", "createdAt") VALUES ($1, $2, $3, $4, $5)"#)
        .bind(&id)
        .bind(conversation_id)
        .bind(user_id)
        .bind(body)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    let read_column = if side == Side::User { "userReadAt" } else { "creatorReadAt" };
    let updated = sqlx::query(&format!(r#"UPDATE "Conversation" SET "lastMessageAt" = $2, "{read_column}" = $2 WHERE "id" = $1"#))
        .bind(conversation_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(Error::internal("conversation disappeared"));
    }
    tx.commit().await?;
    Ok(MessageOut { id, mine: true, body: body.to_string(), created_at: iso::format(&now) })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastMessage {
    pub body: String,
    pub mine: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConversationSummary {
    pub id: String,
    pub with: With,
    pub last: LastMessage,
    pub unread: i64,
}

/// `listConversations`: inbox, most recently active first (at most 100), with the other party, the last message (cut
/// at 140 characters) and the unread count. Conversations without any message are left out.
pub async fn list_conversations(p: &Platform, user_id: &str) -> Result<Vec<ConversationSummary>> {
    let convs: Vec<ConvRow> = sqlx::query_as(&format!(
        r#"{CONV_SELECT} WHERE (c."userId" = $1 OR cr."userId" = $1) AND {NO_TAKEDOWN} AND EXISTS (SELECT 1 FROM "Message" m WHERE m."conversationId" = c."id")
           ORDER BY c."lastMessageAt" DESC LIMIT 100"#
    ))
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    let unread = unread_by_conversation(p, user_id).await?;
    let mut out = Vec::with_capacity(convs.len());
    for c in convs {
        let side = c.side(user_id).expect("listed conversations are mine");
        let (body, sender, created_at): (String, String, NaiveDateTime) =
            sqlx::query_as(r#"SELECT "body", "senderId", "createdAt" FROM "Message" WHERE "conversationId" = $1 ORDER BY "createdAt" DESC LIMIT 1"#)
                .bind(&c.id)
                .fetch_one(&p.pool)
                .await?;
        out.push(ConversationSummary {
            with: c.with(side),
            last: LastMessage { body: js_slice(&body, 140).to_string(), mine: sender == user_id, created_at: iso::format(&created_at) },
            unread: unread.get(&c.id).copied().unwrap_or(0),
            id: c.id,
        });
    }
    Ok(out)
}

/// Messages of the other side newer than my read time, per conversation.
async fn unread_by_conversation(p: &Platform, user_id: &str) -> Result<HashMap<String, i64>> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        r#"SELECT c."id", count(m."id") AS n
           FROM "Conversation" c
           JOIN "Creator" cr ON cr."id" = c."creatorId"
           JOIN "User" fan ON fan."id" = c."userId" AND fan."takenDownAt" IS NULL
           JOIN "User" cu ON cu."id" = cr."userId" AND cu."takenDownAt" IS NULL
           JOIN "Message" m ON m."conversationId" = c."id" AND m."senderId" <> $1
             AND m."createdAt" > CASE WHEN c."userId" = $1 THEN c."userReadAt" ELSE c."creatorReadAt" END
           WHERE c."userId" = $1 OR cr."userId" = $1
           GROUP BY c."id""#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows.into_iter().collect())
}

/// `unreadCount`: unread messages over every conversation.
pub async fn unread_count(p: &Platform, user_id: &str) -> Result<i64> {
    Ok(unread_by_conversation(p, user_id).await?.values().sum())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadMessage {
    pub id: String,
    pub mine: bool,
    pub body: String,
    pub created_at: String,
    pub reported: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Conversation {
    pub id: String,
    pub with: With,
    /// "me", "locked" or null.
    pub blocked: Option<&'static str>,
    pub messages: Vec<ThreadMessage>,
}

/// `getConversation`: the latest 100 messages (oldest first); opening it marks the other side's messages as read.
pub async fn get_conversation(p: &Platform, user_id: &str, conversation_id: &str) -> Result<Conversation> {
    let (conv, side) = participant(p, user_id, conversation_id).await?;
    let mut latest: Vec<(String, String, String, NaiveDateTime)> = sqlx::query_as(
        r#"SELECT "id", "senderId", "body", "createdAt" FROM "Message" WHERE "conversationId" = $1 ORDER BY "createdAt" DESC LIMIT $2"#,
    )
    .bind(conversation_id)
    .bind(PAGE)
    .fetch_all(&p.pool)
    .await?;
    let read_column = if side == Side::User { "userReadAt" } else { "creatorReadAt" };
    let updated = sqlx::query(&format!(r#"UPDATE "Conversation" SET "{read_column}" = $2 WHERE "id" = $1"#))
        .bind(conversation_id)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(Error::internal("conversation disappeared"));
    }
    let other = other_user_id(&conv.sides(), user_id);
    let blocked = block_state_for(p, user_id, &other).await?;
    let reported = reported_message_ids(p, user_id, conversation_id).await?;
    latest.reverse();
    Ok(Conversation {
        id: conv.id.clone(),
        with: conv.with(side),
        blocked,
        messages: latest
            .into_iter()
            .map(|(id, sender, body, created_at)| ThreadMessage {
                reported: reported.contains(&id),
                mine: sender == user_id,
                id,
                body,
                created_at: iso::format(&created_at),
            })
            .collect(),
    })
}

/// `reportInConversation`: reports a message of the other side (or the whole conversation).
pub async fn report_in_conversation(p: &platform::AppState, user_id: &str, conversation_id: &str, input: &ReportInput) -> Result<Reported> {
    let (conv, _) = participant(p, user_id, conversation_id).await?;
    report_message(p, user_id, &conv.sides(), input).await
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BlockState {
    pub blocked: Option<&'static str>,
}

/// `setBlocked`: blocks or unblocks the other person of a conversation.
pub async fn set_blocked(p: &Platform, user_id: &str, conversation_id: &str, blocked: bool) -> Result<BlockState> {
    let (conv, _) = participant(p, user_id, conversation_id).await?;
    let other = other_user_id(&conv.sides(), user_id);
    if blocked {
        block_user(p, user_id, &other).await?;
    } else {
        unblock_user(p, user_id, &other).await?;
    }
    Ok(BlockState { blocked: block_state_for(p, user_id, &other).await? })
}
