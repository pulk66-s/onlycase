/**
 * Publisher's legal information. Everything in square brackets must be filled in before going live:
 * these texts are a template and must be reviewed by a lawyer.
 */
export const COMPANY = {
  brand: "OnlyCase",
  legalName: "[Company name]",
  form: "[Legal form, e.g. SAS]",
  capital: "[Share capital] €",
  registration: "[RCS city + SIREN number]",
  vat: "[EU VAT number]",
  address: "[Registered office address]",
  publisher: "[Name of the publication director]",
  email: "[contact@your-domain.com]",
  dpoEmail: "[dpo@your-domain.com]",
  abuseEmail: "[report@your-domain.com]",
  host: { name: "[Host name]", address: "[Host address]", phone: "[Host phone]" },
  mediator: "[Name and contact details of the consumer mediator]",
  paymentProvider: "[Payment provider]",
  ageProvider: "[Age verification provider]",
  updatedAt: "December 1, 2026",
} as const;

/** Bump together with `updatedAt` whenever the terms change: every user is then asked to accept them again. */
export const TERMS_VERSION = "2026-12-01";

export const LEGAL_PAGES = [
  { slug: "mentions-legales", title: "Legal notice" },
  { slug: "cgu", title: "Terms of Use" },
  { slug: "cgv", title: "Terms of Sale" },
  { slug: "confidentialite", title: "Privacy policy (GDPR)" },
  { slug: "cookies", title: "Cookies and local storage" },
  { slug: "jeu-responsable", title: "Responsible play and odds" },
  { slug: "conditions-createurs", title: "Creator terms" },
  { slug: "fonctionnement", title: "How OnlyCase works" },
  { slug: "signalement", title: "Report content" },
] as const;
export type LegalSlug = (typeof LEGAL_PAGES)[number]["slug"];
