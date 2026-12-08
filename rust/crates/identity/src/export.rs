//! `exportUserData` (`src/server/profile.ts`): the member's personal data (right to portability), with the same shape
//! and key order as the Node export. The plain-text seed of the active server seed is never exported.

// Rows are read as tuples, one per query, mirroring the Prisma selects.
#![allow(clippy::type_complexity)]

use std::collections::HashMap;

use chrono::NaiveDateTime;
use platform::legal_hold::{shown_body_sql, shown_title_sql};
use platform::time::iso;
use platform::{Platform, Result};
use serde::Serialize;

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportUser {
    pub email: String,
    pub username: String,
    pub role: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub age_verified_at: Option<NaiveDateTime>,
    #[serde(with = "iso::option")]
    pub adult_declared_at: Option<NaiveDateTime>,
    #[serde(with = "iso::option")]
    pub terms_accepted_at: Option<NaiveDateTime>,
    pub terms_version: Option<String>,
    #[serde(with = "iso::option")]
    pub withdrawal_waived_at: Option<NaiveDateTime>,
    pub weekly_spend_limit_cents: Option<i32>,
    #[serde(with = "iso::option")]
    pub trading_opt_in_at: Option<NaiveDateTime>,
    pub referral_code: Option<String>,
    pub referral_credits: i32,
    #[sqlx(skip)]
    pub referred_by: Option<Username>,
    #[serde(skip)]
    pub referred_by_name: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct Username {
    pub username: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportPurchase {
    pub id: String,
    pub quantity: i32,
    pub amount_cents: i32,
    pub currency: String,
    pub status: String,
    pub provider: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub paid_at: Option<NaiveDateTime>,
}

#[derive(Serialize, Clone)]
pub struct PhotoNumberTitle {
    pub number: i32,
    pub title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOpening {
    pub purchase_id: String,
    pub index: i32,
    pub nonce: i32,
    pub rarity: String,
    pub is_new: bool,
    pub shards_gained: i32,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub photo: PhotoNumberTitle,
}

#[derive(Serialize)]
pub struct PhotoWithRarity {
    pub number: i32,
    pub title: String,
    pub rarity: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportInventory {
    pub quantity: i32,
    pub source: String,
    #[serde(with = "iso")]
    pub first_obtained_at: NaiveDateTime,
    pub photo: PhotoWithRarity,
}

#[derive(Serialize, Clone)]
pub struct SeriesSlug {
    pub slug: String,
}

#[derive(Serialize)]
pub struct ExportShardBalance {
    pub balance: i32,
    pub series: SeriesSlug,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportShardTransaction {
    pub delta: i32,
    pub reason: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub series: SeriesSlug,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSeed {
    pub hash: String,
    pub client_seed: Option<String>,
    pub next_nonce: i32,
    #[serde(with = "iso::option")]
    pub revealed_at: Option<NaiveDateTime>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    /// Only once revealed.
    pub server_seed: Option<String>,
}

#[derive(Serialize)]
pub struct ExportMessage {
    pub from: &'static str,
    pub body: String,
    #[serde(with = "iso")]
    pub at: NaiveDateTime,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConversation {
    pub with: String,
    #[serde(with = "iso")]
    pub started_at: NaiveDateTime,
    pub messages: Vec<ExportMessage>,
}

#[derive(Serialize)]
pub struct ExportBlock {
    pub username: String,
    #[serde(with = "iso")]
    pub at: NaiveDateTime,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPhotoReport {
    pub reason: String,
    pub details: Option<String>,
    pub status: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub photo: PhotoNumberTitle,
}

#[derive(Serialize)]
pub struct SeriesTitle {
    pub title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSeriesReport {
    pub reason: String,
    pub details: Option<String>,
    pub status: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub series: SeriesTitle,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportMessageReport {
    pub reason: String,
    pub details: Option<String>,
    pub status: String,
    pub body_snapshot: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

#[derive(Serialize)]
pub struct ReportsFiled {
    pub photos: Vec<ExportPhotoReport>,
    pub collections: Vec<ExportSeriesReport>,
    pub messages: Vec<ExportMessageReport>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportInvoice {
    pub number: String,
    #[serde(with = "iso")]
    pub issued_at: NaiveDateTime,
    pub description: String,
    pub quantity: i32,
    pub total_cents: i32,
    pub net_cents: i32,
    pub vat_cents: i32,
    pub vat_rate_bps: i32,
    pub currency: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSeriesPhoto {
    pub number: i32,
    pub title: String,
    pub rarity: String,
    pub is_bonus: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSeries {
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub status: String,
    #[serde(with = "iso::option")]
    pub rights_attested_at: Option<NaiveDateTime>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub photos: Vec<ExportSeriesPhoto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCreator {
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub active: bool,
    #[serde(with = "iso::option")]
    pub kyc_verified_at: Option<NaiveDateTime>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub series: Vec<ExportSeries>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportAccessRequest {
    pub first_name: String,
    pub last_name: String,
    pub username: Option<String>,
    pub email: String,
    pub creator: bool,
    pub message: Option<String>,
    pub status: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub reviewed_at: Option<NaiveDateTime>,
    #[serde(with = "iso::option")]
    pub used_at: Option<NaiveDateTime>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportFeedback {
    pub kind: String,
    pub message: String,
    pub page: Option<String>,
    pub status: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

#[derive(Serialize)]
pub struct ExportAttachment {
    pub name: String,
    pub size: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFeatureRequest {
    pub title: String,
    pub description: String,
    pub status: String,
    pub response: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub attachments: Vec<ExportAttachment>,
}

/// A comment on the feature board (removed ones are left out).
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ExportFeatureComment {
    pub request: String,
    pub body: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

/// A vote on the feature board: 1 up, -1 down.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ExportFeatureVote {
    pub request: String,
    pub value: i32,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

/// A favourite case (Explorer › Favoris).
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ExportFavourite {
    pub case: String,
    pub name: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

#[derive(Serialize, Clone)]
pub struct TradePhoto {
    pub series: String,
    pub number: i32,
    pub title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTrade {
    pub with: String,
    pub sent_by_me: bool,
    pub status: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub closed_at: Option<NaiveDateTime>,
    pub gave: Vec<TradePhoto>,
    pub got: Vec<TradePhoto>,
}

/// A DSA notice the member filed.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportNotice {
    pub id: String,
    pub reason: String,
    pub target_label: String,
    pub location: String,
    pub explanation: String,
    pub notifier_name: Option<String>,
    pub notifier_email: Option<String>,
    pub status: String,
    pub decision: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub resolved_at: Option<NaiveDateTime>,
}

/// A statement of reasons about the member.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportStatement {
    pub id: String,
    pub decision: String,
    pub target_label: String,
    pub ground: String,
    pub clause: String,
    pub facts: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

/// A complaint of the member (on a statement about them, or on a notice they filed).
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct ExportComplaint {
    pub body: String,
    pub status: String,
    pub outcome_note: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub resolved_at: Option<NaiveDateTime>,
    pub decision_ref: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDsa {
    pub notices_filed: Vec<ExportNotice>,
    pub statements_received: Vec<ExportStatement>,
    pub complaints: Vec<ExportComplaint>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserExport {
    pub exported_at: String,
    pub user: ExportUser,
    pub purchases: Vec<ExportPurchase>,
    pub openings: Vec<ExportOpening>,
    pub inventory: Vec<ExportInventory>,
    pub shard_balances: Vec<ExportShardBalance>,
    pub shard_transactions: Vec<ExportShardTransaction>,
    pub fairness_seeds: Vec<ExportSeed>,
    pub conversations: Vec<ExportConversation>,
    pub blocked_users: Vec<ExportBlock>,
    pub reports_filed: ReportsFiled,
    pub invoices: Vec<ExportInvoice>,
    pub creator: Option<ExportCreator>,
    pub beta_access_request: Option<ExportAccessRequest>,
    pub feedback: Vec<ExportFeedback>,
    pub feature_requests: Vec<ExportFeatureRequest>,
    pub feature_comments: Vec<ExportFeatureComment>,
    pub feature_votes: Vec<ExportFeatureVote>,
    pub favourites: Vec<ExportFavourite>,
    pub trades: Vec<ExportTrade>,
    /// With the dsa flag on, or whenever one of its lists is not empty (`...(dsaOn || … ? { dsa } : {})`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dsa: Option<ExportDsa>,
}

/// `exportUserData(userId)`. A missing user is a 500 (`findUniqueOrThrow`).
pub async fn export_user_data(p: &Platform, user_id: &str) -> Result<UserExport> {
    let ph_title = shown_title_sql("ph");
    let pool = &p.pool;
    let mut user: ExportUser = sqlx::query_as(
        r#"SELECT u."email", u."username", u."role"::text AS "role", u."createdAt", u."ageVerifiedAt", u."adultDeclaredAt", u."termsAcceptedAt",
                  u."termsVersion", u."withdrawalWaivedAt", u."weeklySpendLimitCents", u."tradingOptInAt", u."referralCode", u."referralCredits",
                  r."username" AS "referredByName"
           FROM "User" u LEFT JOIN "User" r ON r."id" = u."referredById" WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;
    user.referred_by = user.referred_by_name.clone().map(|username| Username { username });

    let purchases: Vec<ExportPurchase> = sqlx::query_as(
        r#"SELECT "id", "quantity", "amountCents", "currency", "status"::text AS "status", "provider", "createdAt", "paidAt"
           FROM "Purchase" WHERE "userId" = $1 ORDER BY "createdAt" ASC, "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    // Exports never carry the title of a photo taken down (`moderation::legal`), nor what a taken-down account wrote.
    let openings: Vec<(String, i32, i32, String, bool, i32, NaiveDateTime, i32, String)> = sqlx::query_as(&format!(
        r#"SELECT o."purchaseId", o."index", o."nonce", o."rarity", o."isNew", o."shardsGained", o."createdAt", ph."number", {ph_title}
           FROM "Opening" o JOIN "Photo" ph ON ph."id" = o."photoId" WHERE o."userId" = $1 ORDER BY o."createdAt" ASC, o."nonce" ASC"#,
    ))
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let openings = openings
        .into_iter()
        .map(|(purchase_id, index, nonce, rarity, is_new, shards_gained, created_at, number, title)| ExportOpening {
            purchase_id,
            index,
            nonce,
            rarity,
            is_new,
            shards_gained,
            created_at,
            photo: PhotoNumberTitle { number, title },
        })
        .collect();

    let inventory: Vec<(i32, String, NaiveDateTime, i32, String, String)> = sqlx::query_as(&format!(
        r#"SELECT i."quantity", i."source"::text, i."firstObtainedAt", ph."number", {ph_title}, ph."rarity"
           FROM "InventoryItem" i JOIN "Photo" ph ON ph."id" = i."photoId" WHERE i."userId" = $1 ORDER BY i."photoId""#,
    ))
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let inventory = inventory
        .into_iter()
        .map(|(quantity, source, first_obtained_at, number, title, rarity)| ExportInventory { quantity, source, first_obtained_at, photo: PhotoWithRarity { number, title, rarity } })
        .collect();

    let shard_balances: Vec<(i32, String)> =
        sqlx::query_as(r#"SELECT b."balance", s."slug" FROM "ShardBalance" b JOIN "Series" s ON s."id" = b."seriesId" WHERE b."userId" = $1 ORDER BY b."seriesId""#)
            .bind(user_id)
            .fetch_all(pool)
            .await?;
    let shard_balances = shard_balances.into_iter().map(|(balance, slug)| ExportShardBalance { balance, series: SeriesSlug { slug } }).collect();

    let shard_transactions: Vec<(i32, String, NaiveDateTime, String)> = sqlx::query_as(
        r#"SELECT t."delta", t."reason"::text, t."createdAt", s."slug" FROM "ShardTransaction" t JOIN "Series" s ON s."id" = t."seriesId"
           WHERE t."userId" = $1 ORDER BY t."createdAt" ASC, t."id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let shard_transactions = shard_transactions
        .into_iter()
        .map(|(delta, reason, created_at, slug)| ExportShardTransaction { delta, reason, created_at, series: SeriesSlug { slug } })
        .collect();

    let seeds: Vec<(String, Option<String>, i32, Option<NaiveDateTime>, NaiveDateTime, String)> = sqlx::query_as(
        r#"SELECT "hash", "clientSeed", "nextNonce", "revealedAt", "createdAt", "seed" FROM "ServerSeed" WHERE "userId" = $1 ORDER BY "createdAt" ASC, "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let fairness_seeds = seeds
        .into_iter()
        .map(|(hash, client_seed, next_nonce, revealed_at, created_at, seed)| ExportSeed {
            server_seed: revealed_at.map(|_| seed),
            hash,
            client_seed,
            next_nonce,
            revealed_at,
            created_at,
        })
        .collect();

    let conversations: Vec<(String, NaiveDateTime, String, String)> = sqlx::query_as(
        r#"SELECT c."id", c."createdAt", u."username", cr."handle" FROM "Conversation" c JOIN "User" u ON u."id" = c."userId" JOIN "Creator" cr ON cr."id" = c."creatorId"
           WHERE c."userId" = $1 OR cr."userId" = $1 ORDER BY c."createdAt" ASC, c."id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let ids: Vec<String> = conversations.iter().map(|c| c.0.clone()).collect();
    let messages: Vec<(String, String, String, NaiveDateTime)> = sqlx::query_as(
        &format!(r#"SELECT m."conversationId", m."senderId", {}, m."createdAt" FROM "Message" m WHERE m."conversationId" = ANY($1) ORDER BY m."createdAt" ASC, m."id""#, shown_body_sql("m")),
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    let mut by_conversation: HashMap<String, Vec<ExportMessage>> = HashMap::new();
    for (conversation_id, sender_id, body, at) in messages {
        by_conversation.entry(conversation_id).or_default().push(ExportMessage { from: if sender_id == user_id { "me" } else { "them" }, body, at });
    }
    let conversations = conversations
        .into_iter()
        .map(|(id, started_at, username, handle)| ExportConversation {
            with: if username == user.username { handle } else { username },
            started_at,
            messages: by_conversation.remove(&id).unwrap_or_default(),
        })
        .collect();

    let blocks: Vec<(String, NaiveDateTime)> =
        sqlx::query_as(r#"SELECT u."username", b."createdAt" FROM "UserBlock" b JOIN "User" u ON u."id" = b."blockedId" WHERE b."blockerId" = $1 ORDER BY b."blockedId""#)
            .bind(user_id)
            .fetch_all(pool)
            .await?;
    let blocked_users = blocks.into_iter().map(|(username, at)| ExportBlock { username, at }).collect();

    let photo_reports: Vec<(String, Option<String>, String, NaiveDateTime, i32, String)> = sqlx::query_as(
        &format!(r#"SELECT r."reason"::text, r."details", r."status"::text, r."createdAt", ph."number", {ph_title} FROM "Report" r JOIN "Photo" ph ON ph."id" = r."photoId"
           WHERE r."reporterId" = $1 ORDER BY r."id""#),
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let photos = photo_reports
        .into_iter()
        .map(|(reason, details, status, created_at, number, title)| ExportPhotoReport { reason, details, status, created_at, photo: PhotoNumberTitle { number, title } })
        .collect();
    let series_reports: Vec<(String, Option<String>, String, NaiveDateTime, String)> = sqlx::query_as(
        r#"SELECT r."reason"::text, r."details", r."status"::text, r."createdAt", s."title" FROM "SeriesReport" r JOIN "Series" s ON s."id" = r."seriesId"
           WHERE r."reporterId" = $1 ORDER BY r."id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let collections = series_reports
        .into_iter()
        .map(|(reason, details, status, created_at, title)| ExportSeriesReport { reason, details, status, created_at, series: SeriesTitle { title } })
        .collect();
    let message_reports: Vec<ExportMessageReport> = sqlx::query_as(
        r#"SELECT "reason"::text AS "reason", "details", "status"::text AS "status", "bodySnapshot", "createdAt" FROM "MessageReport" WHERE "reporterId" = $1 ORDER BY "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let invoices: Vec<ExportInvoice> = sqlx::query_as(
        r#"SELECT "number", "issuedAt", "description", "quantity", "totalCents", "netCents", "vatCents", "vatRateBps", "currency"
           FROM "Invoice" WHERE "userId" = $1 ORDER BY "issuedAt" ASC, "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let creator_row: Option<(String, String, String, Option<String>, bool, Option<NaiveDateTime>, NaiveDateTime)> = sqlx::query_as(
        r#"SELECT "id", "handle", "displayName", "bio", "active", "kycVerifiedAt", "createdAt" FROM "Creator" WHERE "userId" = $1"#,
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    let creator = match creator_row {
        None => None,
        Some((creator_id, handle, display_name, bio, active, kyc_verified_at, created_at)) => {
            let series: Vec<(String, String, String, Option<String>, String, Option<NaiveDateTime>, NaiveDateTime)> = sqlx::query_as(
                r#"SELECT "id", "slug", "title", "description", "status"::text, "rightsAttestedAt", "createdAt" FROM "Series" WHERE "creatorId" = $1 ORDER BY "id""#,
            )
            .bind(&creator_id)
            .fetch_all(pool)
            .await?;
            let mut out = Vec::with_capacity(series.len());
            for (id, slug, title, description, status, rights_attested_at, created_at) in series {
                let photos: Vec<(i32, String, String, bool)> =
                    sqlx::query_as(r#"SELECT "number", "title", "rarity", "isBonus" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "id""#).bind(&id).fetch_all(pool).await?;
                out.push(ExportSeries {
                    slug,
                    title,
                    description,
                    status,
                    rights_attested_at,
                    created_at,
                    photos: photos.into_iter().map(|(number, title, rarity, is_bonus)| ExportSeriesPhoto { number, title, rarity, is_bonus }).collect(),
                });
            }
            Some(ExportCreator { handle, display_name, bio, active, kyc_verified_at, created_at, series: out })
        }
    };

    let beta_access_request: Option<ExportAccessRequest> = sqlx::query_as(
        r#"SELECT "firstName", "lastName", "username", "email", "creator", "message", "status"::text AS "status", "createdAt", "reviewedAt", "usedAt" FROM "AccessRequest" WHERE "userId" = $1 LIMIT 1"#,
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    let feedback: Vec<ExportFeedback> = sqlx::query_as(
        r#"SELECT "kind"::text AS "kind", "message", "page", "status"::text AS "status", "createdAt" FROM "Feedback" WHERE "userId" = $1 ORDER BY "createdAt" ASC, "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let requests: Vec<(String, String, String, String, Option<String>, NaiveDateTime)> = sqlx::query_as(
        r#"SELECT "id", "title", "description", "status"::text, "response", "createdAt" FROM "FeatureRequest" WHERE "userId" = $1 ORDER BY "createdAt" ASC, "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut feature_requests = Vec::with_capacity(requests.len());
    for (id, title, description, status, response, created_at) in requests {
        let attachments: Vec<(String, i32)> =
            sqlx::query_as(r#"SELECT "name", "size" FROM "FeatureRequestAttachment" WHERE "requestId" = $1 ORDER BY "id""#).bind(&id).fetch_all(pool).await?;
        feature_requests.push(ExportFeatureRequest {
            title,
            description,
            status,
            response,
            created_at,
            attachments: attachments.into_iter().map(|(name, size)| ExportAttachment { name, size }).collect(),
        });
    }

    let feature_comments: Vec<ExportFeatureComment> = sqlx::query_as(
        r#"SELECT r."title" AS "request", c."body", c."createdAt" AS "created_at" FROM "FeatureComment" c JOIN "FeatureRequest" r ON r."id" = c."requestId"
           WHERE c."userId" = $1 AND c."deletedAt" IS NULL ORDER BY c."createdAt" ASC, c."id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let feature_votes: Vec<ExportFeatureVote> = sqlx::query_as(
        r#"SELECT r."title" AS "request", v."value", v."createdAt" AS "created_at" FROM "FeatureVote" v JOIN "FeatureRequest" r ON r."id" = v."requestId"
           WHERE v."userId" = $1 ORDER BY v."createdAt" ASC, v."requestId""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let favourites: Vec<ExportFavourite> = sqlx::query_as(
        r#"SELECT c."slug" AS "case", c."name", f."createdAt" AS "created_at" FROM "Favourite" f JOIN "Case" c ON c."id" = f."caseId"
           WHERE f."userId" = $1 ORDER BY f."createdAt" ASC, f."caseId""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let trades: Vec<(String, String, String, NaiveDateTime, Option<NaiveDateTime>, String, String)> = sqlx::query_as(
        r#"SELECT t."id", t."senderId", t."status"::text, t."createdAt", t."closedAt", s."username", r."username"
           FROM "TradeOffer" t JOIN "User" s ON s."id" = t."senderId" JOIN "User" r ON r."id" = t."recipientId"
           WHERE t."senderId" = $1 OR t."recipientId" = $1 ORDER BY t."createdAt" ASC, t."id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut out_trades = Vec::with_capacity(trades.len());
    for (id, sender_id, status, created_at, closed_at, sender, recipient) in trades {
        let items: Vec<(bool, String, i32, String)> = sqlx::query_as(
            &format!(r#"SELECT i."fromSender", s."slug", ph."number", {ph_title} FROM "TradeItem" i JOIN "Photo" ph ON ph."id" = i."photoId" JOIN "Series" s ON s."id" = ph."seriesId"
               WHERE i."tradeId" = $1 ORDER BY i."id""#),
        )
        .bind(&id)
        .fetch_all(pool)
        .await?;
        let sent = sender_id == user_id;
        let photo = |(_, series, number, title): &(bool, String, i32, String)| TradePhoto { series: series.clone(), number: *number, title: title.clone() };
        out_trades.push(ExportTrade {
            with: if sent { recipient } else { sender },
            sent_by_me: sent,
            status,
            created_at,
            closed_at,
            gave: items.iter().filter(|i| i.0 == sent).map(photo).collect(),
            got: items.iter().filter(|i| i.0 != sent).map(photo).collect(),
        });
    }

    // DSA: notices this member filed (signed in, or with their address), statements about them, their complaints.
    let email = user.email.to_lowercase();
    let notices_filed: Vec<ExportNotice> = sqlx::query_as(
        r#"SELECT "id", "reason"::text AS "reason", "targetLabel", "location", "explanation", "notifierName", "notifierEmail", "status"::text AS "status",
                  "decision"::text AS "decision", "createdAt", "resolvedAt"
           FROM "Notice" WHERE "notifierId" = $1 OR "notifierEmail" = $2 ORDER BY "createdAt" ASC, "id""#,
    )
    .bind(user_id)
    .bind(&email)
    .fetch_all(pool)
    .await?;
    let statements_received: Vec<ExportStatement> = sqlx::query_as(
        r#"SELECT "id", "decision"::text AS "decision", "targetLabel", "ground"::text AS "ground", "clause", "facts", "createdAt"
           FROM "Statement" WHERE "userId" = $1 ORDER BY "createdAt" ASC, "id""#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let complaints: Vec<ExportComplaint> = sqlx::query_as(
        r#"SELECT k."body", k."status"::text AS "status", k."outcomeNote", k."createdAt", k."resolvedAt", COALESCE(k."statementId", k."noticeId") AS "decisionRef"
           FROM "Complaint" k LEFT JOIN "Statement" s ON s."id" = k."statementId" LEFT JOIN "Notice" n ON n."id" = k."noticeId"
           WHERE s."userId" = $1 OR n."notifierId" = $1 OR n."notifierEmail" = $2 ORDER BY k."createdAt" ASC, k."id""#,
    )
    .bind(user_id)
    .bind(&email)
    .fetch_all(pool)
    .await?;

    let dsa_on = p.flags.is_enabled(platform::flags::Flag::Dsa).await?;
    let dsa = (dsa_on || !notices_filed.is_empty() || !statements_received.is_empty() || !complaints.is_empty())
        .then(|| ExportDsa { notices_filed, statements_received, complaints });
    Ok(UserExport {
        exported_at: iso::format(&p.now()),
        user,
        purchases,
        openings,
        inventory,
        shard_balances,
        shard_transactions,
        fairness_seeds,
        conversations,
        blocked_users,
        reports_filed: ReportsFiled { photos, collections, messages: message_reports },
        invoices,
        creator,
        beta_access_request,
        feedback,
        feature_requests,
        feature_comments,
        feature_votes,
        favourites,
        trades: out_trades,
        dsa,
    })
}
