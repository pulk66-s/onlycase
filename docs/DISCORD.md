# Bot Discord OnlyCase

Un bot en Rust (`rust/crates/discord`, binaire `onlycase-discord`) pour le serveur Discord d'OnlyCase
(`1582460031658627232`). Il fait deux choses :

1. **Gérer la communauté** : accueil, comptes liés et rôles, modération, tickets de support.
2. **Relayer le travail fait sur OnlyCase** : brouillons pour `#devlog` (PR fusionnées) et `#annonces` (flags activés),
   que l'équipe publie ou ignore, et incidents dans `#statut`.

## Ce que le bot ne fait jamais

- **Aucune image du site**, aucun lien vers un média. Le serveur Discord est ouvert aux 13–17 ans ; OnlyCase non. Les seules
  images du bot sont ses visuels de marque (bannières, avatar), compilés dans le binaire (`rust/crates/discord/assets/`).
- **Aucun achat, ouverture, craft ou échange** : tout ce qui touche à l'argent ou aux tirages reste sur le site (âge
  vérifié, limites, auto-exclusion, règles par pays).
- **Rien de public sans un clic humain**, sauf les incidents de `#statut` (faits bruts). Un brouillon qui contient une
  adresse e-mail, une IP, un secret ou un lien hors du site **ne peut pas être publié** (`src/sensitive.rs`).
- **Aucune action sur le site depuis Discord** : un ban Discord ne touche pas le compte OnlyCase (le staff est prévenu).
  Dans l'autre sens, un compte banni sur le site est banni de Discord.
- **Pas d'intent « Message Content »** : le bot ne lit pas les conversations.

## Flag

`discord` (**off** par défaut) : ouvre la liaison des comptes (`/lier` et `/discord/lier`). Éteint, la page répond 404 et
`/lier` dit que la liaison arrive bientôt ; le reste (accueil, modération, tickets, statut, brouillons) marche, car ça ne
concerne que le serveur Discord. Les liaisons existantes restent ; `/delier` marche toujours.

## Rôles (gérés par le bot)

| Rôle | Condition |
|---|---|
| `OnlyCase · Membre` | compte lié, e-mail vérifié, case « 18 ans » cochée, âge vérifié (si le flag `ageVerification` est actif), ni banni ni supprimé |
| `OnlyCase · Créateur` | + profil créateur actif et identité vérifiée (KYC) |
| `OnlyCase · Staff` | + rôle ADMIN sur le site |
| `Bêta · <titre>` | + niveau bêta (`level_of` des points bêta), si le flag `betaScore` est actif |

Un compte qui ne remplit pas la première ligne n'a **aucun** rôle. Le bot ajoute et retire seulement ces 15 rôles, jamais
les autres. Synchronisation : à la liaison, à l'arrivée d'un membre lié, et pour tout le monde toutes les 10 minutes.

## Salons créés par `/setup`

| Catégorie | Salon | Accès |
|---|---|---|
| ✦ OnlyCase | `👋・bienvenue`, `📜・règles`, `📣・annonces`, `🛠️・devlog`, `📡・statut`, `💡・faq` | tout le monde lit, personne n'écrit (sauf le bot et les admins) |
| 💬 Communauté | `💬・général`, `🔊 Vocal` | membres liés |
| 💬 Communauté | `🛟・support` | tout le monde lit (un mineur ne peut pas lier son compte mais peut avoir besoin d'aide) ; on n'écrit que dans son ticket (fil privé) |
| 🛡️ Staff | `🛡️・staff`, `📋・mod-log` | staff |
| 🛡️ Staff | `🤖・console` | le propriétaire du serveur et le bot seulement : pour taper les commandes au calme |

`/setup` crée ce qui manque et **remet en ordre** ce qui a dérivé (nom, sujet, catégorie, position, permissions, couleur des
rôles) ; il retrouve par leur nom (ou leur nom de la première version) les salons et rôles déjà là. Sans danger à relancer.
Il tourne aussi **tout seul** quand le bot rejoint le serveur et que la disposition a changé (`LAYOUT_VERSION` dans
`src/bot/setup.rs`) : un déploiement suffit pour appliquer une nouvelle disposition.

Avec la permission **Gérer le serveur**, `/setup` règle aussi le serveur : icône (si aucune), vérification « Moyenne »,
contenu explicite filtré pour tous, notifications sur mention, messages d'arrivée de Discord coupés (le bot accueille
lui-même) et AutoMod (spam, mentions en masse, contenu sexuel et insultes : bloqués et signalés dans `#mod-log`, staff
exempté). Sans cette permission, il le dit et passe.

## Panneaux et visuels

