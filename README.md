# OnlyCase

Plateforme de cases de photos : l'utilisateur ouvre une case et obtient une photo au hasard
(5 raretés), avec pitié, collection, éclats pour fabriquer les photos manquantes et tirage vérifiable.

Le prototype visuel (animation d'ouverture) est dans `prototype/index.html`.

## Démarrer

Prérequis : Node 22+, Docker.

```bash
npm install
npm run db:start        # PostgreSQL 17 dans Docker (port 5432)
npm run db:create-test  # base onlycase_test pour les tests d'intégration
npm run db:migrate      # applique les migrations + génère le client Prisma
npm run db:seed         # série « Golden Hour » + utilisateur de dev
npm run dev
```

Copier `.env.example` en `.env` si besoin. Le paiement est simulé (`PAYMENT_PROVIDER=mock`) et la majorité
est validée automatiquement après vérification de l'e-mail (`AGE_VERIFICATION=mock`) : les deux sont refusés en production.

## Comptes et connexion

Un compte est obligatoire pour tout (les routes API renvoient 401 sans session) et son adresse e-mail doit être
vérifiée avant de pouvoir se connecter.

- **Inscription e-mail + mot de passe** : case « 18 ans » et acceptation des CGU obligatoires, lien de vérification
  valable 24 h, mot de passe haché (scrypt), 10 caractères minimum.
- **Connexion Google** (OAuth 2, code + PKCE) : l'e-mail Google doit être vérifié. Un compte existant avec la même
  adresse est lié ; un mot de passe jamais vérifié est alors invalidé (anti-prise de compte).
- **Mot de passe oublié** : lien d'1 h, toutes les sessions sont révoquées après le changement.
- **Session** : cookie `oc_session` httpOnly, SameSite=Lax, 30 jours ; seul le hash du jeton est en base.
- Limitation des tentatives (en mémoire : à remplacer par Redis avec plusieurs instances) et contrôle d'origine
  sur les requêtes qui modifient l'état.

**Compte de développement** (créé par `npm run db:seed`) : `dev@onlycase.local` / `onlycase-dev`.

**E-mails** : sans `SMTP_URL`, les liens sont affichés dans la console du serveur. Pour une vraie boîte de réception
locale : `npm run mail:start` (Mailpit), puis `SMTP_URL="smtp://localhost:1025"` dans `.env` et http://localhost:8025.

**Google** : dans console.cloud.google.com → API et services → Identifiants → « ID client OAuth » de type
Application Web, URI de redirection autorisée `http://localhost:3000/api/auth/google/callback`, puis renseigner
`GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` dans `.env` et redémarrer le serveur.

## Vérifier

```bash
npm test           # tests unitaires (moteur) + intégration (vraie base onlycase_test)
npm run typecheck
npm run lint
```

## Organisation

| Dossier | Rôle |
|---|---|
| `src/lib/draw/` | Moteur pur : config (zod), tirage + pitié, tirage vérifiable (HMAC-SHA256) |
| `src/server/` | Services : achat, distribution des tirages, fabrication, graines, stats, collection |
| `src/app/api/` | Routes HTTP |
| `prisma/` | Schéma, migrations, seed |
| `test/` | Outils des tests d'intégration |

## Règles du tirage (config par défaut)

| | Commune | Peu commune | Rare | Épique | Légendaire |
|---|---|---|---|---|---|
| Taux de base | 60 % | 25 % | 10 % | 4 % | 1 % |
| Taux réel avec pitié | 57,1 % | 23,8 % | 12,3 % | 5,0 % | 1,8 % |
| Éclats par doublon | 1 | 3 | 10 | 30 | 100 |
| Coût de fabrication | 5 | 15 | 50 | 150 | 500 |

- Pitié douce : dès la 76ᵉ ouverture sans légendaire, +6 % par ouverture. Légendaire garanti à la 90ᵉ.
- Rare ou mieux garanti toutes les 10 ouvertures.
- Anti-doublon : dans la rareté tirée, les photos manquantes passent en priorité.
- Compléter une série offre la photo bonus.

Les probabilités (`Case.drawConfig`) et l'économie des éclats (`Series.shardConfig`) sont stockées
en JSON et validées par zod (`src/lib/draw/config.ts`). **Ne jamais modifier le `drawConfig` d'une case
qui a déjà des ouvertures** : la vérification des tirages passés en dépend. Nouvelle config = nouvelle case.

## Tirage vérifiable : ce qui est garanti

- **Graine serveur introuvable en base** : elle est recalculée à la volée (`HMAC(SEED_MASTER_KEY, sel)`), seuls le sel et le hash sont stockés.
  Lire la base ne permet pas de prédire un tirage. `SEED_MASTER_KEY` est obligatoire en production, ne doit jamais changer
  (sinon les graines actives sont perdues) et doit être sauvegardée à part. Les graines historiques (avant ce changement) restent en clair jusqu'à leur rotation.
- **Graine client choisie après le hash** : après chaque rotation, la nouvelle graine serveur n'a pas de graine client ;
  le navigateur en génère une (ou l'utilisateur la choisit) avant la première ouverture. Le serveur ne peut donc pas
  choisir sa graine en fonction de la tienne. L'achat est refusé (409 `CLIENT_SEED_REQUIRED`) tant qu'elle n'est pas fixée.
- **Rotation bloquée** pendant un achat en cours (sinon un paiement pourrait tomber sur une graine sans graine client).
- **Vérification complète** : à la révélation, chaque tirage est recalculé — rareté (graine + pitié) **et** photo
  (nombre u2 + photos de la rareté + collection au moment du tirage, fabrications comprises). Hypothèse : une série n'est plus modifiée une fois
  ses cases ouvertes (une photo ajoutée plus tard ne change pas le passé). Deux événements à la même milliseconde sont signalés « invérifiables », pas faux.

## Garanties techniques

- **Un achat = une transaction** : tirages, inventaire, éclats, pitié et nonce sont écrits ensemble ou pas du tout.
- **Idempotence** : en-tête `Idempotency-Key` obligatoire pour ouvrir ; un webhook de paiement rejoué
  renvoie les tirages existants au lieu d'en refaire.
- **Concurrence** : verrous `FOR UPDATE` (ordre Purchase → PityState → ServerSeed → ShardBalance) ;
  nonces uniques et consécutifs même avec des achats en parallèle.
- **Limite de dépense** hebdomadaire vérifiée sous verrou (les achats en attente comptent).
- **Journal des tirages en ajout seul** : un trigger PostgreSQL refuse UPDATE/DELETE sur `Opening`.
- **Photos protégées** : une image n'est servie qu'à son propriétaire ; aucune URL pour une photo non obtenue.

## API

| Méthode | Route | |
|---|---|---|
| GET | `/api/cases/:slug` | Case, prix, taux de base et réels, pitié de l'utilisateur |
| POST | `/api/cases/:slug/open` | `{ quantity: 1 \| 10 }` + en-tête `Idempotency-Key` |
| GET | `/api/cases/:slug/stats` | Stats publiques (annoncé / réel / observé), sans données personnelles |
| GET | `/api/series/:slug/collection` | Collection, éclats, complétion |
| POST | `/api/series/:slug/craft` | `{ photoId }` |
| GET | `/api/fairness` | Hash de la graine active, graine client, nonce, graines révélées |
| PUT | `/api/fairness/client-seed` | `{ clientSeed }` |
| POST | `/api/fairness/rotate` | Révèle la graine active, en crée une nouvelle, vérifie ses tirages |
| GET | `/api/fairness/seeds/:id/verify` | Revérifie une graine révélée |
| GET | `/api/photos/:id/image` | Image (propriétaire uniquement) |

## Reste à faire

- Vérification d'âge réelle (prestataire conforme Arcom) — `AGE_VERIFICATION=mock` dans `src/server/accounts.ts`
- Prestataire de paiement adulte + webhook signé — `src/server/payments.ts`
- Stockage privé des photos + URLs signées — `src/app/api/photos/[id]/image/route.ts`
- Interface (port de l'animation du prototype), espace créateur, back-office de modération
