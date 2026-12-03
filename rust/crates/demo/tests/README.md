# Tests des données de démo (`demo`)

Ces tests vérifient le portage de `src/server/demo.ts`, `demo-creators.ts`, `demo-fans.ts` et `demo-media.ts` :
- la collection Golden Hour ;
- les créateurs de démo, avec leurs collections, images, drops et avantages ;
- les médias de démo, téléchargés une seule fois puis mis en cache ;
- les faux fans (`bot_…`) qui entretiennent leurs séries.

Les specs (`DEMO_CREATORS`, `DEMO_PERKS`, `DEMO_FANS`, `DEMO_PHOTOS`) sont celles du TS. Elles sont exportées en JSON par
`npx tsx rust/tools/demo-golden.ts`, qui écrit `src/data.json` et `tests/golden.json`.

```bash
npm run db:start
cargo test -p demo                   # tout
cargo test -p demo --test fans       # un seul fichier
```

## Comment ça marche

- **Une base et un dossier de stockage par test.** `common::setup()` crée la base (via `test-support`) et un dossier
  `STORAGE_DIR` temporaire, puis construit `Platform::for_tests`.
- **Pas d'Internet.** Un faux serveur de médias local (`common::fake_media()`) remplace picsum, MDN, Wikimedia et l'API
  Commons, grâce aux réglages `DEMO_PICSUM_URL`, `DEMO_MDN_URL`, `DEMO_GIF_URL` et `DEMO_COMMONS_API`.
  - Il compte ses requêtes.
  - Il peut répondre 429 avec `Retry-After: 1`.
  - Une recherche qui commence par « nothing » ne trouve rien.
- **Pas d'attente entre téléchargements**, sauf dans le test qui vérifie justement cet espacement
  (`DEMO_FETCH_SPACING_MS=0` ; la valeur réelle est 700 ms).
- **État préparé et relu en SQL direct.** `common/mod.rs` ne contient que des fixtures (`bot_creator`, `streak_of`,
  images PNG, en-têtes MP4/WebM).

---

## `golden.rs`, les cotes des drops de démo identiques au TS

**Fonctionnalité.** Chaque collection de démo tire ses raretés de sa spec : couleur et valeur en éclats selon la
position, clé dérivée du nom. Chaque drop tire ses cotes de `drawConfigFor` :
- taux en pour-mille, avec un plancher de 0,1 % et une somme exacte de 1 ;
- pity par défaut ;
- garantie à partir de la troisième rareté.

Le seed Rust doit créer exactement les mêmes lignes que le seed TS.

| Test | Comportement attendu |
|---|---|
| `every_collection_has_the_typescript_rarities` | Les 43 collections ont les mêmes raretés (clé, nom, couleur, éclats) qu'en TS |
| `every_drop_has_the_typescript_slug_and_odds` | Chaque drop a le même slug et les mêmes cotes et pity (JSON stocké) qu'en TS |
| `draw_config_for_matches_on_edge_cases` | 72 combinaisons (2 à 7 raretés, boost, sans pity, pente) : même config, ou erreur là où zod refuse (2 raretés) |
| `case_slugs_match` | Slug du drop = slug de la collection + nom en clé, minuscules, tirets, sans accents |

## `specs.rs`, un catalogue de démo publiable par un vrai créateur

**Fonctionnalité.** Les créateurs de démo servent à faire vivre tous les écrans. Leurs collections doivent donc
respecter les mêmes règles qu'un créateur réel :
- slugs et pseudos uniques, nombre de photos publiable ;
- prix et cotes acceptés par le studio ;
- avantages qui pointent vers des drops en vente de leur propre créateur.

Chaque créateur de démo propose un abonnement gratuit et un objectif de série.

| Test | Comportement attendu |
|---|---|
| `perks_point_to_drops_on_sale_of_their_own_creator_with_valid_terms` | Chaque plan et objectif vise un drop LIVE de son créateur, avec des conditions valides ; durées d'objectif uniques, 5 objectifs au plus |
| `every_demo_creator_has_a_free_subscription_and_a_streak_goal` | Chaque créateur a un abonnement gratuit et au moins un objectif |
| `collections_have_unique_slugs_and_publishable_photo_counts` | Slugs et pseudos uniques, 5 à 60 photos par collection |
| `every_drop_is_one_a_creator_could_publish` | Prix valides et aucun problème de cotes signalé par le studio |
| `steep_collections_make_the_top_rarity_a_0_2_percent_draw_or_less` | Collections « pentues » à 6 raretés ou plus : rareté la plus haute ≤ 0,2 % |
| `a_spec_without_one_photo_list_per_rarity_is_refused` | Une liste de photos par rareté, sinon erreur |
| `rates_are_per_mille_with_a_floor_and_an_exact_sum` | Taux en pour-mille, plancher 0,1 %, somme exacte |
| `caption_helpers` | Lignes de 18 caractères au plus, échappement HTML, teinte du dégradé tirée du SHA-1 du titre |
| `the_caption_svg_lays_out_the_card` | Légende : numéro en coin, badge en capitales échappées, titre, sous-titre ; tailles proportionnelles à la carte |

