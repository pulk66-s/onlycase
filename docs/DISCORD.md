# Bot Discord OnlyCase

Un bot en Rust (`rust/crates/discord`, binaire `onlycase-discord`) pour le serveur Discord d'OnlyCase
(`1582460031658627232`). Il fait trois choses :

1. **Gérer la communauté** : accueil, comptes liés et rôles, modération, tickets de support.
2. **Relayer le travail fait sur OnlyCase** : brouillons pour `#devlog` (PR fusionnées) et `#announcements` (flags activés),
   que l'équipe publie ou ignore, et incidents dans `#status`.
3. **Répondre aux questions** : un assistant IA (Claude) qui connaît le guide d'aide du site et, en privé, le compte du
   membre qui demande (voir « Assistant » plus bas, flag `discordAssistant`).

## Langues : anglais d'abord, français aussi

Choix de Hugo (17/12/2026) : serveur bilingue, l'anglais en premier (`src/lang.rs`).

- **Ce qu'un seul membre voit** (réponses éphémères, formulaires, menus, page de liaison) suit la langue de **son** Discord :
  français pour un client en `fr`, anglais pour tous les autres. La page de liaison reçoit la langue dans le lien (`l=fr`),
  sinon prend celle du navigateur.
- **Les commandes** ont un nom anglais et un nom français, que Discord montre selon la langue du client : `/link` = `/lier`,
  `/unlink` = `/delier`, `/account` = `/moncompte`, `/close` = `/fermer`, `/warn` = `/avertir`, `/timeout` = `/exclure`,
  `/kick` = `/expulser`, `/ban` = `/bannir`, `/unban` = `/debannir`, `/status` = `/etat` (paramètres traduits aussi).
- **Ce que tout le monde lit** est en anglais avec le français juste en dessous (ligne 🇫🇷 en italique) : carte d'accueil,
  `#status`, fermeture de ticket, messages privés de sanction, alertes du staff, message AutoMod.
- **Les panneaux** sont en anglais, avec un bouton **🇫🇷 Français** qui montre au membre qui clique la version française
  complète (menu de tickets compris).
- **`#🇫🇷・français`** : salon des francophones ; `#general` est en anglais. Les tickets se font dans la langue du membre.
- **Brouillons** : à écrire en anglais puis en français, sur des lignes qui commencent par 🇫🇷 (rappel dans `#staff`).
- Restent en anglais seul : noms des salons et des rôles, bannières, libellés du journal `#mod-log`, résumé de `/setup`.

Le passage au bilingue (`LAYOUT_VERSION` 5, `SETTINGS_VERSION` 3) **renomme** les salons, rôles, tags du forum et règles
AutoMod existants (retrouvés par leurs anciens noms français) : rien n'est recréé, les membres gardent leurs rôles.

## Ce que le bot ne fait jamais

- **Aucune image du site**, aucun lien vers un média. Le serveur Discord est ouvert aux 13–17 ans ; OnlyCase non. Les seules
  images du bot sont ses visuels de marque (bannières, avatar), compilés dans le binaire (`rust/crates/discord/assets/`).
- **Aucun achat, ouverture, craft ou échange** : tout ce qui touche à l'argent ou aux tirages reste sur le site (âge
  vérifié, limites, auto-exclusion, règles par pays).
- **Rien de public sans un clic humain**, sauf les incidents de `#status` (faits bruts). Un brouillon qui contient une
  adresse e-mail, une IP, un secret ou un lien hors du site **ne peut pas être publié** (`src/sensitive.rs`).
- **Aucune action sur le site depuis Discord** : un ban Discord ne touche pas le compte OnlyCase (le staff est prévenu).
  Dans l'autre sens, un compte banni sur le site est banni de Discord.
- **Pas d'intent « Message Content »** : le bot ne lit pas les conversations. Il reçoit les messages (intent
  `GUILD_MESSAGES`, non privilégié) mais Discord ne lui donne le texte que de ceux qui le mentionnent : ce sont les
  questions posées à l'assistant.

## Flag

`discord` (**off** par défaut) : ouvre la liaison des comptes (`/link` et `/discord/lier`). Éteint, la page répond 404 et
`/link` dit que la liaison arrive bientôt ; le reste (accueil, modération, tickets, statut, brouillons) marche, car ça ne
concerne que le serveur Discord. Les liaisons existantes restent ; `/unlink` marche toujours.

## Rôles (gérés par le bot)

| Rôle | Condition |
|---|---|
| `OnlyCase · Member` | compte lié, e-mail vérifié, case « 18 ans » cochée, âge vérifié (si le flag `ageVerification` est actif), ni banni ni supprimé |
| `OnlyCase · Creator` | + profil créateur actif et identité vérifiée (KYC) |
| `OnlyCase · Staff` | + rôle ADMIN sur le site |
| `Beta · <titre>` | + niveau bêta (`level_of` des points bêta), si le flag `betaScore` est actif |

