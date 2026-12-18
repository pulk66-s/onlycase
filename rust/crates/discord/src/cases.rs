//! Cases on Discord (flag `discordCases`, on top of `discordGame`): the cases a linked member already holds and opens
//! from the bot, through the site's own functions (`open_from_streak_reward`, `open_from_subscription`,
//! `open_with_referral_credits`) and so with their checks: verified age, self-exclusion, case still on sale, the
//! member's own client seed, idempotency.
//!
//! Only cases already earned or paid for: a streak reward, the cases left on a subscription, referral credits. Paying
//! stays on the site (payment page, waiver, spending limit, rules by country): the bot only links to it. Nothing here
//! renews a subscription or charges anyone. A draw is shown as text (title, rarity, new, foil), never as an image.

use economy::draw::FulfillResult;
use engagement::referrals::open_with_referral_credits;
use engagement::streaks::open_from_streak_reward;
use engagement::subscriptions::open_from_subscription;
use platform::{Error, ErrorCode, Locale, Platform, Result};

use crate::lang::Lang;

/// Where a case to open comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// A streak reward (its id).
    Streak(String),
    /// The cases left on a subscription (its id).
    Subscription(String),
    /// Referral credits, spent on any case on sale (its slug).
    Referral(String),
}

impl Source {
    /// The button id: `s:<id>`, `b:<id>`, `r:<slug>` (ids and slugs never hold a colon).
    pub fn code(&self) -> String {
        match self {
            Source::Streak(id) => format!("s:{id}"),
            Source::Subscription(id) => format!("b:{id}"),
            Source::Referral(slug) => format!("r:{slug}"),
        }
    }

    pub fn from_code(code: &str) -> Option<Source> {
        let (kind, rest) = code.split_once(':')?;
        if rest.is_empty() || rest.contains(':') || rest.len() > 80 {
            return None;
        }
        match kind {
            "s" => Some(Source::Streak(rest.into())),
            "b" => Some(Source::Subscription(rest.into())),
            "r" => Some(Source::Referral(rest.into())),
            _ => None,
        }
    }
}

/// A case the member can open now, for nothing more.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Openable {
    pub source: Source,
    pub case_name: String,
    pub creator_name: String,
    pub creator_handle: String,
    pub credits: i32,
}

/// A case on sale (for referral credits and the "buy on the site" links).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnSale {
    pub slug: String,
    pub name: String,
    pub creator_name: String,
    pub creator_handle: String,
}

/// Where a case is still on sale: case active, collection LIVE, creator active.
const ON_SALE: &str = r#"c."active" AND s."status" = 'LIVE' AND cr."active""#;

/// The streak rewards and subscriptions with cases left, whose case is still on sale (oldest reward first, then
/// subscriptions). Read only: nothing is renewed.
pub async fn openable(p: &Platform, user_id: &str) -> Result<Vec<Openable>> {
    let rows: Vec<(String, String, i32, String, String, String)> = sqlx::query_as(&format!(
        r#"SELECT 's', r."id", r."credits", c."name", cr."displayName", cr."handle"
             FROM "StreakReward" r JOIN "Case" c ON c."id" = r."caseId" JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
            WHERE r."userId" = $1 AND r."credits" > 0 AND {ON_SALE}
         UNION ALL
         SELECT 'b', sb."id", sb."credits", c."name", cr."displayName", cr."handle"
             FROM "Subscription" sb JOIN "SubscriptionPlan" pl ON pl."id" = sb."planId" JOIN "Case" c ON c."id" = pl."caseId"
             JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
            WHERE sb."userId" = $1 AND sb."credits" > 0 AND {ON_SALE}
         ORDER BY 1 DESC, 2 ASC LIMIT 20"#
    ))
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(kind, id, credits, case_name, creator_name, creator_handle)| Openable {
            source: if kind == "s" { Source::Streak(id) } else { Source::Subscription(id) },
            case_name,
            creator_name,
            creator_handle,
            credits,
        })
        .collect())
}

