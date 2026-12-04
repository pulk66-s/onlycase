# Personnes représentées et autorisations signées (model releases)

Flag `modelReleases` (Modération → Fonctionnalités), **coupé par défaut**. LEGAL_TODO, section Créateurs (« Vérification de
l'identité et de l'âge des personnes représentées + conservation chiffrée des consentements écrits »).

Cible (option c) : chaque personne représentée sera un jour vérifiée par Didit et son autorisation signée conservée
chiffrée. Cette première étape ne dépend d'aucune réponse juridique encore ouverte : elle remplace la case unique par une
liste attestée, et permet de déposer l'autorisation signée, chiffrée dès réception.

## Ce que fait le flag

| | Flag coupé (défaut) | Flag actif |
|---|---|---|
| Soumission d'une collection | La case « Je certifie… » (inchangée) | Liste « Qui est représenté ? » : pseudo ou nom, « c'est moi », majeur·e, accord écrit, pour chaque personne. Obligatoire pour toute **nouvelle** soumission |
| Photo ajoutée à une collection en ligne | Rien de plus | La liste est renvoyée avec la photo et ré-attestée ; sans elle, la photo est refusée |
| Collections déjà soumises ou en ligne | — | Rien n'est demandé tant qu'on n'y ajoute pas de photo |
| Autorisation signée (PDF, JPEG, PNG, 10 Mo) | Refusée (`FEATURE_DISABLED`) | Facultative, une ou plusieurs par personne, chiffrée |
| File de revue (modération) | — | Liste des personnes, bouton « Ouvrir l'autorisation » (motif obligatoire) |

Chaque attestation enregistre la date et la **version du texte** accepté (`ATTESTATION_VERSION`,
`src/lib/model-releases.ts`) ; le texte exact (anglais et français) est conservé une fois par version dans
`ReleaseAttestationText`. Changer le texte = changer la version.

## Données

- `DepictedPerson` : collection, pseudo/nom, `isCreator`, `adultAttested`, `consentAttested`, `attestedAt`,
  `attestationVersion` : le reflet de la **dernière** attestation. Une mise à jour de la liste supprime les personnes
  retirées, **sauf** celles qui ont une autorisation déposée (conservée comme preuve). Le nom d'une personne qui a une
  autorisation déposée est figé (un renommage est refusé : ajouter une nouvelle personne).
- `DepictedAttestation` : **l'historique, en ajout seul** (jamais modifié) : une ligne par personne et par attestation
  (ce qui a été certifié, nom au moment de l'attestation, version du texte, date, compte qui a attesté). Sans clé
  étrangère vers la personne, il survit à son retrait de la liste ; il ne part qu'avec la collection (brouillon supprimé).
- La liste est **verrouillée pendant la revue** (`IN_REVIEW`) : ce que le modérateur relit ne change pas sous ses yeux ;
  retirer la collection de la revue pour la modifier.
- `ReleaseAttestationText` : version → texte anglais et français.
- `ModelRelease` : personne, collection, `storageKey` (`releases/<32 hex>.bin`), type détecté, taille, `keyId`,
  `wrappedKey` (60 octets), déposant. Jamais de contenu en clair, ni en base ni sur disque.
- `ReleaseAccessLog` : chaque ouverture par un modérateur (qui, quand, quel fichier, motif). Jamais purgé.
- Journal de modération : une entrée `VIEW_MODEL_RELEASE` par ouverture, motif en note.

## Chiffrement

`src/lib/release-crypto.ts` (miroir Rust `rust/crates/catalog/src/release_crypto.rs`, mêmes octets, vecteur commun dans
les tests).

- **Chiffrement d'enveloppe.** Chaque fichier a sa propre clé de données (256 bits, aléatoire) et est chiffré en
  AES-256-GCM avec un IV aléatoire de 96 bits. Fichier : `"OCR1"` ‖ IV(12) ‖ tag(16) ‖ chiffré.
- La clé de données est elle-même chiffrée (« enveloppée ») en AES-256-GCM par la clé maître `MODEL_RELEASE_KEY`, IV
  aléatoire : IV(12) ‖ tag(16) ‖ clé chiffrée(32), stockée dans `ModelRelease.wrappedKey`.
- **Données authentifiées (AAD).** Fichier : identifiants de l'autorisation, de la collection et de la personne. Clé
  enveloppée : les mêmes plus le `keyId`. Un fichier échangé entre deux enregistrements, un enregistrement modifié ou
  ré-étiqueté avec une autre clé ne se déchiffre pas.
- `keyId` = 16 premiers caractères hex de SHA-256(`onlycase-model-release-key-id-v1` ‖ clé) : une empreinte, jamais la clé.
- **Erreurs constantes.** Mauvaise clé, `keyId` inconnu, fichier, IV, tag ou enregistrement altérés, fichier absent :
  toujours la même erreur (`RELEASE_UNREADABLE`, « Cette autorisation est illisible. »). Aucun message ni journal ne
  contient de matière de clé.
- **Lecture.** Déchiffrement en mémoire, réponse `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`,
  `Cache-Control: no-store`. Aucun fichier temporaire en clair.
- Les fichiers sont écrits en `0600` dans `STORAGE_DIR/releases/` (dossier `0700`).

## La clé `MODEL_RELEASE_KEY`

**Ce n'est pas `SEED_MASTER_KEY`** (celle-ci ne sert qu'aux HMAC des graines ; ne jamais la réutiliser ni la changer
pour cette fonctionnalité).

