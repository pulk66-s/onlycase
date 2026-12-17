//! The panels: the message at the top of each public channel (banner, embeds, buttons). Posted once, then edited in
//! place when their text or image changes (fingerprints in `DiscordState` "panels"), so a deploy never duplicates them.
//! Their buttons and menu are handled here too.

use std::collections::BTreeMap;

use poise::serenity_prelude as serenity;
use serde::{Deserialize, Serialize};
use serenity::{
    ButtonStyle, ComponentInteraction, ComponentInteractionDataKind, CreateActionRow,
    CreateAllowedMentions, CreateButton, CreateEmbed, CreateInputText, CreateInteractionResponse,
    CreateInteractionResponseFollowup, CreateInteractionResponseMessage, CreateMessage,
    CreateModal, CreateSelectMenu, CreateSelectMenuKind, CreateSelectMenuOption, EditAttachments,
    EditMessage, InputTextStyle, ModalInteraction, ReactionType,
};

use super::brand::{self, Image, Tone};
use super::commands::{self, Category};
use super::setup::{Chan, Extra, Setup};
use super::{Data, Error};
use crate::config::Config;
use crate::health::Health;
use crate::lang::Lang;
use crate::store;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Panel {
    Welcome,
    Rules,
    Roles,
    Announcements,
    Devlog,
    Status,
    Faq,
    Support,
    Commands,
}

impl Panel {
    pub const ALL: [Panel; 9] = [
        Panel::Welcome,
        Panel::Rules,
        Panel::Roles,
        Panel::Announcements,
        Panel::Devlog,
        Panel::Status,
        Panel::Faq,
        Panel::Support,
        Panel::Commands,
    ];

    fn chan(self) -> Chan {
        match self {
            Panel::Welcome => Chan::Welcome,
            Panel::Rules => Chan::Rules,
            Panel::Announcements => Chan::Announcements,
            Panel::Devlog => Chan::Devlog,
            Panel::Status => Chan::Status,
            Panel::Faq => Chan::Faq,
            Panel::Support => Chan::Support,
            Panel::Roles => Chan::RolesPicker,
            Panel::Commands => Chan::Commands,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Panel::Faq => "FAQ",
            p => p.code(),
        }
    }
}

/// Where a panel was posted and what it showed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Posted {
    channel: u64,
    message: u64,
    image: String,
    body: String,
}

const KEY: &str = "panels";
pub const HEALTH_KEY: &str = "health";

struct View {
    image: Image,
    embeds: Vec<CreateEmbed>,
    components: Vec<CreateActionRow>,
}

const LINK: &str = "panel:link";
const ACCOUNT: &str = "panel:account";
const TICKET: &str = "panel:ticket";
const ROLE: &str = "panel:role:";
/// « 🇫🇷 Français » under a panel: its French version, for whoever clicks.
const FRENCH: &str = "panel:fr:";

impl Panel {
    fn code(self) -> &'static str {
        match self {
            Panel::Welcome => "welcome",
            Panel::Rules => "rules",
            Panel::Roles => "roles",
            Panel::Announcements => "announcements",
            Panel::Devlog => "devlog",
            Panel::Status => "status",
            Panel::Faq => "faq",
            Panel::Support => "support",
            Panel::Commands => "commands",
        }
    }

    fn from_code(code: &str) -> Option<Panel> {
        Panel::ALL.into_iter().find(|p| p.code() == code)
    }
}

/// The posted panel: English, plus the « 🇫🇷 Français » button (in the last row of buttons if there is room).
fn public_view(p: Panel, config: &Config, s: &Setup, health: &Health) -> View {
    let mut v = view(p, Lang::En, config, s, health);
    let french = CreateButton::new(format!("{FRENCH}{}", p.code())).label("Français").emoji(ReactionType::Unicode("🇫🇷".into())).style(ButtonStyle::Secondary);
    match v.components.last_mut() {
        Some(CreateActionRow::Buttons(b)) if b.len() < 5 => b.push(french),
        _ => v.components.push(CreateActionRow::Buttons(vec![french])),
    }
    v
}

