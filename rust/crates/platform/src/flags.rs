//! Feature flags (`src/lib/flags.ts`, `src/server/flags.ts`): switches an admin flips live, no deploy needed.
//! A flag with no row in `FeatureFlag` keeps its default.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::NaiveDateTime;
use serde::Serialize;
use sqlx::PgPool;

use crate::error::{Error, ErrorCode, Result};

/// Flags are re-read from the database at most every few seconds, so a switch reaches every instance almost instantly.
const TTL: Duration = Duration::from_secs(3);

macro_rules! flags {
    ($(($variant:ident, $key:literal, $default:literal, $label:literal, $description:literal)),* $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum Flag { $($variant),* }

        impl Flag {
            /// Every flag, in the order of `FLAG_KEYS`.
            pub const ALL: &'static [Flag] = &[$(Flag::$variant),*];
            pub fn key(self) -> &'static str { match self { $(Flag::$variant => $key),* } }
            pub fn default_enabled(self) -> bool { match self { $(Flag::$variant => $default),* } }
            pub fn label(self) -> &'static str { match self { $(Flag::$variant => $label),* } }
            pub fn description(self) -> &'static str { match self { $(Flag::$variant => $description),* } }
            /// `isFlagKey`.
            pub fn from_key(key: &str) -> Option<Flag> { Flag::ALL.iter().copied().find(|f| f.key() == key) }
        }
    };
}