## `perks.rs`, abonnements et objectifs des créateurs de démo

**Fonctionnalité.** Chaque créateur de démo reçoit ses avantages une seule fois : un plan est identifié par son nom,
un objectif par sa durée. Relancer le seed n'ajoute que ce qui manque. Un avantage dont le drop n'existe pas est une
erreur.

| Test | Comportement attendu |
|---|---|
| `creates_a_demo_creators_plans_and_goals_once_and_only_adds_what_is_missing_on_a_rerun` | Tout est créé une fois (dont un plan gratuit) ; après suppression d'un objectif, la relance n'ajoute que lui |
| `perks_are_attached_to_their_drop_with_their_terms` | Plans et objectifs sont rattachés au bon drop, avec leurs conditions |
| `no_perks_for_unknown_handles_and_an_error_for_a_missing_drop` | Pseudo sans avantages : 0 ; drop manquant : erreur « handle: no case X in Y » |

## `fans.rs`, les faux fans entretiennent leurs séries

**Fonctionnalité.** Les membres de démo (`bot_…`, notre adresse, sans mot de passe) pointent chaque jour chez les
créateurs de démo, avec le même code qu'un vrai membre :
- le seed les crée avec des séries de la longueur prévue ;
- le passage périodique les amène jusqu'à aujourd'hui (jours manqués rejoués, 60 au plus) et ne crée personne ;
- il ne touche ni un vrai membre nommé `bot_…`, ni un vrai créateur qui porterait un pseudo de démo ;
- un pointage qui échoue n'arrête pas les autres.

| Test | Comportement attendu |
|---|---|
| `are_created_with_live_streaks_of_the_planned_length_earning_the_goals_on_the_way` | 6 fans, séries de 12 et 30 jours, créateurs absents ignorés, objectifs gagnés en route (3, puis 2 et 4), aucun mot de passe |
| `check_in_once_a_day_and_the_sweep_creates_nobody` | Même jour : rien ; lendemain : un pointage par série ; base sans démo : rien n'est créé |
| `replay_missed_days_and_leave_real_members_and_real_creators_alone` | Deux jours manqués rejoués (12 → 15) ; vrai membre et vrai créateur intacts |
| `a_streak_broken_for_more_than_60_days_starts_over` | Série cassée depuis plus de 60 jours : elle repart à sa longueur prévue |
| `inactive_creators_and_fans_with_a_password_are_skipped` | Créateur inactif non suivi ; un fan qui a un mot de passe n'est plus un fan de démo |
| `a_failing_check_in_does_not_stop_the_others` | Le pointage refusé (sa propre page) est journalisé, les autres séries avancent |

## `media.rs`, les médias téléchargés poliment, une seule fois

**Fonctionnalité.** Chaque URL est téléchargée une fois puis lue depuis `STORAGE_DIR/_demo-cache`. Les requêtes sont
espacées de 700 ms. Un 429 ou un 503 est relancé après le délai demandé (`Retry-After`, 10 s par défaut, + 0,5 s), au
plus 6 fois. Chaque téléchargement est borné : 15 Mo au plus (lus par morceaux, abandonnés au-delà ; une taille annoncée
plus grande est refusée sans lecture), un délai (`DEMO_FETCH_TIMEOUT_MS`, 30 s par défaut), 3 redirections au plus,
uniquement vers du https.

`seedDemoMedia` (développement seulement) remplace l'art provisoire de Golden Hour par de vrais médias (photos, GIF,
MP4, WebM), passés par le pipeline d'upload normal, et ajoute une couverture.

Un JPEG, PNG ou WebP téléchargé est mis en cache sans ses métadonnées (EXIF, GPS, XMP, IPTC, commentaires) : il est
réencodé dans le même format, orientation appliquée (`src/demo_exif.rs`, port de `src/server/demo-exif.ts`). Les
fixtures sont dans `test/fixtures/demo-exif`. Le nettoyage des fichiers mis en cache avant
(`npm run media:strip-demo-exif`) n'existe qu'en TypeScript.

