/** French translations of the emails the super admin sends to the members. */
const dict: Record<string, string> = {
  // Admin panel
  "Emails": "E-mails",
  "Email the members": "Écrire aux membres",
  "Only verified, active accounts receive it (never banned or demo accounts). Write {username} to greet each member by name.":
    "Seuls les comptes vérifiés et actifs le reçoivent (jamais les comptes bannis ni ceux de démo). Écrivez {username} pour saluer chaque membre par son pseudo.",
  "Everyone": "Tout le monde",
  "Pick members": "Choisir des membres",
  "Selected members": "Membres choisis",
  "Subject": "Objet",
  "News from OnlyCase": "Des nouvelles d'OnlyCase",
  "Hello {username},\n\n…": "Bonjour {username},\n\n…",
  "Send me a test": "M'envoyer un test",
  "Send to {n} member": "Envoyer à {n} membre",
  "Send to {n} members": "Envoyer à {n} membres",
  "Test sent to {email}": "Test envoyé à {email}",
  "Send “{subject}” to {n} members? This can't be undone.": "Envoyer « {subject} » à {n} membres ? C'est irréversible.",
  "Sending to {n} members…": "Envoi à {n} membres…",
  "An email is being sent: wait until it's done before sending another one.": "Un e-mail est en cours d'envoi : attendez qu'il soit terminé avant d'en envoyer un autre.",
  "Sent emails": "E-mails envoyés",
  "No email sent yet.": "Aucun e-mail envoyé pour l'instant.",
  "Sending {sent}/{total}": "Envoi {sent}/{total}",
  "{sent} sent · {failed} failed": "{sent} envoyés · {failed} en échec",
  "{n} sent": "{n} envoyés",
  "Search members": "Rechercher des membres",
  "Remove @{username}": "Retirer @{username}",
  "Add all {n}": "Ajouter les {n}",
  "Email sent to members": "E-mail envoyé aux membres",
  "Recipients · {n}": "Destinataires · {n}",
  "No trace of this email in the log (it keeps 180 days).": "Aucune trace de cet e-mail dans le journal (il est conservé 180 jours).",

  // Server errors
  "Write a subject.": "Écrivez un objet.",
  "Write a message.": "Écrivez un message.",
  "This message is too long.": "Ce message est trop long.",
  "Select at least one member.": "Choisissez au moins un membre.",
  "Too many members selected.": "Trop de membres choisis.",
  "Another email is still being sent. Wait until it's done.": "Un autre e-mail est encore en cours d'envoi. Attendez qu'il soit terminé.",
  "No member can receive this email.": "Aucun membre ne peut recevoir cet e-mail.",

  // The email itself
  "You receive this email because you have an OnlyCase account: {link}": "Vous recevez cet e-mail car vous avez un compte OnlyCase : {link}",
  "You receive this email because you have an OnlyCase account.": "Vous recevez cet e-mail car vous avez un compte OnlyCase.",
  // Email log (every email the app sent)
  "Email log": "Journal des e-mails",
  "Last 7 days: {sent} sent, {failed} failed. Emails are kept 180 days.": "7 derniers jours : {sent} envoyés, {failed} en échec. Les e-mails sont conservés 180 jours.",
  "Search a recipient": "Chercher un destinataire",
  "Failed": "Échec",
  "No email found.": "Aucun e-mail trouvé.",
  "Show more": "Voir plus",
  "Address confirmation": "Confirmation d'adresse",
  "Password reset": "Mot de passe oublié",
  "Email to members": "E-mail aux membres",
  "Test email": "E-mail de test",
  "Beta access granted": "Accès beta accordé",
  "New access request": "Nouvelle demande d'accès",
  "New feature request": "Nouvelle suggestion",
  "Comment on a followed request": "Commentaire sur une suggestion suivie",
  "Followed request updated": "Suggestion suivie mise à jour",
  "Beta welcome": "Bienvenue beta",
  "New beta feedback": "Nouveau retour beta",
  "Photo reported": "Photo signalée",
  "Collection reported": "Collection signalée",
  "Message reported": "Message signalé",
  "Collection to review": "Collection à examiner",
  "Test budget request": "Demande de budget de test",
  "Spending alert": "Alerte de dépense",
  "Format": "Format",
  "Text": "Texte",
  "Preview": "Aperçu",
  "Paste a complete HTML email: it is sent as written, with its own design and footer. The plain-text version is made from it.":
    "Collez un e-mail HTML complet : il part tel quel, avec sa propre mise en page et son pied de page. La version texte est générée à partir de lui.",

  // photos added after publication, creator form
  "Photos to review": "Photos à examiner",
};

export default dict;
