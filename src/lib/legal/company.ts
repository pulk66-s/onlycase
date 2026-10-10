/**
 * Informations légales de l'éditeur. Tout ce qui est entre crochets est à remplir avant la mise en ligne :
 * ces textes sont un modèle et doivent être relus par un juriste.
 */
export const COMPANY = {
  brand: "OnlyCase",
  legalName: "[Raison sociale]",
  form: "[Forme juridique, ex. SAS]",
  capital: "[Capital social] €",
  registration: "[RCS ville + numéro SIREN]",
  vat: "[N° de TVA intracommunautaire]",
  address: "[Adresse du siège social]",
  publisher: "[Nom du directeur de la publication]",
  email: "[contact@votre-domaine.fr]",
  dpoEmail: "[dpo@votre-domaine.fr]",
  abuseEmail: "[signalement@votre-domaine.fr]",
  host: { name: "[Nom de l'hébergeur]", address: "[Adresse de l'hébergeur]", phone: "[Téléphone de l'hébergeur]" },
  mediator: "[Nom et coordonnées du médiateur de la consommation]",
  paymentProvider: "[Prestataire de paiement]",
  ageProvider: "[Prestataire de vérification d'âge]",
  updatedAt: "10 octobre 2026",
} as const;

export const LEGAL_PAGES = [
  { slug: "mentions-legales", title: "Mentions légales" },
  { slug: "cgu", title: "Conditions d'utilisation" },
  { slug: "cgv", title: "Conditions de vente" },
  { slug: "confidentialite", title: "Confidentialité (RGPD)" },
  { slug: "cookies", title: "Cookies et stockage local" },
  { slug: "jeu-responsable", title: "Jeu responsable et probabilités" },
  { slug: "conditions-createurs", title: "Conditions créateurs" },
  { slug: "signalement", title: "Signaler un contenu" },
] as const;
export type LegalSlug = (typeof LEGAL_PAGES)[number]["slug"];
