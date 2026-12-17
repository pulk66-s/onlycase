/**
 * How long each kind of personal or expiring data is kept before the daily purge (src/server/retention.ts) deletes it.
 * The one place to change a period: docs/RETENTION.md explains each one and its legal reason, and the Rust server mirrors
 * this object in rust/crates/platform/src/retention.rs (keep both in step).
 *
 * Never purged, on purpose (no rule here): invoices and their counter (10 years, Code de commerce L.123-22), purchases,
 * openings (append-only draw log), shard ledger, trades, accounts (pseudonymised on deletion) and everything still in use.
 */
export const RETENTION_DAYS = {
  /** Login sessions, counted from their expiry. */
  session: 7,
  /** API (MCP) tokens, counted from their expiry. */
  apiToken: 7,
  /** Email links (address verification, password reset), counted from their expiry or their use. */
  emailToken: 7,
  /** Sign-ins waiting for their two-factor code (10 minutes), counted from their expiry. */
  twoFactorChallenge: 1,
  /** Rate-limiter hits (no limit looks further back than a day). */
  rateLimitHit: 2,
  /** Storage-quota counter (one row per stored file; only the last 24 hours are ever read). */
  storageUpload: 2,
  /** Log of the emails sent (recipient, subject, status). */
  emailLog: 180,
  /** Sign-in attempts (LCEN: 1 year). */
  connectionLog: 365,
  /** Revealed server seeds that no opening ever used (the others prove the draws and stay as long as the openings). */
  unusedRevealedSeed: 30,
  /** Identity and age checks that never succeeded (pending, declined, expired), counted from their last update. */
  kycSession: 90,
  /** Beta access requests that were decided (approved or turned down) and never became an account, counted from the decision. Pending ones stay. */
  accessRequest: 365,
  /** Private conversations without any message for this long and without any report on them (messages go first). */
  conversation: 3 * 365,
  /**
   * Handled reports (photo, collection, message but those about a minor or a threat), counted from the decision. Open ones stay.
   * Also the DSA records: decided notices and complaints (from the decision), statements of reasons (from when they were sent),
   * never while a complaint about them is open.
   */
  resolvedReport: 365,
  /**
   * Handled message reports about a minor or a threat (with the message copy and the conversation they keep): evidence of
   * an offence, kept as long as the moderation journal.
   */
  seriousMessageReport: 5 * 365,
  /** Beta feedback marked resolved and not rewarded with beta points, counted from the resolution. */
  resolvedFeedback: 2 * 365,
  /** Files attached to a feature request shipped or turned down, counted from that decision (the request itself stays). */
  closedFeatureAttachment: 365,
  /** Spending alerts already emailed (only the last 7 days matter). */
  spendAlert: 365,
  /** Play-money requests decided (closed beta). */
  decidedBudgetRequest: 365,
  /** Finished card-combat games (move logs), counted from their end. The game in progress and the badges stay. */
  finishedCombatGame: 365,
  /** Card-combat games left in progress with no move for this long (deleted: nothing is lost, no progress counted). */
  idleCombatGame: 30,
  /** Browser error reports (flag `clientErrors`), counted from the last report of the error that day. */
  clientError: 30,
  /**
   * Identity of a closed account, kept encrypted (flag `retainDeletedIdentity`, LCEN art. 6-II, decree no. 2021-1362), counted
   * from the account's deletion. 1 year proposed; 5 years if the lawyer files the e-mail address under the civil identity
   * (decree art. 1). The only place the period is set; the privacy policy's wording changes with it (docs/RETENTION.md).
   */
  retainedIdentity: 365,
  /** Moderation journal (evidence for disputes: 5-year civil limitation period, art. 2224 Code civil). */
  moderationLog: 5 * 365,
} as const;

export type RetentionKey = keyof typeof RETENTION_DAYS;