### Générer

```sh
openssl rand -base64 32     # ou : openssl rand -hex 32
```

32 octets exactement, en 64 caractères hexadécimaux ou en base64 (base64url accepté), et **aléatoires** : une clé avec
moins de 16 valeurs d'octet distinctes (« 0000… », « a1a1… ») est refusée comme trop faible. À mettre dans
`/srv/onlycase/.env` :

```
MODEL_RELEASE_KEY="…"
```

Format vérifié à chaque dépôt : une clé absente, mal formée ou faible **ne fait pas tomber le serveur** ; les
dépôts d'autorisations sont refusés proprement (503 `RELEASE_KEY_UNAVAILABLE`, « Les autorisations signées ne peuvent
pas être enregistrées pour l'instant… »).

Au démarrage (et au premier chargement des clés), le journal du service signale, **sans jamais la valeur d'une clé** :
une clé courante absente (seulement si le flag est actif ou si des autorisations existent), mal formée ou faible ; la
position de chaque entrée de `MODEL_RELEASE_KEYS_PREVIOUS` ignorée (mal formée ou faible : **les autres clés, dont la
courante, restent utilisables**) ; et les `keyId` stockés qu'aucune clé configurée ne connaît (ces autorisations sont
illisibles tant que la clé n'est pas remise).

### Sauvegarde hors ligne (obligatoire avant d'activer le flag)

- La sauvegarde nocturne copie `STORAGE_DIR` (donc `releases/`, **chiffré**) et un `pg_dump` (donc les clés de données
  **enveloppées**) sur le VPS my_world. `/srv/onlycase/.env` **n'est pas** sauvegardé : la clé maître n'est dans aucune
  sauvegarde, c'est voulu (une sauvegarde volée reste illisible).
- La clé doit donc avoir **sa propre sauvegarde hors ligne**, détenue par Hugo :
  1. dans le gestionnaire de mots de passe (entrée « OnlyCase MODEL_RELEASE_KEY », avec son `keyId` affiché par
     `npm run releases:rotate-key -- --list` et la date) ;
  2. sur papier (clé + `keyId` + date), rangé en lieu sûr, hors du domicile si possible.
- Vérifier la sauvegarde : recopier la clé depuis le papier dans un `.env` de test et contrôler que `--list` donne le
  même `keyId`.
- **Perte de la clé = toutes les autorisations deviennent illisibles, définitivement.** Il n'existe aucun moyen de les
  récupérer (ni pour nous, ni pour un prestataire). Les attestations (`DepictedPerson`) restent, elles, lisibles.