fn view(p: Panel, lang: Lang, config: &Config, s: &Setup, health: &Health) -> View {
    let app = &config.app_url;
    let help = config.help_url(lang);
    let m = |c| s.mention(c);
    let t = |en: &'static str, fr: &'static str| lang.pick(en, fr);
    let link_buttons = || {
        vec![
            CreateButton::new(LINK).label(t("Link my account", "Relier mon compte")).emoji('🔗').style(ButtonStyle::Primary),
            CreateButton::new(ACCOUNT).label(t("My account", "Mon compte")).emoji('👤').style(ButtonStyle::Secondary),
        ]
    };
    match p {
        Panel::Welcome => View {
            image: brand::HEADER_WELCOME,
            embeds: vec![brand::card_for(config, brand::ACCENT)
                .title(t("Welcome to the official OnlyCase server 👋", "Bienvenue sur le serveur officiel d'OnlyCase 👋"))
                .description(t(
                    "OnlyCase is the app where creators publish **photo collections**: you open cases to collect them, from *Common* to \
                     *Legendary*, and trade them.\n\nHere, we follow what's new as it happens, help each other and look behind the scenes \
                     of the project.",
                    "OnlyCase, c'est l'app où des créateurs publient des **collections de photos** : on ouvre des caisses pour les \
                     collectionner, de *Commune* à *Légendaire*, et on les échange.\n\nIci, on suit les nouveautés en direct, on s'entraide \
                     et on découvre les coulisses du projet.",
                ))
                .field(
                    t("🧭 Where to start", "🧭 Par où commencer"),
                    match lang {
                        Lang::En => format!("**1.** Read {}\n**2.** Link your OnlyCase account with the button below\n**3.** Come and say hi in {}", m(Chan::Rules), m(Chan::General)),
                        Lang::Fr => format!("**1.** Lis {}\n**2.** Relie ton compte OnlyCase avec le bouton ci-dessous\n**3.** Viens dire bonjour dans {}", m(Chan::Rules), m(Chan::French)),
                    },
                    false,
                )
                .field(
                    t("📌 The channels", "📌 Les salons"),
                    match lang {
                        Lang::En => format!(
                            "{} your notifications\n{} what's new · {} behind the scenes · {} is the site up\n{} frequent questions\n{} introduce yourself · {} your ideas · {} off-topic\n{} chat in French\n{} the bots' commands and games\n{} help from the team",
                            m(Chan::RolesPicker), m(Chan::Announcements), m(Chan::Devlog), m(Chan::Status), m(Chan::Faq), m(Chan::Introductions), m(Chan::Suggestions), m(Chan::Lounge), m(Chan::French), m(Chan::Commands), m(Chan::Support)
                        ),
                        Lang::Fr => format!(
                            "{} tes notifications\n{} les nouveautés · {} les coulisses · {} la disponibilité du site\n{} les questions fréquentes\n{} présente-toi · {} tes idées · {} hors sujet\n{} on parle français ici (le reste du serveur est en anglais)\n{} les commandes et les jeux des bots\n{} l'aide de l'équipe, en français si tu veux",
                            m(Chan::RolesPicker), m(Chan::Announcements), m(Chan::Devlog), m(Chan::Status), m(Chan::Faq), m(Chan::Introductions), m(Chan::Suggestions), m(Chan::Lounge), m(Chan::French), m(Chan::Commands), m(Chan::Support)
                        ),
                    },
                    false,
                )
                .field(
                    t("🔞 Good to know", "🔞 Bon à savoir"),
                    t(
                        "The server is open to everyone (13 and up, like Discord), but the OnlyCase site is for **adults (18+)** only: no photo of the site is ever shared here.",
                        "Le serveur est ouvert à tous (dès 13 ans, comme Discord), mais le site OnlyCase est réservé aux **18 ans et plus** : aucune photo du site n'est partagée ici.",
                    ),
                    false,
                )],
            components: vec![CreateActionRow::Buttons({
                let mut b = link_buttons();
                b.push(CreateButton::new_link(app).label("onlycase.fr").emoji('🌐'));
                b
            })],
        },
        Panel::Rules => View {
            image: brand::HEADER_RULES,
            embeds: vec![brand::card_for(config, brand::GOLD)
                .title(t("📜 The server rules", "📜 Les règles du serveur"))
                .description(t(
                    "By staying here, you accept these rules and [Discord's Terms of Service](https://discord.com/terms). They apply everywhere: channels, threads, voice, nicknames and profile pictures.",
                    "En restant ici, tu acceptes ces règles et les [conditions d'utilisation de Discord](https://discord.com/terms). Elles valent partout : salons, fils, vocal, pseudos et photos de profil.",
                ))
                .field(t("1 · 🤝 Respect", "1 · 🤝 Respect"), t("No insults, harassment, discrimination or provocation. Criticise ideas, not people.", "Pas d'insulte, de harcèlement, de discrimination ni de provocation. On critique les idées, pas les personnes."), false)
                .field(
                    t("2 · 🧒 A server for all ages", "2 · 🧒 Un serveur tout public"),
                    t(
                        "The server is open from 13: no sexual, shocking or violent content, and **no photo or screenshot of the OnlyCase site** (adults only).",
                        "Le serveur est ouvert dès 13 ans : aucun contenu sexuel, choquant ou violent, et **aucune photo ni capture du site OnlyCase** (réservé aux 18 ans et plus).",
                    ),
                    false,
                )
                .field(
                    t("3 · 💸 No money here", "3 · 💸 Pas d'argent ici"),
                    t(
                        "No buying, selling, trading or gifting outside the site: accounts, cases, photos, codes. It all happens on OnlyCase, with its protections.",
                        "Aucun achat, vente, échange ou don en dehors du site : comptes, caisses, photos, codes. Tout se passe sur OnlyCase, avec ses protections.",
                    ),
                    false,
                )
                .field(
                    t("4 · 📢 No spam or ads", "4 · 📢 Pas de spam ni de pub"),
                    t("No flooding, mass mentions, invite links or promotion without the team's OK.", "Pas de flood, de mentions en masse, de lien d'invitation ou de promotion sans l'accord de l'équipe."),
                    false,
                )
                .field(
                    t("5 · 🔐 Your safety first", "5 · 🔐 Ta sécurité d'abord"),
                    t(
                        "Never share your password, a sign-in code or payment details. The team will **never** ask for them, not even in a private message.",
                        "Ne partage jamais ton mot de passe, un code de connexion ou des données de paiement. L'équipe ne te les demandera **jamais**, même en message privé.",
                    ),
                    false,
                )
                .field(
                    t("6 · 🐞 Bugs and flaws", "6 · 🐞 Bugs et failles"),
                    match lang {
                        Lang::En => format!("A bug or a security flaw? Report it in {} rather than exploiting or publishing it.", m(Chan::Support)),
                        Lang::Fr => format!("Un bug ou une faille ? Signale-le dans {} plutôt que de l'exploiter ou de le publier.", m(Chan::Support)),
                    },
                    false,
                )
                .field(
                    t("7 · 🌍 English and French", "7 · 🌍 Anglais et français"),
                    match lang {
                        Lang::En => format!("The server speaks English; French is welcome in {} and in your tickets.", m(Chan::French)),
                        Lang::Fr => format!("Le serveur parle anglais ; le français est le bienvenu dans {} et dans tes tickets.", m(Chan::French)),
                    },
                    false,
                )
                .field(
                    t("8 · 🛡️ Moderation", "8 · 🛡️ La modération"),
                    t(
                        "The team may warn, time out or ban depending on how serious it is. To contest a decision, open a ticket, calmly.",
                        "L'équipe peut avertir, exclure ou bannir selon la gravité. Pour contester une décision, ouvre un ticket, calmement.",
                    ),
                    false,
                )],
            components: vec![],
        },
        Panel::Announcements => View {
            image: brand::HEADER_ANNOUNCEMENTS,
            embeds: vec![brand::card_for(config, brand::GOLD).title(t("📣 Announcements", "📣 Les annonces")).description(match lang {
                Lang::En => format!(
                    "Every new OnlyCase feature lands here as soon as it's available to all.\n\n🔔 Pick « Announcements » in {} to get a mention, or click the channel's name → **Notification Settings** → *All Messages*.",
                    m(Chan::RolesPicker)
                ),
                Lang::Fr => format!(
                    "Chaque nouveauté d'OnlyCase arrive ici dès qu'elle est disponible pour tous, en anglais avec le français en dessous.\n\n🔔 Choisis « Annonces » dans {} pour être mentionné, ou clique sur le nom du salon → **Paramètres de notification** → *Tous les messages*.",
                    m(Chan::RolesPicker)
                ),
            })],
            components: vec![],
        },
        Panel::Devlog => View {
            image: brand::HEADER_DEVLOG,
            embeds: vec![brand::card_for(config, brand::DEEP).title(t("🛠️ The devlog", "🛠️ Le devlog")).description(t(
                "Behind the scenes of development: what just shipped, update after update.\n\nSome features ship switched off and are turned on later: they then show up in the announcements.",
                "Les coulisses du développement : ce qui vient d'être livré, au fil des mises à jour.\n\nCertaines nouveautés arrivent d'abord éteintes et s'allument plus tard : elles passent alors dans les annonces.",
            ))],
            components: vec![],
        },
        Panel::Status => {
            let (colour, state) = match (health.incident_since, lang) {
                (Some(since), Lang::En) => (brand::ERR, format!("🔴 **OnlyCase is down** since <t:{since}:R>.\nThe team knows and is on it.")),
                (Some(since), Lang::Fr) => (brand::ERR, format!("🔴 **OnlyCase est inaccessible** depuis <t:{since}:R>.\nL'équipe est prévenue et s'en occupe.")),
                (None, _) => (brand::OK, t("🟢 **Everything is working normally.**", "🟢 **Tout fonctionne normalement.**").to_string()),
            };
            View {
                image: brand::HEADER_STATUS,
                embeds: vec![brand::card_for(config, colour)
                    .title(t("📡 OnlyCase status", "📡 État d'OnlyCase"))
                    .description(state)
                    .field("Site", format!("[{}]({app})", config.site_host()), true)
                    .field(t("Checked", "Vérification"), t("every minute", "toutes les minutes"), true)
                    .field(t("Alert", "Alerte"), t("after 3 failures in a row", "après 3 échecs d'affilée"), true)
                    .field(t("History", "Historique"), t("Outages and recoveries show up below, automatically.", "Les pannes et les retours à la normale s'affichent ci-dessous, automatiquement."), false)],
                components: vec![],
            }
        }
        Panel::Faq => View {
            image: brand::HEADER_FAQ,
            embeds: vec![brand::card_for(config, brand::EPIC)
                .title(t("💡 Frequently asked questions", "💡 Questions fréquentes"))
                .field(
                    t("What is OnlyCase?", "C'est quoi, OnlyCase ?"),
                    t(
                        "An app where creators publish photo collections. You open cases to collect them, from *Common* to *Legendary*, and trade them with other members. The site is for adults (18+) only.",
                        "Une app où des créateurs publient des collections de photos. On ouvre des caisses pour les collectionner, de *Commune* à *Légendaire*, et on les échange avec d'autres membres. Le site est réservé aux 18 ans et plus.",
                    ),
                    false,
                )
                .field(
                    t("Why link my account?", "Pourquoi relier mon compte ?"),
                    match lang {
                        Lang::En => format!("To open {} and voice, and get your roles automatically: Member, Creator, beta level. Your data stays on the site: Discord only gets your roles.", m(Chan::General)),
                        Lang::Fr => format!("Pour ouvrir {} et le vocal, et recevoir tes rôles automatiquement : Membre, Créateur, niveau bêta. Tes données restent sur le site : Discord ne reçoit que tes rôles.", m(Chan::General)),
                    },
                    false,
                )
                .field(t("Are the draws fair?", "Les tirages sont-ils équitables ?"), t("Yes: every draw can be verified. The site's help explains how to check it yourself.", "Oui : chaque tirage est vérifiable. L'aide du site explique comment le contrôler toi-même."), false)
                .field(
                    t("A payment issue?", "Un souci de paiement ?"),
                    t(
                        "Use the site's help: a payment is never handled on Discord, and the team will never ask for your bank details.",
                        "Passe par l'aide du site : un paiement ne se traite jamais sur Discord, et l'équipe ne te demandera jamais tes données bancaires.",
                    ),
                    false,
                )
                .field(
                    t("I want to become a creator", "Je veux devenir créateur"),
                    t(
                        "It all happens on the site, from your profile (identity check required). Once approved, your **Creator** role shows up here by itself.",
                        "Tout se passe sur le site, depuis ton profil (vérification d'identité obligatoire). Une fois validé, ton rôle **Créateur** arrive ici tout seul.",
                    ),
                    false,
                )
                .field(
                    t("How do I get the news?", "Comment recevoir les nouveautés ?"),
                    match lang {
                        Lang::En => format!("In {}, switch on the notifications you want: announcements, devlog, site status, events. By default, the server only mentions you when someone talks to you.", m(Chan::RolesPicker)),
                        Lang::Fr => format!("Dans {}, active les notifications qui t'intéressent : annonces, devlog, statut du site, événements. Par défaut, le serveur ne te mentionne que si on s'adresse à toi.", m(Chan::RolesPicker)),
                    },
                    false,
                )
                .field(
                    t("Can I speak French?", "Je peux parler français ?"),
                    match lang {
                        Lang::En => format!("Yes: in {}, in your tickets and with the bot (it answers in your Discord language). The rest of the server is in English.", m(Chan::French)),
                        Lang::Fr => format!("Oui : dans {}, dans tes tickets et avec le bot (il te répond dans la langue de ton Discord). Le reste du serveur est en anglais.", m(Chan::French)),
                    },
                    false,
                )
                .field(
                    t("How do I reach the team?", "Comment joindre l'équipe ?"),
                    match lang {
                        Lang::En => format!("In {}, pick a topic: a private thread opens, seen only by you and the team.", m(Chan::Support)),
                        Lang::Fr => format!("Dans {}, choisis un sujet : un fil privé s'ouvre, visible seulement par toi et l'équipe.", m(Chan::Support)),
                    },
                    false,
                )],
            components: vec![CreateActionRow::Buttons(vec![
                CreateButton::new_link(help).label(t("Help centre", "Centre d'aide")).emoji('📖'),
                CreateButton::new_link(app).label("onlycase.fr").emoji('🌐'),
            ])],
        },
        Panel::Roles => {
            let button = |x: &Extra| {
                CreateButton::new(format!("{ROLE}{}", x.key())).label(x.label(lang)).emoji(ReactionType::Unicode(x.emoji().into())).style(ButtonStyle::Secondary)
            };
            let card = Extra::NOTIFICATIONS.iter().fold(
                brand::card_for(config, brand::EPIC).title(t("🎭 Your roles", "🎭 Tes rôles")).description(t(
                    "By default, the server only mentions you when someone talks to you. Pick here what deserves a notification, and the languages you speak: **one click on, one click off**.",
                    "Par défaut, le serveur ne te mentionne que si quelqu'un s'adresse à toi. Choisis ici ce qui mérite une notification, et les langues que tu parles : **un clic active, un autre coupe**.",
                )),
                |e, x| e.field(format!("{} {}", x.emoji(), x.label(lang)), format!("{}.", capitalize(x.hint(lang))), true),
            );
            let card = card.field(
                t("🌍 Your languages", "🌍 Tes langues"),
                t(
                    "🇬🇧 **English** and/or 🇫🇷 **Français**: shown on your profile, so others know which language to use with you.",
                    "🇬🇧 **English** et/ou 🇫🇷 **Français** : affiché sur ton profil, pour que les autres sachent dans quelle langue te parler.",
                ),
                false,
            );
            View {
                image: brand::HEADER_ROLES,
                embeds: vec![card],
                components: vec![
                    CreateActionRow::Buttons(Extra::NOTIFICATIONS.iter().map(button).collect()),
                    CreateActionRow::Buttons(Extra::LANGUAGES.iter().map(button).collect()),
                ],
            }
        }
        Panel::Commands => View {
            image: brand::HEADER_BOTS,
            embeds: vec![brand::card_for(config, brand::CYAN)
                .title(t("🤖 Commands", "🤖 Les commandes"))
                .description(match lang {
                    Lang::En => format!(
                        "Type **/** here to see every command. The OnlyCase bot's answers are only visible to you, in your Discord language.\n\nThe other bots have their own section in the member list, and their games happen in {}.",
                        m(Chan::Games)
                    ),
                    Lang::Fr => format!(
                        "Tape **/** ici pour voir toutes les commandes : sur un Discord en français, elles portent leur nom français. Les réponses du bot OnlyCase ne sont visibles que par toi.\n\nLes autres bots ont leur propre section dans la liste des membres, et leurs jeux se passent dans {}.",
                        m(Chan::Games)
                    ),
                })
                .field(t("🎮 /play", "🎮 /jouer"), t("Play OnlyCase: level, quests, streaks, collection, leaderboard", "Joue à OnlyCase : niveau, quêtes, séries, collection, classement"), true)
                .field(t("🔗 /link", "🔗 /lier"), t("Link your OnlyCase account: members' roles and channels", "Relie ton compte OnlyCase : rôles et salons des membres"), true)
                .field(t("👤 /account", "👤 /moncompte"), t("Your linked account and your roles", "Ton compte lié et tes rôles"), true)
                .field(t("🔓 /unlink", "🔓 /delier"), t("Undo the link", "Défait la liaison"), true)
                .field("🎫 /ticket", t("A private thread with the team", "Un fil privé avec l'équipe"), true)
                .field(t("🔒 /close", "🔒 /fermer"), t("Close your ticket", "Ferme ton ticket"), true)
                .field(
                    t("🚩 Report", "🚩 Signaler"),
                    t("Right-click a message → Apps → Report to staff", "Clic droit sur un message → Applications → Signaler au staff"),
                    true,
                )],
            components: vec![CreateActionRow::Buttons(link_buttons())],
        },
        Panel::Support => View {
            image: brand::HEADER_SUPPORT,
            embeds: vec![brand::card_for(config, brand::OK)
                .title(t("🛟 Need help?", "🛟 Besoin d'aide ?"))
                .description(t(
                    "Pick a topic in the menu below: a **private thread** opens, seen only by you and the team. You can also type **/ticket**. English or French, as you like.",
                    "Choisis un sujet dans le menu ci-dessous : un **fil privé** s'ouvre, visible seulement par toi et l'équipe. Tu peux aussi taper **/ticket**. Écris en français si tu préfères.",
                ))
                .field(
                    t("🔐 Safety", "🔐 Sécurité"),
                    t("Never a password, a code or payment details in a ticket, not even for the team.", "Jamais de mot de passe, de code ni de données de paiement dans un ticket, même pour l'équipe."),
                    false,
                )
                .field(t("💳 Payments", "💳 Paiements"), t("For a payment or a refund, use the site's help.", "Pour un paiement ou un remboursement, passe par l'aide du site."), true)
                .field(t("🎫 Tickets", "🎫 Tickets"), t("2 open at a time at most · /close to end one", "2 ouverts à la fois au plus · /fermer pour clore"), true)],
            components: vec![ticket_menu(lang)],
        },
    }
}

