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
    EditMessage, InputTextStyle, ModalInteraction,
};

use super::brand::{self, Image, Tone};
use super::commands::{self, Category};
use super::setup::{Chan, Extra, Setup};
use super::{Data, Error};
use crate::config::Config;
use crate::health::Health;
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
            Panel::Welcome => "bienvenue",
            Panel::Rules => "règles",
            Panel::Announcements => "annonces",
            Panel::Devlog => "devlog",
            Panel::Status => "statut",
            Panel::Faq => "FAQ",
            Panel::Support => "support",
            Panel::Roles => "rôles",
            Panel::Commands => "commandes",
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

fn view(p: Panel, config: &Config, s: &Setup, health: &Health) -> View {
    let app = &config.app_url;
    let help = format!("{app}/fr/aide");
    let m = |c| s.mention(c);
    match p {
        Panel::Welcome => View {
            image: brand::HEADER_WELCOME,
            embeds: vec![brand::card_for(config, brand::ACCENT)
                .title("Bienvenue sur le serveur officiel d'OnlyCase 👋")
                .description(
                    "OnlyCase, c'est l'app où des créateurs publient des **collections de photos** : on ouvre des caisses pour les \
                     collectionner, de *Commune* à *Légendaire*, et on les échange.\n\nIci, on suit les nouveautés en direct, on s'entraide \
                     et on découvre les coulisses du projet.",
                )
                .field("🧭 Par où commencer", format!("**1.** Lis {}\n**2.** Relie ton compte OnlyCase avec le bouton ci-dessous\n**3.** Viens dire bonjour dans {}", m(Chan::Rules), m(Chan::General)), false)
                .field(
                    "📌 Les salons",
                    format!(
                        "{} tes notifications\n{} les nouveautés · {} les coulisses · {} la disponibilité du site\n{} les questions fréquentes\n{} présente-toi · {} tes idées · {} hors sujet\n{} les commandes et les jeux des bots\n{} l'aide de l'équipe",
                        m(Chan::RolesPicker),
                        m(Chan::Announcements),
                        m(Chan::Devlog),
                        m(Chan::Status),
                        m(Chan::Faq),
                        m(Chan::Introductions),
                        m(Chan::Suggestions),
                        m(Chan::Lounge),
                        m(Chan::Commands),
                        m(Chan::Support)
                    ),
                    false,
                )
                .field(
                    "🔞 Bon à savoir",
                    "Le serveur est ouvert à tous (dès 13 ans, comme Discord), mais le site OnlyCase est réservé aux **18 ans et plus** : aucune photo du site n'est partagée ici.",
                    false,
                )],
            components: vec![CreateActionRow::Buttons(vec![
                CreateButton::new(LINK).label("Relier mon compte").emoji('🔗').style(ButtonStyle::Primary),
                CreateButton::new(ACCOUNT).label("Mon compte").emoji('👤').style(ButtonStyle::Secondary),
                CreateButton::new_link(app).label("onlycase.fr").emoji('🌐'),
            ])],
        },
        Panel::Rules => View {
            image: brand::HEADER_RULES,
            embeds: vec![brand::card_for(config, brand::GOLD)
                .title("📜 Les règles du serveur")
                .description("En restant ici, tu acceptes ces règles et les [conditions d'utilisation de Discord](https://discord.com/terms). Elles valent partout : salons, fils, vocal, pseudos et photos de profil.")
                .field("1 · 🤝 Respect", "Pas d'insulte, de harcèlement, de discrimination ni de provocation. On critique les idées, pas les personnes.", false)
                .field("2 · 🧒 Un serveur tout public", "Le serveur est ouvert dès 13 ans : aucun contenu sexuel, choquant ou violent, et **aucune photo ni capture du site OnlyCase** (réservé aux 18 ans et plus).", false)
                .field("3 · 💸 Pas d'argent ici", "Aucun achat, vente, échange ou don en dehors du site : comptes, caisses, photos, codes. Tout se passe sur OnlyCase, avec ses protections.", false)
                .field("4 · 📢 Pas de spam ni de pub", "Pas de flood, de mentions en masse, de lien d'invitation ou de promotion sans l'accord de l'équipe.", false)
                .field("5 · 🔐 Ta sécurité d'abord", "Ne partage jamais ton mot de passe, un code de connexion ou des données de paiement. L'équipe ne te les demandera **jamais**, même en message privé.", false)
                .field("6 · 🐞 Bugs et failles", format!("Un bug ou une faille ? Signale-le dans {} plutôt que de l'exploiter ou de le publier.", m(Chan::Support)), false)
                .field("7 · 🛡️ La modération", "L'équipe peut avertir, exclure ou bannir selon la gravité. Pour contester une décision, ouvre un ticket, calmement.", false)],
            components: vec![],
        },
        Panel::Announcements => View {
            image: brand::HEADER_ANNOUNCEMENTS,
            embeds: vec![brand::card_for(config, brand::GOLD)
                .title("📣 Les annonces")
                .description("Chaque nouveauté d'OnlyCase arrive ici dès qu'elle est disponible pour tous.\n\n🔔 Clique sur le nom du salon → **Paramètres de notification** → *Tous les messages* pour ne rien rater.")],
            components: vec![],
        },
        Panel::Devlog => View {
            image: brand::HEADER_DEVLOG,
            embeds: vec![brand::card_for(config, brand::DEEP)
                .title("🛠️ Le devlog")
                .description("Les coulisses du développement : ce qui vient d'être livré, au fil des mises à jour.\n\nCertaines nouveautés arrivent d'abord éteintes et s'allument plus tard : elles passent alors dans les annonces.")],
            components: vec![],
        },
        Panel::Status => {
            let (colour, state) = match health.incident_since {
                Some(since) => (brand::ERR, format!("🔴 **OnlyCase est inaccessible** depuis <t:{since}:R>.\nL'équipe est prévenue et s'en occupe.")),
                None => (brand::OK, "🟢 **Tout fonctionne normalement.**".to_string()),
            };
            View {
                image: brand::HEADER_STATUS,
                embeds: vec![brand::card_for(config, colour)
                    .title("📡 État d'OnlyCase")
                    .description(state)
                    .field("Site", format!("[{}]({app})", config.site_host()), true)
                    .field("Vérification", "toutes les minutes", true)
                    .field("Alerte", "après 3 échecs d'affilée", true)
                    .field("Historique", "Les pannes et les retours à la normale s'affichent ci-dessous, automatiquement.", false)],
                components: vec![],
            }
        }
        Panel::Faq => View {
            image: brand::HEADER_FAQ,
            embeds: vec![brand::card_for(config, brand::EPIC)
                .title("💡 Questions fréquentes")
                .field("C'est quoi, OnlyCase ?", "Une app où des créateurs publient des collections de photos. On ouvre des caisses pour les collectionner, de *Commune* à *Légendaire*, et on les échange avec d'autres membres. Le site est réservé aux 18 ans et plus.", false)
                .field("Pourquoi relier mon compte ?", format!("Pour ouvrir {} et le vocal, et recevoir tes rôles automatiquement : Membre, Créateur, niveau bêta. Tes données restent sur le site : Discord ne reçoit que tes rôles.", m(Chan::General)), false)
                .field("Les tirages sont-ils équitables ?", "Oui : chaque tirage est vérifiable. L'aide du site explique comment le contrôler toi-même.", false)
                .field("Un souci de paiement ?", "Passe par l'aide du site : un paiement ne se traite jamais sur Discord, et l'équipe ne te demandera jamais tes données bancaires.", false)
                .field("Je veux devenir créateur", "Tout se passe sur le site, depuis ton profil (vérification d'identité obligatoire). Une fois validé, ton rôle **Créateur** arrive ici tout seul.", false)
                .field("Comment recevoir les nouveautés ?", format!("Dans {}, active les notifications qui t'intéressent : annonces, devlog, statut du site, événements. Par défaut, le serveur ne te mentionne que si on s'adresse à toi.", m(Chan::RolesPicker)), false)
                .field("Comment joindre l'équipe ?", format!("Dans {}, choisis un sujet : un fil privé s'ouvre, visible seulement par toi et l'équipe.", m(Chan::Support)), false)],
            components: vec![CreateActionRow::Buttons(vec![CreateButton::new_link(help).label("Centre d'aide").emoji('📖'), CreateButton::new_link(app).label("onlycase.fr").emoji('🌐')])],
        },
        Panel::Roles => View {
            image: brand::HEADER_ROLES,
            embeds: vec![Extra::NOTIFICATIONS.iter().fold(
                brand::card_for(config, brand::EPIC)
                    .title("🎭 Tes notifications")
                    .description("Par défaut, le serveur ne te mentionne que si quelqu'un s'adresse à toi. Choisis ici ce qui mérite une notification : **un clic active, un autre coupe**."),
                |e, x| e.field(x.name(), format!("{}.", capitalize(x.hint())), true),
            )],
            components: vec![CreateActionRow::Buttons(
                Extra::NOTIFICATIONS
                    .iter()
                    .map(|x| CreateButton::new(format!("{ROLE}{}", x.key())).label(x.name().split_once(' ').map_or(x.name(), |(_, n)| n)).emoji(x.emoji()).style(ButtonStyle::Secondary))
                    .collect(),
            )],
        },
        Panel::Commands => View {
            image: brand::HEADER_BOTS,
            embeds: vec![brand::card_for(config, brand::CYAN)
                .title("🤖 Les commandes")
                .description(format!("Tape **/** ici pour voir toutes les commandes. Les réponses du bot OnlyCase ne sont visibles que par toi.\n\nLes autres bots ont leur propre section dans la liste des membres, et leurs jeux se passent dans {}.", m(Chan::Games)))
                .field("🔗 /lier", "Relie ton compte OnlyCase : rôles et salons des membres", true)
                .field("👤 /moncompte", "Ton compte lié et tes rôles", true)
                .field("🔓 /delier", "Défait la liaison", true)
                .field("🎫 /ticket", "Un fil privé avec l'équipe", true)
                .field("🔒 /fermer", "Ferme ton ticket", true)
                .field("🚩 Signaler", "Clic droit sur un message → Applications → Signaler au staff", true)],
            components: vec![CreateActionRow::Buttons(vec![
                CreateButton::new(LINK).label("Relier mon compte").emoji('🔗').style(ButtonStyle::Primary),
                CreateButton::new(ACCOUNT).label("Mon compte").emoji('👤').style(ButtonStyle::Secondary),
            ])],
        },
        Panel::Support => View {
            image: brand::HEADER_SUPPORT,
            embeds: vec![brand::card_for(config, brand::OK)
                .title("🛟 Besoin d'aide ?")
                .description("Choisis un sujet dans le menu ci-dessous : un **fil privé** s'ouvre, visible seulement par toi et l'équipe. Tu peux aussi taper **/ticket**.")
                .field("🔐 Sécurité", "Jamais de mot de passe, de code ni de données de paiement dans un ticket, même pour l'équipe.", false)
                .field("💳 Paiements", "Pour un paiement ou un remboursement, passe par l'aide du site.", true)
                .field("🎫 Tickets", "2 ouverts à la fois au plus · /fermer pour clore", true)],
            components: vec![CreateActionRow::SelectMenu(
                CreateSelectMenu::new(TICKET, CreateSelectMenuKind::String { options: Category::ALL.iter().map(|c| CreateSelectMenuOption::new(c.label(), c.code()).description(c.hint()).emoji(c.emoji())).collect() })
                    .placeholder("Ouvrir un ticket : choisis un sujet…"),
            )],
        },
    }
}

