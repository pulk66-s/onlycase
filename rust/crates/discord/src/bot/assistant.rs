//! The assistant on Discord: `/ask` (`/question` in French; only the asker sees the answer), a mention of the bot in a
//! channel (public answer, never about anyone's account), and a first answer in each new ticket while the team comes.
//! Each answer says that an AI wrote it. Closed while the flag `discordAssistant` is off or `ANTHROPIC_API_KEY` is
//! missing.

use std::sync::{Arc, Mutex};

use platform::{Flag, Platform};
use poise::serenity_prelude as serenity;
use poise::CreateReply;
use serenity::{ChannelId, CreateAllowedMentions, CreateEmbed, CreateEmbedAuthor, CreateEmbedFooter, CreateMessage, Mentionable, Message, MessageId, User};

use super::brand::{self, Tone};
use super::commands::{lang_of, Category};
use super::setup::{Chan, Setup};
use super::{Context, Data, Error};
use crate::assistant::claude::{Ask, Assistant, Outcome};
use crate::assistant::prompt::{self, Place, Turn};
use crate::assistant::quota::{Limits, Quota, Verdict};
use crate::assistant::reply;
use crate::config::Config;
use crate::lang::{both, Lang};
use crate::store;

/// Earlier messages of a reply chain given to Claude.
const MAX_HISTORY: usize = 6;

/// How a text is shown: to one member in their language, or to everyone in English with the French under it.
#[derive(Debug, Clone, Copy)]
enum Audience {
    One(Lang),
    All,
}

impl Audience {
    fn say(self, en: &str, fr: &str) -> String {
        match self {
            Audience::One(l) => l.pick(en, fr).to_string(),
            Audience::All => both(en, fr),
        }
    }
}

/// The assistant and its quotas, shared with the tasks that answer tickets.
pub struct Service {
    assistant: Option<Assistant>,
    quota: Mutex<Quota>,
    platform: Arc<Platform>,
    config: Arc<Config>,
}

impl Service {
    pub fn new(platform: Arc<Platform>, config: Arc<Config>) -> Self {
        let assistant = config.anthropic_key.as_deref().and_then(|key| match Assistant::new(key, &config.assistant_model, platform.clone(), config.clone()) {
            Ok(a) => Some(a),
            Err(e) => {
                tracing::warn!("assistant: {e}");
                None
            }
        });
        if assistant.is_none() {
            tracing::info!("assistant: no ANTHROPIC_API_KEY, the assistant stays closed");
        }
        Self { assistant, quota: Mutex::new(Quota::new(Limits::new(config.assistant_daily))), platform, config }
    }

    /// The assistant, if it is open now.
    async fn open(&self) -> Option<&Assistant> {
        let a = self.assistant.as_ref()?;
        match self.platform.flags.is_enabled(Flag::DiscordAssistant).await {
            Ok(true) => Some(a),
            Ok(false) => None,
            Err(e) => {
                tracing::warn!("assistant flag: {e}");
                None
            }
        }
    }

    fn now(&self) -> i64 {
        self.platform.clock.now().and_utc().timestamp()
    }

