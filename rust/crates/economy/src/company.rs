//! Publisher's legal information (`src/lib/legal/company.ts`). Everything in square brackets must be filled in before
//! going live.

pub struct Company {
    pub brand: &'static str,
    pub legal_name: &'static str,
    pub form: &'static str,
    pub capital: &'static str,
    pub registration: &'static str,
    pub vat: &'static str,
    pub address: &'static str,
    pub publisher: &'static str,
    pub email: &'static str,
    pub dpo_email: &'static str,
    pub abuse_email: &'static str,
    pub host_name: &'static str,
    pub host_address: &'static str,
    pub host_phone: &'static str,
    pub mediator: &'static str,
    pub payment_provider: &'static str,
    pub age_provider: &'static str,
    pub updated_at: &'static str,
}

pub const COMPANY: Company = Company {
    brand: "OnlyCase",
    legal_name: "[Company name]",
    form: "[Legal form, e.g. SAS]",
    capital: "[Share capital] €",
    registration: "[RCS city + SIREN number]",
    vat: "[EU VAT number]",
    address: "[Registered office address]",
    publisher: "[Name of the publication director]",
    email: "[contact@your-domain.com]",
    dpo_email: "[dpo@your-domain.com]",
    abuse_email: "[report@your-domain.com]",
    host_name: "[Host name]",
    host_address: "[Host address]",
    host_phone: "[Host phone]",
    mediator: "[Name and contact details of the consumer mediator]",
    payment_provider: "[Payment provider]",
    age_provider: "[Age verification provider]",
    updated_at: "December 1, 2026",
};

/// `TERMS_VERSIONS`: version (ISO date) of the legal texts in force, per language of the texts. Bump a language's date
/// when its texts change: only the members reading that version are asked to accept again. (A test of the Node suite
/// checks this table against src/lib/legal/company.ts.)
pub const TERMS_VERSIONS: &[(&str, &str)] = &[("en", "2026-12-01"), ("fr", "2026-12-01")];

fn version_of(code: &str) -> Option<&'static str> {
    TERMS_VERSIONS.iter().find(|(c, _)| *c == code).map(|(_, v)| *v)
}

/// `legalTextLocale`: the language whose legal texts a member reads, theirs when validated, the French ones otherwise.
pub fn legal_text_locale(locale: platform::Locale) -> platform::Locale {
    let l = platform::i18n::legal_text_locale(locale);
    if version_of(l.as_str()).is_some() { l } else { platform::Locale::FR }
}

/// `termsVersionFor(locale)`: the version a member of this language accepts.
pub fn terms_version_for(locale: &str) -> &'static str {
    let l = legal_text_locale(platform::i18n::as_locale(Some(locale)));
    version_of(l.as_str()).or_else(|| version_of("fr")).expect("TERMS_VERSIONS has the French version")
}

/// `termsOutdated`: never accepted, or an older version than the one in force for their language (ISO dates compare
/// as text).
pub fn terms_outdated(accepted: Option<&str>, locale: &str) -> bool {
    accepted.is_none_or(|v| v.is_empty() || v < terms_version_for(locale))
}

/// (slug, title) of the legal pages.
pub const LEGAL_PAGES: [(&str, &str); 9] = [
    ("mentions-legales", "Legal notice"),
    ("cgu", "Terms of Use"),
    ("cgv", "Terms of Sale"),
    ("confidentialite", "Privacy policy (GDPR)"),
    ("cookies", "Cookies and local storage"),
    ("jeu-responsable", "Responsible play and odds"),
    ("conditions-createurs", "Creator terms"),
    ("fonctionnement", "How OnlyCase works"),
    ("signalement", "Report content"),
];
