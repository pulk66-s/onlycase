import type { Locale } from "@/i18n/config";
import type { FlagKey } from "@/lib/flags";
import { FOIL_CHANCE } from "@/lib/draw/foil";

/**
 * The in-app help guide: one page per feature, written per locale (like the legal pages) rather than through the
 * dictionary, since it is long prose. In the text, `[[Label]]` marks an on-screen button or label and `**text**` is bold.
 */
export type HelpGroup = "member" | "creator" | "beta";
/** Where the "Go there" button leads. */
export type HelpTarget = "explore" | "collection" | "trades" | "messages" | "studio" | "fairness" | "profile" | "beta";
/** A step: what to do, then an optional detail line. */
export type HelpStep = [string, string?];
export type HelpSection = {
  h: string;
  steps?: HelpStep[];
  /** Line shown under the steps. */
  after?: string;
  facts?: string[];
  table?: { head: string[]; rows: { color: string; cells: string[] }[] };
  /** Shown only while these features are on. */
  flags?: FlagKey[];
  /** Hidden while any of these features is on (the other version of the section says how it works then). */
  unlessFlags?: FlagKey[];
};
/** A section shows when its `flags` are all on and none of its `unlessFlags` is. */
export const sectionShown = (s: HelpSection, flags: Partial<Record<FlagKey, boolean>>) =>
  (!s.flags || s.flags.every((f) => flags[f])) && !s.unlessFlags?.some((f) => flags[f]);
export type HelpText = { title: string; keywords: string; card: string; lede: string; where: string; sections: HelpSection[]; note?: string };
export type HelpMeta = {
  id: string; group: HelpGroup; color: string; target?: HelpTarget;
  /** Hidden while any of these features is switched off. */
  flags?: FlagKey[];
};

const C = {
  common: "var(--r-COMMON)", uncommon: "var(--r-UNCOMMON)", rare: "var(--r-RARE)", epic: "var(--r-EPIC)", legendary: "var(--r-LEGENDARY)",
  accent: "var(--accent)", shard: "#8b3dff", muted: "var(--muted)",
};

/** Page order, colour, destination and the features each page needs. */
export const HELP_PAGES: HelpMeta[] = [
  { id: "basics", group: "member", color: C.muted },
  { id: "open", group: "member", color: C.legendary, target: "explore", flags: ["purchases"] },
  { id: "odds", group: "member", color: C.epic, target: "explore" },
  { id: "collection", group: "member", color: C.rare, target: "collection" },
  { id: "shards", group: "member", color: C.shard, target: "collection" },
  { id: "trades", group: "member", color: C.accent, target: "trades", flags: ["trading"] },
  { id: "explore", group: "member", color: C.accent, target: "explore" },
  { id: "subscriptions", group: "member", color: C.uncommon, target: "profile" },
  { id: "streaks", group: "member", color: C.legendary, target: "profile", flags: ["streaks"] },
  { id: "referrals", group: "member", color: C.uncommon, target: "profile", flags: ["referrals"] },
  { id: "messages", group: "member", color: C.rare, target: "messages", flags: ["messaging"] },
  { id: "fairness", group: "member", color: C.muted, target: "fairness" },
  { id: "account", group: "member", color: C.muted, target: "profile" },
  { id: "control", group: "member", color: C.muted, target: "profile" },
  { id: "become-creator", group: "creator", color: C.legendary, target: "studio", flags: ["studio"] },
  { id: "new-collection", group: "creator", color: C.rare, target: "studio", flags: ["studio"] },
  { id: "customize", group: "creator", color: C.epic, target: "studio", flags: ["studio"] },
  { id: "effects", group: "creator", color: C.legendary, target: "studio", flags: ["studio"] },
  { id: "creator-offers", group: "creator", color: C.uncommon, target: "studio", flags: ["studio"] },
  { id: "sales", group: "creator", color: C.accent, target: "studio", flags: ["studio"] },
  { id: "feedback", group: "beta", color: C.legendary, flags: ["feedback"] },
  { id: "feature-board", group: "beta", color: C.uncommon, target: "beta", flags: ["featureRequests"] },
  { id: "quests", group: "beta", color: C.epic, target: "beta", flags: ["betaScore", "quests"] },
];

const RARITY_ROWS = (names: string[]) => [
  { color: C.common, cells: [names[0], "60 %", "57,1 %", "1"] },
  { color: C.uncommon, cells: [names[1], "25 %", "23,8 %", "3"] },
  { color: C.rare, cells: [names[2], "10 %", "12,3 %", "10"] },
  { color: C.epic, cells: [names[3], "4 %", "5,0 %", "30"] },
  { color: C.legendary, cells: [names[4], "1 %", "1,8 %", "100"] },
];
const RARITIES = ["Common", "Uncommon", "Rare", "Epic", "Legendary"];
/** The foil chance, in % (src/lib/draw/foil.ts). */
const FOIL_PCT = Math.round(FOIL_CHANCE * 100);

