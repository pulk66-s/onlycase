# Tests du catalogue et du studio créateur (`catalog`)

Ces tests vérifient le **studio créateur** (mode créateur, collections, photos, raretés, drops, publication), le
**stockage privé des médias** (images réencodées, vidéos sans métadonnées, miniatures, teasers floutés, pièces jointes), la
**découverte** (recherche de créateurs, pages publiques, recommandations), la **recherche de l'Explorer et les favoris**,
le **Top créateurs**, le **tableau de bord des ventes**, et toutes les **routes HTTP** correspondantes. Ils reprennent tous les tests de
`creator.test.ts`, `creator-search.test.ts`, `public-creators.test.ts`, `recommendations.test.ts`, `search.test.ts`,
`favourites.test.ts`, `top-creators.test.ts`, `storage.test.ts`, `video-metadata.test.ts`, `dashboard.test.ts` (partie créateur),
`age-verification.test.ts`, `src/lib/dashboard.test.ts`, `src/lib/top-creators.test.ts` et `src/lib/opening-fx.test.ts`, puis couvrent chaque refus et chaque route.

```bash
npm run db:start                         # le Postgres de dev
cargo test -p catalog                    # tout (189 tests, +1 ignoré)
cargo test -p catalog --test creator     # un seul fichier
npx tsx rust/tools/catalog-golden.ts     # régénère golden.json (et src/emoji_table.rs) depuis le TypeScript
```

## Comment ça marche

- **Une base par test** (`test-support`) et un **`STORAGE_DIR` temporaire** par test.
- **Point de départ** (`common::setup`, le `beforeEach` de `creator.test.ts`) : `KYC_VERIFICATION=mock` comme dans
  `.env.test`, une créatrice « lea » (mode créateur activé par le code testé, handle `lea_x`) et un acheteur, tous deux
  avec âge vérifié, rétractation renoncée et graine client.
- **Validation par un modérateur** : c'est le rôle du futur service de modération, donc elle est simulée en SQL
  (`common::approve` passe la collection de `IN_REVIEW` à `LIVE`).
- **Achats réels** via le service économie, **images réelles** générées avec la crate `image`, état relu en SQL.
- **HTTP** : le vrai routeur avec les couches communes (origine, traduction des erreurs), corps JSON et multipart
  construits dans le test.
- `common/mod.rs` ne contient que ces fixtures, lectures et le harnais HTTP.

---

## `golden.rs`, la parité avec le TypeScript

**Fonctionnalité.** Les règles pures du catalogue calculent exactement ce que calcule le TypeScript.

**Méthode.** `golden.json` est produit par le code TS lui-même (`rust/tools/catalog-golden.ts` importe `src/lib/*` et
`src/server/creator.ts`, et demande à sharp les vraies dimensions de sortie). Les nombres sont comparés exactement, les
erreurs par code, gabarit anglais et valeurs.

| Test | Comportement attendu |
|---|---|
| `default_rates_match` | `defaultRates(n)` de 1 à 8 raretés, au dernier bit |
| `tier_keys_match` | `tierKey` : accents, espaces, vide, trop long, non latin, clés déjà prises |
| `suggested_configs_match` | `suggestedConfig` pour toutes les combinaisons de raretés présentes, de 2 à 7 raretés (252 cas) |
| `built_draw_configs_match` | `buildDrawConfig` : même configuration ou même erreur sur 370 saisies |
| `case_issues_match` | `caseIssues` : mêmes phrases, même ordre |
| `price_errors_match` | `priceError` : bornes, lot entre 5 et 10 unités, montants non entiers |
| `plan_issues_match` | `planIssue` : prix (gratuit ou 0,99 à 199,99 €), fréquence, cases par période |
| `opening_effects_match` | `readOpeningFx`, `isDefaultFx`, `customizedSteps` sur 53 valeurs (valides, invalides, partielles, chaque thème) |
| `dashboard_helpers_match` | `fillDays` (jours UTC, trous à 0, 29 février) et `trend` |
| `recommendation_scores_and_picks_match` | `scoreCandidate` (score au bit près, raison) et `pickRecommendations` (ordre, 2 par créateur, limite) |
| `placeholders_match` | Image de remplacement d'une photo (40 numéros × légendaire ou non) et teinte de la couverture |
| `to_fixed_matches` | `toFixed`, égalités exactes comprises (0,125 → "0.13", 1,005 → "1.00") |
| `resized_dimensions_match_sharp` | Dimensions de sortie identiques à sharp pour photo, couverture, miniature, teaser, pièce jointe |

## `creator.rs`, le studio créateur

