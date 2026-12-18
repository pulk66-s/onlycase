# Bot Discord OnlyCase

Un bot en Rust (`rust/crates/discord`, binaire `onlycase-discord`) pour le serveur Discord d'OnlyCase
(`1582460031658627232`). Il fait trois choses :

1. **Gérer la communauté** : accueil, comptes liés et rôles, modération, tickets de support.
2. **Relayer le travail fait sur OnlyCase** : brouillons pour `#devlog` (PR fusionnées) et `#news` (flags activés),
   que l'équipe publie ou ignore, et incidents dans `#status`.
3. **Faire jouer à OnlyCase depuis Discord** : `/play`, le jeu du site pour les membres reliés (niveau, quêtes,
   séries, collection, classement bêta), et `/showcase` pour montrer sa collection aux autres membres, voir « Le jeu »
   plus bas (flag `discordGame`).

## Langue : anglais seulement

Choix de Hugo (18/12/2026, après une version bilingue du 17/12) : **tout le bot est en anglais**. Commandes (sans nom
traduit : `/link`, `/account`, `/play`…), réponses, panneaux, page de liaison (`/discord/link`), messages privés,
`#staff`, `#mod-log`, noms des salons, catégories, rôles, tags du forum, règles AutoMod et écran d'accueil.

Le passage à l'anglais (`LAYOUT_VERSION` 6, `SETTINGS_VERSION` 5) **renomme** ce qui existe (retrouvé par ses anciens
noms bilingues ou français) : rien n'est recréé, les membres gardent leurs rôles. Le bot **ne gère plus** le salon
`#🇫🇷・français` ni les rôles `🇬🇧 English` et `🇫🇷 Français` : il ne les supprime pas (leurs messages et leurs membres
restent) ; à supprimer à la main si on n'en veut plus. Les liens `/discord/lier?…&l=fr` déjà envoyés marchent encore
(même page, en anglais).

## Ce que le bot ne fait jamais

- **Aucune image du site**, aucun lien vers un média. Le serveur Discord est ouvert aux 13–17 ans ; OnlyCase non. Les seules
  images du bot sont ses visuels de marque (bannières, avatar), compilés dans le binaire (`rust/crates/discord/assets/`).
