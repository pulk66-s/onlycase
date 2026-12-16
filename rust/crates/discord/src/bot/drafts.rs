//! Drafts in the staff channel: « Publier », « Modifier », « Ignorer ». Nothing the bot prepares is public before a
//! moderator publishes it, and a draft that would leak an address, a secret or a foreign link can't be published.

use poise::serenity_prelude as serenity;
use serenity::{
    ButtonStyle, ComponentInteraction, CreateActionRow, CreateButton, CreateEmbed, CreateEmbedFooter, CreateInputText, CreateInteractionResponse,
    CreateInteractionResponseMessage, CreateMessage, CreateModal, InputTextStyle, ModalInteraction, Permissions,
};

use super::setup::Chan;
use super::{Data, Error};
use crate::sensitive;
use crate::store::{self, Draft};

const PREFIX: &str = "draft:";

fn target(d: &Draft) -> Chan {
    if d.kind == "announcement" {
        Chan::Announcements
    } else {
        Chan::Devlog
    }
}

fn target_name(d: &Draft) -> &'static str {
    if d.kind == "announcement" {
        "#annonces"
    } else {
        "#devlog"
    }
}

/// The public form of a draft.
pub fn public_embed(d: &Draft) -> CreateEmbed {
    let (colour, label) = if d.kind == "announcement" { (super::brand::GOLD, "📣 Annonce") } else { (super::brand::DEEP, "🛠️ Devlog") };
    let mut e = CreateEmbed::new().author(serenity::CreateEmbedAuthor::new(label)).title(&d.title).colour(colour).timestamp(serenity::Timestamp::now());
    if !d.body.is_empty() {
        e = e.description(&d.body);
    }
    e
}

fn staff_embed(d: &Draft, site_host: &str, footer: &str) -> CreateEmbed {
    let leaks = sensitive::leaks(&format!("{}\n{}", d.title, d.body), site_host);
    let mut e = public_embed(d).footer(CreateEmbedFooter::new(footer));
    if !leaks.is_empty() {
        let list: Vec<String> = leaks.iter().map(|l| format!("• {}", l.explain())).collect();
        e = e.field("⛔ Publication bloquée tant que le texte contient", list.join("\n"), false);
    }
    if d.kind == "announcement" {
        e = e.field("À réécrire", "Le texte vient de la description du flag (pour l'admin, en anglais) : à réécrire pour les membres avant de publier.", false);
    }
    e
}

fn buttons(id: &str) -> Vec<CreateActionRow> {
    vec![CreateActionRow::Buttons(vec![
        CreateButton::new(format!("{PREFIX}publish:{id}")).label("Publier").style(ButtonStyle::Success),
        CreateButton::new(format!("{PREFIX}edit:{id}")).label("Modifier").style(ButtonStyle::Primary),
        CreateButton::new(format!("{PREFIX}ignore:{id}")).label("Ignorer").style(ButtonStyle::Secondary),
    ])]
}

fn pending_footer(d: &Draft) -> String {
    format!("Brouillon pour {} ({}) · rien n'est public avant « Publier »", target_name(d), d.source_ref)
}

/// Shows a pending draft in the staff channel (once).
pub async fn post(ctx: &serenity::Context, data: &Data, d: &Draft) -> Result<(), Error> {
    if d.status != "PENDING" || d.staff_message_id.is_some() {
        return Ok(());
    }
    let Some(staff) = data.setup.read().await.channel(Chan::Staff) else { return Ok(()) };
    let msg = staff
        .send_message(&ctx.http, CreateMessage::new().embed(staff_embed(d, &data.config.site_host(), &pending_footer(d))).components(buttons(&d.id)))
        .await?;
    store::set_staff_message(&data.platform, &d.id, &msg.id.to_string()).await?;
    Ok(())
}

/// Posts every pending draft the staff channel hasn't seen yet.
pub async fn post_unposted(ctx: &serenity::Context, data: &Data) -> Result<(), Error> {
    for d in store::unposted_drafts(&data.platform).await? {
        post(ctx, data, &d).await?;
    }
    Ok(())
}

fn is_staff(perms: Option<Permissions>) -> bool {
    perms.is_some_and(|p| p.contains(Permissions::MODERATE_MEMBERS) || p.administrator())
}

async fn reply(ctx: &serenity::Context, i: &ComponentInteraction, text: impl Into<String>) -> Result<(), Error> {
    i.create_response(&ctx.http, CreateInteractionResponse::Message(CreateInteractionResponseMessage::new().content(text).ephemeral(true))).await?;
    Ok(())
}