**Fonctionnalité.** Un membre à l'âge vérifié active le mode créateur (CGU acceptées, handle unique). Il crée des
collections, y ajoute des photos (60 au plus, un seul bonus, jusqu'à 6 teasers), définit ses raretés et ses drops
(prix entre 0,99 et 99,99 €, lot de 10 entre 5 et 10 unités, cotes suggérées ou saisies, pity configurable), puis
soumet la collection à validation. Il faut alors avoir certifié les droits, être KYC (sauf flag coupé), avoir 5 photos
et un drop, sans incohérence de cotes. Une fois soumise, photos et raretés sont figées. Une fois qu'un drop a vendu, ses
cotes sont figées, mais le prix, le nom, la disponibilité, les teasers et les effets restent modifiables. Couper le
mode créateur retire tout de la vente sans toucher à ce que possèdent les acheteurs.

| Test | Comportement attendu |
|---|---|
| `creator_mode_is_enabled_with_terms_and_disabled_without_touching_collections` | CGU, handle valide et libre, âge vérifié ; rôle CREATOR ; désactivation : marketplace vide, rôle USER, achats refusés, collection de l'acheteur intacte ; réactivation avec le même handle, drops toujours inactifs |
| `enabling_normalises_handle_name_and_bio` | Handle en minuscules sans espaces, nom de 2 à 40 caractères, bio coupée à 300, bio vide = null |
| `kyc_is_only_mocked_in_development_and_admins_keep_their_role` | KYC simulé seulement avec `KYC_VERIFICATION=mock` hors production ; un ADMIN garde son rôle |
| `the_age_check_follows_the_age_verification_flag` | Flag `ageVerification` coupé : un membre non vérifié peut devenir créateur |
| `disabling_withdraws_plans_and_is_a_no_op_for_non_creators` | La désactivation retire aussi les abonnements ; sans effet pour un non-créateur |
| `validates_prices` | < 0,99 €, > 99,99 €, lot > 10 unités ou < 5 unités, centimes non entiers : `INVALID_PRICE` avec le bon message |
| `publishing_requires_photos_a_drop_and_the_attestation_then_freezes` | 5 photos puis un drop puis l'attestation ; ensuite rareté et ajout de photo refusés, titre modifiable |
| `submission_goes_in_review_and_clears_the_review_note` | Soumise : `IN_REVIEW`, hors vente, figée ; renvoyée en brouillon, la note du modérateur s'affiche puis est effacée à la nouvelle soumission |
| `submission_needs_kyc_unless_the_flag_is_off` | Sans KYC : `KYC_REQUIRED`, sauf flag `kycVerification` coupé |
| `rejects_files_that_are_not_images` | Fichier non image ou vide : `INVALID_IMAGE`, aucune photo créée |
| `a_creator_only_touches_their_own_items` | Photos, drops et collections d'un autre créateur : `NOT_FOUND` ; non-créateur : `CREATOR_REQUIRED` |
| `only_the_creator_allows_card_combat` | Consentement au combat de cartes (`combatAllowed`) : coupé par défaut ; un membre : `CREATOR_REQUIRED`, un autre créateur : `NOT_FOUND` ; la date reste tant que rien ne change, effacée quand on coupe ; le studio l'affiche ; chaque vraie bascule est enregistrée dans `CombatConsent` (collection, créateur, membre, activé ou coupé, date), un essai refusé ou une valeur inchangée n'ajoute rien |
| `collection_titles_and_descriptions` | Titre de 2 à 60 caractères, description coupée à 500, `null` l'efface, slug sans accents ou « serie » |
| `deleting_a_collection` | Un brouillon sans achat est supprimé avec photos, drops et fichiers ; avec un achat : `SERIES_LOCKED` |
| `setting_a_cover_replaces_the_old_file` | La nouvelle couverture remplace l'ancien fichier ; un fichier invalide est refusé |
| `adding_photos` | Numérotation 1, 2, 3 ; titre vide = « Photo n » ; rareté par défaut la plus commune ; bonus sur la plus rare ; un seul bonus ; rareté inconnue refusée avant tout stockage ; 60 photos au plus |
| `concurrent_uploads_get_distinct_numbers` | 4 envois simultanés obtiennent les numéros 1 à 4 (conflit relancé) |
| `editing_and_deleting_photos` | Titre vide = ancien titre ; le bonus passe sur la plus rare et reste unique ; la rareté d'un bonus ne change pas ; suppression en brouillon seulement |
| `teasers_are_limited_but_stay_editable_after_publication` | 6 teasers au plus, modifiables après publication ; non-créateur refusé |
| `rarities_are_defined_by_the_creator_and_photos_follow` | Les photos d'une rareté supprimée doivent être réaffectées ; nouvelles clés, shards recalculés ; noms en double refusés |
| `changing_the_layout_of_rarities_resets_the_odds` | Changer le nombre ou l'ordre des raretés réinitialise les cotes ; renommer seulement les garde |
| `rarity_keys_and_bounds` | Clé gardée si valide et libre, sinon générée depuis le nom ; 2 à 7 raretés ; couleur et shards validés ; brouillon seulement |
| `free_rates_per_drop` | Total de 100 % ; cotes enregistrées ; aucune photo sous 0,1 % sur une collection en ligne ; cotes figées après un achat, prix toujours modifiable |
| `publication_refuses_odds_that_no_longer_match_the_photos` | Une photo ajoutée sans cote bloque la publication (message préfixé du nom du drop) ; corrigé avec les cotes suggérées |
| `a_drop_added_to_a_live_collection_must_be_consistent` | Un drop créé sur une collection en ligne doit être cohérent dès sa création |
| `configurable_pity_guarantees_the_top_rarity_at_n` | Pity à 12 : légendaire au plus tard à la 12ᵉ ouverture |
| `typed_in_odds_are_validated` | Une cote par rareté, cotes positives, garanties dans leurs bornes, cotes et pity envoyées ensemble |
| `drop_names_availability_and_deletion` | Nom de 2 à 60 caractères ; désactivation ; prix seul contrôlé contre le lot stocké ; pas de suppression si un abonnement donne ce drop |
| `several_drops_per_collection_and_sales_figures` | Plusieurs drops par collection ; pas d'achat de son propre drop ; chiffres de vente (achats, ouvertures, brut, part créateur 80 % du HT : 60 € sur 90 €, avant 72 €) |
| `draw_verification_works_on_a_creator_collection` | La vérification du tirage passe sur une collection de créateur |
| `simple_flow_resyncs_the_suggested_odds` | Prix d'abord, photos ensuite : renvoyer les cotes suggérées permet la publication |
| `opening_effects_are_saved_validated_and_reset` | Effets enregistrés, validés, modifiables après vente ; effets par défaut stockés comme null ; une valeur stockée cassée se lit « sans effets » |
| `opening_effects_cannot_be_changed_on_another_creators_drop` | Drop d'un autre créateur : `NOT_FOUND` |
| `the_studio` | Studio vide pour un non-créateur ; collections de la plus récente à la plus ancienne ; photos masquées signalées ; cotes suggérées |
| `the_marketplace` | Seuls les drops actifs des collections en ligne de créateurs actifs, avec le nombre de photos par rareté |
| `a_creators_shop` | Boutique d'un créateur actif (handle sans casse) ; l'id interne n'est jamais envoyé |
| `my_collections` | Une ligne par collection avec au moins une photo (bonus exclus), la plus récente d'abord, avec par rareté les photos possédées sur le total, le solde d'éclats et la complétion |
| `an_added_photo_joins_an_existing_rarity_and_stays_editable_while_pending` | Après publication, une photo ne rejoint qu'une rareté qui a déjà des photos, jamais comme bonus ; en attente, elle peut changer de rareté (parmi celles-là) ou être supprimée, mais pas devenir un aperçu ; le studio la montre en attente ; les photos déjà publiées restent verrouillées |
| `a_pending_photo_does_not_count_anywhere_public` | Une photo en attente ne change ni la vitrine, ni les contrôles de cotes des drops |
| `a_collection_in_review_can_be_withdrawn` | Une collection en relecture refuse les ajouts, peut être retirée en brouillon puis modifiée ; la retirer une seconde fois est refusé (« This collection is not being reviewed. ») |
| `submissions_email_the_moderators` | Soumettre une collection prévient les modérateurs (SERIES_SUBMITTED, lien vers l'onglet de relecture) ; ajouter des photos à une collection publiée les prévient une fois par lot (PHOTOS_SUBMITTED) et efface le motif d'un refus précédent |

## `storage_quota.rs`, le quota de stockage (flag `storageQuota`)

**Fonctionnalité.** Flag `storageQuota` (coupé par défaut) : par compte, octets stockés sur 24 heures glissantes (2048 Mo),
octets stockés en tout (20480 Mo : photos, vidéos, couvertures, autorisations signées, pièces jointes des demandes de
fonctionnalités) et collections en brouillon à la fois (10), réglables par `STORAGE_QUOTA_DAILY_MB`,
`STORAGE_QUOTA_TOTAL_MB`, `STORAGE_QUOTA_DRAFTS`. Au-delà : 409 `STORAGE_QUOTA_REACHED`, un message qui dit quelle limite,
l'usage et quand ça se libère, rien n'est stocké. Les modérateurs sont exemptés ; ils reçoivent un e-mail (lien vers
l'onglet Accounts) quand les fichiers d'un membre atteignent 80 % du total et à chaque refus, au plus un par membre et par
limite sur 24 heures (`StorageQuotaAlert`). Flag coupé : rien ne change. Tests
unitaires de l'arithmétique dans `src/storage_quota.rs` (défauts et surcharges, Mo arrondis, heure UTC, libération).

| Test | Comportement attendu |
|---|---|
| `flag_off_uploads_behave_as_before` | Flag coupé : photo, couverture, collections passent au-delà de toutes les limites, mêmes réponses, rien n'est compté |
| `each_file_is_counted_with_its_size_on_disk` | Une ligne `StorageUpload` par fichier, avec sa taille sur disque ; lignes de plus de 24 h oubliées ; total = disque + colonnes |
| `daily_limit_with_no_room_left` | Plus de place sur 24 h : refusé avant traitement, message français avec l'usage et l'heure UTC où le fichier passera |
| `daily_limit_once_the_file_is_stored` | Un fichier stocké qui dépasse est supprimé ; les envois de plus de 24 h ne comptent plus |
| `total_limit` | Total atteint : photo et couverture refusées (français, anglais), rien de stocké ; un fichier qui ferait dépasser est supprimé |
| `draft_limit` | Au plus `STORAGE_QUOTA_DRAFTS` brouillons (10 par défaut) ; une collection sortie du brouillon libère une place |
| `moderators_are_exempt` | Modérateur exempté et non compté ; avec `SUPER_ADMIN_EMAIL`, seul ce compte l'est |
| `model_releases_count` | Une autorisation signée compte (taille chiffrée) ; au-delà du total, refusée sans fichier chiffré laissé |
| `total_refusal_emails_the_moderator` | Un refus sur le total envoie un e-mail au modérateur : limite, usage, lien vers l'onglet Accounts |
| `daily_refusal_emails_when_room_frees_up_in_french` | Un refus sur 24 h dit jusqu'à quand les envois sont refusés, dans la langue du modérateur |
| `draft_refusal_emails_the_count` | Un refus de brouillon donne le nombre de brouillons et le maximum |
| `near_the_total_limit_emails_the_share` | Un envoi qui amène les fichiers à 80 % du total envoie la part utilisée ; en dessous, rien |
| `at_most_one_email_per_member_and_limit_a_day` | Au plus un e-mail par membre et par limite sur 24 h ; limites et membres comptés à part ; refus simultanés : un seul e-mail |
| `a_second_refusal_the_same_day_sends_nothing` | Le membre refusé de nouveau reçoit l'erreur, sans second e-mail le même jour |
| `no_email_with_the_flag_off_or_for_moderators` | Flag coupé ou modérateur : aucun e-mail, rien d'enregistré |

## `storage.rs`, le stockage privé des médias

**Fonctionnalité.** Les fichiers sont rangés hors de tout dossier servi, sous des clés imprévisibles. Les images sont
réencodées en WebP (sans métadonnées EXIF/GPS) et réduites à leur cadre, jamais agrandies. Les GIF/WebP animés
restent animés ; les vidéos sont nettoyées de leurs métadonnées (voir `video_metadata.rs`) et lues par plages ; les couvertures n'acceptent que des
images fixes. Chaque photo a une miniature et un teaser dont le bas est flouté avant l'encodage. Les pièces jointes
sont des images (réencodées) ou des zips (gardés tels quels, jamais ouverts). Fichiers en mode 0600.

| Test | Comportement attendu |
|---|---|
| `video_byte_ranges_are_clamped_to_the_end_of_the_file` | Une vidéo déjà propre est stockée à l'identique ; plage lue exactement, coupée à la fin du fichier |
| `keys_outside_the_store_are_refused` | Remontée de dossier, mauvais espace de clés, clé mal formée : `NOT_FOUND` |
| `animated_gifs_stay_animated_and_videos_are_photos_only` | GIF animé → WebP animé (2 images), miniature = première image ; WebM accepté ; vidéo refusée en couverture ; GIF d'une image = image fixe |
| `images_are_reencoded_and_shrunk_to_their_box` | Photo dans 1600×2400, couverture dans 1400×1400, miniature dans 420×560, jamais agrandie ; JPEG accepté |
| `exif_orientation_is_applied` | Un JPEG marqué « rotation 90° » sort en portrait |
| `size_limits` | Vide ou > 12 Mo : refusé ; vidéo > 50 Mo : refusée ; vidéo de 13 Mo acceptée |
| `the_pixel_limit_is_enforced` | Plus de 50 millions de pixels : refusé |
| `the_teaser_is_small_with_its_bottom_blurred` | Teaser ≤ 360×480, haut net (contraste > 80), bas flou (contraste 4 fois moindre), construit une seule fois |
| `missing_thumbnails_are_rebuilt` | Une miniature manquante est reconstruite et gardée |
| `files_are_private_and_deleted_with_their_derivatives` | Mode 0600 ; la suppression retire original, miniature et teaser ; clés inconnues ignorées |
| `a_thumbnail_that_cannot_be_written_takes_the_original_with_it` | Miniature impossible à écrire : l'original est supprimé aussi, aucun fichier orphelin |
| `feature_request_attachments` | Zip gardé (50 Mo max, archive vide acceptée) ; image réencodée dans 2400×2400 ; autre fichier refusé ; GIF animé gardé animé ; suppression |
| `animations_are_limited_in_total_pixels` | Une animation compte toutes ses images dans la limite de 50 millions de pixels (comme sharp) : 15 images de 2000×2000 en 56 Ko refusées en photo et en pièce jointe, sans tout décoder ; un GIF ordinaire de 3 images reste animé |

## `video_metadata.rs`, les vidéos sans métadonnées

**Fonctionnalité.** Une vidéo envoyée perd ses métadonnées avant d'être stockée, sans réencodage : GPS (©xyz, clés de
localisation QuickTime, XMP), marque et modèle de l'appareil, dates (mvhd/tkhd/mdhd, DateUTC), encodeur et muxer,
titres, commentaires, et toute piste qui n'est ni vidéo ni audio. Le moov d'un MP4 passe devant les données
(faststart). Une vidéo qu'on ne sait pas lire entièrement est refusée, jamais stockée telle quelle.

**Méthode.** Les fixtures de `test/fixtures/video` (2 s de GStreamer avec des étiquettes connues, voir
`make-fixtures.sh`). La sortie est relue par un petit lecteur de boîtes indépendant, et son sha256 est comparé à celui du
TypeScript (`stripped.sha256.json`, vérifié aussi par `video-metadata.test.ts`). Les entrées piégées sont construites
comme dans `test/fixtures/video/dos.ts`. Côté Rust, le nettoyage d'un envoi a un budget de temps : 8 s coopératives
dans l'analyseur, plus un `timeout` de 10 s autour de la tâche bloquante, dont le résultat est alors jeté sans rien
écrire.

| Test | Comportement attendu |
|---|---|
| `every_identifying_tag_is_removed_and_the_video_kept` | MOV (moov à la fin, au début, fragmenté), WebM (VP8 + Vorbis) et Matroska (VP8 + FLAC) : plus aucun secret, même taille, piste vidéo de 2 s, dates à 0, piste de sous-titres retirée, moov avant les données, idempotent, mêmes octets que le TS |
| `flac_tags_wave_and_sample_entry_extensions_are_blanked` | MP4 construit à la main : le `dfLa` FLAC ne garde que STREAMINFO (étiquettes et image deviennent du PADDING), le `wave` et les extensions inconnues sont vidés, le nom du compresseur effacé, mêmes octets que le TS ; avec un `sinf` (chiffrement) : refusé |
| `damaged_truncated_or_foreign_files_are_refused` | Fichier tronqué, boîte trop longue, WebM sans piste vidéo, octets quelconques : erreur |
| `mutated_files_never_panic` | Fuzzing à graine fixe (30 s au plus) : troncatures et 6 000 mutations, jamais de panique, moins d'une seconde chacune, ce qui est accepté est idempotent |
| `hostile_inputs_are_refused_fast` | Les entrées piégées de la revue de sécurité (compteurs sans octets derrière, 160 000 mdat, 1,5 M d'échantillons dans le désordre, 6,5 M de petites boîtes, stz2 de 50 Mo, 26 M de Void) : refusées ou traitées en moins d'une seconde |
| `the_time_budget_stops_a_long_parse` | Avec un budget de temps nul, une analyse longue s'arrête sur « time budget exceeded » |
| `uploads_store_the_cleaned_file` | `save_image` stocke la version nettoyée (MOV en `.mp4`, WebM en `.webm`) |
| `a_damaged_upload_is_refused_and_nothing_is_written` | Vidéo abîmée ou simple en-tête `ftyp` : `INVALID_IMAGE`, aucun fichier écrit |

## `discovery.rs`, trouver des créateurs et des drops

**Fonctionnalité.** La recherche porte sur le handle (`@handle`) ou le nom, sans casse. Elle ne montre que les
créateurs actifs ayant une collection publiée, 20 au plus. Les pages publiques (sans compte) exigent une boutique
ouverte, une page activée, un compte en règle et une collection en vente. Elles ne montrent que du texte, et les
créateurs de démo y sont signalés. Les recommandations proposent d'abord les collections entamées, puis les créateurs
qu'on ouvre souvent, puis les tendances (membres payants sur 30 jours) et les nouveautés, jamais ses propres drops.

**Méthode.** Les ouvertures gratuites (crédits de parrainage, pas encore portés) sont simulées par un achat
« referral » à 0 € distribué par le service économie, comme `openWithReferralCredits`.

| Test | Comportement attendu |
|---|---|
| `search_finds_by_handle_or_name_ignoring_case_and_the_at_sign` | `LUNARIVERA`, `@rivera`, `luna r` trouvent lunarivera |
| `search_hides_creators_without_published_collections_or_disabled` | Brouillon seul : caché ; collection archivée : visible ; créateur désactivé : caché |
| `search_without_a_term_lists_visible_creators_by_name` | Sans terme : tous les visibles, 20 au plus, triés par nom ; rien si aucun résultat |
| `a_public_page_shows_collections_rarities_and_drops_never_a_storage_key` | Collections, raretés, drops, prix « à partir de », jamais de clé de stockage, d'id utilisateur ni d'e-mail |
| `no_page_without_a_collection_on_sale` | Brouillon, créateur inconnu, aucun drop actif : `NOT_FOUND` |
| `the_page_disappears_when_switched_off_closed_banned_or_deleted` | Page coupée, compte banni ou supprimé, boutique fermée : plus de page |
| `demo_creators_are_flagged_and_verified_ones_come_first` | Créateurs « [Bot] » signalés ; créateurs vérifiés listés d'abord |
| `recommendations_for_a_new_member_then_continue_after_a_first_opening` | Un nouveau membre a des suggestions ; après une ouverture, « continuer » cette collection arrive en premier |
| `trending_counts_paying_members_not_free_openings` | Deux payeurs > une baleine qui ouvre 3 fois > trois ouvertures gratuites (aucun score) |
| `own_drops_and_finished_collections_are_never_recommended` | Jamais ses propres drops, jamais une collection terminée |

## `search.rs`, la recherche de l'Explorer et les favoris

**Fonctionnalité.** La recherche (`GET /api/search`) ne montre que les cases en vente (case active, collection `LIVE`,
créateur actif). Le texte ignore la casse et les accents : une case par son nom, le titre de sa série ou son créateur ;
une série par son titre ou son créateur ; un créateur par son nom ou son handle. Sans texte ni type, seules les cases
sont listées. Tous les filtres portent sur les cases (prix d'une case, mises en vente depuis 30 jours, ma collection en
cours / pas commencée / complète, abonnements actifs, fabricable avec les éclats de la série, jamais sa propre case) ;
une série ou un créateur apparaît dès qu'une de ses cases passe. Tris : pertinence, plus récentes, prix, nom ; à
égalité, la plus récente puis le slug. Les favoris : ajout idempotent (première date gardée), retrait, case inconnue ou
en brouillon refusée ; une case qui n'est plus en vente reste listée (`onSale: false`), ajoutées récemment d'abord ;
personne ne voit les favoris d'un autre. Port de `search.test.ts` et `favourites.test.ts` (l'effacement du compte et
l'export sont testés dans `identity`).

**Méthode.** Trois collections de démo renommées et datées en SQL ; possession, complétions, soldes d'éclats et
abonnements écrits en SQL.

| Test | Comportement attendu |
|---|---|
| `lists_cases_on_sale_only_newest_first` | Cases en vente seulement, plus récentes d'abord ; ni créateurs ni séries sans texte ; case retirée ou créateur désactivé : disparaît |
| `searches_titles_and_creators_ignoring_case_and_accents` | « ete » trouve « Backstage Été » (série et case) ; « INES » trouve Inès K., sa série et sa case ; « @noah » ; rien pour « polaroid » |
| `filters_by_type` | Créateurs seuls (triés par nom), séries seules, cases seules |
| `filters_by_case_price` | Minimum et maximum inclus ; un créateur apparaît s'il a une case dans la fourchette |
| `new_drops_are_the_last_30_days` | « Nouveautés » : mises en vente depuis moins de 30 jours |
| `filters_by_the_members_collection` | En cours, pas commencées, complètes ; progression `{ owned, total, complete }` ; la collection d'un autre membre ne compte pas |
| `filters_by_active_subscriptions` | Abonnement `ACTIVE` seulement (ni `INCOMPLETE`, ni `ENDED`) |
| `filters_cases_craftable_with_the_members_shards` | Solde de la série ≥ coût de fabrication de la case ; jamais sa propre case |
| `sorts_by_relevance_newest_price_and_name` | Plus récentes, prix croissant et décroissant, nom ; pertinence : nom de la case, puis titre de la série, puis créateur ; séries triées par prix et par nom |
| `the_favourites_tab_lists_only_the_members_favourites` | Onglet Favoris : ses favoris seulement, hors vente compris, filtres appliqués, tri « ajoutées récemment » par défaut |
| `caps_the_results` | 20 créateurs au plus, avec le total avant plafond |
| `reads_its_query_string` | Première valeur de chaque paramètre, valeurs vides ignorées ; type, prix, tri ou drapeau invalide refusé |
| `adds_and_removes_a_favourite` | `{ favourite, count }` ; la liste porte les données de carte de la recherche |
| `starring_is_idempotent` | Une ligne par membre et case, même en parallèle ; première date gardée ; retirer deux fois est sans effet ; la table refuse un doublon |
| `refuses_an_unknown_or_draft_case` | Mettre en favori une case inconnue ou en brouillon : `NOT_FOUND` ; retirer répond pareil pour une case inconnue, en brouillon ou non favorite (aucun oracle) |
| `lists_every_starred_slug` | La liste donne aussi tous les slugs favoris (`slugs`), même au-delà des 500 cartes |
| `never_shows_a_series_in_review` | Une série en relecture ne ressort ni par son titre, ni par type, ni par son créateur |
| `an_unreadable_draw_config_is_not_craftable` | Une case aux réglages de tirage illisibles reste listée mais n'est pas « fabricable » ; la recherche ne tombe pas en 500 |
| `keeps_a_favourite_no_longer_on_sale_flagged` | Case retirée, collection archivée, créateur désactivé : toujours listée, `onSale: false`, ajoutées récemment d'abord |
| `only_shows_a_member_their_own_favourites` | Les favoris d'un autre membre ne sont ni listés ni touchés |
| `deleting_a_case_removes_its_stars` | Suppression d'une case : ses favoris partent avec elle (cascade) |

## `top_creators.rs`, le Top créateurs

**Fonctionnalité.** Trois classements, chacun sur 7 jours, 30 jours ou Tout : « Les plus collectionnés » (collections
complétées), « Coups de cœur » (membres distincts ayant mis une case du créateur en favori), « Nouveaux talents »
(collectionneurs distincts, créateurs inscrits depuis moins de 90 jours). Ne comptent jamais : le compte du créateur,
l'équipe (ADMIN), les comptes bannis ou supprimés. Au moins 3 fans distincts pour être classé ; égalité par ordre
alphabétique (nom puis handle). Créateurs listés : actifs, avec une collection en vente (règle de l'Explorer), « [Bot] »
compris. Moins de 3 classés : pas de podium, les autres « à découvrir » par ordre alphabétique. L'argent ne compte
jamais. Comptes gardés en mémoire (un cache par base), paresseux, refaits après 6 h (Paris) ; qui est listé est revérifié
à chaque réponse. `GET /api/top-creators`.
Port de `src/lib/top-creators.test.ts` et `src/server/top-creators.test.ts`.

**Méthode.** Collections de démo renommées et datées en SQL ; complétions, favoris, inventaire, achats et abonnements
écrits en SQL ; horloge figée avec `p.clock.set`.

| Test | Comportement attendu |
|---|---|
| `ranking_rules` | Valeur décroissante, rangs 1, 2, 3… ; 3 fans distincts requis ; égalité : nom (sans accents ni casse ni « [Bot] », par points de code) puis handle ; « Nouveaux talents » : moins de 90 jours ; moins de 3 classés : `lowData` et les autres par ordre alphabétique |
| `initials` | Initiales des deux premiers mots, sans « [Bot] » ; sinon le handle |
| `the_daily_refresh_time_is_6_am_in_paris` | 6 h à Paris, en hiver (UTC+1), en été (UTC+2) et les jours de changement d'heure ; avant 6 h, celle de la veille |
| `the_module_never_reads_spending_data` | Garde-fou : le code du module ne nomme ni achats, ni ouvertures, ni abonnements, ni factures, ni montants, ni éclats ; ses `use` sont une liste fermée (de `platform`, seulement `time::iso`, `Error`, `Platform`, `Result`) et il n'appelle aucune autre crate du projet |
| `collected_counts_completions_per_period` | Complétions sur 7 jours, 30 jours et Tout ; forme d'une ligne |
| `liked_and_new_count_distinct_members` | Un membre compte une fois quel que soit le nombre de cases en favori ; collectionneurs distincts des créateurs de moins de 90 jours |
| `three_distinct_fans_are_needed` | Deux fans et quatre complétions : pas classé ; un troisième fan : classé |
| `own_account_team_banned_and_erased_never_count` | Le compte du créateur, un ADMIN, un banni et un compte supprimé ne comptent dans aucun onglet |
| `lists_creators_on_sale_only_bots_included` | Créateur désactivé, collection archivée, case retirée : pas listé ; un créateur « [Bot] » l'est (initiales sans le préfixe) |
| `ties_go_alphabetical` | Égalité : nom d'affichage puis handle |
| `low_data_lists_the_others_to_discover` | Sur 7 jours, 2 classés : `lowData`, les autres à découvrir ; sur 30 jours : classement normal |
| `money_changes_nothing` | Achats de 10 000 € et abonnements actifs : les neuf classements sont identiques |
| `the_cache_is_lazy_and_daily` | Calculé à la première demande ; deux demandes simultanées partagent le calcul ; gardé jusqu'à 6 h ; recalculé ensuite |
| `a_creator_no_longer_listed_leaves_at_once` | Créateur désactivé (bannissement, fermeture), collection suspendue ou case retirée après le calcul : absent de la réponse suivante, rangs resserrés, sans recalcul |
| `the_job_computes_after_6_am_only` | Rien juste après un redémarrage ; un calcul après 6 h, puis plus rien le même jour |
| `the_route_needs_a_session_and_checks_its_parameters` | 401 sans session ; `tab` ou `period` invalide : 400 `INVALID_BODY` ; par défaut `collected` et `30d` ; forme de la réponse |

## `dashboard.rs`, le tableau de bord des ventes

**Fonctionnalité.** Sur N jours comparés aux N précédents : chiffre d'affaires (achats payés seulement, TTC), part du
créateur (hors TVA et hors frais du prestataire de paiement, achat par achat, arrondie vers le bas), achats, ouvertures, panier moyen, audience (acheteurs, nouveaux, taux de réachat, collections complétées),
courbe journalière complète et 5 meilleures ventes. Réservé aux créateurs.

| Test | Comportement attendu |
|---|---|
| `sums_paid_sales_with_share_audience_and_a_zero_filled_curve` | 3 achats, CA, part à 80 % du HT (21,91 €, avant 26,30 €), 12 ouvertures, 2 acheteurs dont 50 % de réachat, courbe de 30 jours avec tout aujourd'hui, pas de tendance sans période précédente |
| `takes_the_share_on_the_invoiced_vat_and_the_psp_fee` | Facture à 5,5 % (HT 2,83 €) : part 2,26 € malgré le taux courant de 20 % ; avec 0,25 € + 1,4 % de frais : 2,03 € |
| `leaves_refunds_and_chargebacks_out` | Achats `REFUNDED` et `CHARGEBACK` : ni CA ni part |
| `is_for_creators_only` | Non-créateur : `CREATOR_REQUIRED` |
| `previous_period_trends_free_openings_and_completions` | Période précédente → tendances ; un craft compte en ouverture mais pas en vente ; un ancien acheteur n'est pas « nouveau » ; complétions comptées ; fenêtre de 7 jours |
| `best_sellers_by_revenue_five_at_most` | Classées par CA, 5 au plus, nommées « collection · drop » |

## `rules.rs`, petites règles partagées

| Test | Comportement attendu |
|---|---|
| `handles` | Handle de 3 à 24 caractères a-z, 0-9, _ |
| `price_and_plan_problems_are_translated` | Problèmes de prix et d'abonnement traduits ; abonnement gratuit accepté |
| `media_kinds` | `.mp4`/`.webm` = vidéo (sensible à la casse), le reste = image |
| `slugs` | Sans accents, minuscules, 40 caractères, « serie » à défaut, suffixe aléatoire de 6 caractères hexa |
| `emoji_particles` | Seulement des emojis (16 unités UTF-16 au plus), rien de lisible |
| `javascript_numbers` | `Math.round` (demi vers +∞) et `String(nombre)` |

## `api_studio.rs`, le studio en HTTP

**Fonctionnalité.** Mêmes chemins, corps, statuts et JSON que Next : `{ ok: true }`, `{ id, slug }`, `{ id, number }`,
`{ ratesReset }`. Ordre des vérifications : flag `studio`, puis session, puis limite d'envois (120 par heure), puis
corps, puis règles. Les messages d'erreur sont dans la langue du membre.

| Test | Comportement attendu |
|---|---|
| `every_studio_route_needs_a_session` | Les 16 routes du studio : 401 sans session |
| `the_studio_flag_closes_enabling_and_new_collections` | Flag `studio` coupé : 503 sur l'activation et la création de collection, avant la session ; le reste fonctionne |
| `enabling_creator_mode` | Corps validé (400) ; corps non JSON : 500 ; message traduit en français ; activation puis désactivation |
| `collections_over_http` | Création `{ id, slug }`, renommage, `description: null` efface, `title: null` refusé, suppression, puis 404 ; non-créateur : 403 |
| `photos_over_http` | Multipart : fichier requis, titre ≤ 60, `isBonus` "true"/"false", fichier non image refusé, corps non multipart : 500 ; modification et suppression |
| `uploads_are_rate_limited` | Photos et couvertures partagent 120 envois par heure : le 121ᵉ reçoit 429 |
| `drops_over_http` | Création avec ou sans cotes et pity, validation de l'objet pity, prix invalide (400), effets puis `openingFx: null`, suppression |
| `rarities_publication_public_page_and_dashboard_over_http` | `{ ratesReset }`, validation des raretés, publication (`attestRights`), page publique, tableau de bord (30 jours), 403 pour un non-créateur |
| `photo_bodies_are_capped_before_they_are_buffered` | Taille annoncée au-delà de 50 Mo + l'enveloppe multipart : 400 `INVALID_IMAGE` sans lecture du corps, rien de stocké ; une photo honnête de 3 Mo passe (au-delà des 2 Mo par défaut d'axum) |
| `a_streamed_cover_stops_being_read_past_the_limit` | Corps sans taille (chunked) et sans fin : la lecture s'arrête après 12 Mo + l'enveloppe, 400 `INVALID_IMAGE` |
| `a_cover_the_database_refuses_leaves_no_file` | Si l'écriture en base échoue, ou ne trouve plus la collection (`NOT_FOUND`), la nouvelle couverture est supprimée du disque |
| `a_collection_or_photo_deleted_meanwhile_is_not_found` | Collection ou photo supprimée entre la vérification et l'écriture (renommage, consentement, suppression, photo modifiée ou supprimée) : `NOT_FOUND`, pas une 500 ; la suppression de collection est annulée |
| `withdrawing_from_review_over_http` | `DELETE /api/creator/series/{id}/publish` : `{ ok: true }`, puis 400 avec le motif si la collection n'est plus en relecture ; un non-créateur reçoit 403 |

## `api_catalog.rs`, catalogue et médias en HTTP

**Fonctionnalité.** Recherche, marketplace, recommandations, recherche de l'Explorer, favoris et « mes collections »
sont réservés aux membres connectés. L'image d'une photo n'est servie qu'à ses propriétaires et à son créateur (les modérateurs voient tout).
Les vidéos sont servies par plages ; le teaser n'est servi que si la collection est en vente ; la couverture d'un
brouillon n'est visible que par son créateur ; une collection suspendue montre l'image de remplacement.

| Test | Comportement attendu |
|---|---|
| `catalogue_routes_need_a_session` | 401 sans session sur les 9 routes |
| `search_marketplace_recommendations_and_my_collections` | Formes JSON exactes ; `?first=1` ajoute la collection la plus récente |
| `photo_images_are_served_to_owners_and_the_creator_only` | Créateur et propriétaires seulement, en-têtes de cache privés, miniature ; photo masquée : modérateurs seulement |
| `videos_are_served_by_byte_ranges` | 206 exact, plage ouverte = 1 Mo, plage suffixe, 416 hors limites, plage vide ou d'une autre unité = fichier entier |
| `seeded_photos_get_a_placeholder` | Photo de démo sans fichier : SVG de remplacement, `no-store` |
| `teasers_are_served_for_collections_on_sale` | Photo marquée teaser, collection en vente ou la sienne, jamais masquée ni en attente de validation ; modérateurs ; SVG pour la démo |
| `search_and_favourites_routes` | `GET /api/search` (formes JSON, 400 `INVALID_BODY` sur un paramètre invalide), `PUT`/`DELETE /api/me/favourites/{slug}` (`{ favourite, count }`, 401 sans session, 404 à l'ajout d'une case inconnue, retrait identique pour tout slug, 403 depuis un autre site, 429 après 300 par heure), `GET /api/me/favourites` (`slugs`) ; recherche limitée à 120 par minute et par membre (429) |
| `a_collection_in_review_is_only_for_its_creator_and_moderators` | Audit d'autorisation : collection en revue → couverture 404 pour un autre membre, vraie couverture pour le créateur et les modérateurs ; mise en favori 404 sauf pour son créateur |
| `collection_covers` | Brouillon : son créateur seulement ; couverture stockée ; suspendue : remplacement pour les membres, vraie couverture pour le créateur et les modérateurs |

## `kyc.rs`, la vérification d'identité des créateurs (Didit)

**Fonctionnalité.** Le créateur est envoyé sur la page de Didit ; le webhook signé et le retour au studio lisent le
résultat dans l'API de Didit, jamais dans le corps du webhook. Port de `src/server/kyc.test.ts`.

**Méthode.** Un faux Didit (routeur axum sur un port local, `DIDIT_API_URL`) répond aux créations, décisions et
suppressions de session et journalise chaque appel.

| Test | Comportement attendu |
|---|---|
| `opens_a_session_for_the_creator_and_reuses_it_while_it_is_pending` | Corps exact envoyé à Didit (workflow, créateur, retour `#studio`, langue, e-mail) ; une session en cours est réutilisée |
| `verifies_the_creator_on_a_signed_webhook_reading_the_outcome_from_didit` | Signature fausse ou trop ancienne : 401 `INVALID_SIGNATURE` ; webhook valide : statut lu chez Didit, créateur vérifié |
| `ignores_a_webhook_about_an_unknown_session_and_refuses_an_unknown_provider` | Session inconnue : acquittée sans appel ; fournisseur inconnu : `KYC_PROVIDER_UNAVAILABLE` |
| `refreshes_a_pending_session_and_takes_the_verification_back_when_didit_revokes_it` | Routes HTTP de démarrage et de rafraîchissement ; `Kyc Expired` retire la vérification ; nouvelle tentative = nouvelle session |
| `is_unavailable_without_a_configured_provider` | `mock` ou clé manquante : `KYC_PROVIDER_UNAVAILABLE`, `kycAvailable` faux |
| `erases_the_sessions_at_didit` | Suppression de compte : `DELETE` chez Didit, fournisseurs inconnus ignorés |
| `maps_decisions_an_approved_session_needs_an_adult_id_document` | `Approved` sans pièce d'identité d'un majeur = refusé |
| `accepts_the_canonical_v2_signature_even_on_a_re_encoded_body` | `X-Signature-V2` : clés triées, compact, non-ASCII tel quel, flottants entiers écrits en entiers |

## `age_verification.rs`, la vérification d'âge des membres (Didit) et le budget mensuel

**Fonctionnalité.** Le membre est envoyé depuis son profil sur la page de Didit (workflow d'âge,
`DIDIT_AGE_WORKFLOW_ID`) ; le webhook KYC partagé renvoie ici les sessions qui ne sont pas un KYC, et le résultat est
toujours lu dans l'API de Didit. Une session approuvée avec un âge adulte (estimation de la liveness ou pièce d'identité)
renseigne `User.ageVerifiedAt`. Chaque nouvelle session, KYC ou âge, puise dans le crédit mensuel de Didit
(`DIDIT_MONTHLY_BUDGET_CENTS`, coûts `DIDIT_KYC_COST_CENTS` et `DIDIT_AGE_COST_CENTS`) : au-delà, la session est
refusée (503 `VERIFICATION_BUDGET_REACHED`) sans appeler Didit. Port de `src/server/age-verification.test.ts` (le test de
la suppression de compte est dans `identity/tests/account_deletion.rs`, celui du profil dans `identity/tests/profile.rs`).

**Méthode.** Le même faux Didit que pour le KYC, qui peut en plus faire échouer la création de session. Un réglage
changé au milieu d'un test TS (`vi.stubEnv`) devient une seconde `Platform` sur la même base.

| Test | Comportement attendu |
|---|---|
| `opens_a_session_on_the_age_workflow_and_reuses_it_while_it_is_pending` | Corps exact envoyé à Didit (workflow d'âge, membre, retour `#age`, langue, e-mail) ; une session en cours est réutilisée sans nouvel appel ; état `PENDING` |
| `a_pending_session_older_than_an_hour_is_not_reused` | Après une heure, nouvelle session (et nouveau coût) |
| `verifies_the_age_on_the_shared_kyc_webhook_reading_the_outcome_from_didit` | Signature fausse : `INVALID_SIGNATURE` ; webhook valide (route HTTP) : statut lu chez Didit, âge vérifié ; ensuite `AGE_ALREADY_VERIFIED` |
| `authenticates_the_webhook_with_the_secret_alone_when_only_the_age_workflow_is_configured` | Sans `DIDIT_WORKFLOW_ID`, le webhook d'une vérification d'âge passe quand même |
| `the_webhook_needs_the_secret` | Sans `DIDIT_WEBHOOK_SECRET` : `KYC_PROVIDER_UNAVAILABLE`, aucun appel |
| `ignores_a_webhook_about_a_session_we_dont_know` | Session ni KYC ni âge : acquittée sans appel ; `handle_age_webhook` faux pour une session ou un fournisseur inconnus |
| `refreshes_on_return_a_declined_check_leaves_the_age_unverified_and_a_new_attempt_opens_a_new_session` | Retour : `PENDING` puis `DECLINED` (approuvé mais âge estimé 16) ; âge non vérifié ; nouvelle tentative = nouvelle session |
| `refresh_without_a_pending_session_only_reports_the_state` | Sans session en cours : aucun appel, état seul (`null` ou `APPROVED`) |
| `takes_the_verification_back_when_didit_declines_an_approved_check_on_review` | Une session approuvée puis refusée à la relecture retire la vérification |
| `an_approval_skips_a_deleted_account_and_keeps_an_earlier_date` | Un compte supprimé n'est jamais vérifié (la session passe quand même à `APPROVED`) |
| `is_unavailable_without_a_configured_provider_and_switched_off_with_the_age_verification_flag` | `mock` : `AGE_PROVIDER_UNAVAILABLE`, `ageCheckAvailable` faux ; Didit sans workflow d'âge : `AGE_PROVIDER_UNAVAILABLE` ; flag `ageVerification` coupé : `FEATURE_DISABLED` au démarrage et au rafraîchissement ; Didit jamais appelé |
| `opens_at_most_five_new_sessions_a_day` | 5 nouvelles sessions par jour et par membre, puis `RATE_LIMITED` ; une session réutilisée ne compte pas |
| `erases_the_sessions_at_didit` | `DELETE` chez Didit, fournisseurs inconnus ignorés (vrai) ; un échec (Didit non configuré) renvoie faux |
| `routes_need_a_session_and_answer_the_url_then_the_state` | `POST /api/age-verification` et `/refresh` : 401 sans session ; `{ url }` puis `{ ageCheckStatus, ageCheckAvailable }` ; 409 `AGE_ALREADY_VERIFIED` |
| `counts_each_new_sessions_cost_not_the_reused_ones_and_refuses_a_session_past_the_budget` | 20 centimes par session d'âge, rien pour une session réutilisée ; au-delà du budget : 503 `VERIFICATION_BUDGET_REACHED` (message exact, route HTTP comprise) sans appel à Didit ni session ; un budget relevé laisse passer |
| `is_shared_with_the_creators_kyc_at_its_own_cost` | Le KYC (33 centimes) et l'âge puisent dans le même budget, dans les deux sens |
| `starts_again_from_zero_the_next_month` | Les dépenses d'un autre mois ne comptent pas |
| `the_month_follows_the_clock_in_utc` | Mois calendaire UTC de l'horloge (`p.now()`) : 31/12 23 h 59 en décembre, 1/1 0 h en janvier, budget remis à zéro |
| `counts_nothing_when_didit_fails_to_open_the_session` | Échec de Didit : erreur 500, rien compté, aucune session |
| `lets_only_one_of_two_concurrent_sessions_take_the_last_of_the_budget` | Deux démarrages simultanés pour le dernier crédit : un seul passe (ligne du mois verrouillée), l'autre `VERIFICATION_BUDGET_REACHED`, un seul appel à Didit |
| `reads_the_budget_settings_and_skips_providers_without_a_budget` | Centimes entiers positifs (espaces retirés), sinon la valeur par défaut ; un fournisseur sans budget ouvre sa session sans rien compter |
| `needs_an_adult_age_a_liveness_estimate_or_an_id_document` | `diditAgeOutcome` : approuvé seulement avec un âge ≥ 18 (estimation ou pièce d'identité) ; autres statuts comme le KYC |

## `model_releases.rs`, personnes représentées et autorisations signées chiffrées

**Fonctionnalité.** Flag `modelReleases` : la liste attestée des personnes représentées remplace la case unique pour toute
nouvelle soumission et chaque photo ajoutée à une collection en ligne ; une autorisation signée (PDF, JPEG, PNG,
10 Mo) est chiffrée en AES-256-GCM (clé de données par fichier, enveloppée par `MODEL_RELEASE_KEY`) ; la rotation
ré-enveloppe les clés de données seulement. Port de `src/lib/release-crypto.test.ts` et `src/server/model-releases.test.ts`
(le côté modérateurs est dans `moderation/tests/model_releases.rs`). Voir docs/MODEL_RELEASES.md.

**Méthode.** Clés de test fixes (hex et base64) ; un vecteur chiffré par le TypeScript est déchiffré ici ; fichiers lus
directement dans le `STORAGE_DIR` temporaire.

| Test | Comportement attendu |
|---|---|
| `keys_are_32_random_bytes_in_hex_or_base64` | 64 hex, base64 avec ou sans `=`, base64url : 32 octets ; tout le reste refusé ; clé faible (moins de 16 octets distincts) refusée |
| `the_keyring_never_fails_and_never_leaks` | `keyId` = empreinte identique au TS ; clé absente, mal formée ou faible : pas de clé courante, raison sans la valeur ; une ancienne clé invalide est ignorée (position notée), les autres restent |
| `releases_round_trip` | Aller-retour ; nouvelle clé de données et nouvel IV à chaque fois ; pas de clair dans le fichier |
| `decrypts_the_typescript_vector` | Le vecteur produit par `release-crypto.ts` se déchiffre à l'octet près |
| `print_the_rust_vector` (ignoré) | Affiche le vecteur chiffré par le Rust, que `release-crypto.test.ts` déchiffre (`--ignored --nocapture`) |
| `tampering_and_wrong_keys_are_detected` | Chiffré, tag, IV, magie, longueur, clé enveloppée, identifiants liés, mauvaise clé, `keyId` inconnu ou ré-étiqueté : toujours la même erreur |
| `rewrap_moves_the_data_key` | Ré-enveloppement : lisible avec la nouvelle clé seule, plus avec l'ancienne ; clé cible inconnue refusée |
| `flag_off_keeps_the_checkbox` | Flag coupé : `attestRights` seul suffit, une liste envoyée est ignorée ; dépôt et liste refusés `FEATURE_DISABLED` |
| `flag_on_requires_the_people_depicted` | Flag actif : liste absente, vide, non majeur, sans accord (`CONSENT_REQUIRED`), pseudo vide ou deux « moi » (`INVALID_INPUT`) ; liste enregistrée avec la version, texte anglais et français conservé |
| `live_photos_are_attested_again` | Photo ajoutée à une collection en ligne (même soumise avant le flag) : liste exigée puis ré-horodatée ; brouillon : rien par photo |
| `the_list_keeps_people_with_a_release` | Liste verrouillée pendant la revue (`SERIES_LOCKED`) ; une personne retirée est supprimée, sauf si elle a une autorisation ; autre créateur : 404 |
| `attestations_are_append_only` | Chaque attestation est une ligne `DepictedAttestation` (qui, quand, version) jamais modifiée ; renommer une personne qui a une autorisation est refusé ; une photo refusée n'enregistre aucune attestation |
| `uploads_need_a_valid_key` | Clé absente, vide, trop courte ou faible : 503 `RELEASE_KEY_UNAVAILABLE`, rien d'enregistré ; une ancienne clé invalide seule n'empêche pas le dépôt |
| `the_keyring_report_gives_ids_only` | Le rapport donne la position des anciennes clés ignorées et les `keyId` stockés inconnus, jamais une clé ; rien quand la fonctionnalité est inutilisée |
| `uploads_are_checked_and_encrypted` | Type détecté, 10 Mo, bonne collection, créateur ; route multipart refusée sans `Content-Length`, illisible ou trop grand, avant lecture du corps ; fichier `releases/…bin` en 0600, sans clair |
| `the_routes_carry_the_list` | `publish` avec `depicted`, `photos` avec `depicted` en JSON, `PUT depicted` remplace la liste |
| `rotation_rewraps_data_keys_only` | Essai à blanc sans écriture ; vraie rotation (fichiers intacts) ; relance sans effet ; même clé ou clé inconnue refusées ; enregistrement illisible signalé et laissé |
| `deleting_a_draft_removes_its_releases` | Supprimer un brouillon supprime ses autorisations et leurs fichiers |

## Écarts connus

1. **Octets des images.** sharp n'a pas d'équivalent Rust : décodage, redimensionnement (Lanczos 3) et flou passent
   par la crate `image`, l'encodage WebP par libwebp (l'encodeur qu'utilise aussi sharp) avec les mêmes qualités (82,
   72, 55, 85). Les **dimensions sont identiques** à sharp (vérifiées dans `golden.rs`), les octets ne le sont pas.
   Une animation réencodée boucle à l'infini avec les durées d'images d'origine.
2. **`GET /api/creator` et `GET /api/creators/{handle}` ne sont pas servies ici.** Elles ajoutent les abonnements et
   la série du membre, qui relèvent du service engagement : il les composera avec `creator::get_studio` et
   `creator::get_creator_public`.
3. **`FX_THEMES`** (thèmes prêts à l'emploi de l'éditeur d'effets) n'est pas porté : seul le navigateur s'en sert. Les
   tests utilisent les thèmes exportés du TypeScript.
4. **Multipart** : analysé par `multer` (Node utilise undici) ; seuls les cas d'usage du front sont couverts (champ
   `file` avec nom de fichier, champs texte).
