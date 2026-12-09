//! Retention periods (`src/lib/retention.ts`): how long each kind of personal or expiring data is kept before the daily
//! purge (`moderation::retention`) deletes it. Keep this list in step with `RETENTION_DAYS` (docs/RETENTION.md explains each
//! period and its legal reason). Never purged, on purpose: invoices, purchases, openings, the shard ledger, trades, accounts.

macro_rules! periods {
    ($(($variant:ident, $key:literal, $days:expr, $doc:literal)),* $(,)?) => {
        /// One retention period (a key of `RETENTION_DAYS`).
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum Period { $(#[doc = $doc] $variant),* }

        impl Period {
            /// Every period, in the order of `RETENTION_DAYS`.
            pub const ALL: &'static [Period] = &[$(Period::$variant),*];
            pub const fn key(self) -> &'static str { match self { $(Period::$variant => $key),* } }
            pub const fn days(self) -> i64 { match self { $(Period::$variant => $days),* } }
        }
    };
}

periods! {
    (Session, "session", 7, "Login sessions, counted from their expiry."),
    (ApiToken, "apiToken", 7, "API (MCP) tokens, counted from their expiry."),
    (EmailToken, "emailToken", 7, "Email links (address verification, password reset), counted from their expiry or their use."),
    (TwoFactorChallenge, "twoFactorChallenge", 1, "Sign-ins waiting for their two-factor code (10 minutes), counted from their expiry."),
    (RateLimitHit, "rateLimitHit", 2, "Rate-limiter hits (no limit looks further back than a day)."),
    (StorageUpload, "storageUpload", 2, "Storage-quota counter (one row per stored file; only the last 24 hours are ever read)."),
    (EmailLog, "emailLog", 180, "Log of the emails sent (recipient, subject, status)."),
    (ConnectionLog, "connectionLog", 365, "Sign-in attempts (LCEN: 1 year)."),
    (UnusedRevealedSeed, "unusedRevealedSeed", 30, "Revealed server seeds that no opening ever used."),
    (KycSession, "kycSession", 90, "Identity checks that never succeeded, counted from their last update."),
    (AccessRequest, "accessRequest", 365, "Decided beta access requests that never became an account, counted from the decision. Pending ones stay."),
    (Conversation, "conversation", 3 * 365, "Private conversations without any message for this long and without any report on them."),
    (ResolvedReport, "resolvedReport", 365, "Handled reports (photo, collection, message but those about a minor or a threat), counted from the decision."),
    (SeriousMessageReport, "seriousMessageReport", 5 * 365, "Handled message reports about a minor or a threat: evidence kept as long as the moderation journal."),
    (ResolvedFeedback, "resolvedFeedback", 2 * 365, "Beta feedback marked resolved and not rewarded with beta points."),
    (ClosedFeatureAttachment, "closedFeatureAttachment", 365, "Files attached to a feature request shipped or turned down, counted from that decision."),
    (SpendAlert, "spendAlert", 365, "Spending alerts already emailed."),
    (DecidedBudgetRequest, "decidedBudgetRequest", 365, "Play-money requests decided (closed beta)."),
    (FinishedCombatGame, "finishedCombatGame", 365, "Finished card-combat games (move logs), counted from their end. The game in progress and the badges stay."),
    (IdleCombatGame, "idleCombatGame", 30, "Card-combat games left in progress with no move for this long (deleted: nothing is lost, no progress counted)."),
    (ClientError, "clientError", 30, "Browser error reports (flag `clientErrors`), counted from the last report of the error that day."),
    (RetainedIdentity, "retainedIdentity", 365, "Identity of a closed account, kept encrypted (flag `retainDeletedIdentity`, LCEN art. 6-II, decree no. 2021-1362), counted from the deletion. 1 year proposed; 5 years if the e-mail address is civil identity (decree art. 1)."),
    (ModerationLog, "moderationLog", 5 * 365, "Moderation journal (5-year civil limitation period)."),
}