/// The « open a ticket » menu, in a language (the French one is in the French version of the panel).
fn ticket_menu(lang: Lang) -> CreateActionRow {
    CreateActionRow::SelectMenu(
        CreateSelectMenu::new(
            TICKET,
            CreateSelectMenuKind::String { options: Category::ALL.iter().map(|c| CreateSelectMenuOption::new(c.label(lang), c.code()).description(c.hint(lang)).emoji(c.emoji())).collect() },
        )
        .placeholder(lang.pick("Open a ticket: pick a topic…", "Ouvrir un ticket : choisis un sujet…")),
    )
}

/// Posts the missing panels and updates those whose text or image changed. Returns what it did.
pub async fn publish_all(ctx: &serenity::Context, data: &Data) -> Result<Vec<String>, Error> {
    let health: Health = store::get_state(&data.platform, HEALTH_KEY)
        .await?
        .unwrap_or_default();
    let mut done = Vec::new();
    for p in Panel::ALL {
        match publish(ctx, data, p, &health).await {
            Ok(Some(what)) => done.push(what),
            Ok(None) => {}
            Err(e) => {
                tracing::warn!("panel {p:?}: {e}");
                done.push(format!("{}: failed ({e})", p.label()));
            }
        }
    }
    Ok(done)
}

/// The #statut panel follows the site's state.
pub async fn refresh_status(ctx: &serenity::Context, data: &Data, health: &Health) {
    if let Err(e) = publish(ctx, data, Panel::Status, health).await {
        tracing::warn!("status panel: {e}");
    }
}