const FR: Record<string, HelpText> = {
  basics: {
    title: "Se repérer dans l'app", keywords: "onglets menu navigation aide",
    card: "Les onglets, les boutons du haut et les badges.",
    lede: "Tout OnlyCase tient dans quelques onglets, en bas de l'écran sur mobile et à gauche sur ordinateur.",
    where: "Partout",
    sections: [
      { h: "Les onglets", facts: [
        "[[Explorer]] : les tirages, les créateurs, la recherche et les recommandations.",
        "[[Collection]] : toutes les photos que vous avez obtenues, vos éclats et le craft.",
        "[[Échanges]] : troquer vos doublons avec d'autres membres.",
        "[[Messages]] : vos conversations avec les créateurs.",
        "[[Studio]] : devenir créateur et publier vos collections.",
        "[[Équité]] : vérifier vos tirages et consulter les statistiques publiques.",
        "[[Profil]] : compte, abonnements, séries, parrainage, limites, factures.",
      ] },
      { h: "En haut de l'écran", facts: [
        "Le bouton [[?]] ouvre ce guide, depuis n'importe quel écran.",
        "Le bouton [[Bêta · Feedback]] (🐞 sur mobile) ouvre le formulaire pour signaler un bug ou proposer une idée.",
        "Le menu des points bêta affiche votre niveau et vos quêtes.",
        "Le logo OnlyCase vous ramène toujours au menu principal.",
        "Des badges signalent les messages non lus, les offres d'échange reçues et les quêtes à réclamer.",
      ] },
    ],
    note: "Les comptes marqués [Bot] sont des créateurs de démonstration.",
  },
  open: {
    title: "Ouvrir une case", keywords: "acheter tirage pack x10 ouverture",
    card: "Acheter ×1 ou ×10, déchirer le pack, révéler les cartes.",
    lede: "Une case vous donne une photo au hasard de la collection d'un créateur. Plus elle est rare, moins elle sort souvent.",
    where: "**Explorer** → une carte de tirage",
    sections: [
      { h: "Ouvrir une case", steps: [
        ["Dans [[Explorer]], sous Tous les tirages, touchez la carte d'un tirage.", "La page affiche la collection, son créateur, le nombre de photos à collectionner et celles qui vous manquent."],
        ["Touchez le paquet ([[Touchez pour ouvrir]]) ou le bouton [[Ouvrir · prix]] pour une seule case.", "Pour dix cases d'un coup, prenez le bouton doré [[×10 · prix]], moins cher qu'à l'unité."],
        ["Lors de votre toute première ouverture, cochez la renonciation au droit de rétractation puis [[Continuer]].", "Cette étape n'apparaît qu'une fois."],
        ["Pour un lot de 10, confirmez avec [[Confirmer · prix]].", "L'achat est irréversible, d'où la confirmation."],
        ["Ouverture ×1 : touchez le paquet pour le déchirer, la carte se retourne. Ouverture ×10 : le couvercle saute, touchez chaque carte pour la retourner, ou [[Tout révéler]].", "[[Passer ⏭]] coupe l'animation. Les légendaires ont leur propre cinématique."],
        ["Lisez les badges : [[NOUVEAU !]] pour une photo que vous n'aviez pas, [[Doublon · +n ✦]] pour un doublon transformé en éclats.", "Le récapitulatif ×10 indique votre meilleur tirage."],
        ["Touchez une carte révélée pour la voir en grand.", "Plein écran, carte précédente / suivante, et [[⚑ Signaler]] si un contenu pose problème. Les vidéos s'y lisent avec le son."],
        ["Ensuite : [[Rouvrir · prix]], [[×10 · prix]], ou transformez tout de suite vos doublons en éclats."],
      ] },
      { h: "Sur la page du tirage", facts: [
        "[[Aperçu]] : quelques photos floutées choisies par le créateur, pour se faire une idée.",
        "[[Vos probabilités]] : les taux annoncés et vos taux réels, pitié comprise.",
        "[[Pitié]] : combien d'ouvertures il vous reste avant la prochaine garantie.",
        "[[Portefeuille]] : vos éclats et ce que vous avez dépensé sur 7 jours.",
        "[[⚑ Signaler cette collection]] : prévient la modération si la collection entière pose problème, même sans en posséder de carte. Elle reste en ligne jusqu'à la décision d'un modérateur.",
      ] },
    ],
  },
  odds: {
    title: "Probabilités et pitié", keywords: "taux garantie pity chances raretes",
    card: "Les raretés et les garanties qui vous protègent.",
    lede: "Chaque tirage annonce ses taux. La pitié fait monter vos chances quand la chance tarde, pour que personne ne reste bloqué.",
    where: "**Explorer** → un tirage → **Vos probabilités** et **Pitié**",
    sections: [
      { h: "Les raretés (réglage par défaut)", table: { head: ["Rareté", "Taux de base", "Taux réel avec pitié", "Éclats par doublon"], rows: RARITY_ROWS(RARITIES) } },
      { h: "Les garanties", facts: [
        "Au moins une Rare ou mieux toutes les 10 ouvertures.",
        "Pitié douce : à partir de la 76ᵉ ouverture sans Legendary, vos chances augmentent de 6 points à chaque ouverture. Le message [[Pitié douce active]] apparaît.",
        "Legendary garantie au plus tard à la 90ᵉ ouverture.",
        "Dans la rareté tirée, les photos qui vous manquent sortent en priorité.",
      ] },
      { h: "Les foils", flags: ["foils"], facts: [`En plus, chaque tirage a ${FOIL_PCT} % de chances d'être foil, quelle que soit sa rareté.`] },
    ],
    note: "Un créateur peut définir ses propres raretés et garanties. Chaque tirage affiche toujours les siennes, avant l'achat.",
  },
  collection: {
    title: "Votre collection", keywords: "photos bonus serie complete plein ecran",
    card: "Suivre sa progression et débloquer la photo bonus.",
    lede: "Chaque photo obtenue rejoint votre collection. Compléter une série débloque une photo bonus.",
    where: "Onglet **Collection**",
    sections: [
      { h: "Parcourir", steps: [
        ["Ouvrez l'onglet [[Collection]] : la collection la plus récente s'affiche. Sur ordinateur, toutes vos collections sont listées dans le menu de gauche, sous Collection ; sur téléphone, touchez le titre de la série (▾) pour ouvrir la liste.", "La liste a une recherche (série ou créateur) et range les séries En cours, puis Complètes, avec leur avancement. Collection vide ? [[Explorer les tirages]] vous emmène aux cases."],
        ["L'en-tête montre votre progression (photos possédées / total), vos doublons et vos éclats ✦.", "La barre passe au vert quand la série est complète."],
        ["Les photos possédées viennent d'abord, de la plus rare à la plus commune, puis les manquantes (hachurées, avec leur numéro) ; filtrez avec [[Toutes]], [[Possédées]] ou [[Manquantes]], et par rareté.", "×2 signale un doublon. La photo bonus reste verrouillée tant que la série n'est pas complète."],
        ["Touchez une photo pour la voir en grand.", "Flèches, swipe ou molette pour passer à la suivante, et bouton plein écran. Bougez la souris ou glissez le doigt de haut en bas pour incliner la carte."],
      ] },
      { h: "Les foils", flags: ["foils"], facts: [
        `Chaque tirage a ${FOIL_PCT} % de chances de donner la version foil de la photo : brillante, avec un reflet arc-en-ciel qui suit l'inclinaison de la carte.`,
        "Ça ne dépend pas de la rareté : une Common peut sortir en foil.",
        "Une foil est rangée avec les autres exemplaires de la photo, avec le badge [[Foil]].",
        "Une foil n'est jamais transformée en éclats. Elle s'échange comme un doublon, et reste foil chez son nouveau propriétaire.",
      ] },
      { h: "Compléter la collection", steps: [
        ["Sur ordinateur, le panneau [[Compléter la collection]] est à droite des photos : Acheter (×1 et ×10), Fabriquer, Doublons. Sur téléphone, une barre au-dessus des onglets garde ×1 et ×10 à portée ; [[Fabriquer · Doublons]] ouvre le panneau complet.", "Sous les boutons, une ligne donne le taux réel de chaque rareté, pitié comprise ; [[Voir les probabilités]] ouvre la page de la case avec le tableau complet. Une fois la série complète, le panneau se replie."],
        ["Touchez [[Ouvrir ×1]] ou [[Ouvrir ×10]] : c'est le même achat que sur la page de la case (limite hebdomadaire, auto-exclusion). Sur ordinateur, ×10 demande une confirmation ; sur téléphone, chaque achat passe d'abord par l'écran [[Confirmer l'achat]] (prix, probabilités, mention de consentement), puis [[Payer]].", "Chaque ouverture est un tirage au hasard : impossible de choisir une photo, mais dans la rareté tirée, les photos manquantes passent en premier."],
      ] },
    ],
  },
  shards: {
    title: "Éclats, craft et décraft", keywords: "shards eclats doublons fabriquer case gratuite",
    card: "Transformer ses doublons en éclats, puis en cases gratuites.",
    lede: "Les doublons ne sont jamais perdus : ils deviennent des éclats ✦, qui servent à ouvrir des cases gratuitement.",
    where: "Onglet **Collection**, ou juste après une ouverture",
    sections: [
      { h: "Gagner des éclats", unlessFlags: ["shardsOnDecraftOnly"], facts: [
        "Chaque doublon tiré vous rapporte des éclats selon sa rareté : 1, 3, 10, 30 ou 100 ✦.",
        "Vous pouvez aussi décrafter vos copies en trop, à tout moment.",
      ] },
      { h: "Gagner des éclats", flags: ["shardsOnDecraftOnly"], facts: [
        "Un doublon tiré rejoint ta collection. Transforme-le en éclats quand tu veux : il rapporte selon sa rareté 1, 3, 10, 30 ou 100 ✦.",
        "Chaque doublon ne rapporte ses éclats qu'une fois, au moment où tu le transformes.",
      ] },
      { h: "Décrafter ses doublons", steps: [
        ["Juste après une ouverture, touchez [[Transformer les doublons en éclats (+n ✦)]].", "Ou plus tard, depuis l'onglet Collection."],
        ["Dans la collection, touchez une photo marquée ×2 (ou plus) puis [[Transformer un doublon en éclats]], ou tout d'un coup avec [[Tout transformer en éclats]] dans la partie [[Doublons]] du panneau Compléter la collection.", "Une confirmation s'affiche avant de valider."],
      ], after: "Vous gardez toujours au moins un exemplaire de chaque photo : votre progression ne recule jamais." },
      { h: "Fabriquer une case (craft)", steps: [
        ["Dans une collection, panneau [[Compléter la collection]], partie [[Fabriquer]] (sur téléphone : [[Fabriquer · Doublons]] dans la barre du bas).", "La jauge montre votre solde et le coût de la case en ✦, environ dix doublons moyens."],
        ["S'il vous manque des éclats, le bouton indique [[Il manque N ✦]]. Sinon, touchez [[Fabriquer et ouvrir]].", "L'ouverture se déroule comme une ouverture normale, gratuitement."],
      ], after: "Pas assez d'éclats ? La partie [[Acheter]] du même panneau permet aussi d'acheter ces cases." },
    ],
  },
  trades: {
    title: "Échanger avec les membres", keywords: "troc trade doublons offre echange",
    card: "Troquer ses doublons contre les photos qui vous manquent.",
    lede: "Échangez vos doublons contre ceux des autres membres pour compléter vos séries plus vite. Photo contre photo, jamais d'argent.",
    where: "Onglet **Échanges**",
    sections: [
      { h: "Activer les échanges", steps: [
        ["Ouvrez [[Échanges]] et touchez [[Commencer à échanger]].", "Le statut passe à Échanges activés. [[Arrêter les échanges]] retire toutes vos offres ouvertes."],
      ] },
      { h: "Proposer un échange", steps: [
        ["Dans [[Trouver un échange]], choisissez une collection.", "OnlyCase liste les membres qui ont des doubles qui vous manquent."],
        ["Touchez [[Proposer]] à côté d'un membre."],
        ["Cochez ce que vous recevez (ses doubles) et ce que vous donnez (vos doubles).", "Jusqu'à 5 photos de chaque côté."],
        ["Envoyez avec [[Envoyer l'offre · X ⇄ Y]].", "Vous pouvez la [[Retirer]] tant qu'elle n'est pas acceptée."],
      ] },
      { h: "Répondre à une offre", steps: [
        ["Dans [[Offres reçues]], regardez ce qu'on vous propose.", "Un badge sur l'onglet signale les nouvelles offres."],
        ["Touchez [[Accepter]] ou [[Refuser]].", "L'échange est immédiat : les photos changent de collection."],
      ] },
      { h: "Règles", facts: [
        "Uniquement des doublons : vous gardez toujours au moins un exemplaire.",
        "Ni argent ni éclats, seulement des photos.",
        "Une offre expire au bout de 7 jours, 10 offres envoyées en attente au maximum.",
        "Les photos bonus ne s'échangent pas.",
      ] },
    ],
  },
  explore: {
    title: "Trouver des créateurs", keywords: "recherche tendance recommandations page createur",
    card: "Recherche, recommandations et pages créateurs.",
    lede: "L'onglet Explorer rassemble tous les tirages en vente et les pages des créateurs.",
    where: "Onglet **Explorer**",
    sections: [
      { h: "Chercher", steps: [
        ["Tapez un nom ou un @pseudo dans [[Rechercher un créateur ou un @pseudo]].", "Les résultats apparaissent au fil de la frappe, avec leur nombre de séries."],
        ["Parcourez Recommandé pour vous.", "Les badges expliquent pourquoi : À continuer, Car vous ouvrez…, Tendance ce mois-ci, Nouveauté."],
      ] },
      { h: "La page d'un créateur", steps: [
        ["Touchez le nom d'un créateur pour ouvrir sa page.", "Bio, badge ✓ vérifié, tous ses tirages."],
        ["Depuis sa page, vous pouvez pointer pour votre série, vous abonner ou lui écrire avec [[✉ Message]]."],
      ] },
    ],
  },
  subscriptions: {
    title: "S'abonner à un créateur", keywords: "abonnement cases regulieres resilier",
    card: "Recevoir des cases automatiquement, résiliable à tout moment.",
    lede: "Un abonnement vous crédite des cases à intervalle régulier, à ouvrir quand vous voulez. Certains sont gratuits.",
    where: "Page d'un créateur ou d'un tirage → **S'abonner à ce tirage**",
    sections: [
      { h: "S'abonner", steps: [
        ["Repérez le bloc S'abonner à ce tirage.", "Chaque formule affiche son prix par case et la réduction par rapport à l'unité."],
        ["Touchez [[S'abonner · prix]] ou [[S'abonner gratuitement]]."],
        ["Lisez les conditions dans la fenêtre puis confirmez.", "Message : Abonnement activé ✓, avec le nombre de cases à ouvrir."],
        ["Sur la page du tirage, touchez [[Ouvrir avec mon abonnement]] quand vous voulez.", "Le bouton ×10 apparaît dès que vous avez 10 cases en réserve."],
      ] },
      { h: "Gérer ses abonnements", steps: [
        ["Allez dans [[Profil]] → [[Mes abonnements]].", "Vous y voyez la date de renouvellement et les cases à ouvrir."],
        ["[[Annuler]] résilie : l'abonnement s'arrête à la fin de la période en cours. [[Reprendre]] le réactive.", "Les cases déjà créditées restent à vous."],
      ] },
    ],
    note: "Les renouvellements comptent dans votre limite de dépense hebdomadaire. Un renouvellement qui la dépasserait, ou une auto-exclusion, arrête l'abonnement.",
  },
  streaks: {
    title: "Séries quotidiennes", keywords: "streak pointer chaque jour recompense serie",
    card: "Pointer chaque jour chez un créateur pour gagner des cases.",
    lede: "Passez chaque jour sur la page d'un créateur pour faire grimper votre série 🔥. Il la récompense avec des cases offertes.",
    where: "Page d'un créateur → **Série**, ou **Profil** → **Mes séries**",
    sections: [
      { h: "Pointer", steps: [
        ["Sur la page d'un créateur, touchez [[Pointer aujourd'hui]].", "Le bouton devient Pointé aujourd'hui ✓. Le panneau montre votre série, votre record et les objectifs."],
        ["Revenez le lendemain. Depuis [[Profil]] → [[Mes séries]], le bouton [[Pointer]] permet de le faire sans passer par la page.", "Rappel affiché : Pointez aujourd'hui pour la garder."],
      ] },
      { h: "Récupérer sa récompense", steps: [
        ["Quand vous atteignez un objectif, un message vous annonce les cases gagnées 🎁."],
        ["Sur la page du tirage concerné, touchez [[Ouvrir ma récompense]]."],
      ] },
    ],
    note: "Un jour manqué et la série repart de zéro. Les journées suivent l'heure de Paris.",
  },
  referrals: {
    title: "Parrainer ses amis", keywords: "lien code invitation credit case offerte parrainage",
    card: "Une case offerte pour chaque ami inscrit.",
    lede: "Chaque ami qui crée son compte avec votre lien et confirme son e-mail vous offre une case gratuite, sur le tirage de votre choix.",
    where: "**Profil** → **Parrainage**",
    sections: [
      { h: "Partager son lien", steps: [
        ["Dans [[Profil]] → [[Parrainage]], touchez [[Copier]] ou [[Partager]].", "Votre code est aussi affiché, avec vos compteurs : crédits à utiliser, comptes créés, récompensés."],
        ["Envoyez le lien à vos amis.", "Le crédit arrive quand leur e-mail est confirmé."],
      ] },
      { h: "Utiliser un crédit", steps: [
        ["Ouvrez n'importe quel tirage.", "Un encadré indique vos crédits de parrainage disponibles."],
        ["Touchez [[Ouvrir avec un crédit de parrainage]]."],
      ] },
    ],
  },
  messages: {
    title: "Messagerie", keywords: "message ecrire createur signaler bloquer",
    card: "Écrire aux créateurs, signaler, bloquer.",
    lede: "Écrivez directement aux créateurs. Ils vous répondent dans le même fil.",
    where: "Page d'un créateur → **✉ Message**, puis onglet **Messages**",
    sections: [
      { h: "Écrire", steps: [
        ["Sur la page d'un créateur, touchez [[✉ Message]].", "Les membres écrivent aux créateurs, et les créateurs répondent."],
        ["Tapez dans [[Écrire un message…]] puis [[Envoyer]].", "2 000 caractères au maximum."],
        ["Retrouvez toutes vos conversations dans l'onglet [[Messages]].", "Une bulle flottante signale les messages non lus où que vous soyez."],
      ] },
      { h: "Signaler ou bloquer", steps: [
        ["Touchez [[Signaler]] sur un message et choisissez le motif.", "Harcèlement, contenu sexuel non désiré, menaces, spam ou arnaque, implique un mineur, autre chose."],
        ["Décrivez ce qui s'est passé puis [[Envoyer le signalement]].", "L'équipe de modération reçoit le message et son contexte."],
        ["Pour couper le contact, touchez [[Bloquer]].", "Plus personne ne peut écrire dans la conversation. [[Débloquer]] annule."],
      ] },
    ],
  },
  fairness: {
    title: "Tirage vérifiable", keywords: "equite graine seed verifier provably fair",
    card: "Vérifier vous-même que chaque tirage est honnête.",
    lede: "Chaque tirage est prouvablement équitable : OnlyCase s'engage sur une graine avant vos tirages, vous choisissez la vôtre après, et tout peut être recalculé.",
    where: "Onglet **Équité**",
    sections: [
      { h: "Comment ça marche", facts: [
        "L'empreinte de la graine serveur est publiée avant vos tirages : elle ne peut plus changer.",
        "Votre graine client est choisie après : le serveur ne peut pas en tenir compte.",
        "Chaque tirage combine les deux avec un numéro qui augmente à chaque ouverture (HMAC-SHA256).",
      ] },
      { h: "Vérifier ses tirages", steps: [
        ["Dans [[Équité]], modifiez si vous le souhaitez [[Votre graine client]] puis [[Enregistrer]]."],
        ["Ouvrez quelques cases normalement."],
        ["Touchez [[Révéler et renouveler la graine]].", "La graine est dévoilée et tous ses tirages sont recalculés : rareté, photo et foil."],
        ["Sous [[Graines révélées]], [[Vérifier]] relance la vérification d'une ancienne graine à tout moment."],
      ] },
      { h: "Statistiques publiques", facts: [
        "Pour chaque rareté : taux annoncé, taux réel avec la pitié, taux observé sur toutes les ouvertures.",
      ] },
    ],
  },
  account: {
    title: "Profil et compte", keywords: "profil mot de passe langue historique factures donnees supprimer",
    card: "Pseudo, langue, historique, factures, données.",
    lede: "Votre profil regroupe vos réglages, votre historique et vos documents.",
    where: "Onglet **Profil**",
    sections: [
      { h: "Paramètres du compte", facts: [
        "Nom d'utilisateur : 3 à 20 caractères.",
        "Mot de passe : [[Changer le mot de passe]], ou [[Ajouter un mot de passe]] si vous vous connectez avec Google. 10 caractères minimum, vos autres appareils sont déconnectés.",
        "Langue : français ou anglais, aussi pour les e-mails.",
        "Notifications par e-mail : les alertes quand vous approchez de votre limite de dépense.",
      ] },
      { h: "Suivi", facts: [
        "Vos tirages par rang de rareté.",
        "[[Historique]] : vos 50 dernières ouvertures, avec recherche et filtres.",
        "[[Mes factures]] : [[Voir]] ou [[Télécharger]]. Un reçu arrive aussi par e-mail après chaque achat.",
      ] },
      { h: "Vos données", steps: [
        ["[[Télécharger mes données]] exporte tout votre compte en un fichier."],
        ["[[Supprimer mon compte]], puis votre mot de passe et [[Supprimer définitivement]].", "La suppression est immédiate et irréversible."],
      ] },
    ],
  },
  control: {
    title: "Garder le contrôle", keywords: "limite depense auto exclusion jeu responsable",
    card: "Limite de dépense hebdomadaire et auto-exclusion.",
    lede: "Fixez vous-même vos limites. OnlyCase les applique sans exception.",
    where: "**Profil** → **Ma limite de dépenses** et **Auto-exclusion**",
    sections: [
      { h: "Limite de dépense", steps: [
        ["Dans [[Profil]] → [[Ma limite de dépenses]], choisissez un montant ou un préréglage : 10, 25, 50 ou 100 €.", "Calculée sur 7 jours glissants, entre 0 et 500 €. [[Pause (0 €)]] bloque tout achat."],
        ["Touchez [[Définir]].", "Une baisse s'applique tout de suite. Une hausse attend 48 h."],
      ] },
      { h: "Auto-exclusion", steps: [
        ["Dans [[Auto-exclusion]], choisissez 7, 30, 90 ou 180 jours."],
        ["Confirmez avec [[M’exclure]].", "Achats, craft et abonnements sont bloqués. Impossible de lever l'exclusion avant la fin, seulement de la prolonger."],
      ] },
    ],
    note: "Besoin d'aide ? Joueurs Info Service : 09 74 75 13 13.",
  },
  "become-creator": {
    title: "Devenir créateur", keywords: "mode createur activer identifiant",
    card: "Activer le mode créateur en quelques secondes.",
    lede: "N'importe quel membre peut publier ses propres collections. Vous pouvez revenir à un compte classique à tout moment.",
    where: "Onglet **Studio**",
    sections: [
      { h: "Activer le mode créateur", steps: [
        ["Ouvrez [[Studio]] → [[Devenir créateur]]."],
        ["Choisissez votre identifiant public.", "3 à 24 caractères : a-z, 0-9, _. Il est définitif."],
        ["Renseignez votre nom affiché (2 à 40 caractères) et une bio facultative (300 caractères)."],
        ["Acceptez les conditions créateurs puis touchez [[Activer le mode créateur]]."],
      ] },
      { h: "Revenir en arrière", facts: [
        "[[Revenir à un compte classique]] retire vos tirages de la vente. Les collections déjà obtenues par les membres restent intactes.",
        "[[Réactiver]] vous redonne votre espace. Vos anciens tirages restent désactivés jusqu'à ce que vous les remettiez en vente.",
      ] },
    ],
    note: "Pendant la bêta, toutes les photos publiées doivent rester tout public (SFW).",
  },
  "new-collection": {
    title: "Créer une collection", keywords: "studio photos rarete prix soumettre revue",
    card: "Photos, raretés, prix, soumission : la vue simple.",
    lede: "La vue simple suffit pour publier une première collection en quelques minutes.",
    where: "**Studio** → **Mes collections**",
    sections: [
      { h: "Étape par étape", steps: [
        ["Saisissez un titre dans [[Titre de la nouvelle collection]] puis [[+ Créer]]."],
        ["Touchez [[+ Ajouter des photos]].", "JPEG, PNG ou WebP, 12 Mo maximum par photo. Au moins 5 photos, 60 au plus."],
        ["Choisissez la rareté de chaque photo dans sa liste.", "Le studio affiche le pourcentage des ouvertures pour chaque rareté. Les photos de même rareté ont la même chance."],
        ["Dans Prix, saisissez le [[Prix par ouverture (€)]] puis [[Enregistrer le prix]].", "Entre 0,99 et 99,99 €. Le lot de 10 est proposé automatiquement à −10 %."],
        ["Cochez la certification des droits puis [[Soumettre pour revue]].", "Vous certifiez détenir les droits, et que les personnes représentées sont majeures et consentantes."],
        ["Un modérateur relit la collection avant sa mise en ligne.", "Statuts : Brouillon, En cours de revue, En ligne. Si elle vous est renvoyée, la note du modérateur s'affiche. Pour la modifier pendant la revue : [[Retirer de la revue]]."],
        ["Une fois en ligne, vous pouvez encore ajouter des photos avec [[+ Ajouter des photos]].", "Seulement dans une rareté qui a déjà des photos. Chaque nouvelle photo est validée par un modérateur avant d'entrer dans le tirage ; les probabilités ne changent pas."],
      ] },
    ],
    note: "Une fois soumise, les photos déjà présentes et les raretés ne changent plus, seuls les titres restent modifiables.",
  },
  customize: {
    title: "Plus de personnalisation", keywords: "raretes probabilites garanties bonus apercu couverture gif video",
    card: "Raretés, probabilités, garanties, bonus, GIF et vidéos.",
    lede: "Le bouton Plus de personnalisation ouvre la vue complète du studio, pour régler chaque détail de votre collection.",
    where: "**Studio** → une collection → **Plus de personnalisation**",
    sections: [
      { h: "Présentation", facts: [
        "Description : 500 caractères maximum.",
        "Couverture : affichée dans Explorer, choisissez une image non explicite.",
        "Médias : en plus des photos, les GIF (animés) et les vidéos MP4 ou WebM jusqu'à 50 Mo.",
      ] },
      { h: "Raretés et photos", facts: [
        "De 2 à 7 raretés, chacune avec son nom, sa couleur et ses éclats par doublon, ordonnées avec Monter / Descendre.",
        "Rareté par défaut : appliquée aux nouveaux envois.",
        "[[Aperçu (flouté)]] : jusqu'à 6 photos montrées floutées sur la page du tirage.",
        "[[Bonus]] : une photo réservée à ceux qui complètent la série.",
      ] },
      { h: "Tirages en vente", facts: [
        "Plusieurs tirages possibles par collection, chacun avec son prix ×1 et ×10. Le ×10 doit coûter entre 5 et 10 fois le prix unitaire.",
        "Probabilités : [[Suggestion automatique]] ou réglage à la main, et [[Compléter la dernière à 100 %]]. Elles se verrouillent dès le premier achat.",
        "Garanties : rareté maximale garantie à l'ouverture n° 10 à 1000, et une rareté minimale garantie toutes les 2 à 1000 ouvertures.",
      ] },
    ],
  },
  effects: {
    title: "Studio d'effets", keywords: "animation ouverture particules son fx effets",
    card: "Concevoir sa propre animation d'ouverture.",
    lede: "Donnez à chaque tirage une ouverture qui lui ressemble : particules, sons, secousses et flashs.",
    where: "Vue complète → **Effets d'ouverture** → **Personnaliser l'ouverture (avancé)**",
    sections: [
      { h: "Construire son effet", steps: [
        ["Partez d'un thème, ou [[Copier depuis un autre tirage]]."],
        ["Choisissez l'étape à modifier.", "Toucher, Charge, Paliers de rareté, Suspense, Ouverture, Révélation des cartes, Collection complète."],
        ["Pour chaque étape, choisissez un mode : Plateforme, Ajouter, Remplacer ou Aucun.", "Plateforme garde l'effet standard, Ajouter s'y superpose, Remplacer le remplace."],
        ["Ajoutez jusqu'à 4 couches de particules et 4 couches de son, plus des effets d'écran.", "Tremblement, zoom, flash, vibration."],
        ["Testez avec [[Aperçu ×1]] et [[Aperçu ×10]]."],
      ] },
    ],
  },
  "creator-offers": {
    title: "Abonnements et objectifs", keywords: "creer abonnement objectif serie fideliser",
    card: "Proposer des abonnements et récompenser les séries.",
    lede: "Fidélisez vos membres avec des cases livrées régulièrement et des récompenses pour leur assiduité.",
    where: "Onglet **Studio**",
    sections: [
      { h: "Créer un abonnement", steps: [
        ["Touchez [[+ Nouvel abonnement]].", "Vous devez avoir au moins un tirage en vente."],
        ["Renseignez le nom, le tirage, le [[Prix par période (€)]] et les [[Cases par période]].", "0 € pour un abonnement gratuit, sinon 0,99 à 199,99 €. De 1 à 30 cases."],
        ["Choisissez la fréquence : chaque jour, semaine, mois, ou personnalisée (1 à 90 jours)."],
        ["Enregistrez. Vous suivez ensuite le nombre d'abonnés et vos revenus.", "[[Retirer]] arrête les nouvelles inscriptions. Les abonnés en cours vont jusqu'au bout de leur période."],
      ], after: "5 abonnements actifs au maximum. Une modification ne s'applique qu'aux nouveaux abonnés." },
      { h: "Créer un objectif de série", steps: [
        ["Touchez [[+ Nouvel objectif de série]]."],
        ["Choisissez le tirage offert, les jours d'affilée (2 à 365) et le nombre de cases offertes (1 à 10)."],
        ["Cochez [[Répéter]] pour récompenser à nouveau à chaque palier tant que la série continue, puis [[Créer l'objectif]].", "Le studio affiche combien de membres sont en série chez vous."],
      ], after: "5 objectifs actifs au maximum." },
    ],
  },
  sales: {
    title: "Page publique et ventes", keywords: "tableau de bord chiffre affaires page publique membres ventes",
    card: "Votre vitrine et votre tableau de bord des ventes.",
    lede: "Suivez ce qui se vend, et soignez la page que vos membres voient.",
    where: "Onglet **Studio**",
    sections: [
      { h: "Votre page publique", facts: [
        "[[Ma page publique]] montre votre page telle que les membres la voient : bio, tirages, abonnements, séries.",
        "Les membres vous écrivent depuis cette page. Leurs messages arrivent dans l'onglet Messages.",
      ] },
      { h: "Tableau de bord des ventes", facts: [
        "Les 30 derniers jours, comparés aux 30 précédents.",
        "Chiffre d'affaires, votre part, nombre d'achats, panier moyen.",
        "Acheteurs, nouveaux acheteurs, part de ceux qui rachètent, collections complétées.",
        "Vos meilleures ventes.",
      ] },
    ],
    note: "Les versements ne sont pas encore branchés : votre part (80 % du prix hors TVA et hors frais de paiement, par défaut) est indicative pendant la bêta.",
  },
  feedback: {
    title: "Signaler un bug ou une idée", keywords: "feedback bug probleme idee retour",
    card: "Le bouton Feedback, disponible partout.",
    lede: "Vous voyez un bug ou vous avez une idée ? Dites-le nous en deux clics, depuis n'importe quel écran.",
    where: "Bouton **Bêta · Feedback** en haut (🐞 sur mobile)",
    sections: [
      { h: "Envoyer un retour", steps: [
        ["Touchez [[Bêta · Feedback]].", "L'écran où vous êtes est joint automatiquement."],
        ["Choisissez le type : 🐞 Un problème, 💡 Une idée ou 💬 Autre chose."],
        ["Écrivez votre message puis [[Envoyer]].", "2 000 caractères maximum."],
      ] },
      { h: "Ce que ça rapporte", facts: [
        "Chaque retour est noté par l'équipe et vous rapporte des points bêta : Mineur 5, Utile 15, Majeur 30, Critique 50.",
      ] },
    ],
  },
  "feature-board": {
    title: "Proposer une fonctionnalité", keywords: "tableau fonctionnalites demande vote statut idee",
    card: "Le tableau public des fonctionnalités et leur statut.",
    lede: "Proposez une fonctionnalité et suivez son avancement sur le tableau public.",
    where: "**Espace bêta** → **💡 Idées de fonctionnalités**",
    sections: [
      { h: "Proposer", steps: [
        ["Touchez [[Proposer une fonctionnalité]]."],
        ["Donnez un titre et une description."],
        ["Ajoutez si besoin des images ou un zip avec [[Ajouter des images ou un zip]].", "Jusqu'à 8 fichiers, 50 Mo au total, 12 Mo par image. Le zip n'est visible que par vous et l'équipe."],
      ] },
      { h: "Suivre", facts: [
        "Filtres : Toutes, En attente, En cours, Acceptée, Refusée, Les miennes.",
        "Statuts : En attente, Acceptée, En développement, En test, Livrée, Refusée (avec la raison).",
        "+10 points quand votre idée est acceptée, +20 de plus quand elle est livrée.",
      ] },
    ],
  },
  quests: {
    title: "Quêtes, points et classement", keywords: "quetes points niveau classement score arbre",
    card: "Les quêtes du jour, de la semaine, et le classement.",
    lede: "Chaque action compte : les quêtes et vos retours vous font gagner des points bêta et monter au classement.",
    where: "Menu des points en haut, ou **Espace bêta**",
    sections: [
      { h: "Les quêtes", facts: [
        "3 quêtes du jour (+1 à +3 points) : passer aujourd'hui, ouvrir des cases, découvrir de nouvelles photos, pointer chez un créateur, décrafter, crafter, écrire à un créateur, proposer un échange. Toutes réclamées : +3.",
        "3 quêtes de la semaine (+5 à +15) : ouvrir 50 cases, tirer 3 Rares ou mieux, compléter une collection, conclure 2 échanges, tenir une série de 5 jours… Toutes réclamées : +10.",
        "L'arbre des quêtes : des défis uniques de +3 à +40, jusqu'à Maître d'OnlyCase.",
      ] },
      { h: "Réclamer ses points", steps: [
        ["Ouvrez le menu des points (ou 🎯 Quêtes dans l'Espace bêta).", "Un badge signale les quêtes terminées."],
        ["Touchez [[Réclamer +N]] sur une quête, ou [[Tout réclamer]]."],
      ] },
      { h: "Score et classement", facts: [
        "Vos points bêta, votre niveau (de Nouveau venu à Mythique) et votre rang parmi les testeurs.",
        "Le 🏆 Classement montre les meilleurs testeurs.",
      ] },
    ],
  },
};