    /// Asks within the quotas. `Err` holds the sentence to show instead of an answer.
    async fn ask(&self, a: &Assistant, ask: Ask, to: Audience) -> Result<Outcome, String> {
        let verdict = self.quota.lock().unwrap().take(&ask.discord_id, self.now());
        match verdict {
            Verdict::Ok => {}
            Verdict::Wait(s) => {
                let m = (s + 59) / 60;
                return Err(to.say(&format!("That's a lot of questions at once: try again in {m} min."), &format!("Tu m'as posé beaucoup de questions d'un coup : réessaie dans {m} min.")));
            }
            Verdict::MemberDay => {
                return Err(to.say(
                    "You've reached your questions for today. For more, **/ticket** puts you in touch with the team.",
                    "Tu as atteint ton nombre de questions pour aujourd'hui. Pour la suite, **/ticket** te met en contact avec l'équipe.",
                ))
            }
            Verdict::ServerDay => {
                return Err(to.say(
                    "I've answered a lot of questions today and I'm taking a break until tomorrow. Meanwhile, **/ticket** puts you in touch with the team.",
                    "J'ai répondu à beaucoup de questions aujourd'hui et je fais une pause jusqu'à demain. En attendant, **/ticket** te met en contact avec l'équipe.",
                ))
            }
        }
        let place = place_kind(&ask.place);
        let outcome = a.answer(&ask).await;
        // The log never holds the question nor the answer: only where, and which tools ran.
        match &outcome {
            Outcome::Answer { tools, .. } => tracing::info!("assistant: answered ({place}, tools {tools:?})"),
            Outcome::Declined => tracing::info!("assistant: declined ({place})"),
            Outcome::Failed(why) => {
                tracing::warn!("assistant: no answer ({place}): {why}");
                self.quota.lock().unwrap().give_back(&ask.discord_id);
            }
        }
        Ok(outcome)
    }

    /// The answer as an embed, or what to say instead.
    fn embed(&self, outcome: Result<Outcome, String>, to: Audience) -> CreateEmbed {
        match outcome {
            Ok(Outcome::Answer { text, .. }) => brand::card_for(&self.config, brand::ACCENT)
                .author(CreateEmbedAuthor::new(to.say("OnlyCase assistant", "Assistant OnlyCase").replace('\n', " ")).icon_url(format!("{}/icon", self.config.app_url)))
                .description(text)
                .footer(CreateEmbedFooter::new(match to {
                    Audience::One(l) => l.pick("Written by an AI: it can be wrong. A human? /ticket", "Écrit par une IA : elle peut se tromper. Un humain ? /ticket"),
                    Audience::All => "Written by an AI: it can be wrong · Écrit par une IA : elle peut se tromper · /ticket",
                })),
            Ok(Outcome::Declined) => brand::note(
                Tone::No,
                to.say("I can't answer that. If you need help, **/ticket** puts you in touch with the team.", "Je ne peux pas répondre à ça. Si tu as besoin d'aide, **/ticket** te met en contact avec l'équipe."),
            ),
            Ok(Outcome::Failed(_)) => brand::note(
                Tone::No,
                to.say("I can't answer right now. Try again in a moment, or open a **/ticket**.", "Je n'arrive pas à répondre pour le moment. Réessaie dans un instant, ou ouvre un **/ticket**."),
            ),
            Err(why) => brand::note(Tone::No, why),
        }
    }
}

fn place_kind(p: &Place) -> &'static str {
    match p {
        Place::Command => "command",
        Place::Channel { .. } => "channel",
        Place::Ticket { .. } => "ticket",
    }
}

/// The server as the assistant sees it: what each channel is for, with its mention.
pub fn server_map(s: &Setup) -> String {
    let channels: Vec<(&str, String)> = [
        (Chan::Rules, "the server rules"),
        (Chan::RolesPicker, "pick one's notifications (announcements, devlog, status, events)"),
        (Chan::Announcements, "official announcements"),
        (Chan::Devlog, "what the team just shipped"),
        (Chan::Status, "the site's status, updated on its own"),
        (Chan::Faq, "frequently asked questions"),
        (Chan::General, "chat between linked members (English)"),
        (Chan::French, "chat in French"),
        (Chan::Introductions, "introduce oneself"),
        (Chan::Suggestions, "forum of ideas and bugs, with votes"),
        (Chan::Support, "open a ticket (a private thread with the team)"),
        (Chan::Commands, "type the bot's commands"),
        (Chan::Games, "the other bots' games"),
    ]
    .into_iter()
    .map(|(c, what)| (what, s.mention(c)))
    .collect();
    prompt::server(&channels)
}

/* ---------- /ask ---------- */

