//! The bot's look: the site's colours, one embed style for every message, and the brand images.
//!
//! The images are compiled into the binary (`assets/`, rendered by `deploy/discord/brand/render.sh`). They are brand
//! graphics only: never a photo or a media of the site (the server is open to 13–17 year olds, OnlyCase is not).

use poise::serenity_prelude as serenity;
use poise::CreateReply;
use serenity::{CreateAttachment, CreateEmbed, CreateEmbedFooter, EditProfile};
use sha2::{Digest, Sha256};

use super::{Data, Error};
use crate::config::Config;
use crate::store;

/// The site's accent (light blue).
pub const ACCENT: u32 = 0x00aff0;
/// Gradient's middle blue.
pub const DEEP: u32 = 0x0068b3;
/// Light cyan of "Case" in the logo.
pub const CYAN: u32 = 0x8fe6ff;
pub const GOLD: u32 = 0xffb800;
pub const OK: u32 = 0x22c55e;
pub const WARN: u32 = 0xf59e0b;
pub const ERR: u32 = 0xef4444;
pub const EPIC: u32 = 0xa855f7;

/// A brand image compiled into the binary.
#[derive(Clone, Copy)]
pub struct Image {
    pub file: &'static str,
    pub bytes: &'static [u8],
}

macro_rules! image {
    ($name:ident, $file:literal) => {
        pub const $name: Image = Image {
            file: $file,
            bytes: include_bytes!(concat!("../../assets/", $file)),
        };
    };
}

image!(AVATAR, "avatar.png");
image!(PROFILE_BANNER, "profile-banner.png");
image!(HEADER_WELCOME, "header-bienvenue.png");
image!(HEADER_RULES, "header-regles.png");
image!(HEADER_SUPPORT, "header-support.png");
image!(HEADER_FAQ, "header-faq.png");
image!(HEADER_STATUS, "header-statut.png");
image!(HEADER_ANNOUNCEMENTS, "header-annonces.png");
image!(HEADER_DEVLOG, "header-devlog.png");
image!(HEADER_ROLES, "header-roles.png");
image!(HEADER_BOTS, "header-bots.png");

impl Image {
    pub fn attachment(self) -> CreateAttachment {
        CreateAttachment::bytes(self.bytes, self.file)
    }

    /// Short fingerprint, to know whether a posted image is the current one.
    pub fn fingerprint(self) -> String {
        fingerprint(self.bytes)
    }
}

pub fn fingerprint(bytes: &[u8]) -> String {
    hex::encode(&Sha256::digest(bytes)[..8])
}

/// The footer of public posts: the site's logo and address.
pub fn footer(config: &Config) -> CreateEmbedFooter {
    CreateEmbedFooter::new(format!("OnlyCase · {}", config.site_host()))
        .icon_url(format!("{}/icon", config.app_url))
}

/// A public embed: colour, footer with the logo.
pub fn card(data: &Data, colour: u32) -> CreateEmbed {
    card_for(&data.config, colour)
}

pub fn card_for(config: &Config, colour: u32) -> CreateEmbed {
    CreateEmbed::new().colour(colour).footer(footer(config))
}

/// The tone of a short answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    /// Information (blue).
    Info,
    /// Done (green).
    Ok,
    /// Refused or not possible right now (amber).
    No,
}

impl Tone {
    pub fn colour(self) -> u32 {
        match self {
            Tone::Info => ACCENT,
            Tone::Ok => OK,
            Tone::No => WARN,
        }
    }

    fn mark(self) -> &'static str {
        match self {
            Tone::Info => "ℹ️",
            Tone::Ok => "✅",
            Tone::No => "⚠️",
        }
    }
}

/// A short answer as an embed: mark, text, colour.
pub fn note(tone: Tone, text: impl AsRef<str>) -> CreateEmbed {
    CreateEmbed::new()
        .colour(tone.colour())
        .description(format!("{} {}", tone.mark(), text.as_ref()))
}

/// An ephemeral answer (only the author sees it).
pub fn reply(tone: Tone, text: impl AsRef<str>) -> CreateReply {
    CreateReply::default()
        .embed(note(tone, text))
        .ephemeral(true)
}

/* ---------- The bot's own profile ---------- */

/// « About me » of the bot (the application's description, 400 characters at most).
pub const ABOUT: &str = "The official OnlyCase server bot 💙\n\n🔗 /link · link your OnlyCase account\n🎫 /ticket · talk to the team privately\n👤 /account · your account and roles\n\n🇫🇷 Le bot officiel d'OnlyCase : /lier, /ticket, /moncompte. Il te répond dans la langue de ton Discord.\n\nonlycase.fr";

/// What the members see under the bot's name.
pub const PRESENCE: &str = "onlycase.fr · /ticket for help";

const PROFILE_KEY: &str = "profile";

/// Sets the avatar, the profile banner and the description once per version of the images (Discord limits avatar
/// changes, so never at every start).
pub async fn sync_profile(ctx: &serenity::Context, data: &Data) -> Result<bool, Error> {
    let version = fingerprint(&[AVATAR.bytes, PROFILE_BANNER.bytes, ABOUT.as_bytes()].concat());
    let done: Option<String> = store::get_state(&data.platform, PROFILE_KEY).await?;
    if done.as_deref() == Some(version.as_str()) {
        return Ok(false);
    }
    let mut me = ctx.http.get_current_user().await?;
    me.edit(
        ctx,
        EditProfile::new()
            .avatar(&AVATAR.attachment())
            .banner(&PROFILE_BANNER.attachment()),
    )
    .await?;
    // The application's icon and description (shown as « About me » on the bot's profile).
    // serenity 0.12 has no builder for it: one PATCH /applications/@me.
    if let Some(token) = &data.config.token {
        let body =
            serde_json::json!({ "description": ABOUT, "icon": AVATAR.attachment().to_base64() });
        let res = reqwest::Client::new()
            .patch("https://discord.com/api/v10/applications/@me")
            .header("Authorization", format!("Bot {token}"))
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await;
        match res {
            Ok(r) if r.status().is_success() => {}
            Ok(r) => tracing::warn!("application description: HTTP {}", r.status()),
            Err(e) => tracing::warn!("application description: {e}"),
        }
    }
    store::put_state(&data.platform, PROFILE_KEY, &version).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn images_are_pngs_discord_accepts() {
        for img in [
            AVATAR,
            PROFILE_BANNER,
            HEADER_WELCOME,
            HEADER_RULES,
            HEADER_SUPPORT,
            HEADER_FAQ,
            HEADER_STATUS,
            HEADER_ANNOUNCEMENTS,
            HEADER_DEVLOG,
        ] {
            assert!(
                img.bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                "{} is not a PNG",
                img.file
            );
            // Discord refuses avatars over 10 MB; keep every image well under.
            assert!(img.bytes.len() < 8 * 1024 * 1024, "{} is too big", img.file);
        }
        assert_ne!(HEADER_WELCOME.fingerprint(), HEADER_RULES.fingerprint());
        assert_eq!(HEADER_WELCOME.fingerprint(), HEADER_WELCOME.fingerprint());
    }

    #[test]
    fn about_and_presence_fit() {
        assert!(ABOUT.chars().count() <= 400);
        assert!(PRESENCE.chars().count() <= 128);
    }
}