async fn publish(
    ctx: &serenity::Context,
    data: &Data,
    p: Panel,
    health: &Health,
) -> Result<Option<String>, Error> {
    let setup = data.setup.read().await.clone();
    let Some(channel) = setup.channel(p.chan()) else {
        return Ok(None);
    };
    let v = public_view(p, &data.config, &setup, health);
    let body = brand::fingerprint(&serde_json::to_vec(&(&v.embeds, &v.components))?);
    let image = v.image.fingerprint();
    let _one_at_a_time = data.panels_lock.lock().await;
    let mut posted: BTreeMap<Panel, Posted> = store::get_state(&data.platform, KEY)
        .await?
        .unwrap_or_default();
    let old = posted
        .get(&p)
        .filter(|o| o.channel == channel.get())
        .cloned();
    let what = match old {
        Some(o) if o.body == body && o.image == image => return Ok(None),
        Some(o) if channel.message(&ctx.http, o.message).await.is_ok() => {
            let mut edit = EditMessage::new().embeds(v.embeds).components(v.components);
            if o.image != image {
                edit = edit.attachments(EditAttachments::new().add(v.image.attachment()));
            }
            channel.edit_message(&ctx.http, o.message, edit).await?;
            posted.insert(p, Posted { image, body, ..o });
            format!("{} updated", p.label())
        }
        // Never posted, or deleted by someone: post it again.
        _ => {
            let msg = CreateMessage::new()
                .add_file(v.image.attachment())
                .embeds(v.embeds)
                .components(v.components)
                .allowed_mentions(CreateAllowedMentions::new());
            let m = channel.send_message(&ctx.http, msg).await?;
            posted.insert(
                p,
                Posted {
                    channel: channel.get(),
                    message: m.id.get(),
                    image,
                    body,
                },
            );
            format!("{} posted", p.label())
        }
    };
    store::put_state(&data.platform, KEY, &posted).await?;
    Ok(Some(what))
}

