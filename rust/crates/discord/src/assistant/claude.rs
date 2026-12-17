//! The call to Claude: the fixed prompt (rules, help guide, server), the question, and a short loop for the read-only
//! tools (the asker's own account and quests, only in private; the site's status). Nothing here writes anywhere.

use std::sync::Arc;
use std::time::Duration;

use anthropic::types::beta::messages::{
    BetaCacheControlEphemeral, BetaContentBlock, BetaEffortLevel, BetaFallbacksParam, BetaMessageParam, BetaOutputConfig, BetaStopReason,
    BetaTextBlockParam, BetaTool, BetaToolResultBlockParam, BetaToolUseBlock, MessageCreateParams,
};
use anthropic::Client;
use platform::{Flag, Platform};
use serde::Deserialize;
use serde_json::json;

use super::knowledge::{self, FlagState};
use super::prompt::{self, Place, Turn};
use super::reply;
use crate::config::Config;
use crate::health::Health;
use crate::lang::Lang;
use crate::{roles, store};

/// The default model: `DISCORD_ASSISTANT_MODEL` changes it.
pub const DEFAULT_MODEL: &str = "claude-opus-5-5";
/// Tool rounds before giving up (the tools are few and cheap: two are plenty).
const MAX_ROUNDS: usize = 4;
/// Where the #statut job keeps the site's health (`bot::panels::HEALTH_KEY`).
pub const HEALTH_KEY: &str = "health";

/// A question to answer.
#[derive(Debug, Clone)]
pub struct Ask {
    pub discord_id: String,
    /// Display name on the server.
    pub asker: String,
    pub place: Place,
    /// The reply chain before the question, oldest first.
    pub history: Vec<Turn>,
    pub question: String,
    /// The asker's Discord language (English when unknown): the guide given to Claude, and the fallback language.
    pub lang: Lang,
    /// `prompt::server`, built from the channels the bot created.
    pub server: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The answer, ready to post, and the tools it used (for the log).
    Answer { text: String, tools: Vec<String> },
    /// Claude declined (a safety refusal).
    Declined,
    /// No answer: the API failed, or the answer was cut or never came.
    Failed(String),
}

pub struct Assistant {
    client: Client,
    model: String,
    platform: Arc<Platform>,
    config: Arc<Config>,
}

/// Tools without input.
#[derive(Deserialize, schemars::JsonSchema)]
struct NoInput {}

fn tools() -> Vec<BetaTool> {
    vec![
        BetaTool::strict_for_type::<NoInput>("my_account").description(
            "The OnlyCase account linked to the asker's Discord account: username, what is missing for the Member role \
             (verified e-mail, 18+ box, verified age, account in good standing), the roles it should have, beta points and level. \
             Private conversations only (/ask, ticket): in public the tool refuses.",
        ),
        BetaTool::strict_for_type::<NoInput>("my_quests").description(
            "The asker's beta quests of the day and of the week (progress, points, claimed or not), their level, rank and quest \
             streak. Private conversations only, and only while quests are live.",
        ),
        BetaTool::strict_for_type::<NoInput>("site_status").description(
            "Whether onlycase.fr answers right now, from the check the bot runs every minute (the same as the status channel).",
        ),
    ]
}

/// The flags as the site sees them: rows of `FeatureFlag`, defaults for the others.
pub async fn flag_state(p: &Platform) -> Result<FlagState, platform::Error> {
    let rows = store::flag_rows(p).await?;
    Ok(crate::flags_watch::snapshot(&rows).into_iter().collect())
}

impl Assistant {
    pub fn new(api_key: &str, model: &str, platform: Arc<Platform>, config: Arc<Config>) -> Result<Self, anthropic::ConfigError> {
        let client = Client::builder().api_key(api_key).timeout(Duration::from_secs(90)).max_retries(2).build()?;
        Ok(Self { client, model: model.to_string(), platform, config })
    }

