# OnlyCase — le backend en Rust

Port en Rust de **tout le backend** d'OnlyCase : chaque module de `src/server`, chaque route de `src/app/api` et les
tâches de fond de `src/instrumentation.ts`. Le code TypeScript n'est pas modifié : il sert de spécification.

Le Rust travaille sur **la même base et le même schéma** que Node, et Prisma reste le seul responsable des migrations.
Il prend aussi les mêmes verrous dans le même ordre : Node et Rust peuvent donc tourner côte à côte pendant la bascule.
Le front Next.js (pages, composants) reste en TypeScript ; il appelle les mêmes chemins `/api/...`.

Les règles du portage sont dans [`MIGRATION_GUIDE.md`](MIGRATION_GUIDE.md).

## Architecture

```
rust/
├── crates/
│   ├── draw-engine/   calcul pur, sans I/O : cotes, pity, tirage vérifiable, raretés, effets d'ouverture
│   ├── platform/      socle commun : base, erreurs traduites, i18n, réglages, horloge, flags, journal,
│   │                  rate limit, mots de passe, sessions et auth, couches HTTP, transport e-mail
│   ├── mail/          e-mails : gabarits (en/fr), envoi, journal, liens signés, routes admin/dev
│   ├── economy/       achats, tirages, craft, décraft, collection, graines, échanges, stats, factures,
│   │                  budget de test, reçus, alertes de dépense, paiement des abonnements
│   ├── catalog/       studio créateur, stockage des médias, pages créateurs, recommandations, découverte,
│   │                  recherche de l'Explorer, favoris et Top créateurs
│   ├── moderation/    signalements, photos masquées, collections suspendues ou en relecture, bannissements,
│   │                  journal, tableau de bord admin, flags, annonces (broadcasts), DSA (signalements de
│   │                  contenus illicites, exposés des motifs, réclamations)
│   ├── messaging/     messages privés, blocages, signalements de messages
│   ├── engagement/    abonnements, séries (streaks), parrainage, quêtes et score bêta, demandes de
│   │                  fonctionnalités, feedback, page caisse, studio et pages créateurs composés, combat de cartes
│   ├── identity/      inscription, connexion (mot de passe, Google), e-mail, mot de passe oublié, accès bêta,
│   │                  profil, export, suppression de compte, routes de dev
│   ├── demo/          données de démo : Golden Hour, créateurs de démo, médias, faux fans
│   ├── server/        binaire : assemble les routeurs, lance les tâches de fond
│   ├── discord/       bot Discord (binaire onlycase-discord) : communauté, comptes liés, modération, tickets,
│   │                  brouillons #devlog / #annonces, #statut ; à part du serveur (docs/DISCORD.md)
│   └── test-support/  une base Postgres par test (clonée des migrations Prisma) et fixtures
└── tools/             scripts TypeScript qui produisent les valeurs de référence (voir plus bas)
```

Dépendances entre crates (sans cycle), de la base vers le haut :

| Crate | Dépend de |
|---|---|
| draw-engine | — |
| platform | draw-engine |
| mail | platform |
| economy | platform, draw-engine, mail |
| catalog | platform, draw-engine, economy, mail |
| moderation | platform, economy, mail, catalog |
| messaging | platform, moderation, mail |
| engagement | platform, draw-engine, economy, catalog, mail |
| identity | platform, economy, mail, catalog, engagement, moderation |
| demo | platform, economy, catalog, engagement, identity |
| server | tous les services |
| discord | platform, engagement |