/// A click on a draft's button; `false` if the button is not a draft's.
pub async fn on_button(ctx: &serenity::Context, data: &Data, i: &ComponentInteraction) -> Result<bool, Error> {
    let Some(rest) = i.data.custom_id.strip_prefix(PREFIX) else { return Ok(false) };
    let Some((action, id)) = rest.split_once(':') else { return Ok(false) };
    if !is_staff(i.member.as_ref().and_then(|m| m.permissions)) {
        reply(ctx, i, "Réservé à l'équipe.").await?;
        return Ok(true);
    }
    let Some(d) = store::get_draft(&data.platform, id).await? else {
        reply(ctx, i, "Ce brouillon n'existe plus.").await?;
        return Ok(true);
    };
    if d.status != "PENDING" {
        reply(ctx, i, "Ce brouillon a déjà été traité.").await?;
        return Ok(true);
    }
    let who = i.user.id;
    match action {
        "publish" => {
            let leaks = sensitive::leaks(&format!("{}\n{}", d.title, d.body), &data.config.site_host());
            if !leaks.is_empty() {
                let list: Vec<String> = leaks.iter().map(|l| l.explain()).collect();
                reply(ctx, i, format!("Impossible de publier : le texte contient {}. Clique sur « Modifier » pour le corriger.", list.join(", "))).await?;
                return Ok(true);
            }
            let Some(channel) = data.setup.read().await.channel(target(&d)) else {
                reply(ctx, i, "Le salon de destination n'existe pas : lance /setup.").await?;
                return Ok(true);
            };
            // The decision is taken first (atomically), so two clicks never publish twice.
            let Some(d) = store::decide_draft(&data.platform, &d.id, "PUBLISHED", &who.to_string()).await? else {
                reply(ctx, i, "Ce brouillon a déjà été traité.").await?;
                return Ok(true);
            };
            // Rewritten by someone else between the check and the decision: check the decided text again.
            if !sensitive::leaks(&format!("{}\n{}", d.title, d.body), &data.config.site_host()).is_empty() {
                store::reopen_draft(&data.platform, &d.id).await?;
                reply(ctx, i, "Le texte vient d'être modifié et ne peut pas être publié tel quel : relis-le.").await?;
                return Ok(true);
            }
            // Those who asked for it in #rôles get a mention.
            let ping = data.setup.read().await.extra(if d.kind == "announcement" { super::setup::Extra::Announcements } else { super::setup::Extra::Devlog });
            let mut msg = CreateMessage::new().embed(public_embed(&d)).allowed_mentions(serenity::CreateAllowedMentions::new().roles(ping.into_iter().collect::<Vec<_>>()));
            if let Some(r) = ping {
                msg = msg.content(format!("<@&{r}>"));
            }
            match channel.send_message(&ctx.http, msg).await {
                Ok(m) => {
                    store::set_published_message(&data.platform, &d.id, &m.id.to_string()).await?;
                    let footer = format!("Publié dans {} par {}", target_name(&d), i.user.name);
                    i.create_response(
                        &ctx.http,
                        CreateInteractionResponse::UpdateMessage(CreateInteractionResponseMessage::new().embed(public_embed(&d).footer(CreateEmbedFooter::new(footer))).components(vec![])),
                    )
                    .await?;
                }
                Err(e) => {
                    store::reopen_draft(&data.platform, &d.id).await?;
                    reply(ctx, i, format!("La publication a échoué ({e}). Le brouillon reste en attente.")).await?;
                }
            }
        }
        "ignore" => {
            if store::decide_draft(&data.platform, &d.id, "IGNORED", &who.to_string()).await?.is_some() {
                let footer = format!("Ignoré par {}", i.user.name);
                i.create_response(
                    &ctx.http,
                    CreateInteractionResponse::UpdateMessage(CreateInteractionResponseMessage::new().embed(public_embed(&d).footer(CreateEmbedFooter::new(footer))).components(vec![])),
                )
                .await?;
            } else {
                reply(ctx, i, "Ce brouillon a déjà été traité.").await?;
            }
        }
        "edit" => {
            let modal = CreateModal::new(format!("{PREFIX}save:{}", d.id), "Modifier le brouillon").components(vec![
                CreateActionRow::InputText(CreateInputText::new(InputTextStyle::Short, "Titre", "title").value(&d.title).max_length(256).required(true)),
                CreateActionRow::InputText(CreateInputText::new(InputTextStyle::Paragraph, "Texte", "body").value(&d.body).max_length(4000).required(false)),
            ]);
            i.create_response(&ctx.http, CreateInteractionResponse::Modal(modal)).await?;
        }
        _ => reply(ctx, i, "Action inconnue.").await?,
    }
    Ok(true)
}

fn input(m: &ModalInteraction, id: &str) -> String {
    m.data
        .components
        .iter()
        .flat_map(|row| row.components.iter())
        .find_map(|c| match c {
            serenity::ActionRowComponent::InputText(t) if t.custom_id == id => t.value.clone(),
            _ => None,
        })
        .unwrap_or_default()
}

/// The « Modifier » form was sent; `false` if the form is not a draft's.
pub async fn on_modal(ctx: &serenity::Context, data: &Data, m: &ModalInteraction) -> Result<bool, Error> {
    let Some(id) = m.data.custom_id.strip_prefix(PREFIX).and_then(|r| r.strip_prefix("save:")) else { return Ok(false) };
    let respond = |text: String| CreateInteractionResponse::Message(CreateInteractionResponseMessage::new().content(text).ephemeral(true));
    if !is_staff(m.member.as_ref().and_then(|mb| mb.permissions)) {
        m.create_response(&ctx.http, respond("Réservé à l'équipe.".into())).await?;
        return Ok(true);
    }
    let (title, body) = (input(m, "title").trim().to_string(), input(m, "body").trim().to_string());
    if title.is_empty() || !store::edit_draft(&data.platform, id, &title, &body).await? {
        m.create_response(&ctx.http, respond("Ce brouillon a déjà été traité (ou le titre est vide).".into())).await?;
        return Ok(true);
    }
    let Some(d) = store::get_draft(&data.platform, id).await? else { return Ok(true) };
    let footer = format!("{} · modifié par {}", pending_footer(&d), m.user.name);
    m.create_response(
        &ctx.http,
        CreateInteractionResponse::UpdateMessage(CreateInteractionResponseMessage::new().embed(staff_embed(&d, &data.config.site_host(), &footer)).components(buttons(&d.id))),
    )
    .await?;
    Ok(true)
}