Un compte qui ne remplit pas la première ligne n'a **aucun** rôle. Le bot ajoute et retire seulement ces 15 rôles, jamais
les autres. Synchronisation : à la liaison, à l'arrivée d'un membre lié, et pour tout le monde toutes les 10 minutes.

## Salons créés par `/setup`

| Catégorie | Salons | Accès |
|---|---|---|
| ✦ OnlyCase | `👋・welcome`, `📜・rules`, `🎭・roles`, `📣・announcements` (salon d'annonces, que d'autres serveurs peuvent suivre), `🛠️・devlog`, `📡・status`, `💡・faq` | tout le monde lit, personne n'écrit (sauf le bot et les admins) |
| 💬 Community | `💬・general` (en anglais), `🙋・introductions`, `💡・suggestions` (forum : étiquettes Idea · Idée, Bug, et Doing · En cours / Accepted · Adoptée / Declined · Refusée posées par le staff ; vote 👍), `😄・off-topic`, `🇫🇷・français` | membres liés |
| 💬 Community | `🛟・support` | tout le monde lit (un mineur ne peut pas lier son compte mais peut avoir besoin d'aide) ; on n'écrit que dans son ticket (fil privé) |
| 🤖 Bots | `🤖・commands` | tout le monde lit et tape les commandes (`/link` doit marcher avant la liaison) ; les membres liés écrivent |
| 🤖 Bots | `🎲・games` | membres liés |
| 🔊 Voice | `🔊 Hangout`, `🎮 Gaming` | membres liés |
| 🔊 Voice | `🎤 Stage` | membres liés écoutent et demandent la parole ; le staff parle et modère (rendre muet, déplacer, inviter à parler), comme dans les autres salons vocaux |
| 🛡️ Staff | `🛡️・staff`, `📋・mod-log`, `🔔・discord` (messages de Discord aux modérateurs) | staff |
| 🛡️ Staff | `🤖・console` | le propriétaire du serveur et le bot seulement : pour taper les commandes au calme |

Salon d'annonces, forum et scène demandent le mode Communauté : avant lui, `#announcements` est un salon texte (converti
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
messages de Discord), anglais (`en-US`), description, **écran d'accueil** (règles, annonces, commandes, support, français), icône (si
aucune), vérification « Moyenne », contenu explicite filtré pour tous, notifications sur mention, messages d'arrivée de
Discord coupés (le bot accueille lui-même) et AutoMod (spam, mentions en masse, contenu sexuel et insultes : bloqués et
signalés dans `#mod-log`, staff exempté).

## Panneaux et visuels

En tête de `#welcome`, `#rules`, `#roles`, `#announcements`, `#devlog`, `#status`, `#faq`, `#support` et `#commands`, le bot poste un panneau :
une bannière aux couleurs du site, un embed et des boutons (« Link my account », « My account », menu « Open a
ticket », liens vers le site et l'aide, « 🇫🇷 Français »). Un panneau est posté une fois puis **modifié sur place** quand son texte ou son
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
| `/ask` (`/question`), mention du bot | tous | une question à l'assistant (voir « Assistant ») |
| `/status` | modération | comptes liés, brouillons en attente, incident, flag, webhook |
| `/setup` | admin | crée les salons et les rôles |

## Liaison d'un compte

1. Sur Discord, `/link` (`/lier`) répond (pour soi seul) avec un bouton vers `https://onlycase.fr/discord/lier?t=…&l=en`. Le jeton est
   signé (`DISCORD_LINK_SECRET`), valable 15 minutes, et dit seulement « ce compte Discord a demandé ».
2. La page (servie par le bot, via nginx, sur le domaine du site : le cookie `oc_session` vient avec) demande de se
   connecter si besoin, puis affiche « Lier le compte Discord X à ton compte OnlyCase Y ? ».
3. La confirmation (POST) n'est acceptée que **depuis le site** (en-tête `Origin` obligatoire et égal à `APP_URL`) :
   sinon un autre site pourrait lier un membre connecté au compte Discord de l'attaquant. La page n'est jamais affichée
   dans un cadre (anti-clickjacking), jamais mise en cache, et le jeton ne part pas dans un Referer.
4. Un compte Discord ne se lie qu'à un compte OnlyCase (et l'inverse). Relier son compte OnlyCase à un autre compte
   Discord retire les rôles de l'ancien.

La suppression d'un compte OnlyCase supprime sa liaison (TS et Rust) ; le bot retire les rôles au passage suivant.

## Brouillons (`#devlog`, `#announcements`)

- **`#devlog`** : le webhook GitHub (`pull_request`) d'une PR **fusionnée dans `main`** crée un brouillon (titre sans le
  préfixe `feat:`, premier paragraphe de la description). Ignorées : `chore`, `ci`, `test`, `build`, `style`, `refactor`,
  et toute PR avec le label `no-devlog`.
