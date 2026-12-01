/**
 * Authorities (src/server/legal.ts, components/legal-admin.tsx): emergency takedown, legal holds, register of requisitions,
 * export for an authority, PHAROS procedure. Admin texts: neutral wording, like the rest of the moderation panel. The message
 * shown to a member whose erasure is deferred: tutoiement.
 */
const authorities: Record<string, string> = {
  // Section and access
  "Authorities": "Autorités",
  "SUPER_ADMIN_EMAIL is not set: every administrator can open the register of requisitions and the legal holds. Set it in production.":
    "SUPER_ADMIN_EMAIL n'est pas défini : tout administrateur peut ouvrir le registre des réquisitions et les gels. À définir en production.",
  "SUPER_ADMIN_EMAIL is not set on this server: the register of requisitions, the legal holds and the exports are closed until it is set (deploy/systemd/onlycase.service, .env.example).":
    "SUPER_ADMIN_EMAIL n'est pas défini sur ce serveur : le registre des réquisitions, les gels et les exports restent fermés tant qu'il ne l'est pas (deploy/systemd/onlycase.service, .env.example).",
  "The register of requisitions and the legal holds are reserved to the super admin.": "Le registre des réquisitions et les gels sont réservés au super admin.",

  // Emergency takedown
  "Emergency takedown": "Retrait d'urgence",
  "Emergency takedown…": "Retrait d'urgence…",
  "For child sexual abuse material or an order of an authority: hides the content everywhere at once and keeps its evidence under a legal hold.":
    "Pour un contenu pédopornographique ou sur ordre d'une autorité : masque le contenu partout, immédiatement, et gèle ses preuves.",
  "What to take down": "Que retirer",
  "Account": "Compte",
  "Photo id": "Identifiant de la photo",
  "Collection id or address (slug)": "Identifiant ou adresse (slug) de la collection",
  "Username, e-mail address, creator handle or id": "Pseudo, adresse e-mail, @ de créateur ou identifiant",
  "The photo is hidden everywhere at once, for everyone but the moderators (collections, trades, exports, media links).":
    "La photo est masquée partout, immédiatement, pour tous sauf les modérateurs (collections, échanges, exports, liens des médias).",
  "The collection and all its photos are hidden everywhere at once, its creator and its collectors included.":
    "La collection et toutes ses photos sont masquées partout, immédiatement, y compris pour sa créatrice ou son créateur et ses collectionneurs.",
  "The account is banned, its content and its conversations are hidden everywhere at once.":
    "Le compte est banni, ses contenus et ses conversations sont masqués partout, immédiatement.",
  "Ground": "Motif",
  "Order of an authority": "Injonction d'une autorité",
  "Order in the register (required)": "Injonction du registre (obligatoire)",
  "Linked requisition (optional)": "Réquisition liée (facultatif)",
  "No requisition": "Aucune réquisition",
  "Facts for the person concerned (statement of reasons)": "Faits pour la personne concernée (exposé des motifs)",
  "The authority requires confidentiality: do not send the statement of reasons now": "L'autorité exige la confidentialité : ne pas envoyer l'exposé des motifs maintenant",
  "Who requires it, and why (kept in the register)": "Qui l'exige, et pourquoi (conservé au registre)",
  "Send it from": "L'envoyer à partir du",
  "or once this condition is met": "ou quand cette condition est remplie",
  "Take down now": "Retirer maintenant",
  "Take this content down now? {effect}": "Retirer ce contenu maintenant ? {effect}",
  "Taken down. The statement of reasons was sent.": "Contenu retiré. L'exposé des motifs a été envoyé.",
  "Taken down. The statement of reasons waits (confidentiality).": "Contenu retiré. L'exposé des motifs attend (confidentialité).",
  "Takedowns": "Retraits d'urgence",
  "Takedown": "Retrait",
  "Active": "Actif",
  "Lifted": "Levé",
  "Lift": "Lever",
  "Lifted: {note}": "Levé : {note}",
  "Statement withheld: {reason}": "Exposé des motifs retenu : {reason}",
  "from {date}": "à partir du {date}",
  "No statement (account deleted)": "Pas d'exposé des motifs (compte supprimé)",
  "The date has come: check with the authority, then send the statement.": "La date est arrivée : vérifier auprès de l'autorité, puis envoyer l'exposé des motifs.",
  "Send the statement": "Envoyer l'exposé des motifs",
  "Has the confidentiality ended? The person concerned gets the statement of reasons by e-mail.": "La confidentialité a-t-elle pris fin ? La personne concernée reçoit l'exposé des motifs par e-mail.",
  "Lift the takedown of {target}? Nothing is shown again by itself: restore the content by hand after review. Reason:":
    "Lever le retrait de {target} ? Rien n'est réaffiché automatiquement : rétablir le contenu à la main après examen. Motif :",
  "Takedown lifted": "Retrait levé",
  "Under an emergency takedown: lift it first (Authorities section).": "Sous retrait d'urgence : le lever d'abord (onglet Autorités).",
  "Pick what to take down.": "Choisir ce qu'il faut retirer.",
  "Pick the ground of the takedown.": "Choisir le motif du retrait.",
  "Describe the facts: they make the statement of reasons sent to the person concerned.": "Décrire les faits : ils forment l'exposé des motifs envoyé à la personne concernée.",
  "Say which authority requires confidentiality, and why.": "Indiquer quelle autorité exige la confidentialité, et pourquoi.",
  "Give a date or a condition for sending the statement of reasons later.": "Indiquer une date ou une condition pour envoyer l'exposé des motifs plus tard.",
  "Link the order in the register of requisitions first.": "Enregistrer d'abord l'injonction dans le registre des réquisitions et la lier.",
  "This content is already under an emergency takedown.": "Ce contenu fait déjà l'objet d'un retrait d'urgence.",
  "The statement of reasons was already sent.": "L'exposé des motifs a déjà été envoyé.",
  "The account concerned no longer exists: there is nobody to notify.": "Le compte concerné n'existe plus : personne à notifier.",
  "This takedown was already lifted.": "Ce retrait a déjà été levé.",
  "Say why the takedown is lifted.": "Indiquer pourquoi le retrait est levé.",
  "Nothing matches this identifier.": "Rien ne correspond à cet identifiant.",
  "Invalid date.": "Date invalide.",
  // Clauses of the statement of reasons (sent to the member)
  "French Criminal Code, art. 227-23 (child sexual abuse material)": "Code pénal, art. 227-23 (images pédopornographiques)",
  "Order of a competent authority (art. 9 DSA, art. 6 LCEN)": "Injonction d'une autorité compétente (art. 9 DSA, art. 6 LCEN)",
  // Refusals that never say why (a creator must not learn about a hold)
  "This collection can't be deleted right now.": "Cette collection ne peut pas être supprimée pour le moment.",
  "This photo can't be deleted right now.": "Cette photo ne peut pas être supprimée pour le moment.",
  "Under a legal hold: this photo cannot be deleted. Hide it instead.": "Sous gel judiciaire : cette photo ne peut pas être supprimée. La masquer à la place.",
  "This message is under a legal hold: it cannot be deleted.": "Ce message est sous gel judiciaire : il ne peut pas être supprimé.",

  // Register of requisitions
  "Register of requisitions and orders": "Registre des réquisitions et injonctions",
  "Record a requisition": "Enregistrer une réquisition",
  "Super admin only. Every opening of a requisition, file download and export is written in the journal.":
    "Réservé au super admin. Chaque ouverture d'une réquisition, téléchargement de fichier et export est inscrit au journal.",
  "Record": "Enregistrer",
  "Requisition recorded; the accounts named are under a legal hold.": "Réquisition enregistrée ; les comptes visés sont gelés.",
  "Requisition updated": "Réquisition mise à jour",
  "No requisition recorded.": "Aucune réquisition enregistrée.",
  "Received": "Reçue le",
  "Authority": "Autorité",
  "Reference": "Référence",
  "Deadline": "Échéance",
  "Confidential": "Confidentielle",
  "Late": "En retard",
  "Not handled yet": "Pas encore traitée",
  "Answered": "Répondue",
  "Closed": "Clôturée",
  "e.g. Paris court, OFMIN, gendarmerie": "ex. : TJ de Paris, OFMIN, gendarmerie",
  "Their reference": "Leur référence",
  "Received on": "Reçue le",
  "Data concerned (accounts, contents, as the authority wrote them)": "Données visées (comptes, contenus, tels que l'autorité les désigne)",
  "Accounts concerned: usernames, e-mail addresses or handles, separated by commas (put under a legal hold)":
    "Comptes visés : pseudos, adresses e-mail ou @, séparés par des virgules (gelés)",
  "Data requested (the identity of the accounts is always included)": "Données demandées (l'identité des comptes est toujours incluse)",
  "Connection logs (IP, date, method)": "Données de connexion (IP, date, méthode)",
  "Purchases": "Achats",
  "Messages of the conversations named": "Messages des conversations visées",
  "Every message of the accounts (only if the authority asks for all of them)": "Tous les messages des comptes (seulement si l'autorité les demande tous)",
  "Conversations named: their identifiers, separated by commas (put under a legal hold; the only ones exported with « Messages of the conversations named »)":
    "Conversations visées : leurs identifiants, séparés par des virgules (gelées ; les seules exportées avec « Messages des conversations visées »)",
  "Conversations named": "Conversations visées",
  "At most {max} conversations.": "{max} conversations au maximum.",
  "Unknown conversation: {ref}": "Conversation inconnue : {ref}",
  "This collection can't be changed right now.": "Cette collection ne peut pas être modifiée pour le moment.",
  "Moderation history": "Historique de modération",
  "The authority requires confidentiality": "L'autorité exige la confidentialité",
  "Our answer": "Notre réponse",
  "Answered on": "Répondue le",
  "deadline {date}": "échéance le {date}",
  "Data concerned": "Données visées",
  "Accounts concerned": "Comptes visés",
  "Data requested": "Données demandées",
  "Identity": "Identité",
  "Files": "Fichiers",
  "No file.": "Aucun fichier.",
  "{n} KB": "{n} Ko",
  "Attach a file (PDF, JPEG or PNG, 20 MB)": "Joindre un fichier (PDF, JPEG ou PNG, 20 Mo)",
  "File attached": "Fichier joint",
  "Export for the authority": "Export pour l'autorité",
  "One JSON file: the requisition's reference, the identity of each account (e-mail, username, KYC status, never the documents) and the data requested.":
    "Un seul fichier JSON : la référence de la réquisition, l'identité de chaque compte (e-mail, pseudo, statut KYC, jamais les pièces) et les données demandées.",
  "Export the data": "Exporter les données",
  "Exporting…": "Export en cours…",
  "Export failed": "L'export a échoué",
  "Export the data requested for {ref}? The package, its SHA-256 and the time are recorded in the register.":
    "Exporter les données demandées pour {ref} ? Le paquet, son SHA-256 et l'heure sont inscrits au registre.",
  "Package exported. SHA-256: {hash}": "Paquet exporté. SHA-256 : {hash}",
  "Holds and takedowns": "Gels et retraits",
  "Name the authority.": "Indiquer l'autorité.",
  "Give the authority's reference.": "Indiquer la référence de l'autorité.",
  "Give the date it was received.": "Indiquer la date de réception.",
  "Describe what the requisition is about.": "Décrire l'objet de la réquisition.",
  "At most {max} accounts.": "{max} comptes au maximum.",
  "Unknown account: {ref}": "Compte inconnu : {ref}",
  "Name the accounts concerned first: the package would be empty.": "Indiquer d'abord les comptes visés : le paquet serait vide.",
  "Choose a file.": "Choisir un fichier.",
  "File is empty or too large (20 MB maximum).": "Fichier vide ou trop lourd (20 Mo maximum).",
  "Unsupported file: attach a PDF, JPEG or PNG file.": "Fichier non accepté : joindre un PDF, un JPEG ou un PNG.",

  // Legal holds
  "Legal holds": "Gels judiciaires",
  "Held data is never deleted by the retention purge, nor by an account deletion (deferred, the member is told why), nor restored by a complaint.":
    "Les données gelées ne sont jamais supprimées par la purge de conservation, ni par une suppression de compte (reportée, le membre en est informé), ni rétablies par une réclamation.",
  "Applies to": "Porte sur",
  "Account (all its data)": "Compte (toutes ses données)",
  "Connection logs of an account": "Données de connexion d'un compte",
  "E-mail address": "Adresse e-mail",
  "Identifier": "Identifiant",
  "Reason": "Motif",
  "Place a hold": "Geler",
  "Legal hold placed": "Gel posé",
  "Legal hold lifted": "Gel levé",
  "since {date}": "depuis le {date}",
  "takedown of {target}": "retrait de {target}",
  "Lift the hold on {label}? Its data goes back to its normal retention, and a deferred erasure completes. Reason:":
    "Lever le gel de {label} ? Ses données reviennent à leur durée de conservation normale, et un effacement reporté s'achève. Motif :",
  "Pick what the hold applies to.": "Choisir ce que le gel concerne.",
  "Give the reason of the hold.": "Indiquer le motif du gel.",
  "Say why the hold ends.": "Indiquer pourquoi le gel prend fin.",
  "This hold was already lifted.": "Ce gel a déjà été levé.",

  // Journal
  "Requisition recorded": "Réquisition enregistrée",
  "Requisition viewed": "Réquisition consultée",
  "Data exported for an authority": "Données exportées pour une autorité",
  "Requisition file downloaded": "Fichier de réquisition téléchargé",
  "Erasure deferred (legal hold)": "Effacement reporté (gel judiciaire)",
  "Deferred erasure completed": "Effacement reporté effectué",

  // PHAROS
  "Reporting to PHAROS": "Signalement à PHAROS",
  "No automatic report: a person decides and reports by hand (procedure: docs/AUTHORITIES.md).": "Aucun signalement automatique : une personne décide et signale à la main (procédure : docs/AUTHORITIES.md).",
  "When: any child sexual abuse material, and any manifestly illegal content that is serious (terrorism, incitement to hatred or violence, human trafficking), as soon as you see it.":
    "Quand : tout contenu pédopornographique, et tout contenu manifestement illicite et grave (terrorisme, incitation à la haine ou à la violence, traite des êtres humains), dès qu'il est constaté.",
  "First: emergency takedown above (ground “Child sexual abuse material”). It hides the content and keeps its evidence under a legal hold.":
    "D'abord : retrait d'urgence ci-dessus (motif « Contenu pédopornographique »). Il masque le contenu et gèle ses preuves.",
  "Then report it on internet-signalement.gouv.fr: the address of the content, what it is, the date, the account that published it. Never download, copy or forward the images yourself, not even to the authorities.":
    "Puis le signaler sur internet-signalement.gouv.fr : l'adresse du contenu, sa nature, la date, le compte qui l'a publié. Ne jamais télécharger, copier ni transférer soi-même les images, pas même aux autorités.",
  "Keep: the PHAROS acknowledgement (record it in the register as a requisition with the authority “PHAROS”, file attached), the takedown and its holds. Do not lift them without the authorities' word.":
    "Conserver : l'accusé de réception PHAROS (l'inscrire au registre comme une réquisition de l'autorité « PHAROS », fichier joint), le retrait et ses gels. Ne pas les lever sans l'accord des autorités.",
  "Open internet-signalement.gouv.fr": "Ouvrir internet-signalement.gouv.fr",

  // Account deletion (member, tutoiement)
  "Your account is closed. Part of your data must be kept for a legal obligation (GDPR art. 17(3)(b) and (e)): its erasure is deferred until that obligation ends, then it happens automatically.":
    "Ton compte est fermé. Une partie de tes données doit être conservée pour une obligation légale (RGPD, art. 17-3-b et e) : son effacement est reporté jusqu'à la fin de cette obligation, puis il se fait automatiquement.",
};

export default authorities;