En tête de `#bienvenue`, `#règles`, `#annonces`, `#devlog`, `#statut`, `#faq` et `#support`, le bot poste un panneau :
une bannière aux couleurs du site, un embed et des boutons (« Relier mon compte », « Mon compte », menu « Ouvrir un
ticket », liens vers le site et l'aide). Un panneau est posté une fois puis **modifié sur place** quand son texte ou son
image change (empreintes dans `DiscordState` « panels ») ; supprimé à la main, il revient au passage suivant. Le panneau de
`#statut` suit l'état du site.

Tous les messages du bot sont des embeds aux couleurs d'OnlyCase (`src/bot/brand.rs`) : accueil de chaque arrivant
(carte avec son avatar et son rang), tickets, journal de modération, messages privés de sanction, signalements, statut.
Le bot met aussi à jour son avatar, sa bannière de profil et sa description (« À propos ») une fois par version des
visuels, et affiche « onlycase.fr · /ticket pour de l'aide » sous son nom.

Visuels : `deploy/discord/brand/` (gabarits HTML, police Schibsted Grotesk sous licence OFL) →
`deploy/discord/brand/render.sh` les rend en PNG dans `rust/crates/discord/assets/` (Chromium headless de Playwright).

## Commandes

| Commande | Qui | Effet |
|---|---|---|
| `/lier`, `/delier`, `/moncompte` | tous | liaison avec le compte OnlyCase (réponses visibles par soi seul) |
| `/ticket`, `/fermer` | tous | fil privé avec l'équipe dans `#support` (2 tickets ouverts au plus) |
| `/avertir`, `/exclure`, `/expulser`, `/bannir`, `/debannir`, `/sanctions` | modération | sanctions Discord, message privé au membre, journal `#mod-log` |
| clic droit → « Signaler au staff » | tous | signalement dans `#staff` |
| `/etat` | modération | comptes liés, brouillons en attente, incident, flag, webhook |
| `/setup` | admin | crée les salons et les rôles |

## Liaison d'un compte

1. Sur Discord, `/lier` répond (pour soi seul) avec un bouton vers `https://onlycase.fr/discord/lier?t=…`. Le jeton est
   signé (`DISCORD_LINK_SECRET`), valable 15 minutes, et dit seulement « ce compte Discord a demandé ».
2. La page (servie par le bot, via nginx, sur le domaine du site : le cookie `oc_session` vient avec) demande de se
   connecter si besoin, puis affiche « Lier le compte Discord X à ton compte OnlyCase Y ? ».
3. La confirmation (POST) n'est acceptée que **depuis le site** (en-tête `Origin` obligatoire et égal à `APP_URL`) :
   sinon un autre site pourrait lier un membre connecté au compte Discord de l'attaquant. La page n'est jamais affichée
   dans un cadre (anti-clickjacking), jamais mise en cache, et le jeton ne part pas dans un Referer.
4. Un compte Discord ne se lie qu'à un compte OnlyCase (et l'inverse). Relier son compte OnlyCase à un autre compte
   Discord retire les rôles de l'ancien.

La suppression d'un compte OnlyCase supprime sa liaison (TS et Rust) ; le bot retire les rôles au passage suivant.

## Brouillons (`#devlog`, `#annonces`)

- **`#devlog`** : le webhook GitHub (`pull_request`) d'une PR **fusionnée dans `main`** crée un brouillon (titre sans le
  préfixe `feat:`, premier paragraphe de la description). Ignorées : `chore`, `ci`, `test`, `build`, `style`, `refactor`,
  et toute PR avec le label `no-devlog`.
- **`#annonces`** : un flag qui passe à **actif** crée un brouillon (pas au premier démarrage du bot : il apprend l'état).
  Les flags internes (ceux que la newsletter ignore, plus `discord`) ne font rien. Le texte vient de la description du
  flag, écrite pour l'admin en anglais : **à réécrire** avant de publier.
- Dans `#staff` : **Publier** (vérifie le texte, puis publie une seule fois même si deux personnes cliquent),
  **Modifier** (formulaire titre et texte), **Ignorer**.

## `#statut`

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
3. Inviter le bot sur le serveur (le bot quitte tout autre serveur) :
   `https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=1494917147766&guild_id=1582460031658627232&disable_guild_select=true`
   (gérer le serveur, les rôles, les salons et les fils, expulser, bannir, exclure temporairement, gérer les messages, lire, écrire, intégrer des liens,
   réactions ; pas Administrateur). Un bot déjà invité sans « Gérer le serveur » : rouvrir ce lien suffit à la lui donner.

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
3. `/etat` pour vérifier.

### 5. GitHub (optionnel, pour `#devlog`)

Repo → Settings → Webhooks → *Add webhook* : URL `https://onlycase.fr/discord/github`, type `application/json`, secret
`GITHUB_WEBHOOK_SECRET`, événement « Pull requests » seulement.

### 6. Ouvrir la liaison

Activer le flag `discord` (Modération → Features).

## Tests

```sh
cd rust && cargo test -p discord   # règles sans Discord + base réelle (npm run db:start) + page de liaison et webhook
```

La couche Discord (`src/bot/`) est mince : elle lit, applique les règles testées (`roles`, `sensitive`, `health`,
`github`, `guard`, `flags_watch`, `link_token`, `store`, `web`) et appelle Discord. Elle n'est pas testée contre Discord.

## Pas encore fait (idées pour la suite)

Feuille de route publique (`#roadmap` depuis les tâches My World), récap du lundi, `/points`, `/classement`, `/quetes`,
`/match` (qui a le doublon qui me manque), fil de tirages sur option, outils créateurs, langue anglaise.