/// Posts the missing panels and updates those whose text or image changed. Returns what it did (French).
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
                done.push(format!("{} : échec ({e})", p.label()));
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
    let v = view(p, &data.config, &setup, health);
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
            format!("{} mis à jour", p.label())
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
            format!("{} publié", p.label())
        }
    };
    store::put_state(&data.platform, KEY, &posted).await?;
    Ok(Some(what))
}

/// « une mention… » → « Une mention… ».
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

/// A click on a panel's button or menu; `false` if it isn't a panel's.
pub async fn on_component(
    ctx: &serenity::Context,
    data: &Data,
    i: &ComponentInteraction,
) -> Result<bool, Error> {
    match i.data.custom_id.as_str() {
        LINK => {
            let (e, rows) = commands::link_answer(data, &i.user).await?;
            i.create_response(&ctx.http, ephemeral(e, rows)).await?;
        }
        ACCOUNT => {
            let e = commands::account_answer(data, &i.user).await?;
            i.create_response(&ctx.http, ephemeral(e, vec![])).await?;
        }
        TICKET => {
            let ComponentInteractionDataKind::StringSelect { values } = &i.data.kind else {
                return Ok(true);
            };
            let Some(cat) = values.first().and_then(|v| Category::from_code(v)) else {
                return Ok(true);
            };
            let modal = CreateModal::new(
                format!("{TICKET}:{}", cat.code()),
                format!("Ticket · {}", cat.label()),
            )
            .components(vec![CreateActionRow::InputText(
                CreateInputText::new(InputTextStyle::Short, "En quelques mots", "subject")
                    .placeholder(cat.hint())
                    .min_length(3)
                    .max_length(90)
                    .required(true),
            )]);
            i.create_response(&ctx.http, CreateInteractionResponse::Modal(modal))
                .await?;
            // Back to the placeholder, so the same subject can be chosen again later.
            let rows = view(
                Panel::Support,
                &data.config,
                &Setup::default(),
                &Health::default(),
            )
            .components;
            let _ = i
                .message
                .channel_id
                .edit_message(&ctx.http, i.message.id, EditMessage::new().components(rows))
                .await;
        }
        id if id.starts_with(ROLE) => {
            let Some(x) = Extra::from_key(&id[ROLE.len()..]) else { return Ok(true) };
            let (Some(role), Some(guild)) = (data.setup.read().await.extra(x), i.guild_id) else {
                i.create_response(&ctx.http, ephemeral(brand::note(Tone::No, "Ce rôle n'est pas encore installé."), vec![])).await?;
                return Ok(true);
            };
            let reason = Some("Notifications choisies dans #rôles");
            let e = if i.member.as_ref().is_some_and(|m| m.roles.contains(&role)) {
                ctx.http.remove_member_role(guild, i.user.id, role, reason).await?;
                brand::note(Tone::Info, format!("🔕 C'est coupé : plus de mention **{}**.", x.name()))
            } else {
                ctx.http.add_member_role(guild, i.user.id, role, reason).await?;
                brand::note(Tone::Ok, format!("C'est activé : tu recevras {}.", x.hint()))
            };
            i.create_response(&ctx.http, ephemeral(e, vec![])).await?;
        }
        _ => return Ok(false),
    }
    Ok(true)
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
    let e = match commands::open_ticket(ctx, data, &m.user, cat, subject.trim()).await? {
        Ok(thread) => brand::note(
            Tone::Ok,
            format!("Ton ticket est ouvert : <#{thread}>. L'équipe te répond là-bas."),
        ),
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
                for p in Panel::ALL {
                    let v = view(p, &config(), &s, &health);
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
            &view(
                Panel::Status,
                &config(),
                &Setup::default(),
                &Health::default(),
            )
            .embeds,
        )
        .unwrap();
        let down = serde_json::to_string(
            &view(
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
        assert!(up.contains("Tout fonctionne"));
        assert!(down.contains("<t:1800000000:R>"));
        assert_ne!(up, down);
    }

    #[test]
    fn panels_mention_channels_once_set_up() {
        let mut s = Setup::default();
        s.channels.insert(Chan::Rules, 42);
        let welcome =
            serde_json::to_string(&view(Panel::Welcome, &config(), &s, &Health::default()).embeds)
                .unwrap();
        assert!(welcome.contains("<#42>"));
        assert!(welcome.contains("#💬・général"));
    }
}