- **`#announcements`** : un flag qui passe à **actif** crée un brouillon (pas au premier démarrage du bot : il apprend l'état).
  Les flags internes (ceux que la newsletter ignore, plus `discord`) ne font rien. Le texte vient de la description du
  flag, écrite pour l'admin en anglais : **à réécrire** avant de publier.
- Dans `#staff` : **Publier** (vérifie le texte, puis publie une seule fois même si deux personnes cliquent),
  **Modifier** (formulaire titre et texte), **Ignorer**.

## `#status`

Le bot appelle `DISCORD_HEALTH_URL` (par défaut la page d'accueil) chaque minute. Après 3 échecs d'affilée :
« 🔴 OnlyCase est inaccessible depuis HH:MM » ; après 2 succès : « 🟢 de nouveau accessible, interruption : N min ». Un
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

### 7. Ouvrir l'assistant

1. Une clé API Anthropic (console.anthropic.com → API Keys, dans un espace de travail réservé au bot, avec une limite de
   dépense), dans `discord.env` : `ANTHROPIC_API_KEY=…`, puis `sudo systemctl restart onlycase-discord`.
2. Activer le flag `discordAssistant` (Modération → Features).

## Assistant

Flag `discordAssistant` (**off** par défaut) **et** `ANTHROPIC_API_KEY` dans `discord.env`. Sans l'un des deux, `/ask`
répond que l'assistant arrive bientôt, les mentions sont ignorées et les tickets n'ont pas de réponse automatique.

| Où | Qui voit la réponse | Peut lire le compte ? |
|---|---|---|
| `/ask` (`/question` en français) | la personne seule | oui, le sien |
| mention du bot dans un salon (répondre à sa réponse en le mentionnant continue la conversation) | tout le monde | non : il propose `/ask` |
| nouveau ticket (sauf « Signaler quelqu'un ») : une première réponse en attendant l'équipe ; ensuite, en le mentionnant | la personne et l'équipe | oui, le sien |

- **Ce qu'il sait** : le guide d'aide du site (`src/components/help-content.ts`, exporté en anglais et en français dans
  `rust/crates/discord/assets/help-*.json` par `npm run discord:help` ; un test échoue si l'export n'est plus à jour),
  limité aux pages et sections dont les flags sont actifs, la carte du serveur (salons, commandes, rôles), et trois
  outils en lecture seule : `my_account` (ce qui manque pour le rôle Membre, rôles attendus, points bêta),
  `my_quests` (si `betaScore` et `quests` sont actifs) et `site_status` (le contrôle de `#status`). Les deux premiers
  refusent en public. Il n'écrit nulle part.
- **Ce qu'il ne fait pas** (`src/assistant/prompt.rs`) : rien sur le contenu des photos ni des créateurs, aucune
  incitation à acheter ou ouvrir, rien sur le compte de quelqu'un d'autre, aucun contournement de la vérification d'âge,
  pas de sujets sans rapport avec OnlyCase. Chaque réponse passe par `sensitive` (e-mails, IP, secrets, liens hors du
  site remplacés par « [retiré] ») et ne peut mentionner personne. Chaque réponse dit qu'elle est écrite par une IA.
- **Langue** : celle de la question (anglais par défaut) ; le guide donné à Claude est celui de la langue Discord du membre.
- **Modèle** : `claude-opus-5-5` (`DISCORD_ASSISTANT_MODEL`), effort bas, repli automatique sur un autre modèle en cas de
  refus. Le prompt fixe (règles + guide ≈ 10 000 tokens) est mis en cache par l'API.
- **Quotas** (en mémoire, remis à zéro au redémarrage) : 5 questions par membre en 10 minutes, 30 par jour, et
  `DISCORD_ASSISTANT_DAILY` (300 par défaut) pour tout le serveur ; une question restée sans réponse est rendue.
- **Données** : la question, le pseudo Discord, la carte du serveur et, en privé, les données lues par les outils partent
  chez Anthropic (API, sans entraînement). Le journal du bot ne garde ni la question ni la réponse, seulement le lieu et
  les outils utilisés. À mentionner dans la politique de confidentialité avant d'activer le flag.

## Tests

```sh
cd rust && cargo test -p discord   # règles sans Discord + base réelle (npm run db:start) + page de liaison et webhook
```

La couche Discord (`src/bot/`) est mince : elle lit, applique les règles testées (`roles`, `sensitive`, `health`,
`github`, `guard`, `flags_watch`, `link_token`, `store`, `web`, `assistant`) et appelle Discord. Les outils de
l'assistant sont testés contre la base (`tests/assistant.rs`) ; l'appel à Claude, lui, ne l'est pas. Elle n'est pas testée contre Discord.

## Pas encore fait (idées pour la suite)

Feuille de route publique (`#roadmap` depuis les tâches My World), récap du lundi, `/points`, `/classement`, `/quetes`
(l'assistant répond déjà à « où en sont mes quêtes ? » en privé), `/match` (qui a le doublon qui me manque), fil de tirages sur option, outils créateurs.