/// The member's referral credits (any case on sale).
pub async fn referral_credits(p: &Platform, user_id: &str) -> Result<i32> {
    Ok(sqlx::query_scalar(r#"SELECT "referralCredits" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?.unwrap_or(0))
}

/// Cases on sale, newest first, never the member's own (at most 25: one Discord menu).
pub async fn on_sale(p: &Platform, user_id: &str) -> Result<Vec<OnSale>> {
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(&format!(
        r#"SELECT c."slug", c."name", cr."displayName", cr."handle"
             FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
            WHERE {ON_SALE} AND cr."userId" <> $1 ORDER BY c."createdAt" DESC LIMIT 25"#
    ))
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows.into_iter().map(|(slug, name, creator_name, creator_handle)| OnSale { slug, name, creator_name, creator_handle }).collect())
}

/// Opens one case from `source`. `key` makes it idempotent (the Discord interaction id: a replayed click gives the same
/// draw back).
pub async fn open(p: &Platform, user_id: &str, source: &Source, key: &str) -> Result<FulfillResult> {
    let r = match source {
        Source::Streak(id) => open_from_streak_reward(p, user_id, id, 1, key).await?,
        Source::Subscription(id) => open_from_subscription(p, user_id, id, 1, key).await?,
        Source::Referral(slug) => open_with_referral_credits(p, user_id, slug, 1, key).await?,
    };
    Ok(r.result)
}

/// The idempotency key of a click: `discord-<interaction id>` (8 to 128 characters A-Z, 0-9, _ or -).
pub fn key_of(interaction_id: u64) -> String {
    format!("discord-{interaction_id}")
}

/// The opening, as text: one line per draw (rarity, title, number, new, foil, shards), then the collection.
pub fn draw_lines(r: &FulfillResult, lang: Lang) -> Vec<String> {
    let mut lines: Vec<String> = r
        .openings
        .iter()
        .map(|d| {
            let mut l = format!("{} **{}** · {} #{}", rarity_icon(d.tier.level), d.tier.label, d.photo.title, d.photo.number);
            if d.is_new {
                l.push_str(lang.pick(" · 🆕 **new!**", " · 🆕 **nouvelle !**"));
            }
            if d.foil {
                l.push_str(lang.pick(" · ✨ foil", " · ✨ brillante"));
            }
            if d.shards_gained > 0 {
                l.push_str(&format!(" · +{} ✦", d.shards_gained));
            }
            l
        })
        .collect();
    lines.push(lang.pick(format!("✦ {} shards in this collection", r.shard_balance), format!("✦ {} éclats dans cette collection", r.shard_balance)));
    if r.series_completed {
        lines.push(lang.pick("🏅 **Collection complete!**".to_string(), "🏅 **Collection complète !**".to_string()));
    }
    lines
}

/// What went wrong, in the member's language (the site's own messages and their French translations). `None` for an
/// unexpected error (the bot then says so without details).
pub fn error_text(e: &Error, lang: Lang) -> Option<String> {
    match e {
        Error::App { template, vars, .. } => {
            Some(platform::i18n::translate(if lang == Lang::Fr { Locale::FR } else { Locale::EN }, template, vars))
        }
        _ => None,
    }
}

/// The site has no client seed for this member yet: they type theirs first.
pub fn needs_seed(e: &Error) -> bool {
    e.code() == Some(ErrorCode::CLIENT_SEED_REQUIRED)
}

/// A colour mark per rarity level (0 = the most common).
pub fn rarity_icon(level: u8) -> &'static str {
    match level {
        0 => "⚪",
        1 => "🟢",
        2 => "🔵",
        3 => "🟣",
        _ => "🟡",
    }
}

/// The embed colour of the best draw (its rarity's colour, `#rrggbb`), if it parses.
pub fn best_colour(r: &FulfillResult) -> Option<u32> {
    let best = r.openings.iter().max_by_key(|d| d.tier.level)?;
    u32::from_str_radix(best.tier.color.trim_start_matches('#'), 16).ok()
}

/// The client seed a member types in: 1 to 64 characters A-Z, a-z, 0-9, _ and - (spaces become -).
pub fn clean_seed(raw: &str) -> Option<String> {
    let s: String = raw.trim().chars().map(|c| if c.is_whitespace() { '-' } else { c }).collect();
    economy::seeds::is_valid_client_seed(&s).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_round_trip() {
        for s in [Source::Streak("ck1".into()), Source::Subscription("sub_2".into()), Source::Referral("golden-hour".into())] {
            assert_eq!(Source::from_code(&s.code()), Some(s));
        }
        assert_eq!(Source::from_code("x:1"), None);
        assert_eq!(Source::from_code("s:"), None);
        assert_eq!(Source::from_code("s:a:b"), None);
        assert_eq!(Source::from_code("nothing"), None);
    }

    #[test]
    fn keys_are_valid_idempotency_keys() {
        assert!(economy::purchases::is_valid_idempotency_key(&key_of(1_234_567_890_123_456_789)));
        assert!(economy::purchases::is_valid_idempotency_key(&key_of(1)));
    }

    #[test]
    fn errors_in_french() {
        let e = Error::msg(ErrorCode::CLIENT_SEED_REQUIRED, "Choose your client seed before opening a case.");
        assert!(needs_seed(&e));
        assert_eq!(error_text(&e, Lang::En).as_deref(), Some("Choose your client seed before opening a case."));
        let fr = error_text(&e, Lang::Fr).unwrap();
        assert_ne!(fr, "Choose your client seed before opening a case.", "translated");
        assert!(error_text(&Error::internal("boom"), Lang::En).is_none());
    }

    #[test]
    fn seeds() {
        assert_eq!(clean_seed("  pizza  "), Some("pizza".into()));
        assert_eq!(clean_seed("ma graine"), Some("ma-graine".into()));
        assert_eq!(clean_seed("é"), None);
        assert_eq!(clean_seed(""), None);
        assert_eq!(clean_seed(&"a".repeat(65)), None);
    }
}
