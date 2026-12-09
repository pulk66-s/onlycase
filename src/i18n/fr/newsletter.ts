/** French translations of the weekly newsletter: the super admin's panel, the profile switch, the unsubscribe page. */
const dict: Record<string, string> = {
  // Admin panel
  "Weekly newsletter": "Newsletter hebdo",
  "Every Monday the newsletter of the past week is drafted on its own: features switched on, feature requests shipped, and what the weekly Claude job wrote from the changes deployed. You get an email at 10:00; nothing reaches the members until you send it.":
    "Chaque lundi, la newsletter de la semaine écoulée se prépare toute seule : fonctionnalités activées, idées livrées, et ce que le job Claude hebdo a rédigé à partir des changements déployés. Vous recevez un e-mail à 10 h ; rien ne part aux membres avant que vous l'envoyiez.",
  "The “Weekly newsletter” feature is off: no draft is made on its own and sending is blocked. You can still prepare, edit and test one.":
    "La fonctionnalité « Weekly newsletter » est désactivée : aucun brouillon n'est préparé tout seul et l'envoi est bloqué. Vous pouvez quand même en préparer, modifier et tester un.",
  "Prepare last week's": "Préparer celle de la semaine dernière",
  "Prepare this week's": "Préparer celle de cette semaine",
  "No newsletter yet.": "Aucune newsletter pour l'instant.",
  "Week of {period}": "Semaine du {period}",
  "Sent": "Envoyée",
  "Skipped": "Ignorée",
  "Introduction": "Introduction",
  "Write {username} to greet each member by name. Untick an item to leave it out; what you change here is never overwritten by the automatic passes.":
    "Écrivez {username} pour saluer chaque membre par son pseudo. Décochez un élément pour l'écarter ; ce que vous modifiez ici n'est jamais écrasé par les passes automatiques.",
  "No item yet: add one, or wait for the weekly Claude job.": "Aucun élément pour l'instant : ajoutez-en un, ou attendez le job Claude hebdo.",
  "Include in the newsletter": "Inclure dans la newsletter",
  "Section": "Rubrique",
  "New feature": "Nouveauté",
  "Improvement": "Amélioration",
  "Fix": "Correction",
  "Your idea, shipped": "Votre idée, livrée",
  "Feature switched on": "Fonctionnalité activée",
  "Feature request": "Idée du tableau",
  "Claude": "Claude",
  "Added by hand": "Ajouté à la main",
  "Edited": "Modifié",
  "What changes for the members": "Ce qui change pour les membres",
  "Add an item": "Ajouter un élément",
  "Closing words": "Mot de la fin",
  "Skip this week": "Ignorer cette semaine",
  "Skip the newsletter of {week}? Nothing will be sent for this week.": "Ignorer la newsletter {week} ? Rien ne sera envoyé pour cette semaine.",
  "Bring this draft back": "Reprendre ce brouillon",
  "Leave without saving your changes?": "Quitter sans enregistrer vos modifications ?",
  "Unsaved changes: the preview shows the last saved version.": "Modifications non enregistrées : l'aperçu montre la dernière version enregistrée.",
  "Unknown week.": "Semaine inconnue.",
  "This newsletter was already sent or skipped.": "Cette newsletter a déjà été envoyée ou ignorée.",
  "The newsletter changed meanwhile: reload it.": "La newsletter a changé entre-temps : rechargez-la.",
  "Tick at least one item to send.": "Cochez au moins un élément à envoyer.",
  // Email to the super admin
  "Newsletter {week} ready to review": "Newsletter {week} prête à relire",
  "The draft of the newsletter for the week of {from} to {to} is ready: {included} of {items} items ticked.":
    "Le brouillon de la newsletter de la semaine du {from} au {to} est prêt : {included} éléments cochés sur {items}.",
  "Nothing is sent to the members until you send it. Review it, edit it, send yourself a test, then send it or skip the week:":
    "Rien ne part aux membres avant que vous l'envoyiez. Relisez-la, modifiez-la, envoyez-vous un test, puis envoyez-la ou ignorez la semaine :",
  // Profile
  "Once a week, the new features and fixes of OnlyCase.": "Une fois par semaine, les nouveautés et corrections d'OnlyCase.",
  // Unsubscribe page
  "Open OnlyCase": "Ouvrir OnlyCase",
  "This account no longer exists": "Ce compte n'existe plus",
  "You no longer receive the newsletter": "Vous ne recevez plus la newsletter",
  "You can turn it back on in your profile.": "Vous pouvez la réactiver depuis votre profil.",
  "Stop receiving the newsletter?": "Ne plus recevoir la newsletter ?",
  "You will no longer receive the weekly OnlyCase newsletter. Account emails (security, purchases) are still sent.":
    "Vous ne recevrez plus la newsletter hebdomadaire d'OnlyCase. Les e-mails liés à votre compte (sécurité, achats) restent envoyés.",
  "Unsubscribe": "Se désinscrire",
  "Something went wrong. Turn the newsletter off in your profile instead.": "Une erreur est survenue. Désactivez plutôt la newsletter depuis votre profil.",
};

export default dict;