flags! {
    (Signups, "signups", true, "New sign-ups", "Anyone can create an account."),
    (Beta, "beta", true, "Private beta", "Sign-up becomes an access request: you approve each one, and the person gets an email link to create their account."),
    (Feedback, "feedback", true, "Beta feedback", "A button in the app lets members report a problem or suggest an idea."),
    (FeatureRequests, "featureRequests", true, "Feature requests", "Members suggest features (with images or a zip) and follow on a public board whether each one is accepted, turned down or in development. You get an email for every new request."),
    (BetaScore, "betaScore", true, "Beta score", "Members earn points for the bug reports and ideas you rate and for their accepted feature requests; the beta page shows their score and a leaderboard (for the beta contest)."),
    (Quests, "quests", true, "Beta quests", "Daily and weekly quests (open cases, trade, check in, report a bug…) earn small amounts of beta points, with levels and a points menu in the top bar. Needs the beta score."),
    (Purchases, "purchases", true, "Case openings", "Buying and opening cases (when off, the catalogue stays browsable)."),
    (Craft, "craft", true, "Crafting", "Spending shards to open a case for free."),
    (Decraft, "decraft", true, "Decrafting", "Turning spare copies (duplicates) back into shards, from the collection or right after an opening."),
    (Messaging, "messaging", true, "Messaging", "Private messages between members and creators."),
    (Studio, "studio", true, "Creator studio", "Becoming a creator and creating new collections."),
    (AgeVerification, "ageVerification", true, "Age verification", "Buying, crafting, subscribing, trading and becoming a creator require a verified age. Turn off while no verification provider is plugged in."),
    (KycVerification, "kycVerification", true, "Identity verification", "Creators must have a verified identity (KYC) to submit a collection for review. Turn off while no identity provider is plugged in."),
    (Trading, "trading", true, "Trading", "Members swap their spare copies with each other (photos for photos, never money)."),
    (Referrals, "referrals", true, "Referrals", "Members share a referral link; each account created through it and verified earns them a credit that opens any case for free."),
    (Streaks, "streaks", true, "Streaks", "Members check in on a creator's page every day; creators reward streaks with free cases."),
    (Foils, "foils", true, "Foil cards", "Every draw has a 1 in 20 chance of giving the shiny (foil) version of its photo. When off, new draws are never foil; foils already owned stay foil, can still be traded and are never decrafted."),
    (AgeGate, "ageGate", false, "Age gate", "Visitors who are not signed in confirm they are 18 or older before seeing the public pages (home page, creator pages); the choice is remembered for a year and refusing leaves the site. The pages stay in the HTML under the gate, for search engines. Off by default."),
    (Mcp, "mcp", false, "AI assistants (MCP)", "Assistants such as Claude read their own account (collections, history, draws, catalogue) and, for you, the beta queues, through /api/mcp with a token made by npm run mcp:token. Read-only. Off by default."),
    (RetentionPurge, "retentionPurge", false, "Retention purge", "Every day, data kept past its retention period (expired sessions and links, connection logs older than a year, old email logs, stale conversations, handled reports…, see docs/RETENTION.md) is deleted, and the moderation journal records the counts. While off, the daily run only logs what it would delete; npm run retention:purge -- --dry-run shows it on demand. Never touches invoices, purchases or draws. Off by default."),
    (OnboardingTips, "onboardingTips", false, "Onboarding tips", "A welcome card, then one short tip the first time a member opens Explore, a case, Collection, a first duplicate and Profile. Accounts that existed before the tips start with every tip seen, so switching this on only reaches new members; to try them yourself, switch it on, then Profile → Help and tips → Replay all tips. Off by default."),
    (PrivateMedia, "privateMedia", false, "Private media links", "Photo and video links are signed for the signed-in member and expire within two hours; a link without a valid signature is refused (except unsigned links until PRIVATE_MEDIA_GRACE_UNTIL, for pages already open), and the browser keeps a photo for an hour at most. Switch off to go back to plain links. Off by default."),
    (Combat, "combat", false, "Card combat", "Members play their photos against three trainers (solo): deterministic games, the same stats for every card whatever its rarity, no stake and no purchase; wins only earn badges and trainer levels. Only collections whose creator allowed it in the studio can be used; training cards complete a deck. Unavailable during a self-exclusion. Off by default."),
    (ShardsOnDecraftOnly, "shardsOnDecraftOnly", false, "Shards on decraft only", "A drawn duplicate no longer credits shards at once: the copy joins the collection and gives its shards only when the member decrafts it, so a duplicate is never paid twice and a crafted case costs about ten duplicates, as announced. The opening screen offers to turn the duplicate into shards. Only while Decrafting is on too; a copy decrafting can never take (a foil duplicate when a foil is already held) still credits at once, and is never paid again by decrafting, even once traded. Read once per opening; shards already credited stay. Off by default."),
    (LangEs, "lang_es", false, "Spanish (Español)", "Spanish is offered: the /es public pages (indexable, with hreflang), the language menu and the Spanish emails; a visitor who chose Spanish (cookie), or whose browser asks for it, is sent from the bare public pages (/, /aide…) to their /es address. App pages other than the home page stay in English or French. While off, /es answers 404 and nothing offers Spanish. The legal texts stay the French ones (which prevail) until a lawyer validates a Spanish version. Off by default."),
    (ModelReleases, "modelReleases", false, "Model releases", "Creators list the people depicted in a collection (alias, adult, consent) instead of ticking a single box, for every new submission and every photo added to a live collection, and may attach each person's signed model release (PDF, JPEG or PNG), stored encrypted with MODEL_RELEASE_KEY (see docs/MODEL_RELEASES.md). Only moderators open a release, with a reason, and every access is journaled. While off, the studio keeps the single certification checkbox. Off by default."),
    (ClientErrors, "clientErrors", false, "Browser error reports", "Pages report the JavaScript errors visitors hit (uncaught errors, unhandled promise rejections, crashes caught by the app's error screen) to /api/client-errors: at most a few per page, each distinct error once per tab. Stored without personal data (scrubbed message, the site's own file:line:col, reduced page path, browser and major version, no account), one row per error and day, purged after 30 days; a line per new error in the server log feeds the client_errors monitor check (docs/MONITORING.md). While off, the pages send nothing. Off by default."),
    (StorageQuota, "storageQuota", false, "Storage quota", "Creators get storage limits, each with a clear message saying which limit was hit, the current use and when room frees up: at most STORAGE_QUOTA_DAILY_MB of files stored in any 24 hours (default 2048 MB), at most STORAGE_QUOTA_TOTAL_MB stored in all (default 20480 MB: photos, videos, covers, model releases and feature-request attachments), and at most STORAGE_QUOTA_DRAFTS draft collections at once (default 10). The 24-hour count only starts when the flag is switched on. Moderators are exempt, and are emailed when a creator's files reach 80% of the total limit and when a limit refuses something (at most one email per creator and limit every 24 hours). While off, uploads and new collections are only bounded by the per-file sizes and the upload rate limit, as before. Off by default."),
    (TwoFactor, "twoFactor", false, "Two-factor authentication", "Members can protect their account with a 6-digit code from an authenticator app (TOTP) asked after the password or Google, with 10 single-use recovery codes; secrets are stored encrypted with TWO_FACTOR_KEY (enrolment is refused while it is missing). Moderators and the super admin must turn it on before using the moderation tools; their member features keep working. The super admin can reset a member's two-factor authentication (journaled). While off, nothing asks for a code and sign-in works as before, even for accounts that turned it on. Off by default."),
    (LoginAlerts, "loginAlerts", false, "New sign-in alerts", "After a successful sign-in (password, Google, or the two-factor code step) from a device the account hasn't used in the last 90 days, the member gets an email: the date (Paris time), the approximate device (browser and system) and the sign-in method, never the address, with a link to change the password. A device is the browser, the system and the network (IPv4 /24, IPv6 /64), compared with the connection log; nothing new is stored. No email for the first sign-in after sign-up, and at most one per account per hour. Sent after the answer, so sign-in never waits for it. While off, sign-in works as before: nothing is sent or written for it. Off by default."),
    (SubscriptionCancellation, "subscriptionCancellation", false, "Subscription cancellation", "Cancelling a subscription follows the French online cancellation rules (L.215-1-1 and D.215-1 of the Code de la consommation): the profile button reads “Cancel your subscription”, opens a summary (subscription, price, reference, address the confirmation goes to, date the cancellation takes effect and what it changes) and a “Confirm the cancellation” step, and the member gets an email confirming the cancellation with the date it was received, the date it takes effect and its effects. A “Cancel a subscription” link in the footer and the #abonnements links of the emails open the profile on the subscriptions. Unpaid subscriptions (payment pending) can be cancelled too. While off, the profile keeps the single “Cancel” button with a browser confirmation and no email is sent. Off by default."),
    (ExcludeHiddenFromDraws, "excludeHiddenFromDraws", false, "Exclude hidden photos from draws", "A photo hidden by moderation (a moderator, enough reports) or taken down in an emergency can no longer be drawn: every new opening (paid, crafted, subscription, streak, referral) picks among the other photos of its rarity, and each opening records which photos it left out, so the fair draw still verifies. The odds per rarity shown on the case page and next to the buy buttons stay exact (the photo only leaves its rarity's share); the photo counts shown leave it out. When a rarity the draw can reach has no photo left, the drop can't be opened until a moderator restores one, rather than changing the published odds. A collection is complete once every photo that can still be drawn is owned, and a hidden bonus photo is not granted. Copies already owned stay in the collection, shown as removed, as before. Off by default."),
    (Dsa, "dsa", false, "DSA (illegal content)", "The Digital Services Act tools open to the public: the /dsa page (point of contact, how reports are handled, notice form for anyone, with or without an account), its footer link, the « Report illegal content (DSA) » links on photos, collections, creator pages and messages, the point-of-contact section of the legal notice and the DSA section of the privacy policy, the public notice and complaint endpoints, and the statement of reasons e-mailed to the person affected when a moderator decides on a member report. Moderators always see the DSA queues. While off, /dsa and the public endpoints answer 404 and reports and moderation decisions work as before. Off by default."),
    (RetainDeletedIdentity, "retainDeletedIdentity", false, "Retain deleted accounts' identity", "When an account is closed, the information the member gave at sign-up (e-mail address, username, Google identifier, account creation date and, for a creator, the creator handle and display name; never the password) is kept for the legal retention period, encrypted with IDENTITY_RETENTION_KEY in its own table, as the French LCEN (art. 6-II) and decree no. 2021-1362 may require of a host; the account itself is still pseudonymised at once. Only a server-side command (npm run identity:reveal) reads it back, with a reason, and every reading is journaled; there is no web page for it. The daily retention purge deletes each entry at the end of its period (docs/RETENTION.md). With the flag on but the key missing or invalid, accounts are still erased, nothing is kept and an [identity-retention] error is logged. While off, closing an account erases these details at once, as before. Off by default."),
    (Newsletter, "newsletter", false, "Weekly newsletter", "Every Monday the week's newsletter is drafted on its own (features switched on that week, feature requests shipped, and the items the weekly Claude job writes from the deployed changes) and the super admin is emailed to review it in Emails → Weekly newsletter: they edit, untick or add items, send themselves a test, then send it or skip the week; nothing reaches the members before that. Members who turned it off in their profile or followed the unsubscribe link of a newsletter are left out. While off, no draft is made on its own, nothing can be sent to the members (a draft can still be made, edited and tested from the panel) and the profile switch is hidden. Off by default."),
    (Discord, "discord", false, "Discord", "Members link their OnlyCase account to the OnlyCase Discord server from the /lier command of the Discord bot: the link opens /discord/lier on the site, the signed-in member confirms, and the bot gives them the Discord roles of their account (member once the age is verified, creator once the identity is verified, staff for moderators, beta level) and bans them on Discord when they are banned here. The Discord server never shows a photo and never sells or opens anything. While off, /discord/lier answers 404 and no new account can be linked; links already made stay and can be undone with /delier. Off by default."),
    (DiscordGame, "discordGame", false, "Discord game", "Linked members play OnlyCase from the Discord server with /play: their beta level, points and rank, the day's and the week's quests (claimed from Discord, the points count on the site and in the beta leaderboard), their creator streaks (check in from Discord), the progress of their collections and the beta leaderboard. Only accounts that hold the Member role (adult, verified); every action runs the site's own rules (age, self-exclusion, flags). Never a photo, a purchase or a craft: those stay on the site (opening the cases one already holds comes with discordCases). A member who reaches a new level is cheered in the games channel. While off, /play says the game is coming soon. Off by default."),
    (DiscordCases, "discordCases", false, "Discord cases", "Linked members open from Discord (/play → Cases) the cases they already hold: streak rewards, the cases left on a subscription, referral credits (any case on sale). Same functions as the site: verified age, self-exclusion, their own client seed (typed in Discord), each click opened once. The draw is shown as text, privately, never as an image. Buying stays on the site (payment page, waiver, spending limit, rules by country): the bot only links to the creator's page. Needs the Discord game. Off by default."),
}

