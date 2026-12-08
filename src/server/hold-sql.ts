/**
 * The legal holds in SQL (src/server/legal.ts): what an active hold covers. One definition shared by the retention purge
 * (src/server/retention.ts, every rule) and the account deletion (src/server/account-deletion.ts), so both keep exactly the
 * same rows. Mirrored in Rust (rust/crates/platform/src/legal_hold.rs, `hold_sql`).
 */

/*
 * What an active hold `h` covers, given SQL expressions for the ids of the row. A USER hold covers everything about the
 * account (its content, conversations, e-mail address); an EMAIL hold that address, with or without an account;
 * CONNECTION_LOGS only the account's connection logs; a SERIES hold its photos; a CONVERSATION hold its messages, and a held
 * MESSAGE keeps its conversation.
 */
export const hold = {
  user: (id: string) => `(h."entityType" = 'USER' AND h."entityId" = ${id})`,
  /** An address: held itself, or the account that has it. */
  email: (addr: string) =>
    `((h."entityType" = 'EMAIL' AND h."entityId" = lower(${addr})) OR (h."entityType" = 'USER' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = h."entityId" AND lower(hu."email") = lower(${addr}))))`,
  /** An account: held itself, or through its address. */
  account: (id: string) => `(${hold.user(id)} OR (h."entityType" = 'EMAIL' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = ${id} AND lower(hu."email") = h."entityId")))`,
  creator: (creatorId: string) => `EXISTS (SELECT 1 FROM "Creator" hc WHERE hc."id" = ${creatorId} AND ${hold.account('hc."userId"')})`,
  series: (id: string) => `((h."entityType" = 'SERIES' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Series" hs WHERE hs."id" = ${id} AND ${hold.creator('hs."creatorId"')}))`,
  photo: (id: string) => `((h."entityType" = 'PHOTO' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Photo" hp WHERE hp."id" = ${id} AND ${hold.series('hp."seriesId"')}))`,
  conversation: (id: string) =>
    `((h."entityType" = 'CONVERSATION' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Conversation" hv WHERE hv."id" = ${id} AND (${hold.account('hv."userId"')} OR ${hold.creator('hv."creatorId"')}`
    + ` OR (h."entityType" = 'MESSAGE' AND EXISTS (SELECT 1 FROM "Message" hm WHERE hm."conversationId" = hv."id" AND hm."id" = h."entityId")))))`,
  message: (id: string) =>
    `((h."entityType" = 'MESSAGE' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Message" hm2 WHERE hm2."id" = ${id} AND (${hold.account('hm2."senderId"')} OR ${hold.conversation('hm2."conversationId"')})))`,
  /** A DSA or journal target: `type` is "photo", "series", "user", "creator", "message" or "conversation" (any case). */
  target: (type: string, id: string) =>
    `((lower(${type}::text) = 'photo' AND ${hold.photo(id)}) OR (lower(${type}::text) = 'series' AND ${hold.series(id)}) OR (lower(${type}::text) = 'user' AND ${hold.account(id)})`
    + ` OR (lower(${type}::text) = 'creator' AND ${hold.creator(id)}) OR (lower(${type}::text) = 'message' AND ${hold.message(id)}) OR (lower(${type}::text) = 'conversation' AND ${hold.conversation(id)}))`,
};
/** True when an active hold covers what `fragment` (one of `hold.*`, in terms of `h`) describes. */
export const isHeldSql = (fragment: string) => `EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND ${fragment})`;