| Test | Comportement attendu |
|---|---|
| `still_images_are_stripped_of_their_metadata` | JPEG, PNG et WebP avec EXIF (GPS compris), XMP et orientation 6 : même format, 20×40 à l'endroit, plus aucune métadonnée ; une image propre, un GIF ou du JSON reviennent tels quels ; IPTC et commentaire JPEG détectés, profil ICC seul ignoré |
| `downloaded_images_are_cached_without_their_metadata` | Les trois images téléchargées sont rendues et mises en cache propres |
| `cache_names_are_readable_for_short_urls_and_hashed_for_long_ones` | Noms de cache lisibles ; URL longue : 80 derniers caractères + préfixe SHA-1 |
| `the_retry_delay_follows_retry_after` | `Number(Retry-After) \|\| 10` secondes + 0,5 s |
| `downloads_once_then_reads_the_cache` | Le second appel lit le cache sans requête |
| `requests_are_spaced_out` | Trois requêtes : au moins 1,4 s au total |
| `retries_on_429_and_fails_on_http_errors` | Deux 429 puis succès (≥ 3 s) ; un 404 est une erreur « url: HTTP 404 », non mise en cache |
| `downloads_over_15_mb_are_refused` | Faux serveur local : 16 Mo annoncés refusés sans attendre le corps ; corps sans taille et sans fin abandonné vers 15 Mo ; rien en cache |
| `a_server_that_never_answers_times_out` | Serveur muet : erreur après `DEMO_FETCH_TIMEOUT_MS` (300 ms ici) |
| `redirects_are_limited_and_https_only` | 3 redirections au plus, https seulement ; une redirection vers du http n'est pas suivie |
| `seed_demo_media_replaces_the_placeholders_and_adds_a_cover` | 19 photos remplacées (MP4 pour 16, WebM pour 17), une couverture ; relance : rien à faire |
| `seed_demo_media_is_refused_in_production` | Refusé en production |

## `artwork.rs`, les cartes de démo

**Fonctionnalité.** Chaque photo de démo est une image (ou un dégradé hors ligne) recadrée au format de la carte, avec
une légende par-dessus. Le résultat est un JPEG.

| Test | Comportement attendu |
|---|---|
| `a_picture_becomes_a_jpeg_card_of_the_requested_size` | Une image d'un autre format devient un JPEG 900×1200 |
| `without_a_picture_the_card_uses_the_gradient` | Sans image : le dégradé (pas du noir), en 1200×1200 |
| `bytes_that_are_not_an_image_are_an_error` | Des octets qui ne sont pas une image : erreur, comme sharp |

## `creators.rs`, le seed des créateurs de démo

**Fonctionnalité.** En développement seulement, chaque créateur de démo devient :
- un membre `<handle>@onlycase.local`, avec le mot de passe donné, vérifié, CGU acceptées, rôle CREATOR ;
- un profil « [Bot] … » ;
- ses collections : images Commons légendées, couverture, photos 1… et bonus 99, trois aperçus, drops ; droits
  attestés sauf en brouillon ;
- ses avantages.

Une relance n'ajoute que ce qui manque, corrige le nom affiché et redessine les images sur demande. Un vrai membre qui a
pris un pseudo de démo n'est jamais touché.

| Test | Comportement attendu |
|---|---|
| `the_commons_search_url_is_built_like_url_search_params` | Même URL de recherche que `URLSearchParams` (ordre et encodage) |
| `commons_results_keep_bitmaps_in_rank_order` | Résultats par rang, seulement JPEG/PNG/WebP, sans query string ; sinon liste vide |
| `the_picture_picker_never_reuses_a_file` | Jamais deux fois le même fichier ; repli sur la requête de la collection ; rien si les deux échouent |
| `seeds_a_new_demo_creator_with_collections_pictures_and_drops` | Compte, profil, collections (LIVE et DRAFT), photos 1-6 + 99, aperçus, drops (prix du lot = 9 × prix par défaut), images stockées |
| `reruns_add_what_is_missing_and_redraw_on_request` | Relance sans effet, ajout de la collection manquante, nom corrigé ; `refresh_art` redessine en place et supprime les anciens fichiers |
| `a_real_member_with_a_demo_handle_is_left_alone` | Pseudo pris par un vrai membre : ignoré et journalisé |
| `seeding_demo_creators_is_refused_in_production` | Refusé en production |
| `create_demo_series_builds_golden_hour` | Golden Hour : 18 photos + bonus 99, 3 aperçus, drop à 2,99 € / 26,90 €, suffixe pour plusieurs copies |

## Écarts connus

- **Images** : le TS compose avec sharp (librsvg pour le SVG, recadrage « attention »). Le Rust rend le SVG avec resvg
  (polices du système) et recadre au centre (`resize_to_fill`). Les dimensions et le format (JPEG qualité 85) sont les
  mêmes, mais pas les pixels.
- **Ordre de parcours** : sans `orderBy` dans le TS, les collections et photos sont parcourues par `id`. Cela ne change
  que l'ordre des téléchargements.
- **Réglages en plus** : `DEMO_*_URL`, `DEMO_COMMONS_API` et `DEMO_FETCH_SPACING_MS`. Non définis, ils valent les
  valeurs du TS.
- **Durée** : `creators.rs` met environ 2 minutes en mode debug (rendu et redimensionnement des images non optimisés).
  Avec `[profile.dev.package."*"] opt-level = 2` dans le `Cargo.toml` racine, ce temps baisserait fortement.