- Chaque domaine expose ses fonctions (mêmes noms qu'en TS, en snake_case) et son routeur `http::router()`.
- `server` assemble les routeurs dans une seule application. `SERVICES` choisit ceux qu'une instance sert, ce qui
  permet de répartir les services sur plusieurs machines ; le reverse proxy route alors chaque chemin vers la bonne.

## Lancer

```bash
npm run db:start                         # le Postgres de dev (docker), comme pour le projet Node
cd rust
cargo test --workspace                   # toute la suite (une base par test, en parallèle)
DATABASE_URL=postgresql://onlycase:onlycase@localhost:5432/onlycase PAYMENT_PROVIDER=mock \
  cargo run -p server                    # http://127.0.0.1:4001
```

Variables propres au serveur Rust :

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Obligatoire |
| `HOSTNAME`, `PORT` | Adresse d'écoute (défaut `127.0.0.1:4001`) |
| `SERVICES` | Services servis par cette instance, séparés par des virgules (défaut : tous). Noms : `economy`, `mail`, `catalog`, `moderation`, `messaging`, `engagement`, `identity`, `demo` |
| `JOBS` | `0` coupe les tâches périodiques (renouvellement des abonnements toutes les 5 min, faux fans toutes les heures, purge des données expirées tous les jours, Top créateurs toutes les 10 min) sur une instance qui ne sert que du HTTP. La rétrogradation des admins au démarrage a lieu dans tous les cas |

Pour le reste, le serveur lit **les mêmes variables que Node**, avec la même sémantique : `APP_URL`, `NODE_ENV`,
`SEED_MASTER_KEY`, `PAYMENT_PROVIDER`, `TEST_BUDGET`, `SMTP_URL`, `MAIL_FROM`, `MAIL_DEV_LINKS`, `SUPER_ADMIN_EMAIL`,
`STORAGE_DIR`, `INVITE_ONLY`, `AGE_VERIFICATION`, `KYC_VERIFICATION`, `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID`,
`DIDIT_AGE_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET`, `DIDIT_API_URL`, `DIDIT_MONTHLY_BUDGET_CENTS`, `DIDIT_KYC_COST_CENTS`,
`DIDIT_AGE_COST_CENTS`, `VAT_RATE_BPS`, `PSP_FEE_FIXED_CENTS`, `PSP_FEE_BPS`, `EMAIL_ACTION_SECRET`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TZ`.

Quelques réglages ne servent qu'aux tests et valent par défaut les URL du TS :
- `GOOGLE_AUTH_URL`, `GOOGLE_TOKEN_URL`, `GOOGLE_USERINFO_URL` ;
- `DEMO_PICSUM_URL`, `DEMO_MDN_URL`, `DEMO_GIF_URL`, `DEMO_COMMONS_API` et `DEMO_FETCH_SPACING_MS` (700 ms).

Tests : `TEST_DATABASE_URL` (défaut `postgres://onlycase:onlycase@localhost:5432/postgres`). Chaque test clone une base
modèle construite depuis `../prisma/migrations` ; une nouvelle migration reconstruit le modèle toute seule. Certains
tests lancent `npx tsx`, il faut donc Node sur la machine. Lancer un seul fichier : `cargo test -p economy --test
purchase` ; un seul test : ajouter son nom à la fin.

## État du portage

| Crate | Modules TS portés | Routes | Tests |
|---|---|---|---|
| draw-engine | `lib/draw/*`, `lib/rarity.ts` (tirage), `lib/opening-fx.ts` | — | 42 |
| platform | `errors`, `http`, `flags` (+ `lib/flags`), `ratelimit`, `connection-log`, `lib/retention`, `legal-hold`, `password`, `session`, `auth`, `super-admin`, `list-query`, journal de `moderation`, transport de `mail`, `i18n/*`, `request-body` | — | 93 |
| mail | `mail`, `access-email`, `beta-welcome-email`, `broadcast-email`, `email-log`, `review-alerts`, `lib/spend-alert` | 2 | 61 |
| economy | `draw`, `seeds`, `purchases`, `payments`, `craft`, `decraft`, `collection`, `limit`, `test-budget`, `trades`, `stats`, `invoices`, `invoice-html`, `spend-alerts`, `lib/vat`, `lib/revenue-share`, `lib/legal/company` | 23 | 235 |
| catalog | `storage`, `storage-quota` (+ `lib/storage-quota`), `video-metadata`, `creator`, `creator-dashboard`, `public-creators`, `recommendations`, `search`, `favourites`, `top-creators`, `model-releases`, `lib/{creator-rules,media,dashboard,placeholder-art,rarity,top-creators,model-releases,release-crypto}` | 29 | 202 (+1 ignoré) |
| moderation | `moderation`, `admin-dashboard`, `broadcasts`, `retention`, `dsa`, `dsa-transparency`, `legal`, `client-errors` (+ `lib/client-errors`), admin des flags, ouverture des autorisations signées, rapports CSP | 22 | 133 |
| messaging | `messages`, `message-safety` | 10 | 54 |
| engagement | `subscriptions`, `streaks`, `referrals`, `quests`, `beta`, `beta-score`, `feature-requests`, `combat`, page caisse, `lib/{streak,referral,quests,beta-score,combat/engine}` | 33 | 189 |
| identity | `users`, `accounts`, `google`, `access-requests`, `account-deletion`, `profile`, `tips` (+ `lib/tips`), `two-factor` (+ `lib/totp`), `login-alerts`, `identity-retention` | 37 | 185 |
| demo | `demo`, `demo-creators`, `demo-fans`, `demo-media`, `demo-exif` | — | 45 |
| server | `instrumentation.ts` (tâches de fond, arrêt propre `lib/shutdown`), assemblage | `/healthz` | 19 |

Total : **1258 tests**, tous verts. Le test `server/tests/routes.rs` lit chaque `src/app/api/**/route.ts` et vérifie que ses 165 points d'entrée sont
servis par le serveur assemblé, sans exception.

### Ce que le TypeScript a ajouté pendant le portage

Le TS a continué d'évoluer pendant le portage (commits `fcc1364`, `f821964`, `9532f32`, `6e58252`, `c9aff0c` des 18 et
19/10). Tout est reporté en Rust : e-mails HTML aux membres, liste de tous les comptes et destinataires d'une annonce,
e-mails aux modérateurs pour tout ce qui attend une relecture (`mail::review_alerts`), photos ajoutées à une
collection publiée (attente de validation, `releasedAt` pour la vérification du tirage, retrait de relecture,
décision des modérateurs), catalogue de démo triplé. Le test d'inventaire des routes (`server/tests/routes.rs`) n'admet
plus aucun écart.

