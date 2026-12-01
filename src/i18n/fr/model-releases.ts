/** Personnes représentées et model releases (flag modelReleases : studio, file de revue, src/server/model-releases.ts). */
const modelReleases: Record<string, string> = {
  // Attestation (texte versionné, src/lib/model-releases.ts : changer le texte = changer ATTESTATION_VERSION)
  "I certify that I hold all rights to these photos, that every person listed is an adult and has given their written consent to this publication, and that nobody else can be recognized in them.":
    "Je certifie détenir tous les droits sur ces photos, que chaque personne listée est majeure et a donné son accord écrit pour cette publication, et que personne d'autre n'y est reconnaissable.",

  // Serveur
  "List the people depicted in these photos (at least one).": "Liste les personnes représentées sur ces photos (au moins une).",
  "At most {max} people depicted per collection.": "{max} personnes représentées au maximum par collection.",
  "Each person depicted needs an alias or a name ({max} characters at most).": "Chaque personne représentée a besoin d'un pseudo ou d'un nom ({max} caractères au maximum).",
  "Only one person depicted can be you.": "Une seule personne représentée peut être toi.",
  "Certify that every person depicted is an adult and has consented.": "Certifie que chaque personne représentée est majeure et a donné son accord.",
  "This collection is suspended.": "Cette collection est suspendue.",
  "Releases can't be stored right now (no encryption key is configured). Try again later.": "Les autorisations signées ne peuvent pas être enregistrées pour l'instant (aucune clé de chiffrement n'est configurée). Réessaie plus tard.",
  "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum).": "Envoie l'autorisation signée en PDF, JPEG ou PNG (10 Mo maximum).",
  "Give a reason to open this release ({min} to {max} characters).": "Indique un motif pour ouvrir cette autorisation ({min} à {max} caractères).",
  "This release can't be read.": "Cette autorisation est illisible.",
  "Invalid list of people depicted.": "Liste des personnes représentées invalide.",
  "A person whose release is on file keeps their name: list them under it, or add a new person.": "Une personne dont l'autorisation est enregistrée garde son nom : liste-la sous ce nom, ou ajoute une nouvelle personne.",

  // Studio
  "list the people depicted below": "liste les personnes représentées ci-dessous",
  "Who is depicted?": "Qui est représenté ?",
  "Before adding photos, confirm who appears in them: list every person who can be recognized, you included, and certify again for each one.":
    "Avant d'ajouter des photos, confirme qui y apparaît : liste chaque personne reconnaissable, toi compris·e, et certifie à nouveau pour chacune.",
  "List every person who can be recognized in these photos, you included. Each one must be an adult and have agreed in writing.":
    "Liste chaque personne reconnaissable sur ces photos, toi compris·e. Chacune doit être majeure et avoir donné son accord par écrit.",
  "Alias or name": "Pseudo ou nom",
  "This is me": "C'est moi",
  "Adult (18 or older)": "Majeur·e (18 ans ou plus)",
  "Gave written consent": "A donné son accord écrit",
  "Remove": "Retirer",
  "+ Add a person": "+ Ajouter une personne",
  "Release stored (encrypted) ✓": "Autorisation enregistrée (chiffrée) ✓",
  "Signed releases": "Autorisations signées",
  "Optional: attach the release each person signed (PDF, JPEG or PNG, 10 MB max). It is encrypted as soon as it arrives; only a moderator can open it, with a reason, and every opening is recorded.":
    "Facultatif : joins l'autorisation signée par chaque personne (PDF, JPEG ou PNG, 10 Mo max). Elle est chiffrée dès réception ; seul·e un·e modérateur·rice peut l'ouvrir, avec un motif, et chaque ouverture est enregistrée.",
  "that's you": "c'est toi",
  "{n} release on file": "{n} autorisation enregistrée",
  "{n} releases on file": "{n} autorisations enregistrées",
  "no release yet": "aucune autorisation pour l'instant",
  "Attach a release": "Joindre une autorisation",

  // Modération
  "Model release opened": "Autorisation signée ouverte",
  "Why do you open this release? (recorded in the journal)": "Pourquoi ouvres-tu cette autorisation ? (inscrit au journal)",
  "No one listed as depicted (submitted before the list existed).": "Aucune personne listée (collection soumise avant la liste).",
  "the creator": "le créateur ou la créatrice",
  "adult, consent certified": "majeur·e, accord certifié",
  "NOT certified": "NON certifié",
  "certified {date}": "certifié le {date}",
  "Open release": "Ouvrir l'autorisation",
  "opened {n} time": "ouverte {n} fois",
  "opened {n} times": "ouverte {n} fois",
};

export default modelReleases;