- **Aucun achat, craft ou échange** : le paiement reste sur le site (page de paiement, renonciation, limites de dépense,
  reçus, règles par pays). Seule exception aux tirages, demandée par Hugo le 17/12/2026 : ouvrir depuis `/play` les cases
  **déjà gagnées ou payées** (récompenses de série, cases restantes d'un abonnement, crédits de parrainage), flag
  `discordCases`, voir « Les cases » plus bas.
- **Rien de public sans un clic humain**, sauf les incidents de `#status` (faits bruts). Un brouillon qui contient une
  adresse e-mail, une IP, un secret ou un lien hors du site **ne peut pas être publié** (`src/sensitive.rs`).
- **Aucune action sur le site depuis Discord, sauf le jeu** (`/play`, choix de Hugo le 17/12/2026 : réclamer ses quêtes,
  dont les points bêta comptent sur le site, et pointer sur ses séries de créateurs), par les fonctions du site et avec
  leurs règles. Un ban Discord ne touche pas le compte OnlyCase (le staff est prévenu).
  Dans l'autre sens, un compte banni sur le site est banni de Discord.
- **Pas d'intent « Message Content »** : le bot ne lit pas les conversations.

## Flag

`discord` (**off** par défaut) : ouvre la liaison des comptes (`/link` et `/discord/link`). Éteint, la page répond 404 et
`/link` dit que la liaison arrive bientôt ; le reste (accueil, modération, tickets, statut, brouillons) marche, car ça ne
concerne que le serveur Discord. Les liaisons existantes restent ; `/unlink` marche toujours.

## Rôles (gérés par le bot)

| Rôle | Condition |
|---|---|
| `OnlyCase · Member · Membre` | compte lié, e-mail vérifié, case « 18 ans » cochée, âge vérifié (si le flag `ageVerification` est actif), ni banni ni supprimé |
| `OnlyCase · Creator · Créateur` | + profil créateur actif et identité vérifiée (KYC) |
| `OnlyCase · Staff` | + rôle ADMIN sur le site |
| `Beta · <titre>` | + niveau bêta (`level_of` des points bêta), si le flag `betaScore` est actif |

Un compte qui ne remplit pas la première ligne n'a **aucun** rôle. Le bot ajoute et retire seulement ces 15 rôles, jamais
les autres. Synchronisation : à la liaison, à l'arrivée d'un membre lié, et pour tout le monde toutes les 10 minutes.

## Salons créés par `/setup`

| Catégorie | Salons | Accès |
|---|---|---|
| ✦ OnlyCase | `👋・welcome`, `📜・rules`, `🎭・roles`, `📣・news` (salon d'annonces, que d'autres serveurs peuvent suivre), `🛠️・devlog`, `📡・status`, `💡・faq` | tout le monde lit, personne n'écrit (sauf le bot et les admins) |
| 💬 Community | `💬・general`, `🙋・introductions`, `💡・suggestions` (forum : étiquettes Idea, Bug, et Doing / Accepted / Declined posées par le staff ; vote 👍), `😄・off-topic` | membres liés |
| 💬 Community | `🛟・support` | tout le monde lit (un mineur ne peut pas lier son compte mais peut avoir besoin d'aide) ; on n'écrit que dans son ticket (fil privé) |
| 🤖 Bots | `🤖・commands` | tout le monde lit et tape les commandes (`/link` doit marcher avant la liaison) ; les membres liés écrivent |
| 🤖 Bots | `🎲・games` (montées de niveau, collections montrées avec `/showcase`) | membres liés |
| 🔊 Voice | `🔊 Hangout`, `🎮 Gaming` | membres liés |
| 🔊 Voice | `🎤 Stage` | membres liés écoutent et demandent la parole ; le staff parle et modère (rendre muet, déplacer, inviter à parler), comme dans les autres salons vocaux |
| 🛡️ Staff | `🛡️・staff`, `📋・mod-log`, `🔔・discord` (messages de Discord aux modérateurs) | staff |
| 🛡️ Staff | `🤖・console` | le propriétaire du serveur et le bot seulement : pour taper les commandes au calme |

Salon d'annonces, forum et scène demandent le mode Communauté : avant lui, `#news` est un salon texte (converti
ensuite) et les deux autres attendent.

Rôles en plus de ceux du compte : `🔔 Announcements`, `🛠️ Devlog`, `📡 Status`, `🎉 Events` (chacun les active ou les coupe
d'un clic dans `#roles` ; mentionnés à la publication d'une annonce, d'un devlog, et quand le site tombe ou revient) et
`🤖 Bots`, affiché à part dans la liste des membres, que le bot donne à chaque bot du serveur (à son arrivée et à chaque
mise en place).

`/setup` crée ce qui manque et **remet en ordre** ce qui a dérivé (nom, type, sujet, catégorie, position, permissions,
couleur des rôles) ; il retrouve par leur nom (ou un ancien nom) les salons et rôles déjà là. Sans danger à relancer.
Il tourne aussi **tout seul** quand le bot rejoint le serveur et que la disposition (`LAYOUT_VERSION`) ou les réglages
(`SETTINGS_VERSION`) ont changé, ou dès que le bot reçoit « Gérer le serveur » : un déploiement suffit.

Avec la permission **Gérer le serveur**, le bot règle aussi le serveur : **mode Communauté** (Discord réserve son activation aux
administrateurs : bot Administrateur, il l'active lui-même ; sinon le propriétaire clique « Activer la Communauté » et le bot finit seul ; salon des règles, salon des
messages de Discord), anglais (`en-US`), description, **écran d'accueil** (règles, annonces, commandes, support, rôles ; seulement des salons lisibles par tous), icône (si
aucune), vérification « Moyenne », contenu explicite filtré pour tous, notifications sur mention, messages d'arrivée de
Discord coupés (le bot accueille lui-même) et AutoMod (spam, mentions en masse, contenu sexuel et insultes : bloqués et
signalés dans `#mod-log`, staff exempté).

## Panneaux et visuels

En tête de `#welcome`, `#rules`, `#roles`, `#news`, `#devlog`, `#status`, `#faq`, `#support` et `#commands`, le bot poste un panneau :
une bannière aux couleurs du site, un embed et des boutons (« Link my account », « My account », menu « Open a
ticket », liens vers le site et l'aide). Un panneau est posté une fois puis **modifié sur place** quand son texte ou son
image change (empreintes dans `DiscordState` « panels ») ; supprimé à la main, il revient au passage suivant. Le panneau de
`#status` suit l'état du site.

Tous les messages du bot sont des embeds aux couleurs d'OnlyCase (`src/bot/brand.rs`) : accueil de chaque arrivant
(carte avec son avatar et son rang), tickets, journal de modération, messages privés de sanction, signalements, statut.
Le bot met aussi à jour son avatar, sa bannière de profil et sa description (« À propos ») une fois par version des
visuels, et affiche « onlycase.fr · /ticket for help » sous son nom.

Visuels : `deploy/discord/brand/` (gabarits HTML, police Schibsted Grotesk sous licence OFL) →
`deploy/discord/brand/render.sh` les rend en PNG dans `rust/crates/discord/assets/` (Chromium headless de Playwright).

## Commandes

| Commande | Qui | Effet |
|---|---|---|
| `/link`, `/unlink`, `/account` | tous | liaison avec le compte OnlyCase (réponses visibles par soi seul) |
| `/ticket`, `/close` | tous | fil privé avec l'équipe dans `#support` (2 tickets ouverts au plus) |
| `/warn`, `/timeout`, `/kick`, `/ban`, `/unban`, `/sanctions` | modération | sanctions Discord, message privé au membre, journal `#mod-log` |
| clic droit → « Report to staff » | tous | signalement dans `#staff` |
| `/play` | membres reliés | le jeu (voir « Le jeu ») |
| `/showcase` | membres reliés | montre sa collection dans `#games` (voir « Le jeu ») |
| `/status` | modération | comptes liés, brouillons en attente, incident, flag, webhook |
| `/setup` | admin | crée les salons et les rôles |

## Liaison d'un compte

1. Sur Discord, `/link` répond (pour soi seul) avec un bouton vers `https://onlycase.fr/discord/link?t=…`. Le jeton est
   signé (`DISCORD_LINK_SECRET`), valable 15 minutes, et dit seulement « ce compte Discord a demandé ».
2. La page (servie par le bot, via nginx, sur le domaine du site : le cookie `oc_session` vient avec) demande de se
   connecter si besoin, puis affiche « Lier le compte Discord X à ton compte OnlyCase Y ? ».
3. La confirmation (POST) n'est acceptée que **depuis le site** (en-tête `Origin` obligatoire et égal à `APP_URL`) :
   sinon un autre site pourrait lier un membre connecté au compte Discord de l'attaquant. La page n'est jamais affichée
   dans un cadre (anti-clickjacking), jamais mise en cache, et le jeton ne part pas dans un Referer.
4. Un compte Discord ne se lie qu'à un compte OnlyCase (et l'inverse). Relier son compte OnlyCase à un autre compte
   Discord retire les rôles de l'ancien.

La suppression d'un compte OnlyCase supprime sa liaison (TS et Rust) ; le bot retire les rôles au passage suivant.

## Brouillons (`#devlog`, `#news`)

- **`#devlog`** : le webhook GitHub (`pull_request`) d'une PR **fusionnée dans `main`** crée un brouillon (titre sans le
  préfixe `feat:`, premier paragraphe de la description). Ignorées : `chore`, `ci`, `test`, `build`, `style`, `refactor`,
  et toute PR avec le label `no-devlog`.