## Les tests

Le code (`src/`) ne contient aucun test : tout est dans le dossier `tests/` de chaque crate. Chaque fichier commence par
un en-tête « Feature / What is tested / How », et chaque test par une ligne `///` qui énonce le comportement attendu.
Chaque dossier de tests a son **README en français**, avec un tableau test → comportement attendu :

[draw-engine](crates/draw-engine/tests/README.md) · [platform](crates/platform/tests/README.md) ·
[mail](crates/mail/tests/README.md) · [economy](crates/economy/tests/README.md) ·
[catalog](crates/catalog/tests/README.md) · [moderation](crates/moderation/tests/README.md) ·
[messaging](crates/messaging/tests/README.md) · [engagement](crates/engagement/tests/README.md) ·
[identity](crates/identity/tests/README.md) · [demo](crates/demo/tests/README.md) ·
[server](crates/server/tests/README.md)

Tous les `it(...)` de `src/server/*.test.ts` et des `src/lib/*.test.ts` côté serveur sont portés. S'y ajoutent des
tests pour chaque branche, chaque route (session, rôle, flag, validation, forme du JSON, erreurs) et la concurrence là
où le TS prend des verrous.

### Valeurs de référence produites par le TypeScript

Les fonctions pures sont comparées à des valeurs calculées **par le code TS lui-même**. Les scripts sont dans
`rust/tools/` et se lancent depuis la racine du dépôt :

| Script | Écrit | Commande |
|---|---|---|
| `gen-golden.ts` | `draw-engine/tests/golden.json` | `npx tsx rust/tools/gen-golden.ts` |
| `export-i18n.ts` | `platform/src/i18n/locales.json` (registre des langues), `<langue>.json` (dictionnaires), `dictionaries.rs` | `npx tsx rust/tools/export-i18n.ts` |
| `platform-golden.ts` | `platform/tests/golden.json` | `npx tsx rust/tools/platform-golden.ts` |
| `platform-verify-password.ts` | (lancé par les tests : vérifie un hash Rust avec Node) | — |
| `mail-golden.ts` | `mail/tests/golden.json` | `TZ=Europe/Paris APP_URL=https://onlycase.fr npx tsx rust/tools/mail-golden.ts` |
| `economy-golden.ts` | `economy/tests/golden/economy.json` | `TZ=UTC npx tsx rust/tools/economy-golden.ts` |
| `combat-golden.ts` | `engagement/tests/combat_golden.json` | `npx tsx rust/tools/combat-golden.ts` |
| `catalog-golden.ts` | `catalog/tests/golden.json` (+ table des emojis) | `npx tsx rust/tools/catalog-golden.ts` |
| `engagement-golden.ts` | `engagement/tests/golden.json` | `npx tsx rust/tools/engagement-golden.ts` |
| `identity-golden.ts` | `identity/tests/golden.json` | `npx tsx rust/tools/identity-golden.ts` |
| `retention-holds-golden.ts` | `moderation/tests/retention_holds.json` (SQL des gels judiciaires, règle par règle) | `npx tsx rust/tools/retention-holds-golden.ts` |
| `demo-golden.ts` | `demo/src/data.json` (specs de démo) et `demo/tests/golden.json` | `npx tsx rust/tools/demo-golden.ts` |

