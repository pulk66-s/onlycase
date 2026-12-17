//! Settings of the bot, from the environment (the same `/srv/onlycase/.env` as the site, plus its own variables).

use platform::Settings;

/// The OnlyCase Discord server.
pub const DEFAULT_GUILD_ID: u64 = 1_582_460_031_658_627_232;

#[derive(Clone)]
pub struct Config {
    /// `DISCORD_TOKEN`: the bot's token (Discord Developer Portal → Bot).
    pub token: Option<String>,
    /// `DISCORD_GUILD_ID`: the only server the bot serves; any other is left at once.
    pub guild_id: u64,
    /// `DISCORD_LINK_SECRET`: signs the links of /lier (at least 32 characters).
    pub link_secret: Vec<u8>,
    /// `GITHUB_WEBHOOK_SECRET`: secret of the repository's webhook; without it, /discord/github answers 404.
    pub github_secret: Option<Vec<u8>>,
    /// `DISCORD_HTTP_ADDR`: where the link page and the webhook listen (nginx forwards /discord/ to it).
    pub http_addr: String,
    /// `APP_URL`: the site.
    pub app_url: String,
    /// `DISCORD_HEALTH_URL`: what #statut checks every minute (default: the site's home page).
    pub health_url: String,
    /// `ANTHROPIC_API_KEY`: the assistant's key; without it the assistant stays closed even with its flag on.
    pub anthropic_key: Option<String>,
    /// `DISCORD_ASSISTANT_MODEL`: the Claude model of the assistant (default `claude-opus-5-5`).
    pub assistant_model: String,
    /// `DISCORD_ASSISTANT_DAILY`: questions the assistant answers per day for the whole server (default 300).
    pub assistant_daily: usize,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never print the secrets.
        f.debug_struct("Config").field("guild_id", &self.guild_id).field("http_addr", &self.http_addr).field("app_url", &self.app_url).finish_non_exhaustive()
    }
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    #[error("DISCORD_ASSISTANT_DAILY is not a number")]
    AssistantDaily,
    #[error("DISCORD_LINK_SECRET is missing or shorter than 32 characters (openssl rand -hex 32)")]
    LinkSecret,
    #[error("DISCORD_GUILD_ID is not a Discord id")]
    GuildId,
    #[error("APP_URL is missing")]
    AppUrl,
}

impl Config {
    pub fn from_settings(s: &Settings) -> Result<Self, ConfigError> {
        let link_secret = s.var("DISCORD_LINK_SECRET").filter(|v| v.len() >= 32).ok_or(ConfigError::LinkSecret)?.as_bytes().to_vec();
        let guild_id = match s.var("DISCORD_GUILD_ID").filter(|v| !v.is_empty()) {
            Some(v) => v.parse().map_err(|_| ConfigError::GuildId)?,
            None => DEFAULT_GUILD_ID,
        };
        let app_url = s.var("APP_URL").filter(|v| !v.is_empty()).ok_or(ConfigError::AppUrl)?.trim_end_matches('/').to_string();
        Ok(Self {
            token: s.var("DISCORD_TOKEN").filter(|v| !v.is_empty()).map(str::to_string),
            guild_id,
            link_secret,
            github_secret: s.var("GITHUB_WEBHOOK_SECRET").filter(|v| !v.is_empty()).map(|v| v.as_bytes().to_vec()),
            http_addr: s.var("DISCORD_HTTP_ADDR").filter(|v| !v.is_empty()).unwrap_or("127.0.0.1:4100").to_string(),
            anthropic_key: s.var("ANTHROPIC_API_KEY").filter(|v| !v.trim().is_empty()).map(|v| v.trim().to_string()),
            assistant_model: s.var("DISCORD_ASSISTANT_MODEL").filter(|v| !v.is_empty()).unwrap_or(crate::assistant::claude::DEFAULT_MODEL).to_string(),
            assistant_daily: match s.var("DISCORD_ASSISTANT_DAILY").filter(|v| !v.is_empty()) {
                Some(v) => v.parse().map_err(|_| ConfigError::AssistantDaily)?,
                None => 300,
            },
            health_url: s.var("DISCORD_HEALTH_URL").filter(|v| !v.is_empty()).map(str::to_string).unwrap_or_else(|| format!("{app_url}/")),
            app_url,
        })
    }

    /// Host of the site (links to it may be published).
    pub fn site_host(&self) -> String {
        platform::http::url_host(&self.app_url).unwrap_or_default()
    }

    /// The link page, in the member's language (`l`: not signed, it only chooses the words).
    pub fn link_url(&self, token: &str, lang: crate::lang::Lang) -> String {
        format!("{}/discord/lier?t={}&l={}", self.app_url, url::form_urlencoded::byte_serialize(token.as_bytes()).collect::<String>(), lang.code())
    }

    /// The help centre of the site in a language (English has no prefix).
    pub fn help_url(&self, lang: crate::lang::Lang) -> String {
        format!("{}{}/aide", self.app_url, lang.pick("", "/fr"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_errors() {
        let base = Settings::from_vars([("APP_URL", "https://onlycase.fr/"), ("DISCORD_LINK_SECRET", "x".repeat(32).as_str())]);
        let c = Config::from_settings(&base).unwrap();
        assert_eq!(c.guild_id, DEFAULT_GUILD_ID);
        assert_eq!(c.app_url, "https://onlycase.fr");
        assert_eq!(c.health_url, "https://onlycase.fr/");
        assert_eq!(c.http_addr, "127.0.0.1:4100");
        assert_eq!(c.site_host(), "onlycase.fr");
        assert_eq!(c.link_url("v1.1.2.YQ.ab", crate::lang::Lang::Fr), "https://onlycase.fr/discord/lier?t=v1.1.2.YQ.ab&l=fr");
        assert_eq!(c.help_url(crate::lang::Lang::En), "https://onlycase.fr/aide");
        assert_eq!(c.help_url(crate::lang::Lang::Fr), "https://onlycase.fr/fr/aide");
        assert!(c.github_secret.is_none() && c.token.is_none() && c.anthropic_key.is_none());
        assert_eq!((c.assistant_model.as_str(), c.assistant_daily), ("claude-opus-5-5", 300));
        let a = Config::from_settings(&base.clone().with("ANTHROPIC_API_KEY", "sk-ant-x").with("DISCORD_ASSISTANT_DAILY", "50")).unwrap();
        assert_eq!((a.anthropic_key.as_deref(), a.assistant_daily), (Some("sk-ant-x"), 50));
        assert!(!format!("{a:?}").contains("sk-ant"));
        assert_eq!(Config::from_settings(&base.clone().with("DISCORD_ASSISTANT_DAILY", "many")).unwrap_err(), ConfigError::AssistantDaily);
        assert!(!format!("{c:?}").contains("xxxx"));

        assert_eq!(Config::from_settings(&base.clone().with("DISCORD_LINK_SECRET", "short")).unwrap_err(), ConfigError::LinkSecret);
        assert_eq!(Config::from_settings(&base.clone().with("DISCORD_GUILD_ID", "abc")).unwrap_err(), ConfigError::GuildId);
        assert_eq!(Config::from_settings(&base.clone().without("APP_URL")).unwrap_err(), ConfigError::AppUrl);
    }
}
