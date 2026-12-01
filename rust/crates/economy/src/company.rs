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

/// Bump together with `updated_at` whenever the terms change: every user is then asked to accept them again.
pub const TERMS_VERSION: &str = "2026-12-01";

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