    /// The fixed part of the prompt: rules, then the guide as the flags show it, then the server. Changes only when a
    /// flag does, so the API serves it from its cache the rest of the time.
    fn system(&self, flags: &FlagState, server: &str, lang: Lang) -> Vec<BetaTextBlockParam> {
        let guide = knowledge::render(&knowledge::pages(lang), flags, &self.config.help_url(lang));
        vec![
            BetaTextBlockParam::new(prompt::RULES),
            BetaTextBlockParam::new(format!("# The site's help guide (what is live today, in {})\n\n{guide}\n{server}", lang.pick("English", "French")))
                .cache_control(BetaCacheControlEphemeral::new()),
        ]
    }

    pub async fn answer(&self, ask: &Ask) -> Outcome {
        match self.run(ask).await {
            Ok(o) => o,
            Err(e) => Outcome::Failed(e.to_string()),
        }
    }

    async fn run(&self, ask: &Ask) -> Result<Outcome, Box<dyn std::error::Error + Send + Sync>> {
        let flags = flag_state(&self.platform).await?;
        let linked = store::linked_by_discord(&self.platform, &ask.discord_id).await?;
        let mut messages: Vec<BetaMessageParam> = Vec::new();
        // The API wants the user to speak first: a chain that starts with an answer of the bot gets a stand-in question.
        if ask.history.first().is_some_and(|t| t.from_bot) {
            messages.push(BetaMessageParam::user("(earlier question)"));
        }
        for t in &ask.history {
            messages.push(if t.from_bot { BetaMessageParam::assistant(t.text.clone()) } else { BetaMessageParam::user(t.text.clone()) });
        }
        let context = prompt::context(&ask.place, &ask.asker, ask.lang, linked.as_ref().map(|l| l.username.as_str()));
        messages.push(BetaMessageParam::user(format!("{context}\n\n{}", ask.question)));

        let mut params = MessageCreateParams::new(self.model.clone(), messages, 8000)
            .system(self.system(&flags, &ask.server, ask.lang))
            .output_config(BetaOutputConfig::new().effort(BetaEffortLevel::Low))
            .add_beta("server-side-fallback-2026-07-01")
            .fallbacks(BetaFallbacksParam::Default);
        for t in tools() {
            params = params.add_tool(t);
        }

        let mut used = Vec::new();
        for _ in 0..MAX_ROUNDS {
            let mut reply = self.client.beta().messages().create(&params).await?;
            // After a fallback, what came before its block is the declining model's: keep only what follows it.
            if let Some(i) = reply.content.iter().rposition(|b| b.kind() == "fallback") {
                reply.content.drain(..i);
            }
            reply.content.retain(|b| !matches!(b, BetaContentBlock::Text(t) if t.text.is_empty()));
            match reply.stop_reason {
                Some(BetaStopReason::ToolUse) => {
                    let mut results = Vec::new();
                    for call in reply.tool_uses() {
                        used.push(call.name.clone());
                        results.push(self.run_tool(call, &ask.place, linked.as_ref(), &flags).await);
                    }
                    params = params.add_message(reply).add_message(BetaMessageParam::user(results));
                }
                Some(BetaStopReason::PauseTurn) => params = params.add_message(reply),
                Some(BetaStopReason::EndTurn) | Some(BetaStopReason::StopSequence) => {
                    let text = reply::finish(&reply.text(), &self.config.site_host());
                    return Ok(if text.is_empty() { Outcome::Failed("empty answer".into()) } else { Outcome::Answer { text, tools: used } });
                }
                Some(BetaStopReason::Refusal) => return Ok(Outcome::Declined),
                other => return Ok(Outcome::Failed(format!("stopped: {other:?}"))),
            }
        }
        Ok(Outcome::Failed("too many tool rounds".into()))
    }

    async fn run_tool(&self, call: &BetaToolUseBlock, place: &Place, linked: Option<&store::Linked>, flags: &FlagState) -> BetaToolResultBlockParam {
        match self.tool(&call.name, place, linked, flags).await {
            Ok(v) => call.result(v.to_string()),
            Err(why) => call.error_result(why),
        }
    }