const EN: Record<string, HelpText> = {
  basics: {
    title: "Finding your way", keywords: "tabs menu navigation help",
    card: "The tabs, the top buttons and the badges.",
    lede: "All of OnlyCase fits in a few tabs, at the bottom of the screen on a phone and on the left on a computer.",
    where: "Everywhere",
    sections: [
      { h: "The tabs", facts: [
        "[[Explore]]: drops, creators, search and recommendations.",
        "[[Collection]]: every photo you have obtained, your shards and crafting.",
        "[[Trades]]: swap your duplicates with other members.",
        "[[Messages]]: your conversations with creators.",
        "[[Studio]]: become a creator and publish your collections.",
        "[[Fairness]]: verify your draws and read the public statistics.",
        "[[Profile]]: account, subscriptions, streaks, referrals, limits, invoices.",
      ] },
      { h: "At the top of the screen", facts: [
        "The [[?]] button opens this guide, from any screen.",
        "The [[Beta · Feedback]] button (🐞 on a phone) opens the form to report a bug or suggest an idea.",
        "The beta points menu shows your level and your quests.",
        "The OnlyCase logo always takes you back to the main menu.",
        "Badges flag unread messages, trade offers waiting for you and quests to claim.",
      ] },
    ],
    note: "Accounts marked [Bot] are demo creators.",
  },
  open: {
    title: "Opening a case", keywords: "buy drop pack x10 opening",
    card: "Buy ×1 or ×10, tear the pack, reveal the cards.",
    lede: "A case gives you a random photo from a creator's collection. The rarer it is, the less often it comes out.",
    where: "**Explore** → a drop card",
    sections: [
      { h: "Open a case", steps: [
        ["In [[Explore]], under All drops, tap a drop's card.", "The page shows the collection, its creator, how many photos there are to collect and how many you are missing."],
        ["Tap the pack ([[Tap to open]]) or the [[Open · price]] button for a single case.", "For ten cases at once, take the gold [[×10 · price]] button, cheaper than one at a time."],
        ["On your very first opening, tick the waiver of the right of withdrawal, then [[Continue]].", "This step only appears once."],
        ["For a ×10, confirm with [[Confirm · price]].", "The purchase cannot be undone, hence the confirmation."],
        ["×1 opening: tap the pack to tear it, the card flips over. ×10 opening: the lid pops off, tap each card to flip it, or [[Reveal all]].", "[[Skip ⏭]] cuts the animation. Legendaries get their own cinematic."],
        ["Read the badges: [[NEW!]] for a photo you didn't have, [[Duplicate · +n ✦]] for a duplicate turned into shards.", "The ×10 summary shows your best pull."],
        ["Tap a revealed card to see it full size.", "Full screen, previous / next card, and [[⚑ Report]] if a content is a problem. Videos play with sound."],
        ["Then: [[Open again · price]], [[×10 · price]], or turn your duplicates into shards right away."],
      ] },
      { h: "On the drop page", facts: [
        "[[Sneak peek]]: a few blurred photos picked by the creator, to get an idea.",
        "[[Your odds]]: the advertised rates and your actual rates, pity included.",
        "[[Pity]]: how many openings are left before the next guarantee.",
        "[[Wallet]]: your shards and what you spent over 7 days.",
        "[[⚑ Report this collection]]: alerts the moderators when the whole collection is a problem, even if you don't own any of its cards. It stays up until a moderator decides.",
      ] },
    ],
  },
  odds: {
    title: "Odds and pity", keywords: "rates guarantee pity chances rarities",
    card: "The rarities and the guarantees that protect you.",
    lede: "Every drop states its rates. Pity raises your odds when luck is slow to come, so nobody stays stuck.",
    where: "**Explore** → a drop → **Your odds** and **Pity**",
    sections: [
      { h: "Rarities (default setting)", table: { head: ["Rarity", "Base rate", "Actual rate with pity", "Shards per duplicate"], rows: RARITY_ROWS(RARITIES).map((r) => ({ ...r, cells: r.cells.map((c) => c.replace(",", ".")) })) } },
      { h: "Guarantees", facts: [
        "At least one Rare or better every 10 openings.",
        "Soft pity: from the 76th opening without a Legendary, your odds go up by 6 points with every opening. The [[Soft pity active]] message appears.",
        "Legendary guaranteed by the 90th opening at the latest.",
        "Within the rarity drawn, the photos you are missing come out first.",
      ] },
      { h: "Foils", flags: ["foils"], facts: [`On top of that, every draw has a ${FOIL_PCT}% chance of being foil, whatever its rarity.`] },
    ],
    note: "A creator can set their own rarities and guarantees. Every drop always shows its own, before you buy.",
  },
  collection: {
    title: "Your collection", keywords: "photos bonus series complete full screen",
    card: "Follow your progress and unlock the bonus photo.",
    lede: "Every photo you get joins your collection. Completing a series unlocks a bonus photo.",
    where: "**Collection** tab",
    sections: [
      { h: "Browse", steps: [
        ["Open the [[Collection]] tab: your most recent collection shows. On a computer, all your collections are listed in the left menu, under Collection; on a phone, tap the series title (▾) to open the list.", "The list has a search (series or creator) and sorts the series In progress, then Complete, with their progress. Empty collection? [[Explore drops]] takes you to the cases."],
        ["The header shows your progress (photos owned / total), your duplicates and your shards ✦.", "The bar turns green once the series is complete."],
        ["Owned photos come first, rarest first, then the missing ones (striped, with their number); filter with [[All]], [[Owned]] or [[Missing]], and by rarity.", "×2 marks a duplicate. The bonus photo stays locked until the series is complete."],
        ["Tap a photo to see it full size.", "Arrows, swipe or mouse wheel to move to the next one, and a full-screen button. Move the mouse, or drag a finger up and down, to tilt the card."],
      ] },
      { h: "Foils", flags: ["foils"], facts: [
        `Every draw has a ${FOIL_PCT}% chance of giving the foil version of the photo: shiny, with a rainbow sheen that follows the card as it tilts.`,
        "It doesn't depend on the rarity: a Common can come out foil.",
        "A foil sits with the other copies of the photo, with the [[Foil]] badge.",
        "A foil is never turned into shards. It can be traded like a duplicate, and stays foil for its new owner.",
      ] },
      { h: "Completing the collection", steps: [
        ["On a computer, the [[Complete the collection]] panel sits right of the photos: Buy (×1 and ×10), Craft, Duplicates. On a phone, a bar above the tabs keeps ×1 and ×10 within reach; [[Craft · Duplicates]] opens the full panel.", "Under the buttons, one line gives each rarity's actual rate, pity included; [[See the odds]] opens the case's page with the full table. Once the series is complete, the panel folds away."],
        ["Tap [[Open ×1]] or [[Open ×10]]: it is the same purchase as on the case's page (weekly limit, self-exclusion). On a computer, ×10 asks for a confirmation; on a phone, every purchase first goes through the [[Confirm the purchase]] screen (price, odds, consent note), then [[Pay]].", "Each opening is a random draw: you cannot choose a photo, but within the drawn rarity, missing photos come first."],
      ] },
    ],
  },
  shards: {
    title: "Shards, crafting and decrafting", keywords: "shards duplicates craft free case",
    card: "Turn duplicates into shards, then into free cases.",
    lede: "Duplicates are never lost: they become shards ✦, which open cases for free.",
    where: "**Collection** tab, or right after an opening",
    sections: [
      { h: "Earning shards", unlessFlags: ["shardsOnDecraftOnly"], facts: [
        "Every duplicate you pull gives you shards according to its rarity: 1, 3, 10, 30 or 100 ✦.",
        "You can also decraft your spare copies at any time.",
      ] },
      { h: "Earning shards", flags: ["shardsOnDecraftOnly"], facts: [
        "A duplicate you pull joins your collection. Turn it into shards whenever you like: it gives 1, 3, 10, 30 or 100 ✦ according to its rarity.",
        "Each duplicate gives its shards once, when you turn it into shards.",
      ] },
      { h: "Decrafting duplicates", steps: [
        ["Right after an opening, tap [[Turn duplicates into shards (+n ✦)]].", "Or later, from the Collection tab."],
        ["In the collection, tap a photo marked ×2 (or more), then [[Turn a copy into shards]], or all at once with [[Turn all into shards]] in the [[Duplicates]] part of the Complete the collection panel.", "A confirmation shows before it goes through."],
      ], after: "You always keep at least one copy of every photo: your progress never goes backwards." },
      { h: "Crafting a case", steps: [
        ["In a collection, [[Complete the collection]] panel, [[Craft]] part (on a phone: [[Craft · Duplicates]] in the bottom bar).", "The gauge shows your balance and the case's cost in ✦, about ten average duplicates."],
        ["If you are short of shards, the button says [[Missing N ✦]]. Otherwise, tap [[Craft & open]].", "The opening plays like a normal one, for free."],
      ], after: "Not enough shards? The [[Buy]] part of the same panel lets you buy these cases too." },
    ],
  },
  trades: {
    title: "Trading with members", keywords: "swap trade duplicates offer",
    card: "Swap your duplicates for the photos you are missing.",
    lede: "Swap your duplicates with other members' to complete your series faster. Photo for photo, never money.",
    where: "**Trades** tab",
    sections: [
      { h: "Turn trading on", steps: [
        ["Open [[Trades]] and tap [[Start trading]].", "Your status switches to trading on. [[Stop trading]] withdraws all your open offers."],
      ] },
      { h: "Offer a trade", steps: [
        ["In [[Find a trade]], pick a collection.", "OnlyCase lists the members who have spares of the photos you are missing."],
        ["Tap [[Offer]] next to a member."],
        ["Tick what you get (their spares) and what you give (yours).", "Up to 5 photos on each side."],
        ["Send with [[Send the offer · X ⇄ Y]].", "You can [[Withdraw]] it as long as it hasn't been accepted."],
      ] },
      { h: "Answer an offer", steps: [
        ["In [[Offers for you]], look at what you are offered.", "A badge on the tab flags new offers."],
        ["Tap [[Accept]] or [[Decline]].", "The trade is immediate: the photos change collection."],
      ] },
      { h: "Rules", facts: [
        "Duplicates only: you always keep at least one copy.",
        "No money and no shards, only photos.",
        "An offer expires after 7 days, with at most 10 sent offers pending.",
        "Bonus photos can't be traded.",
      ] },
    ],
  },
  explore: {
    title: "Finding creators", keywords: "search trending recommendations creator page",
    card: "Search, recommendations and creator pages.",
    lede: "The Explore tab gathers every drop on sale and the creators' pages.",
    where: "**Explore** tab",
    sections: [
      { h: "Search", steps: [
        ["Type a name or a @username in [[Search for a creator or a @username]].", "Results appear as you type, with their number of series."],
        ["Browse Recommended for you.", "The badges say why: Continue, Because you open…, Trending this month, New drop."],
      ] },
      { h: "A creator's page", steps: [
        ["Tap a creator's name to open their page.", "Bio, ✓ verified badge, all their drops."],
        ["From their page, you can check in for your streak, subscribe or write to them with [[✉ Message]]."],
      ] },
    ],
  },
  subscriptions: {
    title: "Subscribing to a creator", keywords: "subscription regular cases cancel",
    card: "Get cases automatically, cancel at any time.",
    lede: "A subscription credits you cases at a regular interval, to open whenever you like. Some are free.",
    where: "A creator's or a drop's page → **Subscribe to this drop**",
    sections: [
      { h: "Subscribe", steps: [
        ["Find the Subscribe to this drop block.", "Each plan shows its price per case and the discount compared to buying one at a time."],
        ["Tap [[Subscribe · price]] or [[Subscribe for free]]."],
        ["Read the terms in the window, then confirm.", "Message: Subscribed ✓, with the number of cases to open."],
        ["On the drop page, tap [[Open with my subscription]] whenever you like.", "The ×10 button appears once you have 10 cases in stock."],
      ] },
      { h: "Managing subscriptions", steps: [
        ["Go to [[Profile]] → [[My subscriptions]].", "You see the renewal date and the cases to open."],
        ["[[Cancel]] ends it: the subscription stops at the end of the current period. [[Resume]] turns it back on.", "Cases already credited stay yours."],
      ] },
    ],
    note: "Renewals count towards your weekly spending limit. A renewal that would exceed it, or a self-exclusion, stops the subscription.",
  },
  streaks: {
    title: "Daily streaks", keywords: "streak check in every day reward",
    card: "Check in every day at a creator's to earn cases.",
    lede: "Come by a creator's page every day to grow your streak 🔥. They reward it with free cases.",
    where: "A creator's page → **Streak**, or **Profile** → **My streaks**",
    sections: [
      { h: "Check in", steps: [
        ["On a creator's page, tap [[Check in today]].", "The button turns into Checked in today ✓. The panel shows your streak, your record and the goals."],
        ["Come back the next day. From [[Profile]] → [[My streaks]], the [[Check in]] button does it without visiting the page.", "Reminder shown: Check in today to keep it."],
      ] },
      { h: "Collecting your reward", steps: [
        ["When you reach a goal, a message tells you the cases you won 🎁."],
        ["On the drop's page, tap [[Open my reward]]."],
      ] },
    ],
    note: "Miss a day and the streak starts over. Days follow Paris time.",
  },
  referrals: {
    title: "Referring friends", keywords: "link code invite credit free case referral",
    card: "A free case for every friend who signs up.",
    lede: "Every friend who creates their account with your link and confirms their email gives you a free case, on the drop of your choice.",
    where: "**Profile** → **Referrals**",
    sections: [
      { h: "Share your link", steps: [
        ["In [[Profile]] → [[Referrals]], tap [[Copy]] or [[Share]].", "Your code is shown too, with your counters: credits to use, accounts created, rewarded."],
        ["Send the link to your friends.", "The credit arrives once their email is confirmed."],
      ] },
      { h: "Use a credit", steps: [
        ["Open any drop.", "A box shows your available referral credits."],
        ["Tap [[Open with a referral credit]]."],
      ] },
    ],
  },
  messages: {
    title: "Messaging", keywords: "message write creator report block",
    card: "Write to creators, report, block.",
    lede: "Write to creators directly. They answer you in the same thread.",
    where: "A creator's page → **✉ Message**, then the **Messages** tab",
    sections: [
      { h: "Write", steps: [
        ["On a creator's page, tap [[✉ Message]].", "Members write to creators, and creators answer."],
        ["Type in [[Write a message…]], then [[Send]].", "2,000 characters at most."],
        ["Find all your conversations in the [[Messages]] tab.", "A floating bubble flags unread messages wherever you are."],
      ] },
      { h: "Report or block", steps: [
        ["Tap [[Report]] on a message and pick the reason.", "Harassment, unwanted sexual content, threats, spam or scam, involves a minor, something else."],
        ["Describe what happened, then [[Send report]].", "The moderation team receives the message and its context."],
        ["To cut contact, tap [[Block]].", "Nobody can write in the conversation anymore. [[Unblock]] undoes it."],
      ] },
    ],
  },
  fairness: {
    title: "Verifiable draws", keywords: "fairness seed verify provably fair",
    card: "Check for yourself that every draw is honest.",
    lede: "Every draw is provably fair: OnlyCase commits to a seed before your draws, you pick yours after, and everything can be recomputed.",
    where: "**Fairness** tab",
    sections: [
      { h: "How it works", facts: [
        "The server seed's hash is published before your draws: it can no longer change.",
        "Your client seed is picked after: the server can't take it into account.",
        "Every draw combines both with a number that goes up with every opening (HMAC-SHA256).",
      ] },
      { h: "Verify your draws", steps: [
        ["In [[Fairness]], change [[Your client seed]] if you like, then [[Save]]."],
        ["Open a few cases as usual."],
        ["Tap [[Reveal and renew the seed]].", "The seed is disclosed and all its draws are recomputed: rarity, photo and foil."],
        ["Under [[Revealed seeds]], [[Verify]] reruns the check of an old seed at any time."],
      ] },
      { h: "Public statistics", facts: [
        "For each rarity: advertised rate, actual rate with pity, rate observed across all openings.",
      ] },
    ],
  },
  account: {
    title: "Profile and account", keywords: "profile password language history invoices data delete",
    card: "Username, language, history, invoices, data.",
    lede: "Your profile gathers your settings, your history and your documents.",
    where: "**Profile** tab",
    sections: [
      { h: "Account settings", facts: [
        "Username: 3 to 20 characters.",
        "Password: [[Change password]], or [[Add a password]] if you sign in with Google. 10 characters minimum, your other devices are signed out.",
        "Language: French or English, emails included.",
        "Email notifications: the alerts when you get close to your spending limit.",
      ] },
      { h: "Tracking", facts: [
        "Your pulls by rarity rank.",
        "[[History]]: your last 50 openings, with search and filters.",
        "[[My invoices]]: [[View]] or [[Download]]. A receipt also comes by email after each purchase.",
      ] },
      { h: "Your data", steps: [
        ["[[Download my data]] exports your whole account to one file."],
        ["[[Delete my account]], then your password and [[Delete forever]].", "Deletion is immediate and cannot be undone."],
      ] },
    ],
  },
  control: {
    title: "Staying in control", keywords: "spending limit self exclusion responsible play",
    card: "Weekly spending limit and self-exclusion.",
    lede: "Set your own limits. OnlyCase enforces them without exception.",
    where: "**Profile** → **My spending limit** and **Self-exclusion**",
    sections: [
      { h: "Spending limit", steps: [
        ["In [[Profile]] → [[My spending limit]], pick an amount or a preset: €10, €25, €50 or €100.", "Counted over a rolling 7 days, between €0 and €500. [[Pause (€0)]] blocks every purchase."],
        ["Tap [[Set]].", "A decrease applies right away. An increase waits 48 h."],
      ] },
      { h: "Self-exclusion", steps: [
        ["In [[Self-exclusion]], pick 7, 30, 90 or 180 days."],
        ["Confirm with [[Exclude me]].", "Purchases, crafting and subscriptions are blocked. The exclusion can't be lifted before it ends, only extended."],
      ] },
    ],
    note: "Need help? Joueurs Info Service (France): 09 74 75 13 13.",
  },
  "become-creator": {
    title: "Becoming a creator", keywords: "creator mode enable handle",
    card: "Turn creator mode on in a few seconds.",
    lede: "Any member can publish their own collections. You can switch back to a regular account at any time.",
    where: "**Studio** tab",
    sections: [
      { h: "Turn creator mode on", steps: [
        ["Open [[Studio]] → [[Become a creator]]."],
        ["Pick your public handle.", "3 to 24 characters: a-z, 0-9, _. It is final."],
        ["Fill in your display name (2 to 40 characters) and an optional bio (300 characters)."],
        ["Accept the creator terms, then tap [[Enable creator mode]]."],
      ] },
      { h: "Going back", facts: [
        "[[Switch to a regular account]] takes your drops off sale. Collections members already obtained stay intact.",
        "[[Reactivate]] gives you your space back. Your old drops stay off until you put them back on sale.",
      ] },
    ],
    note: "During the beta, every published photo must stay safe for work (SFW).",
  },
  "new-collection": {
    title: "Creating a collection", keywords: "studio photos rarity price submit review",
    card: "Photos, rarities, price, submission: the simple view.",
    lede: "The simple view is enough to publish a first collection in a few minutes.",
    where: "**Studio** → **My collections**",
    sections: [
      { h: "Step by step", steps: [
        ["Type a title in [[New collection title]], then [[+ Create]]."],
        ["Tap [[+ Add photos]].", "JPEG, PNG or WebP, 12 MB at most per photo. At least 5 photos, 60 at most."],
        ["Pick each photo's rarity from its list.", "The studio shows the share of openings for each rarity. Photos of the same rarity have the same chance."],
        ["Under Price, enter the [[Price per opening (€)]], then [[Save price]].", "Between €0.99 and €99.99. The ×10 is offered automatically at −10%."],
        ["Tick the rights certification, then [[Submit for review]].", "You certify that you hold the rights, and that the people depicted are adults and consenting."],
        ["A moderator reviews the collection before it goes live.", "Statuses: Draft, In review, Live. If it is sent back, the moderator's note is shown. To change it during the review: [[Withdraw from review]]."],
        ["Once live, you can still add photos with [[+ Add photos]].", "Only to a rarity that already has photos. A moderator approves each new photo before it enters the draw; the odds don't change."],
      ] },
    ],
    note: "Once submitted, the photos already in it and the rarities no longer change, only titles stay editable.",
  },
  customize: {
    title: "More customization", keywords: "rarities odds guarantees bonus teaser cover gif video",
    card: "Rarities, odds, guarantees, bonus, GIFs and videos.",
    lede: "The More customization button opens the studio's full view, to tune every detail of your collection.",
    where: "**Studio** → a collection → **More customization**",
    sections: [
      { h: "Presentation", facts: [
        "Description: 500 characters at most.",
        "Cover: shown in Explore, pick a non-explicit image.",
        "Media: besides photos, (animated) GIFs and MP4 or WebM videos up to 50 MB.",
      ] },
      { h: "Rarities and photos", facts: [
        "From 2 to 7 rarities, each with its name, colour and shards per duplicate, ordered with Up / Down.",
        "Default rarity: applied to new uploads.",
        "[[Teaser (blurred)]]: up to 6 photos shown blurred on the drop page.",
        "[[Bonus]]: a photo kept for those who complete the series.",
      ] },
      { h: "Drops on sale", facts: [
        "Several drops per collection, each with its ×1 and ×10 price. The ×10 must cost between 5 and 10 times the single price.",
        "Odds: [[Auto-suggest]] or set by hand, and [[Fill the last one to 100%]]. They lock at the first purchase.",
        "Guarantees: top rarity guaranteed at opening no. 10 to 1000, and a minimum rarity guaranteed every 2 to 1000 openings.",
      ] },
    ],
  },
  effects: {
    title: "Effects studio", keywords: "animation opening particles sound fx effects",
    card: "Design your own opening animation.",
    lede: "Give each drop an opening that fits it: particles, sounds, shakes and flashes.",
    where: "Full view → **Opening effects** → **Customize the opening (advanced)**",
    sections: [
      { h: "Build your effect", steps: [
        ["Start from a theme, or [[Copy from another drop]]."],
        ["Pick the stage to edit.", "Tap, Charge, Rarity tiers, Suspense, Opening, Card reveal, Collection complete."],
        ["For each stage, pick a mode: Platform, Add, Replace or None.", "Platform keeps the standard effect, Add plays on top of it, Replace swaps it out."],
        ["Add up to 4 particle layers and 4 sound layers, plus screen effects.", "Shake, zoom, flash, vibration."],
        ["Test with [[Preview ×1]] and [[Preview ×10]]."],
      ] },
    ],
  },
  "creator-offers": {
    title: "Subscriptions and goals", keywords: "create subscription streak goal loyalty",
    card: "Offer subscriptions and reward streaks.",
    lede: "Keep your members coming back with cases delivered on a schedule and rewards for showing up.",
    where: "**Studio** tab",
    sections: [
      { h: "Create a subscription", steps: [
        ["Tap [[+ New subscription]].", "You need at least one drop on sale."],
        ["Fill in the name, the drop, the [[Price per period (€)]] and the [[Cases per period]].", "€0 for a free subscription, otherwise €0.99 to €199.99. From 1 to 30 cases."],
        ["Pick the frequency: every day, week, month, or custom (1 to 90 days)."],
        ["Save. You then follow the number of subscribers and your revenue.", "[[Withdraw]] stops new sign-ups. Current subscribers go until the end of their period."],
      ], after: "5 active subscriptions at most. A change only applies to new subscribers." },
      { h: "Create a streak goal", steps: [
        ["Tap [[+ New streak goal]]."],
        ["Pick the drop given, the days in a row (2 to 365) and the number of free cases (1 to 10)."],
        ["Tick [[Repeat]] to reward again at every step while the streak goes on, then [[Create the goal]].", "The studio shows how many members are on a streak with you."],
      ], after: "5 active goals at most." },
    ],
  },
  sales: {
    title: "Public page and sales", keywords: "dashboard revenue public page members sales",
    card: "Your shop window and your sales dashboard.",
    lede: "Follow what sells, and take care of the page your members see.",
    where: "**Studio** tab",
    sections: [
      { h: "Your public page", facts: [
        "[[My public page]] shows your page as members see it: bio, drops, subscriptions, streaks.",
        "Members write to you from this page. Their messages arrive in the Messages tab.",
      ] },
      { h: "Sales dashboard", facts: [
        "The last 30 days, compared with the 30 before.",
        "Revenue, your share, number of purchases, average basket.",
        "Buyers, new buyers, share of repeat buyers, collections completed.",
        "Your best sellers.",
      ] },
    ],
    note: "Payouts are not connected yet: your share (80% of the price excluding VAT and payment fees, by default) is indicative during the beta.",
  },
  feedback: {
    title: "Reporting a bug or an idea", keywords: "feedback bug problem idea report",
    card: "The Feedback button, available everywhere.",
    lede: "Spotted a bug or have an idea? Tell us in two clicks, from any screen.",
    where: "**Beta · Feedback** button at the top (🐞 on a phone)",
    sections: [
      { h: "Send feedback", steps: [
        ["Tap [[Beta · Feedback]].", "The screen you are on is attached automatically."],
        ["Pick the type: 🐞 A problem, 💡 An idea or 💬 Something else."],
        ["Write your message, then [[Send]].", "2,000 characters at most."],
      ] },
      { h: "What it earns you", facts: [
        "Each report is rated by the team and earns you beta points: Minor 5, Useful 15, Major 30, Critical 50.",
      ] },
    ],
  },
  "feature-board": {
    title: "Suggesting a feature", keywords: "board features request vote status idea",
    card: "The public feature board and each request's status.",
    lede: "Suggest a feature and follow its progress on the public board.",
    where: "**Beta space** → **💡 Feature ideas**",
    sections: [
      { h: "Suggest", steps: [
        ["Tap [[Suggest a feature]]."],
        ["Give it a title and a description."],
        ["Attach images or a zip if needed with [[Add images or a zip]].", "Up to 8 files, 50 MB in total, 12 MB per image. The zip is only visible to you and the team."],
      ] },
      { h: "Follow", facts: [
        "Filters: All, Pending, In progress, Accepted, Turned down, Mine.",
        "Statuses: Pending, Accepted, In development, In testing, Shipped, Turned down (with the reason).",
        "+10 points when your idea is accepted, +20 more when it ships.",
      ] },
    ],
  },
  quests: {
    title: "Quests, points and leaderboard", keywords: "quests points level leaderboard score tree",
    card: "Daily and weekly quests, and the leaderboard.",
    lede: "Everything counts: quests and your feedback earn you beta points and move you up the leaderboard.",
    where: "Points menu at the top, or **Beta space**",
    sections: [
      { h: "Quests", facts: [
        "3 daily quests (+1 to +3 points): come by today, open cases, discover new photos, check in at a creator's, decraft, craft, write to a creator, offer a trade. All claimed: +3.",
        "3 weekly quests (+5 to +15): open 50 cases, pull 3 Rares or better, complete a collection, close 2 trades, keep a 5-day streak… All claimed: +10.",
        "The quest tree: one-time challenges from +3 to +40, up to OnlyCase Master.",
      ] },
      { h: "Claim your points", steps: [
        ["Open the points menu (or 🎯 Quests in the Beta space).", "A badge flags finished quests."],
        ["Tap [[Claim +N]] on a quest, or [[Claim all]]."],
      ] },
      { h: "Score and leaderboard", facts: [
        "Your beta points, your level (from Newcomer to Mythic) and your rank among testers.",
        "The 🏆 Leaderboard shows the best testers.",
      ] },
    ],
  },
};