### Rotation

Changer de clé ne ré-chiffre aucun fichier : seules les clés de données sont ré-enveloppées.

1. Générer la nouvelle clé, la sauvegarder hors ligne (comme ci-dessus).
2. Dans `/srv/onlycase/.env` : `MODEL_RELEASE_KEY` = nouvelle clé, `MODEL_RELEASE_KEYS_PREVIOUS` = ancienne (plusieurs
   anciennes : séparées par des virgules). Redémarrer : les nouveaux dépôts utilisent la nouvelle clé, les anciens restent
   lisibles.
3. `npm run releases:rotate-key -- --list` : les `keyId` configurés et le nombre d'autorisations par clé.
4. `npm run releases:rotate-key -- --from <ancien keyId> --to <nouveau keyId> --dry-run` : vérifie que chaque clé de
   données se désenveloppe, n'écrit rien.
5. Même commande sans `--dry-run` : ré-enveloppe. Idempotent (une autorisation déjà déplacée n'est plus sous l'ancienne
   clé ; relancer ne fait rien). Une autorisation qu'on ne peut pas désenvelopper est listée et laissée telle quelle
   (code de sortie 1).
6. `--list` doit montrer 0 autorisation sous l'ancienne clé. Alors seulement : retirer `MODEL_RELEASE_KEYS_PREVIOUS`,
   redémarrer, et détruire l'ancienne clé (gestionnaire et papier) **après** la prochaine sauvegarde nocturne… en
   sachant que les sauvegardes antérieures à la rotation contiennent des clés de données enveloppées par l'ancienne clé :
   les garder lisibles impose de garder l'ancienne clé aussi longtemps que ces sauvegardes.

Le script n'a pas été lancé ailleurs que sur les données de test.

## Accès des modérateurs