Relance le script concerné quand le TS correspondant change. `export-i18n.ts` en particulier doit tourner à chaque
modification de `src/i18n` : un test de la suite Node (`src/lib/i18n.test.ts`) échoue tant que ses fichiers sont périmés. Ces scripts sont inclus dans le `tsc` et l'`eslint` du projet Node, et les passent.

## Écarts connus

Chaque README de tests détaille les siens. En résumé :

- **Corps de requête** : lu plafonné comme Node (`src/server/request-body.ts` ↔ `platform::request_body`, 64 Kio par
  défaut, 256 Kio pour les annonces, 1 Mio pour le webhook KYC) : au-delà 413 `PAYLOAD_TOO_LARGE`, un corps qui n'est
  pas du JSON 400 `INVALID_JSON`, comme Node. Le détail `issues` de `INVALID_BODY` n'est pas celui de zod mot pour mot, mais le front n'affiche
  que le code. Les messages personnalisés des schémas sont gardés mot pour mot.
- **Identifiants** : UUID v4 au lieu de cuid (colonnes texte, aucun impact).
- **Ordre à égalité** : là où Prisma n'a pas d'`orderBy`, le Rust trie par `id` pour être déterministe (listes admin,
  export, classement bêta à égalité, parcours des seeds).
- **Images** : décodage, redimensionnement et flou passent par la crate `image` au lieu de sharp, l'encodage WebP par
  libwebp aux mêmes qualités. Les cartes de démo sont rendues avec resvg et recadrées au centre (sharp utilise un
  recadrage « attention »). Les dimensions et les formats sont les mêmes, mais pas les octets
  ([catalog](crates/catalog/tests/README.md), [demo](crates/demo/tests/README.md)).
- **Tri des pseudos** (`localeCompare` d'ICU) : exact en ASCII, approché avec des accents
  ([economy](crates/economy/tests/README.md)).
- **Paramètre de requête répété** (`?q=a&q=b`) : `searchParams.get` prend le premier, certaines routes axum le dernier
  ([moderation](crates/moderation/tests/README.md)).
- **SMTP** : `smtp://` reste en clair (nodemailer passe en STARTTLS si possible). Utilise `smtps://` pour chiffrer
  ([platform](crates/platform/tests/README.md)).
- **Dates libres** : `new Date("Oct 18 2026")` n'est pas reconnu, seuls les formats ISO le sont.
- **Réglages en plus**, pour les tests seulement : URL Google et sources de démo configurables.
- **Envois en arrière-plan** (`after()` de Next) : ils deviennent des tâches tokio, perdues si le serveur s'arrête
  pendant l'envoi, comme avec Node.
- **`GET /api/admin/overview`** calcule localement deux compteurs qui vivent dans `engagement` et `identity`
  ([moderation](crates/moderation/tests/README.md)).

## À savoir côté projet Node

- Les scripts `rust/tools/*.ts` sont inclus par `tsconfig.json` (`**/*.ts`) et par eslint ; ils passent les deux.
- `.dockerignore` n'exclut pas `rust/` : un `docker build` local enverrait `rust/target` (plusieurs Go) dans le
  contexte. Ajouter `rust` à `.dockerignore` est conseillé.
- Le mode debug compile les crates d'images sans optimisation, ce qui ralentit les tests de démo (environ 2 min).
  `[profile.dev.package."*"] opt-level = 2` dans `rust/Cargo.toml` réglerait ce point.

## Suite proposée

1. Reporter en Rust les changements TS faits pendant le portage (tableau ci-dessus).
2. *Shadow mode* : le serveur Rust tourne à côté de Next sur la même base, d'abord sur des routes en lecture seule
   dont on compare les réponses.
3. Bascule route par route via le reverse proxy (nginx/Caddy). Pendant la cohabitation, une seule instance Rust garde
   les tâches de fond (`JOBS=0` ailleurs) : les renouvellements sont sûrs en double, mais inutiles.
4. Quand toutes les routes sont basculées, couper les routes `/api` de Next.