/// One line of the admin listing (`listFlags`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FlagInfo {
    pub key: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub enabled: bool,
    pub default: bool,
}

pub struct Flags {
    pool: PgPool,
    cache: Mutex<Option<(Instant, HashMap<String, bool>)>>,
}

impl Flags {
    pub fn new(pool: PgPool) -> Self {
        Self { pool, cache: Mutex::new(None) }
    }

    async fn rows(&self) -> Result<HashMap<String, bool>> {
        if let Some((at, rows)) = self.cache.lock().unwrap().as_ref() {
            if at.elapsed() < TTL {
                return Ok(rows.clone());
            }
        }
        let rows: HashMap<String, bool> =
            sqlx::query_as::<_, (String, bool)>(r#"SELECT "key", "enabled" FROM "FeatureFlag""#).fetch_all(&self.pool).await?.into_iter().collect();
        *self.cache.lock().unwrap() = Some((Instant::now(), rows.clone()));
        Ok(rows)
    }

    /// Forgets the cached state (after a switch, or between tests: `resetFlagCache`).
    pub fn reset(&self) {
        *self.cache.lock().unwrap() = None;
    }

    /// `getFlags()`: every flag with its current state, in the order of `FLAG_KEYS`.
    pub async fn state(&self) -> Result<Vec<(Flag, bool)>> {
        let rows = self.rows().await?;
        Ok(Flag::ALL.iter().map(|f| (*f, rows.get(f.key()).copied().unwrap_or(f.default_enabled()))).collect())
    }

    /// `getFlags()` as the JSON object `{ key: enabled }` of `GET /api/flags`.
    pub async fn state_json(&self) -> Result<serde_json::Value> {
        let mut map = serde_json::Map::new();
        for (f, on) in self.state().await? {
            map.insert(f.key().to_string(), serde_json::Value::Bool(on));
        }
        Ok(serde_json::Value::Object(map))
    }

    pub async fn is_enabled(&self, flag: Flag) -> Result<bool> {
        Ok(self.rows().await?.get(flag.key()).copied().unwrap_or(flag.default_enabled()))
    }

    /// `requireFlag`: refuses the request while the feature is switched off.
    pub async fn require(&self, flag: Flag) -> Result<()> {
        if self.is_enabled(flag).await? {
            Ok(())
        } else {
            Err(Error::msg(ErrorCode::FEATURE_DISABLED, "This feature is temporarily unavailable."))
        }
    }

    /// `assertAgeVerified`: refuses a member whose age isn't verified, unless the `ageVerification` flag is off.
    pub async fn assert_age_verified(&self, age_verified_at: Option<NaiveDateTime>) -> Result<()> {
        self.assert_age_verified_with(age_verified_at, None).await
    }

    /// Same, with a custom message (`assertAgeVerified(at, message)`).
    pub async fn assert_age_verified_with(&self, age_verified_at: Option<NaiveDateTime>, message: Option<&str>) -> Result<()> {
        if age_verified_at.is_none() && self.is_enabled(Flag::AgeVerification).await? {
            return Err(match message {
                Some(m) => Error::msg(ErrorCode::AGE_NOT_VERIFIED, m),
                None => Error::app(ErrorCode::AGE_NOT_VERIFIED),
            });
        }
        Ok(())
    }

    /// `setFlag`: switches a flag (journaled when it changes). Takes effect at once on this instance.
    pub async fn set(&self, admin_id: &str, flag: Flag, enabled: bool, now: NaiveDateTime) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        let before: Option<bool> = sqlx::query_scalar(r#"SELECT "enabled" FROM "FeatureFlag" WHERE "key" = $1"#).bind(flag.key()).fetch_optional(&mut *tx).await?;
        let before = before.unwrap_or(flag.default_enabled());
        sqlx::query(
            r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, $2, $3)
               ON CONFLICT ("key") DO UPDATE SET "enabled" = $2, "updatedAt" = $3"#,
        )
        .bind(flag.key())
        .bind(enabled)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        if before != enabled {
            crate::audit::log(&mut tx, Some(admin_id), "TOGGLE_FLAG", "flag", flag.key(), flag.label(), Some(if enabled { "on" } else { "off" }), now).await?;
        }
        tx.commit().await?;
        self.reset();
        Ok(())
    }

    /// `listFlags`: the admin listing.
    pub async fn list(&self) -> Result<Vec<FlagInfo>> {
        Ok(self
            .state()
            .await?
            .into_iter()
            .map(|(f, enabled)| FlagInfo { key: f.key(), label: f.label(), description: f.description(), enabled, default: f.default_enabled() })
            .collect())
    }
}