/// Ask the OnlyCase assistant a question (only you see the answer).
#[poise::command(
    slash_command,
    guild_only,
    ephemeral,
    name_localized("fr", "question"),
    description_localized("fr", "Pose une question à l'assistant d'OnlyCase (toi seul vois la réponse).")
)]
pub async fn ask(
    ctx: Context<'_>,
    #[description = "Your question about OnlyCase or the server"]
    #[name_localized("fr", "texte")]
    #[description_localized("fr", "Ta question sur OnlyCase ou le serveur")]
    #[max_length = 600]
    question: String,
) -> Result<(), Error> {
    let lang = lang_of(&ctx);
    let to = Audience::One(lang);
    let data: &Data = ctx.data();
    let svc = &data.assistant;
    let Some(a) = svc.open().await else {
        let msg = to.say("The assistant isn't open yet: it's coming soon! Meanwhile, **/ticket** puts you in touch with the team.", "L'assistant n'est pas encore ouvert : il arrive bientôt ! En attendant, **/ticket** te met en contact avec l'équipe.");
        ctx.send(brand::reply(Tone::Info, msg)).await?;
        return Ok(());
    };
    let question = question.trim().to_string();
    if question.chars().count() < 3 {
        ctx.send(brand::reply(Tone::No, to.say("Write your question in a few words.", "Écris ta question en quelques mots."))).await?;
        return Ok(());
    }
    ctx.defer_ephemeral().await?;
    let server = server_map(&*data.setup.read().await);
    let me = ctx.author();
    let asker = ctx.author_member().await.map(|m| m.display_name().to_string()).unwrap_or_else(|| me.display_name().to_string());
    let ask = Ask { discord_id: me.id.to_string(), asker, place: Place::Command, history: vec![], question: question.clone(), lang, server };
    let outcome = svc.ask(a, ask, to).await;
    let e = svc.embed(outcome, to).field(to.say("Your question", "Ta question"), clip(&question, 1000), false);
    ctx.send(CreateReply::default().embed(e).ephemeral(true)).await?;
    Ok(())
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        s.chars().take(n - 1).collect::<String>() + "…"
    }
}

/* ---------- Mentions ---------- */

/// The text of one message of a reply chain, as the assistant reads it: the bot's answer (its embed), or what a member
/// wrote to the bot (Discord gives the bot the text of the messages that mention it, and of no other).
fn turn_of(m: &Message, bot: serenity::UserId) -> Option<Turn> {
    if m.author.id == bot {
        let text = m.embeds.first()?.description.clone()?;
        Some(Turn { from_bot: true, text })
    } else {
        let text = reply::question_text(&m.content, bot.get());
        (!text.is_empty()).then_some(Turn { from_bot: false, text })
    }
}

/// The reply chain above `m`, oldest first.
async fn history(ctx: &serenity::Context, m: &Message, bot: serenity::UserId) -> Vec<Turn> {
    let mut turns = Vec::new();
    let mut next: Option<Message> = m.referenced_message.as_deref().cloned();
    while let Some(prev) = next.take() {
        if turns.len() >= MAX_HISTORY {
            break;
        }
        if let Some(t) = turn_of(&prev, bot) {
            turns.push(t);
        }
        next = match prev.message_reference.as_ref().and_then(|r| r.message_id) {
            Some(id) => fetch(ctx, prev.channel_id, id).await,
            None => None,
        };
    }
    turns.reverse();
    turns
}

async fn fetch(ctx: &serenity::Context, channel: ChannelId, id: MessageId) -> Option<Message> {
    channel.message(&ctx.http, id).await.ok()
}