- **`#news`** : un flag qui passe à **actif** crée un brouillon (pas au premier démarrage du bot : il apprend l'état).
  Les flags internes (ceux que la newsletter ignore, plus `discord`) ne font rien. Le texte vient de la description du
  flag, écrite pour l'admin en anglais : **à réécrire** avant de publier.
- Dans `#staff` : **Publish** (vérifie le texte, puis publie une seule fois même si deux personnes cliquent),
  **Edit** (formulaire titre et texte, en anglais), **Ignore**.

## `#status`

Le bot appelle `DISCORD_HEALTH_URL` (par défaut la page d'accueil) chaque minute. Après 3 échecs d'affilée :
« 🔴 OnlyCase is down since HH:MM » ; après 2 succès : « 🟢 OnlyCase is back up. Outage: N min ». Un
déploiement blue/green ne coupe rien, donc ne déclenche rien. Le bot tourne sur le même serveur : si le serveur entier
tombe, le bot tombe avec (la surveillance externe reste `deploy/monitor`).

## Données

Tables Prisma (migration `20261219120000_discord_bot`, ajout seulement) : `DiscordLink`, `DiscordSanction`,
`DiscordTicket`, `DiscordDraft`, `DiscordState` (ids des salons et rôles, dernier état des flags, incident en cours).
Le bot n'écrit dans aucune autre table. Les sanctions et tickets sont des données Discord du serveur, sans lien avec le
compte OnlyCase ; ils restent tant que le serveur existe.

## Installation

### 1. Discord Developer Portal

1. https://discord.com/developers/applications → *New Application* « OnlyCase ».
2. *Bot* : *Reset Token* → c'est `DISCORD_TOKEN`. Décocher *Public Bot*. Cocher **Server Members Intent** (rien d'autre).
3. Inviter le bot sur le serveur (le bot quitte tout autre serveur), **en Administrateur** (choix de Hugo le 16/12 :
   Discord réserve l'activation du mode Communauté aux administrateurs) :
   `https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=8&guild_id=1582460031658627232&disable_guild_select=true`
   Rouvrir ce lien sur un bot déjà invité suffit à lui donner les droits : il le voit (son rôle change) et applique aussitôt
   ce qui attendait une permission. Le jeton du bot donne alors tout le serveur : il ne quitte jamais `discord.env`
   (root:onlycase 640).

### 2. Serveur OnlyCase

`install.sh` crée `/srv/onlycase/discord.env` (root:onlycase, 640) au premier passage : `DATABASE_URL`, `APP_URL`,
`NODE_ENV` et `SUPER_ADMIN_EMAIL` recopiés du `.env` du site, `DISCORD_LINK_SECRET` et `GITHUB_WEBHOOK_SECRET` générés sur
place, `DISCORD_TOKEN` vide. Le bot ne lit **jamais** le `.env` du site : systemd lui cache tout `/srv/onlycase` (clés,
médias, sauvegardes) sauf son dossier. Pour le jeton : `sudo nano /srv/onlycase/discord.env` puis
`sudo systemctl restart onlycase-discord`.

Ajouter `deploy/discord/nginx-location.conf` dans le bloc `server` HTTPS du site, puis `sudo nginx -t && sudo systemctl reload nginx`.

### 3. Depuis le PC

```sh
deploy/discord/install.sh ubuntu@57.129.182.95   # compile dans Docker, copie, installe le service, redémarre
```

Sans `DISCORD_TOKEN`, le service tourne quand même mais seulement côté web (`/discord/health`, webhook GitHub : les brouillons attendent en base et sont postés dès que le bot se connecte). Ajouter le jeton dans `discord.env` puis `sudo systemctl restart onlycase-discord`.

Mises à jour : la même commande. Retour arrière : le binaire précédent est gardé en `onlycase-discord.prev` (la commande
s'affiche à la fin). Journal : `journalctl -u onlycase-discord`.

### 4. Sur Discord

1. Rien : à son arrivée le bot crée les salons, les rôles et les panneaux (ou `/setup`, admin, pour tout remettre en ordre).
2. Si le bot n'a pas « Gérer le serveur » : régler la sécurité à la main (vérification « Moyenne », AutoMod, contenu explicite
   filtré) ou lui donner la permission et relancer `/setup`.
3. `/status` (`/etat`) pour vérifier.

### 5. GitHub (optionnel, pour `#devlog`)

Repo → Settings → Webhooks → *Add webhook* : URL `https://onlycase.fr/discord/github`, type `application/json`, secret
`GITHUB_WEBHOOK_SECRET`, événement « Pull requests » seulement.

### 6. Ouvrir la liaison

Activer le flag `discord` (Modération → Features).

### 7. Ouvrir le jeu

Activer le flag `discordGame` (Modération → Features). Un brouillon d'annonce arrive dans `#staff`, comme pour tout flag.

## Le jeu (`/play`, flag `discordGame`)

Le jeu du site, joué depuis Discord, **sans le combat de cartes ni rien qui touche à l'argent** : pas d'achat ni de
craft (ils restent sur le site avec l'âge vérifié, la renonciation, les limites et l'auto-exclusion). L'ouverture des
cases déjà détenues vient avec le flag `discordCases` (« Les cases » ci-dessous). Réservé aux comptes reliés qui ont le rôle Membre (e-mail vérifié, case 18 ans, âge vérifié) ; tout est
privé (visible par le joueur seul), sauf la montée de niveau.

`/play` ouvre un écran avec des boutons (`src/bot/game.rs`, textes et règles dans `src/game.rs`) :

| Écran | Ce qu'on y voit | Ce qu'on y fait |
|---|---|---|
| 🎮 Accueil | niveau bêta et barre vers le suivant, rang, série de quêtes, quêtes à réclamer, séries, collections complètes, éclats | « Tout réclamer » |
| 🎯 Quêtes (flags `betaScore` + `quests`) | quêtes du jour et de la semaine, progression, fin de période | « Tout réclamer » : `claim_all_quests`, les points bêta comptent sur le site et dans le classement, une seule fois |
| 🔥 Séries (flag `streaks`) | séries en cours, record, pointé ou non aujourd'hui, récompenses en attente (à ouvrir dans 📦 Cases, ou sur le site sans `discordCases`) | « Pointer » chez un créateur où une série est en cours : `check_in_streak` (âge vérifié, auto-exclusion) |
| 🗂 Collection | progression de chaque collection (titres seulement, jamais d'image), éclats, doubles | « Show the others » : comme `/showcase` |
| 🏆 Classement (flag `betaScore`) | le top 10 du concours bêta (pseudos du site, comme sur la page bêta) et sa place | — |
| 📦 Cases (flag `discordCases`) | cases déjà gagnées ou payées, comment en avoir plus | « Ouvrir » (voir « Les cases ») |

La quête « Passer aujourd'hui » se valide en passant : ouvrir `/play` chaque jour rapporte donc au moins un point. Une
réclamation qui fait monter de niveau est fêtée dans le salon des jeux (mention sans notification) et le rôle « Beta · … »
suit aussitôt. Les titres des quêtes et des niveaux sont ceux du site, en anglais.

### Montrer sa collection (`/showcase`)

`/showcase`, ou « Show the others » sous l'écran 🗂 Collection, poste la collection du membre dans `#games`, que seuls
les membres (comptes reliés, âge vérifié) lisent : sa mention (sans notification), ses 8 collections les plus avancées
(titre, créateur, barre et `possédées/total`, 🏅 si complète), le nombre de collections complètes, de photos et son
niveau bêta. **Jamais d'image** (serveur ouvert dès 13 ans), ni éclats ni doubles. Seulement à la demande du membre, pour
sa propre collection (personne ne peut afficher celle d'un autre), une fois toutes les 10 minutes au plus (en mémoire :
un redémarrage remet le compteur à zéro). Règles et textes dans `src/game.rs` (`showcase_lines`, `showcase_wait`).

### Les cases (`discordCases`, en plus de `discordGame`)

Un écran **📦 Cases** dans `/play` (`src/cases.rs` pour les règles, `src/bot/game.rs` pour l'écran) :

- **Ouvrir** les cases que le membre a déjà, une par clic, par les fonctions du site : `open_from_streak_reward`,
  `open_from_subscription`, `open_with_referral_credits` (menu des cases en vente, jamais les siennes). Donc les mêmes
  contrôles : âge vérifié, auto-exclusion, case toujours en vente, idempotence (clé `discord-<id de l'interaction>` : un
  clic rejoué par Discord rend le même tirage). Ces trois ouvertures ne font pas de paiement et ne vérifient, sur le site
  aussi, que l'âge et l'auto-exclusion : le bot ne contourne aucune règle par pays (celles-ci portent sur l'achat).
- **Graine client** : avant la première ouverture, le membre tape la sienne dans un formulaire Discord. Le bot ne la
  choisit jamais à sa place : sinon OnlyCase connaîtrait les deux graines et l'équité ne serait plus vérifiable.
- **Le tirage en texte**, en privé : rareté, titre et numéro de la photo, nouvelle, brillante, éclats, collection complète.
  Jamais l'image (serveur ouvert dès 13 ans), aucune annonce publique des tirages.
- **Avoir plus de cases** : tenir une série (les objectifs des créateurs donnent des cases), son lien de parrainage, et un
  lien « Acheter sur OnlyCase » vers le site. Aucun abonnement n'est renouvelé et rien n'est facturé depuis le bot.

**Avant d'activer `discordCases` : la clé des tirages.** Un tirage dérive la graine serveur de `SEED_MASTER_KEY`
(`economy/src/seeds.rs`), que le bot n'a pas : systemd lui cache les clés du site (§ 2). Sans elle, « Ouvrir » répond
« un souci est survenu ». L'ouvrir demande donc d'abord de décider de donner cette clé au bot (ajouter
`SEED_MASTER_KEY` à `/srv/onlycase/discord.env`, même valeur que le `.env` du site), ce qui élargit ce qu'une fuite du
bot exposerait. Le reste de `/play` n'en a pas besoin : les collections sont lues sans adresse de média
(`game::my_collections`, testé en réglages de production sans clé, médias privés allumés).

Activer `discordCases` (après `discordGame`) dans Modération → Features.

## Tests

```sh
cd rust && cargo test -p discord   # règles sans Discord + base réelle (npm run db:start) + page de liaison et webhook
```

La couche Discord (`src/bot/`) est mince : elle lit, applique les règles testées (`roles`, `sensitive`, `health`,
`github`, `guard`, `flags_watch`, `link_token`, `store`, `web`, `game`) et appelle Discord. Le jeu est testé contre la
base (`tests/game.rs` : qui peut jouer, quêtes réclamées une seule fois et comptées sur le site, classement ;
`tests/cases.rs` : graine client d'abord, un tirage par clic, crédit débité, ni paiement ni facture, règles du site). Elle n'est pas testée contre Discord.

## Pas encore fait (idées pour la suite)

Feuille de route publique (`#roadmap` depuis les tâches My World), récap du lundi, `/match` (qui a le doublon qui me manque), fil de tirages sur option, outils créateurs.
