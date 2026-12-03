/** Double authentification (flag twoFactor : connexion, réglages du compte, modération, src/server/two-factor.ts). */
const twoFactor: Record<string, string> = {
  // Serveur
  "Two-factor authentication is not available right now (no encryption key is configured on the server). Try again later.":
    "La double authentification n'est pas disponible pour l'instant (aucune clé de chiffrement n'est configurée sur le serveur). Réessaie plus tard.",
  "Invalid code. Check your authenticator app (or use a recovery code) and try again.": "Code invalide. Vérifie ton application d'authentification (ou utilise un code de secours) et réessaie.",
  "Moderators must turn on two-factor authentication first: Profile → Account settings → Two-factor authentication.":
    "Les modérateurs doivent d'abord activer la double authentification : Profil → Réglages du compte → Double authentification.",
  "Two-factor authentication is already on.": "La double authentification est déjà activée.",
  "Start the setup again: no two-factor setup is in progress.": "Recommence la configuration : aucune configuration de double authentification n'est en cours.",
  "Two-factor authentication is not on.": "La double authentification n'est pas activée.",
  "Log in again with your two-factor code to use the moderation tools.": "Reconnecte-toi avec ton code de double authentification pour utiliser les outils de modération.",
  "Incorrect password.": "Mot de passe incorrect.",
  "For your security, log in again, then change two-factor authentication within 10 minutes.":
    "Par sécurité, reconnecte-toi, puis modifie la double authentification dans les 10 minutes.",
  "Your sign-in has expired. Log in again.": "Ta connexion a expiré. Connecte-toi à nouveau.",

  // Connexion
  "Two-factor authentication": "Double authentification",
  "Enter the 6-digit code from your authenticator app, or one of your recovery codes.": "Saisis le code à 6 chiffres de ton application d'authentification, ou l'un de tes codes de secours.",
  "Code": "Code",

  // Réglages du compte
  "Two-factor authentication is on ✓": "Double authentification activée ✓",
  "Two-factor authentication is off.": "Double authentification désactivée.",
  "On · {n} recovery code left": "Activée · {n} code de secours restant",
  "On · {n} recovery codes left": "Activée · {n} codes de secours restants",
  "Not available yet: the server has no encryption key for it.": "Pas encore disponible : le serveur n'a pas de clé de chiffrement pour cela.",
  "Off: required to use the moderation tools.": "Désactivée : obligatoire pour utiliser les outils de modération.",
  "Off: add a code from an authenticator app to your sign-in.": "Désactivée : ajoute un code d'application d'authentification à ta connexion.",
  "Turn on": "Activer",
  "Turn off": "Désactiver",
  "Add OnlyCase to your authenticator app (Google Authenticator, Aegis, 1Password…): open the link on this device, or type the key by hand.":
    "Ajoute OnlyCase à ton application d'authentification (Google Authenticator, Aegis, 1Password…) : ouvre le lien sur cet appareil, ou saisis la clé à la main.",
  "Open in my authenticator app": "Ouvrir dans mon application d'authentification",
  "Setup key": "Clé de configuration",
  "6-digit code": "Code à 6 chiffres",
  "Then enter the code the app shows to confirm.": "Saisis ensuite le code affiché par l'application pour confirmer.",
  "Confirm": "Confirmer",
  "Code or recovery code": "Code ou code de secours",
  "Recovery codes": "Codes de secours",
  "Save these recovery codes now: each one signs you in once if you lose your phone. They won't be shown again.":
    "Enregistre ces codes de secours maintenant : chacun te connecte une fois si tu perds ton téléphone. Ils ne seront plus affichés.",
  "Copied ✓": "Copié ✓",
  "I saved them": "Je les ai enregistrés",

  // Modération
  "Two-factor authentication reset": "Double authentification réinitialisée",
  "Reset the two-factor authentication of @{username}? They will sign in with their password alone until they set it up again.":
    "Réinitialiser la double authentification de @{username} ? Ce compte se connectera avec son seul mot de passe jusqu'à ce qu'il la configure à nouveau.",
  "This account has no two-factor authentication.": "Ce compte n'a pas de double authentification.",
  "Reset 2FA": "Réinitialiser la 2FA",
};
export default twoFactor;