/// A member mentioned the bot: answer them in place, in a reply. Nothing while the assistant is closed (a mention is
/// not always a question for the bot).
pub async fn on_mention(ctx: &serenity::Context, data: &Data, m: &Message) -> Result<(), Error> {
    let bot = ctx.cache.current_user().id;
    if m.author.bot || !m.mentions_user_id(bot) {
        return Ok(());
    }
    let svc = &data.assistant;
    let Some(a) = svc.open().await else { return Ok(()) };
    let question = reply::question_text(&m.content, bot.get());
    let answer = |e: CreateEmbed| CreateMessage::new().embed(e).reference_message(m).allowed_mentions(CreateAllowedMentions::new());
    // A ticket is private (the member and the team): their account may be read there.
    let ticket = store::ticket_by_thread(&data.platform, &m.channel_id.to_string()).await?;
    let (place, to, lang) = match ticket {
        // The ticket does not keep its language: the bot's own lines in both, Claude in the language of the question.
        Some(t) => (Place::Ticket { category: category_label(&t.category, Lang::En), subject: t.subject }, Audience::All, Lang::En),
        None => (Place::Channel { name: channel_name(ctx, m.channel_id).await }, Audience::All, Lang::En),
    };
    if question.chars().count() < 3 {
        let hint = to.say("Yes? Ask me your question in the same message, e.g. “@OnlyCase how do shards work?”", "Oui ? Pose-moi ta question dans le même message, par exemple : « @OnlyCase comment marchent les éclats ? »");
        m.channel_id.send_message(&ctx.http, answer(brand::note(Tone::Info, hint))).await?;
        return Ok(());
    }
    let _typing = m.channel_id.start_typing(&ctx.http);
    let history = history(ctx, m, bot).await;
    let server = server_map(&*data.setup.read().await);
    let asker = m.member.as_ref().and_then(|mm| mm.nick.clone()).unwrap_or_else(|| m.author.display_name().to_string());
    let ask = Ask { discord_id: m.author.id.to_string(), asker, place, history, question, lang, server };
    let outcome = svc.ask(a, ask, to).await;
    m.channel_id.send_message(&ctx.http, answer(svc.embed(outcome, to))).await?;
    Ok(())
}

async fn channel_name(ctx: &serenity::Context, id: ChannelId) -> String {
    match id.to_channel(&ctx.http).await {
        Ok(serenity::Channel::Guild(c)) => c.name,
        _ => "channel".into(),
    }
}

fn category_label(code: &str, lang: Lang) -> String {
    Category::from_code(code).map_or_else(|| lang.pick("Something else", "Autre chose"), |c| c.label(lang)).to_string()
}

/* ---------- Tickets ---------- */

/// A first answer in a new ticket, while the team comes. Not for a report about someone: that is for the team alone.
#[allow(clippy::too_many_arguments)]
pub fn first_answer(ctx: serenity::Context, svc: Arc<Service>, server: String, thread: ChannelId, me: User, category: Category, subject: String, lang: Lang) {
    if category == Category::Report {
        return;
    }
    tokio::spawn(async move {
        let Some(a) = svc.open().await else { return };
        let to = Audience::One(lang);
        let _typing = thread.start_typing(&ctx.http);
        let ask = Ask {
            discord_id: me.id.to_string(),
            asker: me.display_name().to_string(),
            place: Place::Ticket { category: category.label(lang).to_string(), subject: subject.clone() },
            history: vec![],
            question: subject,
            lang,
            server,
        };
        // Within the quotas, but quietly: the ticket is open anyway and the team answers.
        let Ok(Outcome::Answer { text, .. }) = svc.ask(a, ask, to).await else { return };
        let e = svc.embed(Ok(Outcome::Answer { text, tools: vec![] }), to).title(lang.pick("While the team comes", "En attendant l'équipe")).footer(CreateEmbedFooter::new(lang.pick(
            "Automatic answer written by an AI: it can be wrong. The team answers you here. Mention me to talk to me again.",
            "Réponse automatique écrite par une IA : elle peut se tromper. L'équipe te répond ici. Mentionne-moi pour me reparler.",
        )));
        let msg = CreateMessage::new().content(me.id.mention().to_string()).embed(e).allowed_mentions(CreateAllowedMentions::new());
        if let Err(e) = thread.send_message(&ctx.http, msg).await {
            tracing::warn!("assistant in ticket: {e}");
        }
    });
}