- `GET /api/admin/series/{id}/depicted` : les personnes et leurs autorisations (métadonnées, nombre d'ouvertures).
- `POST /api/admin/releases/{id}` `{ reason }` : motif de 5 à 300 caractères obligatoire ; l'accès est écrit dans
  `ReleaseAccessLog` **et** le journal de modération **avant** la lecture du fichier (une tentative qui échoue est donc
  journalisée aussi), puis le fichier déchiffré est renvoyé en téléchargement. POST pour que le motif ne finisse jamais
  dans une URL ou un journal d'accès HTTP.
- Seuls les types détectés au dépôt (PDF, JPEG, PNG) sont servis : un `mimeType` stocké hors de cette liste donne la
  même erreur constante.
- Réservé aux modérateurs (`requireAdmin` / `mayModerate`) : un membre ou le créateur reçoit 404, un visiteur 401.
- **Ces deux routes restent disponibles flag coupé, volontairement** : couper le flag arrête les nouvelles listes et les
  nouveaux dépôts, mais les autorisations déjà déposées doivent rester consultables (signalement, demande d'une
  autorité). Elles ne renvoient rien tant qu'aucune autorisation n'existe.

## Points d'entrée

| Route | Qui | Rôle |
|---|---|---|
| `POST /api/creator/series/{id}/publish` `{ attestRights, depicted? }` | créateur | `depicted` obligatoire flag actif |
| `POST /api/creator/series/{id}/photos` (multipart, champ `depicted` en JSON) | créateur | obligatoire flag actif pour une collection en ligne |
| `PUT /api/creator/series/{id}/depicted` `{ depicted }` | créateur | remplace la liste et ré-atteste (flag actif) |
| `PUT` ci-dessus | | refusé pendant la revue (`SERIES_LOCKED`) |
| `POST /api/creator/series/{id}/depicted/{personId}/release` (multipart `file`) | créateur | dépose une autorisation (flag actif + clé valide) ; `Content-Length` obligatoire et ≤ 10,5 Mo, vérifié avant de lire le corps |
| `GET /api/admin/series/{id}/depicted` | modérateur | liste |
| `POST /api/admin/releases/{id}` `{ reason }` | modérateur | ouvre une autorisation |

## Conservation (décidée le 4 décembre 2026)

- Attestations et autorisations sont gardées tant que les photos de la collection restent accessibles sur OnlyCase (en vente, ou dans les collections des membres : `LIVE`, `ARCHIVED`, `SUSPENDED` restaurable, `IN_REVIEW`), puis **6 ans** après
  que plus aucune photo de la collection n'y est accessible.
- **Pourquoi 6 ans** : c'est la prescription de l'action publique pour les délits (art. 8 CPP), dont la diffusion de
  l'image d'une personne sans son consentement (C. pén. art. 226-1, 226-2-1) ; elle couvre aussi la prescription civile
  de 5 ans (C. civ. art. 2224, atteinte au droit à l'image). L'autorisation est la preuve du consentement, pour la personne
  représentée comme pour la plateforme : la détruire plus tôt nous priverait de notre défense.
- **Pourquoi pas dès le retrait de la vente** : une collection `ARCHIVED` reste dans les collections des membres (échanges,
  combat), une `SUSPENDED` est restaurable : les photos sont toujours diffusées, la preuve doit rester.
- Une collection brouillon supprimée par son créateur emporte ses autorisations (elle n'a jamais été en ligne).
- Aucune purge automatique aujourd'hui : rien ne retire les photos d'une collection publiée de la plateforme, donc le délai
  de 6 ans ne démarre jamais. Le jour où une suppression définitive des photos existera, elle devra dater la fin de
  diffusion et brancher la purge sur `releasesDeletable` (`src/server/model-releases.ts`,
  `catalog::model_releases::releases_deletable`). Une **conservation légale** (legal hold, branche « demandes des
  autorités ») l'emporte toujours sur toute purge.
- La politique de confidentialité (FR et EN) reprend cette durée : à changer en même temps.

## Avant d'activer le flag

- [x] `MODEL_RELEASE_KEY` générée et mise en production le 4 décembre 2026 (`/srv/onlycase/.env`, ancien fichier gardé
      en `.env.bak-20261204-releases`), **keyId `5e511b71cbd01516`** (vérifié avec `loadKeyring`). Copie hors ligne
      remise à Hugo dans `~/onlycase-MODEL_RELEASE_KEY.txt` sur son poste (mode 600).
- [ ] **Hugo** : recopier la clé dans le gestionnaire de mots de passe (entrée « OnlyCase MODEL_RELEASE_KEY », keyId,
      date) et sur papier, puis supprimer `~/onlycase-MODEL_RELEASE_KEY.txt`.
- [x] Politique de confidentialité (FR et EN) : ligne du tableau et section « Personnes représentées dans les
      collections » (données, finalité, chiffrement, accès des modérateurs journalisé, 6 ans, droits des personnes
      représentées). Affichées **seulement quand le flag est actif** (`<WithFlag flag="modelReleases">`,
      `src/app/[lang]/legal/with-flag.tsx`) : publiées au moment de l'activation, retirées si on recoupe le flag.
- [x] Conditions créateurs (FR et EN) : lister les personnes représentées à chaque soumission et photo ajoutée,
      attestation inexacte = manquement grave, dépôt chiffré facultatif, informer les personnes représentées. Même
      affichage conditionnel.
- [x] Durée de conservation décidée (voir « Conservation »).

Activer le flag ne demande donc plus rien d'autre. Les textes affichés changent avec lui, sans changer
`TERMS_VERSIONS` : la clause créateur ne fait que détailler l'obligation déjà écrite (consentement écrit, justificatifs
fournis sur demande), les membres n'ont pas à ré-accepter.

## Plus tard (hors de cette première étape)

- Vérification Didit de chaque personne représentée (option c) ; modèle d'autorisation signée fourni par la plateforme.
- Contrat de cession de droits et d'image (L.131-3 CPI) et procédure de retrait (ligne suivante du LEGAL_TODO).