const RARITIES_ES = ["Común", "Poco común", "Rara", "Épica", "Legendaria"];

const ES: Record<string, HelpText> = {
  basics: {
    title: "Orientarte en la app", keywords: "pestañas pestanas menu navegacion ayuda",
    card: "Las pestañas, los botones de arriba y los distintivos.",
    lede: "Todo OnlyCase cabe en unas pocas pestañas, abajo de la pantalla en el móvil y a la izquierda en el ordenador.",
    where: "En todas partes",
    sections: [
      { h: "Las pestañas", facts: [
        "[[Explorar]]: tiradas, creadores, búsqueda y recomendaciones.",
        "[[Colección]]: todas las fotos que has conseguido, tus fragmentos y la fabricación.",
        "[[Intercambios]]: cambia tus duplicados con otros miembros.",
        "[[Mensajes]]: tus conversaciones con los creadores.",
        "[[Estudio]]: hazte creador y publica tus colecciones.",
        "[[Equidad]]: verifica tus tiradas y consulta las estadísticas públicas.",
        "[[Perfil]]: cuenta, suscripciones, rachas, referidos, límites, facturas.",
      ] },
      { h: "En la parte de arriba", facts: [
        "El botón [[?]] abre esta guía desde cualquier pantalla.",
        "El botón [[Beta · Feedback]] (🐞 en el móvil) abre el formulario para informar de un error o proponer una idea.",
        "El menú de puntos beta muestra tu nivel y tus misiones.",
        "El logo de OnlyCase siempre te devuelve al menú principal.",
        "Los distintivos señalan los mensajes sin leer, las ofertas de intercambio que te esperan y las misiones por reclamar.",
      ] },
    ],
    note: "Las cuentas marcadas con [Bot] son creadores de demostración.",
  },
  open: {
    title: "Abrir una caja", keywords: "comprar tirada pack sobre x10 apertura abrir caja",
    card: "Compra ×1 o ×10, rasga el sobre, revela las cartas.",
    lede: "Una caja te da una foto al azar de la colección de un creador. Cuanto más rara es, menos sale.",
    where: "**Explorar** → una tarjeta de tirada",
    sections: [
      { h: "Abre una caja", steps: [
        ["En [[Explorar]], en Todas las tiradas, toca la tarjeta de una tirada.", "La página muestra la colección, su creador, cuántas fotos hay para coleccionar y cuántas te faltan."],
        ["Toca el sobre ([[Toca para abrir]]) o el botón [[Abrir · precio]] para una sola caja.", "Para diez cajas de una vez, usa el botón dorado [[×10 · precio]], más barato que de una en una."],
        ["En tu primerísima apertura, marca la renuncia al derecho de desistimiento y luego [[Continuar]].", "Este paso solo aparece una vez."],
        ["Para un lote de 10, confirma con [[Confirmar · precio]].", "La compra no se puede deshacer, de ahí la confirmación."],
        ["Apertura ×1: toca el sobre para rasgarlo y la carta se da la vuelta. Apertura ×10: salta la tapa, toca cada carta para darle la vuelta, o [[Revelar todo]].", "[[Saltar ⏭]] corta la animación. Las Legendarias tienen su propia cinemática."],
        ["Fíjate en los distintivos: [[¡NUEVA!]] para una foto que no tenías, [[Duplicado · +n ✦]] para un duplicado convertido en fragmentos.", "El resumen ×10 muestra tu mejor tirada."],
        ["Toca una carta revelada para verla en grande.", "Pantalla completa, carta anterior / siguiente, y [[⚑ Denunciar]] si un contenido es un problema. Los vídeos se reproducen con sonido."],
        ["Después: [[Volver a abrir · precio]], [[×10 · precio]], o convierte tus duplicados en fragmentos en ese mismo momento."],
      ] },
      { h: "En la página de la tirada", facts: [
        "[[Avance]]: algunas fotos difuminadas elegidas por el creador, para que te hagas una idea.",
        "[[Tus probabilidades]]: las tasas anunciadas y tus tasas reales, garantía incluida.",
        "[[Garantía]]: cuántas aperturas te quedan antes de la próxima garantía.",
        "[[Cartera]]: tus fragmentos y lo que has gastado en 7 días.",
        "[[⚑ Denunciar esta colección]]: avisa a la moderación cuando toda la colección es un problema, aunque no tengas ninguna de sus cartas. Sigue publicada hasta que un moderador decida.",
      ] },
    ],
  },
  odds: {
    title: "Probabilidades y garantía", keywords: "tasas garantia pity probabilidades suerte rarezas",
    card: "Las rarezas y las garantías que te protegen.",
    lede: "Cada tirada anuncia sus tasas. La garantía sube tus probabilidades cuando la suerte tarda, para que nadie se quede atascado.",
    where: "**Explorar** → una tirada → **Tus probabilidades** y **Garantía**",
    sections: [
      { h: "Las rarezas (configuración por defecto)", table: { head: ["Rareza", "Tasa base", "Tasa real con garantía", "Fragmentos por duplicado"], rows: RARITY_ROWS(RARITIES_ES) } },
      { h: "Las garantías", facts: [
        "Al menos una Rara o mejor cada 10 aperturas.",
        "Garantía progresiva: a partir de la apertura 76 sin Legendaria, tus probabilidades suben 6 puntos en cada apertura. Aparece el mensaje [[Garantía progresiva activa]].",
        "Legendaria garantizada como muy tarde en la apertura 90.",
        "Dentro de la rareza que sale, las fotos que te faltan salen primero.",
      ] },
      { h: "Las foils", flags: ["foils"], facts: [`Además, cada tirada tiene un ${FOIL_PCT} % de probabilidades de ser foil, sea cual sea su rareza.`] },
    ],
    note: "Un creador puede definir sus propias rarezas y garantías, y cada creador pone nombre a sus rarezas: las de por defecto pueden aparecer con su nombre en inglés (Common, Uncommon, Rare, Epic, Legendary). Cada tirada muestra siempre las suyas, antes de comprar.",
  },
  collection: {
    title: "Tu colección", keywords: "fotos extra bonus serie completa pantalla completa coleccion",
    card: "Sigue tu progreso y desbloquea la foto extra.",
    lede: "Cada foto que consigues se suma a tu colección. Completar una serie desbloquea una foto extra.",
    where: "Pestaña **Colección**",
    sections: [
      { h: "Explorar la colección", steps: [
        ["Abre la pestaña [[Colección]]: se muestra tu colección más reciente. En el ordenador, todas tus colecciones aparecen en el menú de la izquierda, bajo Colección; en el móvil, toca el título de la serie (▾) para abrir la lista.", "La lista tiene un buscador (serie o creador) y ordena las series En curso y luego Completas, con su progreso. ¿Colección vacía? [[Explorar tiradas]] te lleva a las cajas."],
        ["La cabecera muestra tu progreso (fotos conseguidas / total), tus duplicados y tus fragmentos ✦.", "La barra se pone verde cuando la serie está completa."],
        ["Primero vienen las fotos que tienes, de la más rara a la más común, y luego las que faltan (rayadas, con su número); filtra con [[Todas]], [[Obtenidas]] o [[Faltan]], y por rareza.", "×2 indica un duplicado. La foto extra sigue bloqueada mientras la serie no esté completa."],
        ["Toca una foto para verla en grande.", "Flechas, deslizar o rueda del ratón para pasar a la siguiente, y un botón de pantalla completa. Mueve el ratón, o desliza el dedo arriba y abajo, para inclinar la carta."],
      ] },
      { h: "Las foils", flags: ["foils"], facts: [
        `Cada tirada tiene un ${FOIL_PCT} % de probabilidades de darte la versión foil de la foto: brillante, con un reflejo arcoíris que sigue la inclinación de la carta.`,
        "No depende de la rareza: una Común puede salir foil.",
        "Una foil se guarda con las demás copias de la foto, con el distintivo [[Foil]].",
        "Una foil nunca se convierte en fragmentos. Se puede intercambiar como un duplicado y sigue siendo foil para su nuevo dueño.",
      ] },
      { h: "Completar la colección", steps: [
        ["En el ordenador, el panel [[Completar la colección]] está a la derecha de las fotos: Comprar (×1 y ×10), Fabricar, Duplicados. En el móvil, una barra encima de las pestañas tiene ×1 y ×10 a mano; [[Fabricar · Duplicados]] abre el panel completo.", "Bajo los botones, una línea da la tasa real de cada rareza, garantía incluida; [[Ver probabilidades]] abre la página de la caja con la tabla completa. Cuando la serie está completa, el panel se pliega."],
        ["Toca [[Abrir ×1]] o [[Abrir ×10]]: es la misma compra que en la página de la caja (límite semanal, autoexclusión). En el ordenador, ×10 pide una confirmación; en el móvil, cada compra pasa antes por la pantalla [[Confirmar la compra]] (precio, probabilidades, aviso de consentimiento) y luego [[Pagar]].", "Cada apertura es una tirada al azar: no puedes elegir una foto, pero dentro de la rareza que sale, las fotos que faltan salen primero."],
      ] },
    ],
  },
  shards: {
    title: "Fragmentos y fabricación", keywords: "fragmentos shards duplicados fabricar craft caja gratis",
    card: "Convierte tus duplicados en fragmentos y luego en cajas gratis.",
    lede: "Los duplicados nunca se pierden: se convierten en fragmentos ✦, que sirven para abrir cajas gratis.",
    where: "Pestaña **Colección**, o justo después de una apertura",
    sections: [
      { h: "Conseguir fragmentos", unlessFlags: ["shardsOnDecraftOnly"], facts: [
        "Cada duplicado que te sale te da fragmentos según su rareza: 1, 3, 10, 30 o 100 ✦.",
        "También puedes convertir tus copias sobrantes en fragmentos en cualquier momento.",
      ] },
      { h: "Conseguir fragmentos", flags: ["shardsOnDecraftOnly"], facts: [
        "Un duplicado que te sale se une a tu colección. Conviértelo en fragmentos cuando quieras: te da 1, 3, 10, 30 o 100 ✦ según su rareza.",
        "Cada duplicado da sus fragmentos una sola vez, cuando lo conviertes en fragmentos.",
      ] },
      { h: "Convertir duplicados en fragmentos", steps: [
        ["Justo después de una apertura, toca [[Convertir en fragmentos (+n ✦)]].", "O más tarde, desde la pestaña Colección."],
        ["En la colección, toca una foto marcada ×2 (o más) y luego [[Convertir una copia en fragmentos]], o todas de una vez con [[Convertir todo en fragmentos]] en la parte [[Duplicados]] del panel Completar la colección.", "Se muestra una confirmación antes de hacerlo."],
      ], after: "Siempre conservas al menos una copia de cada foto: tu progreso nunca retrocede." },
      { h: "Fabricar una caja", steps: [
        ["En una colección, panel [[Completar la colección]], parte [[Fabricar]] (en el móvil: [[Fabricar · Duplicados]] en la barra de abajo).", "El indicador muestra tu saldo y el coste de la caja en ✦, unos diez duplicados medios."],
        ["Si te faltan fragmentos, el botón dice [[Faltan N ✦]]. Si no, toca [[Fabricar y abrir]].", "La apertura es como una normal, gratis."],
      ], after: "¿No tienes suficientes fragmentos? La parte [[Comprar]] del mismo panel también te permite comprar estas cajas." },
    ],
  },
  trades: {
    title: "Intercambiar con miembros", keywords: "intercambio intercambiar cambiar duplicados oferta trade",
    card: "Cambia tus duplicados por las fotos que te faltan.",
    lede: "Intercambia tus duplicados con los de otros miembros para completar tus series más rápido. Foto por foto, nunca dinero.",
    where: "Pestaña **Intercambios**",
    sections: [
      { h: "Activar los intercambios", steps: [
        ["Abre [[Intercambios]] y toca [[Empezar a intercambiar]].", "Tu estado pasa a intercambios activados. [[Dejar de intercambiar]] retira todas tus ofertas abiertas."],
      ] },
      { h: "Proponer un intercambio", steps: [
        ["En [[Buscar un intercambio]], elige una colección.", "OnlyCase muestra los miembros que tienen duplicados de las fotos que te faltan."],
        ["Toca [[Proponer]] junto a un miembro."],
        ["Marca lo que recibes (sus duplicados) y lo que das (los tuyos).", "Hasta 5 fotos por cada lado."],
        ["Envía con [[Enviar la oferta · X ⇄ Y]].", "Puedes [[Retirar]] la oferta mientras no se haya aceptado."],
      ] },
      { h: "Responder a una oferta", steps: [
        ["En [[Ofertas recibidas]], mira lo que te ofrecen.", "Un distintivo en la pestaña señala las ofertas nuevas."],
        ["Toca [[Aceptar]] o [[Rechazar]].", "El intercambio es inmediato: las fotos cambian de colección."],
      ] },
      { h: "Reglas", facts: [
        "Solo duplicados: siempre conservas al menos una copia.",
        "Ni dinero ni fragmentos, solo fotos.",
        "Una oferta caduca a los 7 días, con un máximo de 10 ofertas enviadas pendientes.",
        "Las fotos extra no se pueden intercambiar.",
      ] },
    ],
  },
  explore: {
    title: "Encontrar creadores", keywords: "buscar busqueda tendencias recomendaciones pagina creador",
    card: "Búsqueda, recomendaciones y páginas de creadores.",
    lede: "La pestaña Explorar reúne todas las tiradas a la venta y las páginas de los creadores.",
    where: "Pestaña **Explorar**",
    sections: [
      { h: "Buscar", steps: [
        ["Escribe un nombre o un @usuario en [[Buscar un creador o un @usuario]].", "Los resultados aparecen mientras escribes, con su número de series."],
        ["Echa un vistazo a Recomendado para ti.", "Los distintivos dicen por qué: Continuar, Porque abres…, Tendencia este mes, Nueva tirada."],
      ] },
      { h: "La página de un creador", steps: [
        ["Toca el nombre de un creador para abrir su página.", "Bio, distintivo ✓ verificado, todas sus tiradas."],
        ["Desde su página, puedes fichar para tu racha, suscribirte o escribirle con [[✉ Mensaje]]."],
      ] },
    ],
  },
  subscriptions: {
    title: "Suscribirte a un creador", keywords: "suscripcion suscribirse cajas periodicas cancelar",
    card: "Recibe cajas automáticamente y cancela cuando quieras.",
    lede: "Una suscripción te abona cajas cada cierto tiempo, para abrirlas cuando quieras. Algunas son gratis.",
    where: "Página de un creador o de una tirada → **Suscribirse a esta tirada**",
    sections: [
      { h: "Suscribirte", steps: [
        ["Busca el bloque «Suscribirse a esta tirada».", "Cada plan muestra su precio por caja y el descuento frente a comprar de una en una."],
        ["Toca [[Suscribirse · precio]] o [[Suscribirse gratis]]."],
        ["Lee las condiciones en la ventana y luego confirma.", "Mensaje: Suscrito ✓, con el número de cajas por abrir."],
        ["En la página de la tirada, toca [[Abrir con mi suscripción]] cuando quieras.", "El botón ×10 aparece cuando tienes 10 cajas acumuladas."],
      ] },
      { h: "Gestionar las suscripciones", steps: [
        ["Ve a [[Perfil]] → [[Mis suscripciones]].", "Ves la fecha de renovación y las cajas por abrir."],
        ["[[Cancelar]] la termina: la suscripción se detiene al final del periodo en curso. [[Reanudar]] la vuelve a activar.", "Las cajas ya abonadas siguen siendo tuyas."],
      ] },
    ],
    note: "Las renovaciones cuentan para tu límite de gasto semanal. Una renovación que lo superaría, o una autoexclusión, detiene la suscripción.",
  },
  streaks: {
    title: "Rachas diarias", keywords: "racha fichar cada dia recompensa streak",
    card: "Ficha cada día con un creador para ganar cajas.",
    lede: "Pasa cada día por la página de un creador para hacer crecer tu racha 🔥. Te la recompensa con cajas gratis.",
    where: "Página de un creador → **Racha**, o **Perfil** → **Mis rachas**",
    sections: [
      { h: "Fichar", steps: [
        ["En la página de un creador, toca [[Ficha hoy]].", "El botón pasa a Has fichado hoy ✓. El panel muestra tu racha, tu récord y los objetivos."],
        ["Vuelve al día siguiente. Desde [[Perfil]] → [[Mis rachas]], el botón [[Fichar]] lo hace sin pasar por la página.", "Recordatorio mostrado: Ficha hoy para mantenerla."],
      ] },
      { h: "Recoger tu recompensa", steps: [
        ["Cuando alcanzas un objetivo, un mensaje te indica las cajas que has ganado 🎁."],
        ["En la página de la tirada, toca [[Abrir mi recompensa]]."],
      ] },
    ],
    note: "Si te saltas un día, la racha vuelve a empezar. Los días siguen la hora de París.",
  },
  referrals: {
    title: "Invitar a amigos", keywords: "enlace codigo invitar invitacion credito caja gratis referidos",
    card: "Una caja gratis por cada amigo que se registra.",
    lede: "Cada amigo que crea su cuenta con tu enlace y confirma su correo te da una caja gratis, en la tirada que elijas.",
    where: "**Perfil** → **Referidos**",
    sections: [
      { h: "Comparte tu enlace", steps: [
        ["En [[Perfil]] → [[Referidos]], toca [[Copiar]] o [[Compartir]].", "También se muestra tu código, con tus contadores: créditos por usar, cuentas creadas, recompensadas."],
        ["Envía el enlace a tus amigos.", "El crédito llega en cuanto confirman su correo."],
      ] },
      { h: "Usar un crédito", steps: [
        ["Abre cualquier tirada.", "Un recuadro muestra tus créditos de invitación disponibles."],
        ["Toca [[Abrir con un crédito de referido]]."],
      ] },
    ],
  },
  messages: {
    title: "Mensajes", keywords: "mensaje escribir creador denunciar bloquear",
    card: "Escribe a los creadores, denuncia, bloquea.",
    lede: "Escribe directamente a los creadores. Te responden en la misma conversación.",
    where: "Página de un creador → **✉ Mensaje**, y luego la pestaña **Mensajes**",
    sections: [
      { h: "Escribir", steps: [
        ["En la página de un creador, toca [[✉ Mensaje]].", "Los miembros escriben a los creadores, y los creadores responden."],
        ["Escribe en [[Escribe un mensaje…]] y luego [[Enviar]].", "2000 caracteres como máximo."],
        ["Encuentra todas tus conversaciones en la pestaña [[Mensajes]].", "Una burbuja flotante señala los mensajes sin leer estés donde estés."],
      ] },
      { h: "Denunciar o bloquear", steps: [
        ["Toca [[Denunciar]] en un mensaje y elige el motivo.", "Acoso, contenido sexual no deseado, amenazas, spam o estafa, implica a un menor, otro motivo."],
        ["Describe lo que ha pasado y luego [[Enviar denuncia]].", "El equipo de moderación recibe el mensaje y su contexto."],
        ["Para cortar el contacto, toca [[Bloquear]].", "Ya nadie puede escribir en la conversación. [[Desbloquear]] lo deshace."],
      ] },
    ],
  },
  fairness: {
    title: "Tiradas verificables", keywords: "equidad semilla verificar provably fair justo",
    card: "Comprueba por ti mismo que cada tirada es honesta.",
    lede: "Cada tirada es verificable: OnlyCase se compromete con una semilla antes de tus tiradas, tú eliges la tuya después, y todo se puede recalcular.",
    where: "Pestaña **Equidad**",
    sections: [
      { h: "Cómo funciona", facts: [
        "El hash de la semilla del servidor se publica antes de tus tiradas: ya no puede cambiar.",
        "Tu semilla de cliente se elige después: el servidor no puede tenerla en cuenta.",
        "Cada tirada combina ambas con un número que sube en cada apertura (HMAC-SHA256).",
      ] },
      { h: "Verificar tus tiradas", steps: [
        ["En [[Equidad]], cambia [[Tu semilla de cliente]] si quieres y luego [[Guardar]]."],
        ["Abre algunas cajas como siempre."],
        ["Toca [[Revelar y renovar la semilla]].", "La semilla se desvela y se recalculan todas sus tiradas: rareza, foto y foil."],
        ["En [[Semillas reveladas]], [[Verificar]] vuelve a comprobar una semilla antigua en cualquier momento."],
      ] },
      { h: "Estadísticas públicas", facts: [
        "Para cada rareza: tasa anunciada, tasa real con garantía, tasa observada en todas las aperturas.",
      ] },
    ],
  },
  account: {
    title: "Perfil y cuenta", keywords: "perfil contraseña contrasena idioma historial facturas datos eliminar borrar",
    card: "Usuario, idioma, historial, facturas, datos.",
    lede: "Tu perfil reúne tus ajustes, tu historial y tus documentos.",
    where: "Pestaña **Perfil**",
    sections: [
      { h: "Ajustes de la cuenta", facts: [
        "Nombre de usuario: de 3 a 20 caracteres.",
        "Contraseña: [[Cambiar contraseña]], o [[Añadir una contraseña]] si inicias sesión con Google. 10 caracteres como mínimo; se cierra la sesión en tus otros dispositivos.",
        "Idioma: francés, inglés o español, correos incluidos.",
        "Notificaciones por correo: los avisos cuando te acercas a tu límite de gasto.",
      ] },
      { h: "Seguimiento", facts: [
        "Tus tiradas por rareza.",
        "[[Historial]]: tus últimas 50 aperturas, con búsqueda y filtros.",
        "[[Mis facturas]]: [[Ver]] o [[Descargar]]. También recibes un recibo por correo después de cada compra.",
      ] },
      { h: "Tus datos", steps: [
        ["[[Descargar mis datos]] exporta toda tu cuenta en un solo archivo."],
        ["[[Eliminar mi cuenta]], luego tu contraseña y [[Eliminar para siempre]].", "La eliminación es inmediata y no se puede deshacer."],
      ] },
    ],
  },
  control: {
    title: "Mantener el control", keywords: "limite de gasto autoexclusion juego responsable",
    card: "Límite de gasto semanal y autoexclusión.",
    lede: "Fija tus propios límites. OnlyCase los aplica sin excepción.",
    where: "**Perfil** → **Mi límite de gasto** y **Autoexclusión**",
    sections: [
      { h: "Límite de gasto", steps: [
        ["En [[Perfil]] → [[Mi límite de gasto]], elige un importe o una opción predefinida: 10 €, 25 €, 50 € o 100 €.", "Se calcula sobre 7 días móviles, entre 0 € y 500 €. [[Pausa (0 €)]] bloquea cualquier compra."],
        ["Toca [[Fijar]].", "Una bajada se aplica al momento. Una subida espera 48 h."],
      ] },
      { h: "Autoexclusión", steps: [
        ["En [[Autoexclusión]], elige 7, 30, 90 o 180 días."],
        ["Confirma con [[Excluirme]].", "Las compras, la fabricación y las suscripciones quedan bloqueadas. La exclusión no se puede levantar antes de que termine, solo ampliar."],
      ] },
    ],
    note: "¿Necesitas ayuda? Joueurs Info Service (Francia): 09 74 75 13 13.",
  },
  "become-creator": {
    title: "Hacerte creador", keywords: "creador modo creador activar alias usuario",
    card: "Activa el modo creador en unos segundos.",
    lede: "Cualquier miembro puede publicar sus propias colecciones. Puedes volver a una cuenta normal en cualquier momento.",
    where: "Pestaña **Estudio**",
    sections: [
      { h: "Activar el modo creador", steps: [
        ["Abre [[Estudio]] → [[Hazte creador]]."],
        ["Elige tu alias público.", "De 3 a 24 caracteres: a-z, 0-9, _. Es definitivo."],
        ["Rellena tu nombre visible (de 2 a 40 caracteres) y una bio opcional (300 caracteres)."],
        ["Acepta las condiciones para creadores y luego toca [[Activar el modo creador]]."],
      ] },
      { h: "Volver atrás", facts: [
        "[[Volver a una cuenta normal]] retira tus tiradas de la venta. Las colecciones que los miembros ya han conseguido siguen intactas.",
        "[[Reactivar]] te devuelve tu espacio. Tus antiguas tiradas siguen retiradas hasta que las vuelvas a poner a la venta.",
      ] },
    ],
    note: "Durante la beta, toda foto publicada debe ser apta para todos los públicos (SFW).",
  },
  "new-collection": {
    title: "Crear una colección", keywords: "estudio fotos rareza precio enviar revision",
    card: "Fotos, rarezas, precio, envío: la vista simple.",
    lede: "La vista simple basta para publicar una primera colección en unos minutos.",
    where: "**Estudio** → **Mis colecciones**",
    sections: [
      { h: "Paso a paso", steps: [
        ["Escribe un título en [[Título de la nueva colección]] y luego [[+ Crear]]."],
        ["Toca [[+ Añadir fotos]].", "JPEG, PNG o WebP, 12 MB como máximo por foto. Al menos 5 fotos, 60 como máximo."],
        ["Elige la rareza de cada foto en su lista.", "El estudio muestra el porcentaje de aperturas de cada rareza. Las fotos de la misma rareza tienen la misma probabilidad."],
        ["En Precio, introduce el [[Precio por apertura (€)]] y luego [[Guardar precio]].", "Entre 0,99 € y 99,99 €. El ×10 se ofrece automáticamente con un −10 %."],
        ["Marca la certificación de derechos y luego [[Enviar a revisión]].", "Certificas que tienes los derechos y que las personas que aparecen son mayores de edad y han dado su consentimiento."],
        ["Un moderador revisa la colección antes de que se publique.", "Estados: Borrador, En revisión, Publicada. Si te la devuelven, se muestra la nota del moderador. Para cambiarla durante la revisión: [[Retirar de la revisión]]."],
        ["Una vez publicada, aún puedes añadir fotos con [[+ Añadir fotos]].", "Solo a una rareza que ya tenga fotos. Un moderador aprueba cada foto nueva antes de que entre en la tirada; las probabilidades no cambian."],
      ] },
    ],
    note: "Una vez enviada, las fotos que ya contiene y las rarezas no cambian; solo los títulos siguen siendo editables.",
  },
  customize: {
    title: "Más personalización", keywords: "rarezas probabilidades garantias extra avance portada gif video",
    card: "Rarezas, probabilidades, garantías, extra, GIF y vídeos.",
    lede: "El botón Más personalización abre la vista completa del estudio, para ajustar cada detalle de tu colección.",
    where: "**Estudio** → una colección → **Más personalización**",
    sections: [
      { h: "Presentación", facts: [
        "Descripción: 500 caracteres como máximo.",
        "Portada: se muestra en Explorar; elige una imagen no explícita.",
        "Contenido: además de fotos, GIF (animados) y vídeos MP4 o WebM de hasta 50 MB.",
      ] },
      { h: "Rarezas y fotos", facts: [
        "De 2 a 7 rarezas, cada una con su nombre, su color y sus fragmentos por duplicado, ordenadas con Subir / Bajar.",
        "Rareza por defecto: se aplica a las fotos nuevas que subes.",
        "[[Avance (difuminado)]]: hasta 6 fotos mostradas difuminadas en la página de la tirada.",
        "[[Extra]]: una foto reservada a quienes completan la serie.",
      ] },
      { h: "Tiradas a la venta", facts: [
        "Varias tiradas por colección, cada una con su precio ×1 y ×10. El ×10 debe costar entre 5 y 10 veces el precio unitario.",
        "Probabilidades: [[Sugerir]] o a mano, y [[Completar la última hasta 100 %]]. Se bloquean con la primera compra.",
        "Garantías: rareza máxima garantizada en la apertura n.º 10 a 1000, y una rareza mínima garantizada cada 2 a 1000 aperturas.",
      ] },
    ],
  },
  effects: {
    title: "Estudio de efectos", keywords: "animacion apertura particulas sonido fx efectos",
    card: "Diseña tu propia animación de apertura.",
    lede: "Dale a cada tirada una apertura a su medida: partículas, sonidos, sacudidas y destellos.",
    where: "Vista completa → **Efectos de apertura** → **Personalizar la apertura (avanzado)**",
    sections: [
      { h: "Crea tu efecto", steps: [
        ["Parte de un tema, o [[Copiar de otra tirada]]."],
        ["Elige la fase que quieres editar.", "Toque, Carga, Niveles de rareza, Suspense, Apertura, Revelación de carta, Colección completa."],
        ["Para cada fase, elige un modo: Plataforma, Añadir, Reemplazar o Ninguno.", "Plataforma mantiene el efecto estándar, Añadir se reproduce encima, Reemplazar lo sustituye."],
        ["Añade hasta 4 capas de partículas y 4 capas de sonido, además de efectos de pantalla.", "Sacudida, zoom, destello, vibración."],
        ["Prueba con [[Vista previa ×1]] y [[Vista previa ×10]]."],
      ] },
    ],
  },
  "creator-offers": {
    title: "Suscripciones y objetivos", keywords: "crear suscripcion racha objetivo fidelidad",
    card: "Ofrece suscripciones y recompensa las rachas.",
    lede: "Haz que tus miembros vuelvan con cajas entregadas periódicamente y recompensas por pasarse.",
    where: "Pestaña **Estudio**",
    sections: [
      { h: "Crear una suscripción", steps: [
        ["Toca [[+ Nueva suscripción]].", "Necesitas al menos una tirada a la venta."],
        ["Rellena el nombre, la tirada, el [[Precio por periodo (€)]] y las [[Cajas por periodo]].", "0 € para una suscripción gratis; si no, de 0,99 € a 199,99 €. De 1 a 30 cajas."],
        ["Elige la frecuencia: cada día, semana, mes o personalizada (de 1 a 90 días)."],
        ["Guarda. Después sigues el número de suscriptores y tus ingresos.", "[[Retirar]] detiene las nuevas altas. Los suscriptores actuales siguen hasta el final de su periodo."],
      ], after: "5 suscripciones activas como máximo. Un cambio solo se aplica a los nuevos suscriptores." },
      { h: "Crear un objetivo de racha", steps: [
        ["Toca [[+ Nuevo objetivo de racha]]."],
        ["Elige la tirada que se regala, los días seguidos (de 2 a 365) y el número de cajas gratis (de 1 a 10)."],
        ["Marca [[Repeticiones]] para volver a recompensar en cada etapa mientras la racha continúe, y luego [[Crear el objetivo]].", "El estudio muestra cuántos miembros llevan una racha contigo."],
      ], after: "5 objetivos activos como máximo." },
    ],
  },
  sales: {
    title: "Página pública y ventas", keywords: "panel ingresos pagina publica miembros ventas",
    card: "Tu escaparate y tu panel de ventas.",
    lede: "Sigue lo que se vende y cuida la página que ven tus miembros.",
    where: "Pestaña **Estudio**",
    sections: [
      { h: "Tu página pública", facts: [
        "[[Mi página pública]] muestra tu página tal y como la ven los miembros: bio, tiradas, suscripciones, rachas.",
        "Los miembros te escriben desde esta página. Sus mensajes llegan a la pestaña Mensajes.",
      ] },
      { h: "Panel de ventas", facts: [
        "Los últimos 30 días, comparados con los 30 anteriores.",
        "Ingresos, tu parte, número de compras, cesta media.",
        "Compradores, nuevos compradores, porcentaje de compradores que repiten, colecciones completadas.",
        "Tus más vendidas.",
      ] },
    ],
    note: "Los pagos a creadores aún no están conectados: tu parte (80 % por defecto) es orientativa durante la beta.",
  },
  feedback: {
    title: "Informar de un error o una idea", keywords: "feedback error fallo bug problema idea informar",
    card: "El botón Feedback, disponible en todas partes.",
    lede: "¿Has visto un error o tienes una idea? Cuéntanoslo en dos clics, desde cualquier pantalla.",
    where: "Botón **Beta · Feedback** arriba (🐞 en el móvil)",
    sections: [
      { h: "Enviar feedback", steps: [
        ["Toca [[Beta · Feedback]].", "La pantalla en la que estás se adjunta automáticamente."],
        ["Elige el tipo: 🐞 Un problema, 💡 Una idea o 💬 Otra cosa."],
        ["Escribe tu mensaje y luego [[Enviar]].", "2000 caracteres como máximo."],
      ] },
      { h: "Lo que te aporta", facts: [
        "El equipo valora cada aviso y te da puntos beta: Menor 5, Útil 15, Importante 30, Crítico 50.",
      ] },
    ],
  },
  "feature-board": {
    title: "Proponer una función", keywords: "tablero funciones peticion votar estado idea funcionalidad",
    card: "El tablero público de funciones y el estado de cada petición.",
    lede: "Propón una función y sigue su avance en el tablero público.",
    where: "**Espacio beta** → **💡 Ideas de funciones**",
    sections: [
      { h: "Proponer", steps: [
        ["Toca [[Proponer una funcionalidad]]."],
        ["Ponle un título y una descripción."],
        ["Adjunta imágenes o un zip si hace falta con [[Añadir imágenes o un zip]].", "Hasta 8 archivos, 50 MB en total, 12 MB por imagen. El zip solo lo ves tú y el equipo."],
      ] },
      { h: "Seguir", facts: [
        "Filtros: Todas, Pendientes, En curso, Aceptadas, Rechazadas, Mías.",
        "Estados: Pendiente, Aceptada, En desarrollo, En pruebas, Publicada, Rechazada (con el motivo).",
        "+10 puntos cuando se acepta tu idea, y +20 más cuando se publica.",
      ] },
    ],
  },
  quests: {
    title: "Misiones, puntos y clasificación", keywords: "misiones puntos nivel clasificacion ranking puntuacion arbol",
    card: "Misiones diarias y semanales, y la clasificación.",
    lede: "Todo cuenta: las misiones y tu feedback te dan puntos beta y te hacen subir en la clasificación.",
    where: "Menú de puntos arriba, o **Espacio beta**",
    sections: [
      { h: "Misiones", facts: [
        "3 misiones diarias (de +1 a +3 puntos): pasarte hoy, abrir cajas, descubrir fotos nuevas, fichar con un creador, convertir en fragmentos, fabricar, escribir a un creador, proponer un intercambio. Todas reclamadas: +3.",
        "3 misiones semanales (de +5 a +15): abrir 50 cajas, sacar 3 Raras o mejor, completar una colección, cerrar 2 intercambios, mantener una racha de 5 días… Todas reclamadas: +10.",
        "El árbol de misiones: retos únicos de +3 a +40, hasta OnlyCase Master.",
      ] },
      { h: "Reclamar tus puntos", steps: [
        ["Abre el menú de puntos (o 🎯 Misiones en el Espacio beta).", "Un distintivo señala las misiones terminadas."],
        ["Toca [[Reclamar +N]] en una misión, o [[Reclamar todo]]."],
      ] },
      { h: "Puntuación y clasificación", facts: [
        "Tus puntos beta, tu nivel (de Novato a Mítico) y tu puesto entre los testers.",
        "La 🏆 Clasificación muestra a los mejores testers.",
      ] },
    ],
  },
};

export const HELP_TEXT: Record<Locale, Record<string, HelpText>> = { en: EN, fr: FR, es: ES };