    /// Runs one tool for the asker (`linked`, their linked account if any). Read-only; `Err` is what Claude is told.
    pub async fn tool(&self, name: &str, place: &Place, linked: Option<&store::Linked>, flags: &FlagState) -> Result<serde_json::Value, String> {
        let on = |k: &str| flags.get(k).copied().unwrap_or(false);
        match name {
            "my_account" | "my_quests" if !place.private() => {
                Err("Public conversation: no account data here. Suggest asking you with /ask instead.".into())
            }
            "my_account" => match linked {
                None => Ok(json!({ "linked": false, "how": "Type /link on the server, then confirm on the site while signed in." })),
                Some(l) => self.account(l).await.map_err(|e| e.to_string()),
            },
            "my_quests" if !(on(Flag::BetaScore.key()) && on(Flag::Quests.key())) => Err("Quests are not live at the moment.".into()),
            "my_quests" => match linked {
                None => Err("Discord account not linked: they must type /link first.".into()),
                Some(l) => self.quests(&l.user_id).await.map_err(|e| e.to_string()),
            },
            "site_status" => self.site_status().await.map_err(|e| e.to_string()),
            other => Err(format!("Unknown tool: {other}")),
        }
    }

    async fn account(&self, l: &store::Linked) -> Result<serde_json::Value, platform::Error> {
        let rules = store::role_rules(&self.platform).await?;
        let a = &l.state;
        let mut missing = Vec::new();
        if a.deleted {
            missing.push("account closed on the site");
        }
        if a.banned {
            missing.push("account suspended on the site (see the e-mail they got, or open a ticket)");
        }
        if !a.email_verified {
            missing.push("e-mail address not verified yet (link e-mailed at sign-up)");
        }
        if !a.adult_declared {
            missing.push("the “I am 18 or older” box not ticked yet on the site");
        }
        if rules.age_verification && !a.age_verified {
            missing.push("age not verified yet on the site");
        }
        let roles: Vec<String> = roles::desired(a, rules).into_iter().map(|r| r.name()).collect();
        let level = engagement::rules::quests::level_of(a.beta_points.max(0));
        Ok(json!({
            "linked": true,
            "onlycase_username": l.username,
            "missing_for_member_role": missing,
            "roles_due_on_discord": roles,
            "verified_creator": a.verified_creator,
            "beta_points": a.beta_points,
            "beta_level": { "level": level.level, "title": level.title },
            "note": "Roles are updated at linking, then every 10 minutes.",
        }))
    }

    async fn quests(&self, user_id: &str) -> Result<serde_json::Value, platform::Error> {
        let b = engagement::quests::quest_board(&self.platform, user_id).await?;
        let list = |qs: &[engagement::quests::QuestState]| -> Vec<serde_json::Value> {
            qs.iter().map(|q| json!({ "quest": q.title, "progress": format!("{}/{}", q.progress, q.target), "points": q.points, "done": q.done, "claimed": q.claimed })).collect()
        };
        Ok(json!({
            "points": b.points,
            "level": { "level": b.level.level, "title": b.level.title, "next_level_at": b.level.to },
            "rank": b.rank,
            "participants": b.participants,
            "quest_streak_days": b.streak.days,
            "to_claim": b.claimable,
            "daily": list(&b.daily.quests),
            "daily_ends_at": b.daily.ends_at,
            "weekly": list(&b.weekly.quests),
            "weekly_ends_at": b.weekly.ends_at,
            "where": "On the site, the beta points menu at the top of the screen: finished quests are claimed there.",
        }))
    }

    async fn site_status(&self) -> Result<serde_json::Value, platform::Error> {
        let h: Health = store::get_state(&self.platform, HEALTH_KEY).await?.unwrap_or_default();
        Ok(match h.incident_since {
            Some(since) => json!({ "up": false, "down_since": format!("<t:{since}:R>") }),
            None => json!({ "up": true }),
        })
    }
}