/// « a mention… » → « A mention… ».
fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

fn ephemeral(e: CreateEmbed, components: Vec<CreateActionRow>) -> CreateInteractionResponse {
    CreateInteractionResponse::Message(
        CreateInteractionResponseMessage::new()
            .embed(e)
            .components(components)
            .ephemeral(true),
    )
}

/// A click on a panel's button or menu; `false` if it isn't a panel's. Answers in the clicker's Discord language.
pub async fn on_component(
    ctx: &serenity::Context,
    data: &Data,
    i: &ComponentInteraction,
) -> Result<bool, Error> {
    let lang = Lang::from_locale(&i.locale);
    match i.data.custom_id.as_str() {
        LINK => {
            let (e, rows) = commands::link_answer(data, &i.user, lang).await?;
            i.create_response(&ctx.http, ephemeral(e, rows)).await?;
        }
        ACCOUNT => {
            let e = commands::account_answer(data, &i.user, lang).await?;
            i.create_response(&ctx.http, ephemeral(e, vec![])).await?;
        }
        id if id.starts_with(FRENCH) => {
            let Some(p) = Panel::from_code(&id[FRENCH.len()..]) else { return Ok(true) };
            let setup = data.setup.read().await.clone();
            let health: Health = store::get_state(&data.platform, HEALTH_KEY).await?.unwrap_or_default();
            let v = view(p, Lang::Fr, &data.config, &setup, &health);
            i.create_response(
                &ctx.http,
                CreateInteractionResponse::Message(CreateInteractionResponseMessage::new().embeds(v.embeds).components(v.components).ephemeral(true)),
            )
            .await?;
        }
        TICKET => {
            let ComponentInteractionDataKind::StringSelect { values } = &i.data.kind else {
                return Ok(true);
            };
            let Some(cat) = values.first().and_then(|v| Category::from_code(v)) else {
                return Ok(true);
            };
            // The menu's language (the public panel's English one, or the French one of « 🇫🇷 Français ») wins over the
            // client's: whoever picked from the French menu reads French.
            let lang = if i.message.flags.is_some_and(|f| f.contains(serenity::MessageFlags::EPHEMERAL)) { Lang::Fr } else { lang };
            let modal = CreateModal::new(
                format!("{TICKET}:{}:{}", cat.code(), lang.code()),
                format!("Ticket · {}", cat.label(lang)),
            )
            .components(vec![CreateActionRow::InputText(
                CreateInputText::new(InputTextStyle::Short, lang.pick("In a few words", "En quelques mots"), "subject")
                    .placeholder(cat.hint(lang))
                    .min_length(3)
                    .max_length(90)
                    .required(true),
            )]);
            i.create_response(&ctx.http, CreateInteractionResponse::Modal(modal))
                .await?;
            // Back to the placeholder, so the same subject can be chosen again later (the public panel only: an
            // ephemeral message can't be edited this way).
            let rows = public_view(Panel::Support, &data.config, &Setup::default(), &Health::default()).components;
            let _ = i
                .message
                .channel_id
                .edit_message(&ctx.http, i.message.id, EditMessage::new().components(rows))
                .await;
        }
        id if id.starts_with(ROLE) => {
            let Some(x) = Extra::from_key(&id[ROLE.len()..]) else { return Ok(true) };
            let (Some(role), Some(guild)) = (data.setup.read().await.extra(x), i.guild_id) else {
                i.create_response(&ctx.http, ephemeral(brand::note(Tone::No, lang.pick("This role isn't set up yet.", "Ce rôle n'est pas encore installé.")), vec![])).await?;
                return Ok(true);
            };
            let reason = Some("Picked in #roles");
            let had = i.member.as_ref().is_some_and(|m| m.roles.contains(&role));
            if had {
                ctx.http.remove_member_role(guild, i.user.id, role, reason).await?;
            } else {
                ctx.http.add_member_role(guild, i.user.id, role, reason).await?;
            }
            let (tone, text) = role_toggled(x, had, lang);
            let e = brand::note(tone, text);
            i.create_response(&ctx.http, ephemeral(e, vec![])).await?;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// What a click in #roles did: the role was there (`had`) and is gone, or the other way round.
fn role_toggled(x: Extra, had: bool, lang: Lang) -> (Tone, String) {
    let language = Extra::LANGUAGES.contains(&x);
    let name = x.label(lang);
    let text = match (language, had, lang) {
        (true, false, Lang::En) => format!("{} **{name}** is now on your profile.", x.emoji()),
        (true, false, Lang::Fr) => format!("{} **{name}** est maintenant sur ton profil.", x.emoji()),
        (true, true, Lang::En) => format!("**{name}** removed from your profile."),
        (true, true, Lang::Fr) => format!("**{name}** retiré de ton profil."),
        (false, false, Lang::En) => format!("On: you'll get {}.", x.hint(lang)),
        (false, false, Lang::Fr) => format!("C'est activé : tu recevras {}.", x.hint(lang)),
        (false, true, Lang::En) => format!("🔕 Off: no more **{name}** mentions."),
        (false, true, Lang::Fr) => format!("🔕 C'est coupé : plus de mention **{name}**."),
    };
    (if had { Tone::Info } else { Tone::Ok }, text)
}

/// The ticket form was sent; `false` if the form isn't a panel's.
pub async fn on_modal(
    ctx: &serenity::Context,
    data: &Data,
    m: &ModalInteraction,
) -> Result<bool, Error> {
    let Some(code) = m
        .data
        .custom_id
        .strip_prefix(TICKET)
        .and_then(|r| r.strip_prefix(':'))
    else {
        return Ok(false);
    };
    let (code, lang) = match code.split_once(':') {
        Some((code, l)) => (code, Lang::from_code(l).unwrap_or_default()),
        None => (code, Lang::from_locale(&m.locale)),
    };
    let Some(cat) = Category::from_code(code) else {
        return Ok(true);
    };
    let subject = m
        .data
        .components
        .iter()
        .flat_map(|row| row.components.iter())
        .find_map(|c| match c {
            serenity::ActionRowComponent::InputText(t) if t.custom_id == "subject" => {
                t.value.clone()
            }
            _ => None,
        })
        .unwrap_or_default();
    m.create_response(
        &ctx.http,
        CreateInteractionResponse::Defer(CreateInteractionResponseMessage::new().ephemeral(true)),
    )
    .await?;
    let e = match commands::open_ticket(ctx, data, &m.user, cat, subject.trim(), lang).await? {
        Ok(thread) => brand::note(Tone::Ok, commands::ticket_opened(thread, lang)),
        Err(why) => brand::note(Tone::No, why),
    };
    m.create_followup(
        &ctx.http,
        CreateInteractionResponseFollowup::new()
            .embed(e)
            .ephemeral(true),
    )
    .await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use platform::Settings;

    fn config() -> Config {
        Config::from_settings(&Settings::from_vars([
            ("APP_URL", "https://onlycase.fr"),
            ("DISCORD_LINK_SECRET", "x".repeat(32).as_str()),
        ]))
        .unwrap()
    }

    /// Discord refuses a message whose embeds break these limits: every panel must fit, before and after /setup.
    #[test]
    fn panels_fit_in_discord_limits() {
        let mut setup = Setup::default();
        for (i, c) in Chan::ALL.iter().enumerate() {
            setup
                .channels
                .insert(*c, 1_582_460_000_000_000_000 + i as u64);
        }
        for s in [Setup::default(), setup] {
            for health in [
                Health::default(),
                Health {
                    incident_since: Some(1_800_000_000),
                    ..Health::default()
                },
            ] {
                for (p, lang) in Panel::ALL.into_iter().flat_map(|p| [(p, None), (p, Some(Lang::Fr))]) {
                    let v = match lang {
                        None => public_view(p, &config(), &s, &health),
                        Some(l) => view(p, l, &config(), &s, &health),
                    };
                    assert!(!v.embeds.is_empty() && v.embeds.len() <= 10, "{p:?}");
                    assert!(v.components.len() <= 5, "{p:?}");
                    let mut total = 0;
                    for e in &v.embeds {
                        let j = serde_json::to_value(e).unwrap();
                        let len = |k: &str| {
                            j.get(k)
                                .and_then(|v| v.as_str())
                                .map_or(0, |t| t.chars().count())
                        };
                        assert!(len("title") <= 256 && len("description") <= 4096, "{p:?}");
                        total += len("title") + len("description");
                        let fields = j
                            .get("fields")
                            .and_then(|f| f.as_array())
                            .cloned()
                            .unwrap_or_default();
                        assert!(fields.len() <= 25, "{p:?}");
                        for f in fields {
                            let (n, v) = (
                                f["name"].as_str().unwrap().chars().count(),
                                f["value"].as_str().unwrap().chars().count(),
                            );
                            assert!(
                                n > 0 && n <= 256 && v > 0 && v <= 1024,
                                "{p:?}: field of {n}/{v}"
                            );
                            total += n + v;
                        }
                        total += j["footer"]["text"]
                            .as_str()
                            .map_or(0, |t| t.chars().count());
                    }
                    assert!(total <= 6000, "{p:?}: {total} characters");
                }
            }
        }
    }

    #[test]
    fn status_panel_follows_the_site() {
        let up = serde_json::to_string(
            &public_view(
                Panel::Status,
                &config(),
                &Setup::default(),
                &Health::default(),
            )
            .embeds,
        )
        .unwrap();
        let down = serde_json::to_string(
            &public_view(
                Panel::Status,
                &config(),
                &Setup::default(),
                &Health {
                    incident_since: Some(1_800_000_000),
                    ..Health::default()
                },
            )
            .embeds,
        )
        .unwrap();
        assert!(up.contains("Everything is working"));
        assert!(down.contains("<t:1800000000:R>"));
        assert_ne!(up, down);
    }

    #[test]
    fn every_public_panel_has_its_french_version() {
        for p in Panel::ALL {
            assert_eq!(Panel::from_code(p.code()), Some(p));
            let v = public_view(p, &config(), &Setup::default(), &Health::default());
            let rows = serde_json::to_string(&v.components).unwrap();
            assert!(rows.contains(&format!("{FRENCH}{}", p.code())), "{p:?}");
            assert!(rows.len() < 4000 && v.components.iter().all(|r| !matches!(r, CreateActionRow::Buttons(b) if b.len() > 5)), "{p:?}");
            let fr = serde_json::to_string(&view(p, Lang::Fr, &config(), &Setup::default(), &Health::default()).embeds).unwrap();
            let en = serde_json::to_string(&v.embeds).unwrap();
            assert_ne!(fr, en, "{p:?}");
        }
        let down = Health { incident_since: Some(1_800_000_000), ..Health::default() };
        let fr = serde_json::to_string(&view(Panel::Status, Lang::Fr, &config(), &Setup::default(), &down).embeds).unwrap();
        assert!(fr.contains("inaccessible"));
    }

    #[test]
    fn language_roles_say_profile_not_mention() {
        assert!(role_toggled(Extra::French, false, Lang::Fr).1.contains("profil"));
        assert!(role_toggled(Extra::Devlog, false, Lang::En).1.contains("you'll get"));
        let rows = serde_json::to_string(&public_view(Panel::Roles, &config(), &Setup::default(), &Health::default()).components).unwrap();
        assert!(rows.contains("panel:role:lang-fr") && rows.contains("panel:role:lang-en"));
    }

    #[test]
    fn panels_mention_channels_once_set_up() {
        let mut s = Setup::default();
        s.channels.insert(Chan::Rules, 42);
        let welcome =
            serde_json::to_string(&public_view(Panel::Welcome, &config(), &s, &Health::default()).embeds)
                .unwrap();
        assert!(welcome.contains("<#42>"));
        assert!(welcome.contains("#💬・general"));
    }
}
