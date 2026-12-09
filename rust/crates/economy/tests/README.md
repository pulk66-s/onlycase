# Tests fonctionnels du service économie (`economy`)

Ces tests vérifient les **règles métier sur une vraie base PostgreSQL** : achat, distribution des tirages, craft,
décraft, collection, tirage vérifiable, interrupteurs (flags), rate limit, échanges entre membres, statistiques des
caisses, factures, reçus, alertes de dépense, paiement des périodes d'abonnement et budget de test. Ils reprennent les
tests de `src/server/draw.test.ts`, `decraft.test.ts`, `trades.test.ts`, `test-budget.test.ts`, `receipt.test.ts`,
`spend-alerts.test.ts`, la partie paiement de `subscriptions.test.ts`, `src/lib/vat.test.ts` et `src/lib/revenue-share.test.ts`, et ajoutent les règles
que ces fichiers ne couvraient pas encore. Les e-mails envoyés sont lus dans le transport en mémoire
(`p.mailer.sent()`, l'équivalent de `vi.spyOn(mail, "sendMail")`).

```bash
npm run db:start                              # le Postgres de dev
cargo test -p economy                         # tout
cargo test -p economy --test purchase         # un seul fichier
cargo test -p economy --test craft refuses    # les tests dont le nom contient « refuses »
```

## Comment ça marche

- **Une base par test.** `test-support` construit une seule fois une base modèle à partir de `prisma/migrations` (le
  même schéma que la prod), puis chaque test en clone une copie vierge. Les tests tournent donc en parallèle sans se
  gêner, et chaque base est supprimée à la fin, même si le test échoue.
- **Le même point de départ qu'en TypeScript** (`common::setup`, l'équivalent du `beforeEach`) :
  - la collection démo « Golden Hour », publiée : 18 photos (7 communes, 5 peu communes, 3 rares, 2 épiques,
    1 légendaire) et 1 photo bonus ;
  - sa caisse : 2,99 € l'unité, 26,90 € les 10, cotes par défaut ;
  - un fan prêt à acheter : e-mail et âge vérifiés, renonciation à la rétractation faite, graine client « test-seed ».
- **L'état est préparé et relu en SQL direct** : pity, shards, copies, flags, statuts. Un test ne s'appuie donc jamais
  sur le code testé pour constater son résultat.
- **La concurrence est réelle** : plusieurs appels sont lancés en même temps sur un pool de 20 connexions.
- `common/mod.rs` ne contient que ces fixtures et lectures, aucune logique testée.

---

## `purchase.rs`, acheter des caisses

**Fonctionnalité.** Un membre achète 1 caisse (prix unitaire) ou 10 (prix du lot). Avant tout paiement, l'achat passe
les contrôles légaux et de jeu responsable : âge vérifié (sauf si le flag `ageVerification` est coupé), renonciation au
droit de rétractation, pas d'auto-exclusion, limite de dépense hebdomadaire (une hausse ne s'applique qu'après 48 h),
graine client choisie après la publication du hash, caisse en vente et pas la sienne, et en bêta fermée le budget de
test. Un double clic ou un appel rejoué ne doit jamais faire payer deux fois : l'`Idempotency-Key` rend un achat unique
par membre.

| Test | Comportement attendu |
|---|---|
| `rejects_a_user_whose_age_is_not_verified` | Âge non vérifié : `AGE_NOT_VERIFIED` |
| `skips_the_age_check_while_the_age_verification_flag_is_off` | Flag `ageVerification` coupé : ce même membre peut acheter |
| `rejects_a_quantity_other_than_1_or_10` | Seulement 1 ou 10 caisses : `INVALID_QUANTITY` |
| `uses_the_unit_price_or_the_bundle_price` | 1 caisse = 2,99 €, 10 = 26,90 € ; un achat neuf est `PENDING`, type `CASES` |
| `is_idempotent_same_key_same_purchase_even_in_parallel` | 3 requêtes simultanées avec la même clé créent 1 seul achat ; la même clé pour une autre quantité donne un conflit |
| `rejects_a_malformed_idempotency_key` | Clé de 8 à 128 caractères A-Z a-z 0-9 _ - : `IDEMPOTENCY_CONFLICT` sinon |
| `applies_the_weekly_spending_limit_even_in_parallel` | 6 achats simultanés à 2,99 € sous une limite de 10 € : exactement 3 passent, les autres reçoivent `SPEND_LIMIT_REACHED` |
| `a_raised_limit_only_applies_once_its_cooling_off_delay_is_over` | Avant la date de la hausse, l'ancienne limite s'applique ; après, la nouvelle est appliquée et la demande en attente effacée |
| `requires_the_withdrawal_waiver_before_the_first_purchase` | Sans renonciation à la rétractation : `WITHDRAWAL_WAIVER_REQUIRED` |
| `refuses_a_self_excluded_member_until_the_end_of_the_exclusion` | Pendant l'auto-exclusion : `SELF_EXCLUDED` ; une fois la date passée, l'achat refonctionne |
| `requires_a_client_seed_chosen_after_the_hash` | Pas encore de graine client : `CLIENT_SEED_REQUIRED` |
| `refuses_unknown_and_unavailable_cases_and_the_creators_own_case` | Caisse inconnue : `NOT_FOUND` ; caisse inactive, collection non publiée ou créateur inactif : `CASE_UNAVAILABLE` ; le créateur sur sa propre caisse : `OWN_CASE` |
| `test_budget_pays_mock_purchases_and_refuses_beyond_it` | Avec `TEST_BUDGET=1`, l'achat est payé sur le budget de test : refusé (402) s'il est trop bas, débité sinon (500 − 299 = 201) |
| `mock_payments_are_refused_in_production_unless_they_are_play_money` | Le paiement mock marche en dev ; en prod seulement comme argent fictif (`TEST_BUDGET=1` ou `unlimited`) ; sans fournisseur : `PAYMENT_PROVIDER_UNAVAILABLE` |
| `a_failed_purchase_can_not_be_confirmed` | Un achat `FAILED` ne peut pas être confirmé par un webhook tardif : « Purchase is FAILED » |
| `checkout_with_the_mock_provider_deals_the_draws_at_once` | Le paiement mock confirme tout de suite : tirages distribués, achat `FULFILLED`, référence `mock_<id>` |

## `fulfill.rs`, distribuer les tirages d'un achat payé

**Fonctionnalité.** Une fois l'achat payé, ses tirages sont distribués en une seule transaction : rareté (pity et
tirage vérifiable), photo (les manquantes d'abord), inventaire, shards des doublons (avec leur journal), compteurs de
pity, nonce de la graine, collection complétée. C'est idempotent : un webhook rejoué renvoie les mêmes tirages. C'est
sûr en concurrence : les nonces restent uniques et consécutifs, la pity reste rejouable. Le journal des tirages ne peut
être ni modifié ni supprimé.

**Méthode.** Achats avec le paiement mock, pity forcée en SQL pour atteindre les garanties, puis lecture de la base. Le
dernier test recalcule chaque tirage avec le moteur pur, à partir de la graine dérivée du sel stocké.

| Test | Comportement attendu |
|---|---|
| `refuses_to_draw_an_unpaid_purchase` | Achat non payé : `PURCHASE_NOT_PAID` ; achat inconnu : `NOT_FOUND` |
| `x10_consecutive_nonces_consistent_inventory_shards_and_pity` | ×10 : nonces 0 à 9, garantie Rare+ tenue, 10 copies (une ligne par nouvelle photo), solde de shards = somme des doublons = journal, achat `FULFILLED`, nonce de la graine à 10 |
| `each_draw_result_carries_its_tier_and_photo` | Chaque tirage renvoie sa rareté (légendaire = effets niveau 4), sa photo avec son URL, et des shards seulement pour un doublon |
| `is_idempotent_a_replayed_webhook_returns_the_same_draws` | Confirmer ou distribuer à nouveau, même en parallèle, renvoie les mêmes tirages et n'écrit rien de plus |
| `simultaneous_purchases_unique_nonces_replayable_pity` | 5 achats ×10 en même temps : 50 nonces de 0 à 49 sans trou, la pity notée avant chaque tirage suit exactement la séquence |
| `hard_pity_the_90th_opening_without_a_legendary_gives_one` | 89 ouvertures sans légendaire : la suivante est légendaire et le compteur repart à 0 |
| `rare_guarantee_at_the_10th_opening` | 9 ouvertures sans Rare+ : la suivante est Rare, Épique ou Légendaire |
| `the_draw_log_can_be_neither_modified_nor_deleted` | UPDATE ou DELETE sur `Opening` refusés par le trigger de la base |
| `a_subscription_period_is_never_drawn` | Une période d'abonnement est créditée, jamais tirée : `NOT_FOUND`, aucune ouverture |
| `the_draws_written_are_those_of_the_pure_engine` | Le recalcul avec le moteur pur donne la même rareté, la même photo, le même « nouvelle » et la même pity finale |

## `shards_on_decraft.rs`, un doublon ne paie ses éclats qu'une fois, au décraft (flag `shardsOnDecraftOnly`)

**Fonctionnalité.** Un doublon tiré créditait ses shards au tirage et rejoignait aussi l'inventaire, où le décrafter
payait une seconde fois. Flags `shardsOnDecraftOnly` (éteint par défaut) et `decraft` tous deux allumés : le tirage ne
crédite rien pour un doublon que le décraft pourra prendre (aucune ligne `DUPLICATE`, `Opening.shardsGained` = 0), la
copie rejoint l'inventaire, la réponse porte sa `decraftValue`, et le décraft paie comme avant. Un exemplaire que le
décraft ne prendra jamais (une foil en double quand une foil est déjà possédée, règle `spare_regular`) est crédité au
tirage, comme tout doublon quand le décraft est coupé. Les flags sont lus une fois par achat : un ×10 ne mélange jamais
les deux règles. `shardsOnDecraftOnly` éteint, rien ne change, jusqu'aux champs de la réponse. Les foils créditées au
tirage sont comptées dans `InventoryItem.creditedCopies` (ce qu'elles deviennent dans un échange : `trades.rs`).

**Méthode.** Le fan possède d'abord une copie de chaque photo, donc chaque tirage est un doublon ; flag basculé avec
`Ctx::set_flag`, journal des shards et inventaire relus en SQL. Mêmes cas que le bloc `shardsOnDecraftOnly` de
`src/server/draw.test.ts`.

| Test | Comportement attendu |
|---|---|
| `off_a_duplicate_credits_its_value_at_draw_time_as_before` | Éteint : chaque doublon d'un ×10 crédite sa valeur (10 lignes `DUPLICATE`, solde = somme), aucun `creditedCopies`, la réponse garde exactement ses 8 champs, un rejeu la renvoie à l'identique |
| `on_a_duplicate_credits_nothing_and_carries_its_decraft_value` | Allumé : ×10 de doublons à 0 shard avec leur `decraftValue` (sauf une 2ᵉ foil de la même photo, créditée), journal = crédits, 10 copies en plus ; rejeu identique flag éteint |
| `on_decrafting_pays_what_the_opening_announced` | Allumé : décrafter les copies payées au décraft (foils comprises) paie la somme de leurs `decraftValue`, en lignes `DECRAFT` |
| `on_with_decrafting_off_credits_at_draw_time` | Allumé mais décraft coupé : chaque doublon est crédité au tirage (10 lignes `DUPLICATE`), sans `decraftValue` |
| `on_a_foil_duplicate_decraft_can_never_take_credits_at_draw_time` | Allumé, une foil déjà possédée de chaque photo : une foil en double est créditée au tirage (et comptée dans `creditedCopies`), une copie normale payée au décraft ; le décraft prend exactement ces copies, pas une de plus, et laisse le compteur intact |
| `which_drawn_copy_decraft_can_take` | `adds_spare_copy` : un doublon normal toujours, une foil seulement sans foil possédée, une nouvelle photo jamais |
| `off_decrafting_pays_as_today` | Éteint : décrafter un doublon tiré paie sa valeur, comme aujourd'hui |
| `on_a_new_photo_has_no_decraft_value` | Allumé : une nouvelle photo n'a pas de `decraftValue` (absente du JSON) ; un doublon ×1 en a une |
| `on_the_draws_still_verify` | Allumé puis éteint : après révélation de la graine, les 20 tirages se vérifient (les shards ne font pas partie de la preuve) |

## `exclude_hidden.rs`, une photo masquée ou retirée n'est plus tirée (flag `excludeHiddenFromDraws`)

**Fonctionnalité.** Flag allumé (éteint par défaut), `fulfill_in_tx` écarte du tirage de la rareté obtenue toute photo
masquée par la modération (`hiddenAt`) ou sous retrait d'urgence actif, et l'inscrit sur l'ouverture
(`excludedPhotoIds`) pour que la vérification rejoue le même lot. La rareté est tirée avec les chances publiées,
inchangées. Une rareté atteignable sans plus aucune photo ferme le tirage (CASE_UNAVAILABLE, rien de débité). La
complétion n'exige plus les photos écartées et une photo bonus masquée n'est pas offerte. Éteint : rien ne change.

**Méthode.** Photo n°1 masquée, n°2 sous retrait (sans `hiddenAt`, pour vérifier que le retrait suffit) ; caisse « tout
Commun » et autres Communes possédées, donc sans le flag la règle anti-doublon tire n°1 ou n°2. Mêmes cas que
`src/server/draw-hidden.test.ts` (parrainage, abonnement et série passent par le même `fulfill_in_tx`).

| Test | Comportement attendu |
|---|---|
| `off_a_hidden_or_taken_down_photo_is_still_drawn_and_nothing_is_recorded` | Éteint : les deux premiers tirages donnent n°1 et n°2, aucune ouverture n'inscrit de photo écartée |
| `on_paid_and_crafted_draws_leave_them_out_and_record_them` | Allumé : ×10 payé et craft ne donnent jamais n°1 ni n°2 ; chaque ouverture inscrit [n°1, n°2] |
| `on_the_draws_still_verify_and_a_tampered_record_does_not` | Allumé : les 20 tirages se vérifient ; une ouverture qui prétend avoir écarté sa propre photo ne se vérifie plus |
| `the_empty_rarities_are_those_the_draw_can_reach` | `reachable` / `empty_rarities` : rareté avec un taux, ou la plus haute tant que sa pity peut la forcer |
| `on_a_rarity_left_without_photos_closes_the_drop_without_charging_anything` | Légendaire unique masquée : éteint, l'achat passe ; allumé, achat et craft refusés (solde intact, aucune ouverture), la collection ne propose plus la caisse ; rétablie, ×10 normal |
| `on_completion_no_longer_needs_the_photos_left_out_and_a_hidden_bonus_is_not_granted` | Allumé : complétion sans n°1 ni n°2, bonus masqué non offert, collection 16/16 |

## `craft.rs`, ouvrir une caisse avec des shards

**Fonctionnalité.** Les doublons rapportent des shards de leur collection. Les shards permettent d'ouvrir gratuitement
une caisse de cette collection (le « craft ») pour 10 doublons moyens. C'est une ouverture normale (même tirage, même
pity, même journal), enregistrée comme un achat gratuit avec le fournisseur `shards` ; les shards sont débités dans la
même transaction. Les contrôles d'un achat s'appliquent, le craft est idempotent par clé, et il ne compte jamais comme
une dépense.

| Test | Comportement attendu |
|---|---|
| `costs_ten_average_duplicates_of_the_case` | Le craft de la caisse démo coûte 46 shards |
| `refuses_without_enough_shards_and_leaves_no_trace` | Un shard de moins : `INSUFFICIENT_SHARDS`, solde intact, aucun achat ni aucune ouverture laissés en base |
| `debits_the_cost_and_deals_one_normal_opening_recorded_as_a_free_shards_purchase` | 1 ouverture ; solde = avant − 46 + shards de ce tirage ; achat `shards` à 0 € `FULFILLED` ; une ligne `CRAFT` au journal |
| `is_idempotent_per_key_a_replay_returns_the_same_draw_without_spending_again` | Rejouer avec la même clé renvoie le même tirage sans redépenser |
| `a_key_already_used_by_a_paid_purchase_is_a_conflict` | Une clé déjà utilisée par un achat payé : `IDEMPOTENCY_CONFLICT` |
| `simultaneous_crafts_with_shards_for_only_one_exactly_one_goes_through` | 2 crafts simultanés, assez de shards pour un seul : exactement 1 ouverture, l'autre reçoit `INSUFFICIENT_SHARDS` |
| `does_not_count_towards_the_weekly_spending_limit` | Un craft compte pour 0 € dans la dépense hebdomadaire |
| `advances_the_pity_counters_like_any_other_opening` | Le craft fait avancer la pity comme une ouverture payée |
| `refuses_an_unavailable_case_and_the_creators_own_case` | Caisse hors vente : `CASE_UNAVAILABLE` ; sa propre caisse : `OWN_CASE` |
| `requires_a_verified_age_a_client_seed_and_no_self_exclusion` | Mêmes contrôles qu'un achat : `AGE_NOT_VERIFIED`, `CLIENT_SEED_REQUIRED`, `SELF_EXCLUDED` |
| `completing_the_series_by_a_crafted_opening_grants_the_bonus_photo_only_once` | Avec tout sauf le légendaire et la pity dure forcée, le craft complète la collection : photo bonus donnée (source `REWARD`) une seule fois ; le rejeu de ce craft indique toujours la complétion |

## `decraft.rs`, transformer les copies en trop en shards

**Fonctionnalité.** Un membre transforme ses copies en trop en shards de leur collection, chaque copie valant ce que
rapporte un doublon de sa rareté. La dernière copie reste toujours, pour que la progression ne recule jamais (complétion,
tirage anti-doublon). Les photos bonus et celles d'une collection en brouillon ne se décraftent pas. Une demande est
appliquée en entier ou pas du tout.

| Test | Comportement attendu |
|---|---|
| `turns_spare_copies_into_shards_of_their_rarity_logged_per_photo` | 2 communes (1 shard chacune) + 1 légendaire (100) = 102 shards ; copies restantes renvoyées ; une ligne `DECRAFT` par photo |
| `adds_repeated_entries_of_the_same_photo_together` | Deux entrées pour la même photo s'additionnent : 3 − 1 − 1 = 1 copie restante |
| `always_leaves_the_last_copy_and_decrafts_nothing_when_one_item_cant_go` | Décrafter toutes les copies est refusé ; si un seul élément de la demande est impossible, rien n'est décrafté |
| `refuses_photos_the_member_doesnt_own_bonus_photos_and_bad_counts` | Photo non possédée, bonus ou inconnue : `NOT_DECRAFTABLE` ; demande vide, 0 copie ou plus de 200 : `INVALID_QUANTITY` |
| `refuses_photos_of_a_draft_series` | Photos d'une collection repassée en brouillon : refusées |
| `never_decrafts_more_than_the_spares_when_requests_race` | 3 décrafts simultanés d'une copie sur 3 copies : 2 passent, 1 copie reste, 2 shards gagnés |
| `the_collection_gives_each_raritys_decraft_value` | La collection affiche la valeur de décraft par rareté : 1, 3, 10, 30, 100 |

## `collection.rs`, la vue collection d'un membre

**Fonctionnalité.** La page collection montre toutes les photos, mais ne donne l'image que des photos possédées (et
non masquées par un modérateur). Elle affiche aussi le solde de shards, la complétion, la valeur de décraft par rareté
et les caisses crafables (jamais celles du créateur lui-même), ainsi que les mêmes caisses à acheter directement depuis la
collection (`buyCases` : nom, prix ×1 et ×10 ; même règle que le craft). À prix égal, les caisses sont triées par slug.

| Test | Comportement attendu |
|---|---|
| `shows_every_photo_but_only_gives_images_of_owned_ones` | 19 photos listées (18 + bonus), 1 possédée sur 18 : seule celle-ci a une URL d'image et de miniature |
| `a_hidden_photo_is_marked_removed_and_never_served` | Une photo masquée par un modérateur est marquée retirée, et son image n'est plus donnée, même à son propriétaire |
| `lists_the_craftable_cases_except_for_the_creator` | Le fan voit la caisse crafable pour 46 ; le créateur ne voit aucune caisse crafable dans sa propre collection |
| `lists_the_buyable_cases_with_their_prices` | Caisses à acheter : seulement les actives, de la moins chère à la plus chère, avec leurs prix (299/2690, 500/4500) ; mêmes caisses que le craft |
| `cases_at_the_same_price_are_ordered_by_slug` | Deux caisses au même prix : triées par slug, dans la liste à acheter comme dans la liste à crafter |
| `no_buyable_case_for_the_creator_off_live_or_inactive_creator` | Aucune caisse à acheter pour le créateur, ni pour une collection archivée ou suspendue (en revue : la collection elle-même est introuvable), ni quand le créateur est désactivé |
| `reports_the_shard_balance_and_the_completion` | Après un ×10 : même solde de shards, autant de photos possédées que de nouveaux tirages |
| `a_draft_or_unknown_series_is_not_found` | Collection inconnue ou en brouillon : `NOT_FOUND` |
| `a_collection_in_review_is_only_for_its_creator` | Audit d'autorisation : collection en revue → `NOT_FOUND` pour un autre membre ; son créateur la voit |

## `fairness.rs`, le tirage vérifiable de bout en bout

**Fonctionnalité.** Le membre voit le hash de sa graine serveur active, choisit sa graine client ensuite, et peut
changer de graine (rotation). La graine est alors révélée, une nouvelle est créée, et toutes les ouvertures faites avec
l'ancienne sont recalculées (rareté ET photo, crafts compris). Une falsification du journal est détectée. La graine
active n'est jamais stockée en clair (elle est dérivée du sel et de la clé maître), et la rotation est refusée pendant
un achat en cours.

**Méthode.** Vraies ouvertures, puis rotation et vérification. Pour simuler une falsification, le trigger append-only
est désactivé le temps d'un UPDATE, comme dans le test TypeScript.

| Test | Comportement attendu |
|---|---|
| `rotation_reveals_the_seed_and_all_draws_verify` | 20 ouvertures avec deux graines client : la rotation révèle la graine dont le hash était publié, les 20 tirages se vérifient, une nouvelle graine est active et les nonces repartent à 0 |
| `the_active_seed_is_never_in_plain_text_in_the_database_it_is_after_reveal` | Graine active : colonne vide, seul le sel (64 caractères) est stocké ; après rotation, la graine est stockée et correspond au hash publié |
| `the_client_seed_is_chosen_after_the_hash_rejected_until_set_cleared_by_rotation` | La rotation efface la graine client : les achats sont refusés jusqu'à ce que le membre en choisisse une nouvelle |
| `refuses_rotation_while_a_purchase_is_in_progress` | Un achat `PENDING` bloque la rotation : `ROTATION_BLOCKED` |
| `verification_covers_openings_crafted_with_shards_between_purchases` | Les crafts faits entre deux achats sont vérifiés aussi : 22 ouvertures, aucun écart |
| `detects_a_tampered_photo_in_the_draw_log` | Remplacer la photo d'un tirage par une autre de même rareté est détecté |
| `detects_a_tampered_rarity_in_the_draw_log` | Changer la rareté d'un tirage est détecté, avec la rareté attendue et la rareté stockée |
| `rejects_an_invalid_client_seed` | Graine client : 1 à 64 caractères A-Z a-z 0-9 _ - (`INVALID_CLIENT_SEED` sinon) |
| `an_active_seed_or_someone_elses_seed_can_not_be_verified` | Graine encore active : `SEED_NOT_REVEALED` ; graine d'un autre membre : `NOT_FOUND` |

## `guards.rs`, les interrupteurs et le rate limit

**Fonctionnalité.** Les admins peuvent couper une fonctionnalité à chaud (flags de la table `FeatureFlag`, actifs par
défaut, mis en cache 3 s). Les rate limits sont comptés en base : ils tiennent entre plusieurs instances et plusieurs
services, et restent exacts en concurrence (verrou consultatif par clé).

| Test | Comportement attendu |
|---|---|
| `flags_default_to_on_and_follow_the_database` | Sans ligne en base, un flag est actif ; coupé en base, `require` renvoie `FEATURE_DISABLED` ; les autres flags ne bougent pas |
| `rate_limit_refuses_beyond_the_maximum_within_the_window` | 3 appels autorisés par minute : le 4ᵉ reçoit `RATE_LIMITED` ; une autre clé est indépendante ; les appels sortis de la fenêtre ne comptent plus |
| `rate_limit_holds_under_concurrency` | 10 appels simultanés sur une limite de 4 : exactement 4 passent |

## `golden.rs`, factures, TVA et cotes identiques à Node

**Fonctionnalité.** Une facture est un document légal : le service Rust doit imprimer les mêmes montants, taux de TVA,
dates et textes que Node (en anglais et en français), découper un prix TTC en HT + TVA de la même façon, lire
`VAT_RATE_BPS` de la même façon, calculer la même part créateur (hors TVA et hors frais du prestataire de paiement,
`PSP_FEE_*` lus de la même façon), déclencher les mêmes alertes de dépense et publier les mêmes cotes « consolidées »
(pity comprise) sur les pages des caisses.

**Méthode.** `tests/golden/economy.json` est produit **par le code TypeScript lui-même**
(`TZ=UTC npx tsx rust/tools/economy-golden.ts` depuis la racine) ; toutes les valeurs sont comparées à l'identique,
nombres à virgule compris.

| Test | Comportement attendu |
|---|---|
| `amounts_rates_and_dates_are_formatted_like_intl` | 68 valeurs : montants (`€2.99` / `2,99 €` avec les espaces insécables français), taux (`5.5` / `5,5`), dates longues (`October 18, 2026` / `18 octobre 2026`), comme `Intl` |
| `vat_splits_like_node` | 72 découpages HT + TVA identiques à `splitVat` (6 taux × 12 prix) |
| `the_vat_rate_variable_is_read_like_node` | `VAT_RATE_BPS` lu comme `Number(env)` : entier de 0 à 3000 (espaces, `5.0`, `0x10`, `1e3` compris), sinon 20 % |
| `the_creator_share_is_computed_like_node` | 480 parts créateur identiques à `creatorShareCents` (4 réglages TVA/frais × 12 montants × avec ou sans HT de facture × 5 parts), frais PSP compris |
| `the_psp_fee_variables_are_read_like_node` | `PSP_FEE_FIXED_CENTS` (0 à 1000) et `PSP_FEE_BPS` (0 à 2000) lus comme `Number(env)`, sinon 0 |
| `spending_alert_levels_match` | HIGH_SPEND dès 100 € sans limite, NEAR_LIMIT dès 80 % de la limite, LIMIT_REACHED à la limite, rien si la limite est en pause |
| `invoice_pages_are_identical` | 8 pages de facture identiques caractère par caractère (en/fr, bandeau brouillon tant que le vendeur contient `[`, échappement HTML, gros montants) |
| `consolidated_odds_match` | Cotes consolidées (300 000 tirages simulés) identiques : taux, moyenne d'ouvertures par légendaire, histogramme, pity active ou non |

## `revenue_share.rs`, la part du créateur hors TVA et hors frais

**Fonctionnalité.** Les conditions créateurs versent `revenueShareBps` du prix payé « hors taxes et hors frais du
prestataire de paiement », arrondi vers le bas, achat par achat : part = ⌊(TTC − TVA − frais PSP) × bps / 10 000⌋. La
TVA est celle de la facture quand il y en a une (`Invoice.netCents`), sinon le découpage au taux courant. Jusqu'en
décembre 2026, elle était prise sur le prix TTC.

**Méthode.** Fonctions pures, sans base ; les chiffres sont ceux de `src/lib/revenue-share.test.ts`.

| Test | Comportement attendu |
|---|---|
| `one_case_at_2_99` | ×1 à 2,99 € et 80 % : 1,99 € (avant : 2,39 €) |
| `a_bundle_at_26_90` | ×10 à 26,90 € : 17,93 € (avant : 21,52 €) |
| `a_non_default_share` | 4,99 € à 70 % : 2,91 € (avant : 3,49 €) |
| `takes_the_invoiced_vat` | Facture à 5,5 % (HT 2,83 €) : 2,26 €, comme sans facture au taux de 5,5 % |
| `takes_the_psp_fee_off` | Frais de 0,25 € + 1,4 % : 0,29 € sur 2,99 €, part 1,76 € ; 17,43 € sur 26,90 € |
| `never_negative` | Frais plus grands que le HT : 0 ; rien sur un montant nul |
| `a_dashboard_total` | 2 × 2,99 € + 26,90 € : 21,91 € (avant : 26,30 €), somme des parts achat par achat |
| `reads_the_settings` | `VAT_RATE_BPS`, `PSP_FEE_FIXED_CENTS`, `PSP_FEE_BPS` ; aucun frais par défaut |

## `invoices.rs`, les factures des achats payés

**Fonctionnalité.** Chaque achat payé et distribué reçoit exactement une facture, numérotée par année sans trou
(`OC-2026-000001`, compteur incrémenté dans la même transaction), avec la TVA séparée (20 % sauf `VAT_RATE_BPS`), les
coordonnées du vendeur figées à l'émission et une courte référence client. Les ouvertures gratuites (shards,
abonnement, série, parrainage) n'en ont pas. Un membre ne voit que ses factures, qu'il peut chercher et paginer.

**Méthode.** De vrais achats payés avec le fournisseur mock : la confirmation du paiement émet la facture
(`afterPayment`) et `issue_invoice` la renvoie ensuite. Le reçu par e-mail est testé dans `receipt.rs`.

| Test | Comportement attendu |
|---|---|
| `numbers_invoices_without_gaps_splits_the_vat_and_issues_one_per_purchase` | 000001 puis 000002, HT + TVA = TTC (2,99 € = 2,49 + 0,50), réémettre renvoie la même facture, liste de la plus récente à la plus ancienne |
| `an_invoice_records_the_purchase_and_the_seller_at_issue_time` | Description « série · caisse », quantité, fournisseur, devise, 8 derniers caractères de l'id en majuscules, vendeur de `COMPANY` dans l'ordre des clés |
| `simultaneous_issues_of_one_purchase_give_one_invoice` | 4 émissions simultanées du même achat : une seule facture |
| `simultaneous_issues_of_different_purchases_keep_the_sequence_gapless` | 5 émissions simultanées d'achats différents : numéros 1 à 5, sans doublon ni trou |
| `free_and_unfulfilled_purchases_have_no_invoice` | Achat non distribué, fournisseurs gratuits (shards, free, referral) : pas de facture, aucun numéro consommé |
| `an_unknown_purchase_is_an_internal_error` | Achat inconnu : erreur interne (500), comme `findUniqueOrThrow` |
| `a_subscription_period_names_its_plan` | Une période d'abonnement est facturée « formule · série · caisse » |
| `the_vat_rate_comes_from_the_environment` | `VAT_RATE_BPS=550` : 26,90 € = 25,50 + 1,40 |
| `invoices_can_be_searched_and_paged` | Ordre croissant, recherche par numéro sans casse, montants min/max, dates, pages, taille de page bornée à 5–100 ; `%` et `_` agissent comme jokers (comme le `contains` de Prisma) |
| `an_invoice_is_private_to_its_customer_and_escapes_what_it_prints` | Un autre membre n'obtient rien ; la page échappe le HTML et suit la langue (« Total TTC ») |

## `stats.rs`, les cotes publiées et l'état personnel sur une caisse

**Fonctionnalité.** La page d'une caisse montre, sans aucune donnée personnelle, les taux annoncés, consolidés et
observés, la moyenne et la répartition du nombre d'ouvertures pour un légendaire (attendue et observée), et un fil anonyme
des derniers tirages des deux raretés les plus hautes. Un membre connecté voit aussi sa pity, sa prochaine chance de
légendaire, sa dépense de la semaine et son alerte, et son auto-exclusion.

| Test | Comportement attendu |
|---|---|
| `aggregates_draws_without_personal_data` | Après un ×10 : 10 ouvertures réparties, légendaire consolidé ~1,8 %, aucun id de membre (test TS « public stats ») |
| `the_stats_have_the_shape_of_the_case_page` | Champs et valeurs de la page : pity telle que configurée, taux observé `null` sans ouverture, histogramme attendu de 18 tranches de 5 jusqu'à 90 |
| `observed_legendaries_fill_the_histogram_and_the_highlights` | Un légendaire à la 90ᵉ ouverture remplit la tranche 86–90 (part 1) et apparaît dans le fil avec sa photo |
| `highlights_keep_the_two_rarest_tiers_newest_first_ten_at_most` | Le fil ne garde qu'Épique et Légendaire, du plus récent au plus ancien, 10 au plus |
| `without_pity_there_is_no_maximum_nor_histogram` | Pity désactivée : ni maximum, ni moyenne, ni histogrammes |
| `an_unknown_case_is_not_found` | Caisse inconnue : `NOT_FOUND` |
| `drafts_and_cases_in_review_are_not_public` | Audit d'autorisation : brouillon → `NOT_FOUND` pour tous (comme la page) ; en revue → `NOT_FOUND` hors créateur et modérateurs |
| `the_histogram_buckets_gaps_by_five` | Tranches de 5 (la dernière plus courte), parts pondérées, écart au-delà du max dans la dernière tranche |
| `a_fresh_member_starts_with_empty_counters` | Nouveau membre : légendaire garanti dans 90, Rare+ dans 10, 1 %, pas de pity souple, rien dépensé |
| `soft_pity_shows_in_the_member_state` | 80 ouvertures sans légendaire : garanti dans 10, chance 37 %, pity souple active |
| `spending_limit_alert_and_exclusion_show_in_the_member_state` | 26,90 € sous 30 € : NEAR_LIMIT ; une hausse arrivée à échéance est appliquée ; une exclusion future est montrée, une passée non |

## `trades.rs`, les échanges de copies en trop

**Fonctionnalité.** Les membres échangent leurs doublons, photo contre photo, jamais d'argent ni de shards. Seules les
copies en trop bougent, chaque côté donne quelque chose (5 photos maximum), les photos bonus, retirées ou d'une
collection non publique ne s'échangent pas. Les deux membres doivent avoir activé l'échange, être majeurs vérifiés (flag
`ageVerification`), ni bannis ni supprimés, et ne pas s'être bloqués. Une offre expire après 7 jours, 10 offres au plus
en attente, et tout est revérifié atomiquement à l'acceptation : tout passe ou rien (l'offre est alors close
UNAVAILABLE). Une photo reçue peut compléter une collection.

**Méthode.** Collection démo, membres créés en SQL, copies données en SQL. Un bannissement et une suppression de compte
sont reproduits comme les services modération et identité le font pour les échanges (`bannedAt` / `deletedAt` +
`close_open_trades` dans la même transaction). Les courses sont de vraies tâches concurrentes. Le test TS « export des
données » relève de l'identité.

| Test | Comportement attendu |
|---|---|
| `swaps_spare_copies_both_ways_in_one_go` | Offre à « BOB », visible et disponible chez Bob de son point de vue, acceptation : 2/1/1/1 copies, source TRADE, historique ACCEPTED, pas de seconde acceptation |
| `only_moves_spare_copies_needs_something_on_both_sides_and_caps_each_side` | Dernière copie de l'un ou l'autre : TRADE_UNAVAILABLE ; rien à prendre, même photo des deux côtés, 6 photos : INVALID_INPUT ; à soi-même : NOT_FOUND |
| `never_takes_a_members_last_copy_even_when_two_offers_race_for_the_same_spare` | Deux acceptations simultanées pour la même copie en trop : une seule passe, l'autre est UNAVAILABLE sans rien déplacer |
| `requires_both_members_to_opt_in_and_opting_out_withdraws_open_offers` | Sans activation : TRADING_OPT_IN_REQUIRED / NOT_FOUND ; désactiver retire les offres ouvertes (CANCELLED) |
| `refuses_members_who_blocked_each_other_and_closes_offers_on_a_ban_or_an_account_deletion` | Blocage : NOT_FOUND ; bannissement et suppression retirent les offres |
| `lets_the_sender_cancel_and_the_recipient_decline_nobody_else` | Seul l'envoyeur annule, seul le destinataire refuse ou accepte |
| `treats_an_offer_past_its_date_as_expired` | Passé sa date : pas d'acceptation, EXPIRED dans l'historique, plus comptée en attente |
| `closes_the_offer_as_unavailable_when_a_photo_was_taken_down_meanwhile` | Photo retirée entre-temps : non disponible, acceptation refusée, rien déplacé, offre UNAVAILABLE |
| `limits_how_many_offers_can_wait_for_an_answer` | La 11ᵉ offre en attente : « You already have 10 offers waiting for an answer. » |
| `completes_a_collection_when_the_last_missing_photo_arrives_by_trade` | La dernière photo manquante arrive par échange : collection complétée, photo bonus donnée |
| `finds_partners_with_spares_of_what_i_miss_and_never_shows_blocked_or_non_trading_members` | Seul Bob est partenaire (Carol n'échange pas) ; après blocage, personne ; Carol doit d'abord activer |
| `opting_in_needs_a_verified_age_and_is_idempotent` | Activer exige l'âge vérifié (sauf flag coupé), garde la première date ; désactiver deux fois ne fait rien |
| `closing_open_trades_cancels_only_pending_offers_of_the_member` | Seules les offres en attente (envoyées et reçues) du membre sont annulées |
| `the_recipient_must_be_an_active_trader` | Destinataire trouvé sans casse et sans espaces ; inconnu, banni, supprimé, non activé, non vérifié : même NOT_FOUND |
| `only_tradable_photos_can_be_offered` | Bonus, collection suspendue : refusés ; collection archivée : acceptée |
| `repeated_photos_count_once` | Une photo répétée sur un côté compte une fois |
| `spare_checks_say_which_side_is_missing` | Messages distincts selon le côté qui n'a plus de copie en trop |
| `offers_and_accepts_are_rate_limited` | 30 offres par heure (vérifié après les autres contrôles), 50 acceptations par jour |
| `accepting_checks_the_sender_again` | Envoyeur plus vérifié ou blocage après l'offre : « This member isn't trading anymore. », offre UNAVAILABLE |
| `accepting_checks_the_photos_and_the_spares_again` | Collection suspendue ou copie en trop disparue : refus, offre UNAVAILABLE, rien déplacé |
| `only_a_trader_can_accept` | Destinataire désactivé : TRADING_OPT_IN_REQUIRED ; inconnu : UNAUTHENTICATED |
| `completion_is_counted_for_the_recipient_only` | `completedSeries` ne compte que les collections complétées par le destinataire |
| `an_expired_offer_can_still_be_declined_but_not_twice` | Une offre en attente expirée peut encore être refusée (seule l'acceptation vérifie la date), pas deux fois |
| `the_trading_page_shows_offers_from_my_point_of_view` | Côté envoyeur : dans `sent`, dates ISO à 7 jours d'écart, `give`/`get` de son point de vue, images des photos possédées |
| `the_trading_page_says_whether_i_can_trade` | `canTrade` faux sans âge vérifié (flag actif), vrai flag coupé |
| `the_history_keeps_thirty_offers` | L'historique garde les 30 offres closes les plus récentes |
| `the_badge_ignores_offers_from_banned_or_deleted_senders` | Le badge ignore les offres d'un envoyeur banni ou supprimé |
| `partners_are_ranked_by_how_well_they_match` | Classement : le plus de ce qui me manque, puis le plus de mes copies qui leur manquent, puis le pseudo ; sans copie en trop, absent |
| `partners_only_cover_tradable_collections_and_photos` | Collection inconnue, brouillon, suspendue, en revue : NOT_FOUND ; archivée : OK ; bonus et photos retirées jamais proposées |
| `partners_are_active_traders_only` | Bannis, supprimés, non vérifiés (flag actif) exclus ; flag coupé, non vérifiés inclus |
| `usernames_sort_like_locale_compare` | Tri des pseudos comme `localeCompare` : sans casse d'abord, ponctuation < chiffres < lettres |
| `a_photo_waiting_for_review_is_not_tradable` | Une photo en attente de validation ne s'échange pas : l'offre est refusée (« One of these photos can't be traded. ») et elle n'apparaît pas dans la recherche de partenaires |
| `on_a_credited_foil_traded_to_a_member_without_a_foil_is_paid_once` | Flag `shardsOnDecraftOnly` allumé : Alice a 2 foils dont une créditée au tirage (`creditedCopies` 1), elle en donne une à Bob qui n'a qu'une copie normale ; le compteur suit la foil (Alice 1/1/0, Bob 2/1/1), la collection de Bob affiche `paidSpares` 1, son décraft rapporte 0 : payée une seule fois en tout, journal = solde |
| `off_the_same_trade_and_decraft_pay_as_today` | Flag éteint : même échange, pas de `paidSpares`, le décraft de Bob paie la valeur comme aujourd'hui |
| `on_regular_copies_and_uncredited_foils_keep_paying_once_traded` | Allumé : une copie normale échangée (le crédité reste chez Alice), et une foil jamais créditée, paient toujours leur valeur au décraft chez le receveur |
| `on_trading_a_credited_foil_back_and_forth_never_pays_it_again` | Allumé : la foil créditée fait 3 allers-retours puis repart ; ni Alice ni Bob n'en tirent d'éclats, total payé = le crédit du tirage |
| `how_the_credited_copies_follow_the_copies_that_leave_a_holding` | `credited_left` / `paid_spares` : une foil échangée emporte d'abord un exemplaire crédité, une copie normale qui part prend d'abord un non payé, la copie gardée n'est jamais créditée |

## `test_budget.rs`, le budget d'argent fictif de la bêta

**Fonctionnalité.** Avec `TEST_BUDGET=1`, les achats « mock » sont payés sur un budget accordé par le super admin sur
demande justifiée (1 € à 1 000 €, 10 à 500 caractères, une demande en attente à la fois). Le super admin accepte (montant
crédité) ou refuse, définitivement, avec une note facultative. Sans la variable, le budget n'existe pas. En production, le
mock n'est accepté que comme argent fictif, sans facture, reçu ni alerte.

| Test | Comportement attendu |
|---|---|
| `stays_unlimited_when_the_flag_is_off` | Sans TEST_BUDGET : achat mock accepté, `{ enabled: false }`, demande NOT_FOUND |
| `refuses_a_mock_purchase_without_budget_then_pays_from_the_approved_budget` | Sans budget : 402 ; une seule demande en attente ; acceptée : 50 € crédités, plus de seconde décision, l'achat est débité |
| `validates_the_request_and_credits_nothing_on_refusal` | Justification trop courte ou montant trop grand : INVALID_INPUT ; refus : rien crédité, REJECTED avec la note |
| `doesnt_touch_the_budget_for_other_providers` | Un autre fournisseur ne touche pas au budget |
| `only_the_super_admin_decides_not_another_admin` | Un ADMIN sans être SUPER_ADMIN_EMAIL : NOT_FOUND ; l'adresse configurée : acceptée |
| `only_accepts_the_mock_provider_with_test_budget_in_production` | En production, le mock n'existe qu'avec TEST_BUDGET=1 |
| `accepts_the_mock_provider_with_unlimited_play_money_without_charging_any_budget` | `TEST_BUDGET=unlimited` en production : caisse ouverte, aucun budget débité |
| `opens_the_case_without_an_invoice_receipt_or_spending_alert` | Argent fictif en production : caisse ouverte, ni facture ni e-mail |
| `the_request_bounds` | 99, 100 001 et 150,5 centimes refusés ; justification coupée de ses espaces, 10 à 500 caractères ; 100 et 100 000 acceptés |
| `two_simultaneous_requests_record_one` | Deux demandes simultanées : une seule enregistrée |
| `two_simultaneous_decisions_credit_once` | Deux acceptations simultanées : créditée une fois |
| `deciding_records_the_note_and_the_date` | Demande inconnue : NOT_FOUND ; note coupée de ses espaces et à 300 caractères, vide = aucune ; date de décision enregistrée |
| `the_member_sees_their_twenty_latest_requests` | Le membre voit ses 20 dernières demandes, de la plus récente, dates ISO |
| `the_admin_list_filters_by_status_and_shows_the_requester` | Liste admin par statut : en attente de la plus ancienne, décidées de la plus récente, avec pseudo, e-mail et solde ; compteur d'attente |
| `a_request_emails_the_moderators` | Une demande de budget prévient les modérateurs en tâche de fond (`review-alerts.test.ts`) : type BUDGET_REQUESTED, membre et montant (`25,00 €`) dans l'objet, justification citée, lien vers l'onglet budgets |

## `receipt.rs`, le reçu et la suite d'un paiement

**Fonctionnalité.** Une fois le paiement validé, trois choses suivent, dans l'ordre : la facture est émise, le reçu (la
facture sur un support durable, L.221-13) est envoyé dans la langue du membre, et l'alerte de dépense est vérifiée. Rien
de cela ne peut bloquer ni annuler le paiement : la confirmation les attend 5 secondes au plus et leurs échecs sont
seulement journalisés. Le reçu part au plus une fois par achat, même si le webhook est rejoué ou arrive deux fois en même
temps ; si le serveur d'e-mails échoue, l'achat est libéré pour pouvoir renvoyer le reçu. Les ouvertures gratuites et
l'argent fictif n'ont rien de tout cela.

**Méthode.** Un serveur d'e-mails en panne est une seconde plateforme sur la même base dont le transport est
`MailTransport::Failing`.

| Test | Comportement attendu |
|---|---|
| `emails_the_receipt_once_even_when_the_webhook_is_replayed` | ×10 confirmé deux fois puis reçu redemandé : un seul e-mail, à l'acheteur, facture OC-…-000001, lignes de TVA, « Quantity: 10 », droit de rétractation |
| `is_written_in_the_users_language` | Membre francophone : « droit de rétractation », « Total HT » |
| `is_sent_again_if_the_mail_server_failed_the_first_time` | Serveur en panne : le paiement réussit, la facture existe, l'échec est au journal, l'achat est libéré ; renvoyé ensuite avec succès |
| `simultaneous_webhooks_send_one_receipt` | Deux confirmations simultanées : un seul reçu, une seule facture |
| `a_failing_receipt_returns_its_error_and_releases_the_purchase` | Appelé directement, un reçu en échec renvoie l'erreur et libère l'achat |
| `no_receipt_for_unfulfilled_or_free_purchases` | Achat non distribué ou fournisseur gratuit : rien n'est réservé ni envoyé |
| `a_crafted_case_gets_no_invoice_nor_email` | Une caisse craftée avec des shards : ni facture ni e-mail |
| `after_payment_ignores_an_unknown_purchase` | Achat inconnu : rien, pas d'erreur |
| `the_receipt_links_the_invoice` | Le reçu donne le lien de la page de la facture |

## `spend_alerts.rs`, les alertes de dépense par e-mail

**Fonctionnalité.** Après chaque paiement, le membre reçoit un e-mail quand sa dépense des 7 derniers jours franchit un
seuil : 80 % de sa limite (NEAR_LIMIT), la limite (LIMIT_REACHED), ou 100 € sans limite (HIGH_SPEND). Chaque niveau part
au plus une fois par 7 jours, seulement si le membre garde les alertes, jamais à un compte supprimé, et une hausse de
limite arrivée à échéance est appliquée d'abord.

| Test | Comportement attendu |
|---|---|
| `warns_at_80_percent_of_the_limit_then_when_it_is_reached` | 70 % : rien ; 80 % : NEAR_LIMIT ; 100 % : LIMIT_REACHED |
| `warns_about_high_spending_without_a_limit_and_ignores_a_paused_account` | Sans limite, 99,99 € : rien, 100 € : HIGH_SPEND ; limite 0 : rien |
| `emails_once_per_level_and_week_and_not_when_alerts_are_off` | Limite de deux caisses : rien à 50 %, un e-mail « reached » à 100 %, pas de second dans la semaine, rien alertes coupées |
| `near_the_limit_one_warning_is_sent` | 3 caisses sous 10 € : un NEAR_LIMIT (« close to your weekly limit ») au journal |
| `each_level_is_sent_once_in_the_week` | NEAR_LIMIT puis LIMIT_REACHED dans la même semaine : deux e-mails |
| `high_spending_without_a_limit_is_reported` | 4 lots sans limite (107,60 €) : un HIGH_SPEND (« have not set a spending limit ») |
| `the_same_level_is_sent_again_after_seven_days` | Le même niveau repart quand le précédent a plus de 7 jours |
| `deleted_accounts_get_nothing_and_due_limits_apply_first` | Hausse de limite échue appliquée avant le calcul ; compte supprimé ou inconnu : rien |
| `the_alert_is_in_the_members_language` | L'alerte est dans la langue du membre |
| `turning_alerts_off_needs_an_account` | Couper les alertes d'un compte inconnu : erreur interne |

## `subscription_payment.rs`, le paiement d'une période d'abonnement

**Fonctionnalité.** Un abonnement est facturé par période (un achat de type SUBSCRIPTION). Une fois payée, l'abonnement
devient ACTIVE, passe à sa période suivante et reçoit les caisses de la période. Un renouvellement suit la période
précédente ; la première période, un abonnement terminé, ou un renouvellement en retard de plus d'une période entière
(les périodes manquées ne sont jamais facturées après coup) commence maintenant. La confirmation est idempotente. Une
formule gratuite est confirmée tout de suite, quel que soit le fournisseur configuré, sans facture, reçu ni dépense.

**Méthode.** Formules, abonnements et périodes écrits en SQL (s'abonner et renouveler relèvent du service engagement) ;
horloge figée (`p.clock`) pour comparer les dates exactement.

| Test | Comportement attendu |
|---|---|
| `charges_the_first_period_activates_the_subscription_and_credits_its_cases` | 4,99 € pour 2 caisses par semaine : ACTIVE, 2 crédits, période de 7 jours à partir de maintenant, facture nommant la formule, reçu, 4,99 € de dépense, aucun tirage |
| `a_replayed_payment_credits_nothing_more` | Paiement rejoué : toujours 2 crédits, un seul reçu |
| `a_renewal_follows_on_from_the_previous_period_and_accumulates_credits` | Renouvellement : commence à la fin de la période précédente, crédits cumulés (4) |
| `missed_periods_are_not_billed_the_new_period_starts_now` | Formule quotidienne finie il y a 5 jours : la nouvelle période commence maintenant |
| `free_plans_credit_their_cases_without_payment_invoice_or_spending` | Formule gratuite, même avec `TEST_BUDGET=1` sans budget : ACTIVE, période à 0 € `free_<id>`, ni facture, ni e-mail, ni dépense |
| `free_plans_need_no_payment_provider` | Formule gratuite sans aucun fournisseur configuré : confirmée |
| `a_paid_period_needs_a_payment_provider` | Période payante sans fournisseur utilisable : PAYMENT_PROVIDER_UNAVAILABLE, rien crédité |
| `an_ended_subscription_starts_again_now` | Un abonnement terminé repayé commence maintenant et oublie sa fin |
| `the_late_renewal_boundary` | Exactement une période de retard : maintenant ; un peu moins : à la suite |
| `only_a_payable_subscription_period_is_confirmed` | Achat de caisses ou inconnu : NOT_FOUND ; FAILED : « Purchase is FAILED » ; déjà PAID : crédité sans toucher au paiement |
| `simultaneous_confirmations_credit_once` | Deux confirmations simultanées : créditée une fois |

## `jsnum.rs`, des nombres JSON écrits comme en JavaScript

**Fonctionnalité.** Les routes Node répondent avec `JSON.stringify` : un nombre entier n'a pas de partie décimale (`1`,
`0`), `NaN` et `Infinity` deviennent `null`. Les routes Rust écrivent de la même façon les nombres qu'elles calculent.

| Test | Comportement attendu |
|---|---|
| `integral_numbers_have_no_decimal_part` | 1,0 → `1`, 0 et -0 → `0`, 0,25 → `0.25`, 1e21 → `1e+21`, NaN et ∞ → `null` |
| `the_pity_configuration_is_written_like_zod_outputs_it` | La pity garde l'ordre de ses clés, `softStep` écrit comme en JS, `rareFrom` seulement s'il existe |
| `computed_numbers_of_the_case_pages_are_written_like_javascript` | Chance à la pity dure `1`, parts d'histogramme `1` et `0`, aucun `.0` dans les cotes |

## `pending_photos.rs`, les photos ajoutées après publication restent hors du jeu

**Fonctionnalité.** Une photo ajoutée à une collection publiée attend un modérateur (`Photo.pendingAt`). D'ici là, elle
n'est ni tirée, ni affichée dans la collection, ni comptée pour la complétion. Une fois validée, elle entre au tirage à
partir de sa validation (`Photo.releasedAt`), et la vérification du tirage ne la compte qu'à partir de ce moment : les
tirages d'avant restent vérifiables.

**Méthode.** La collection démo plus une photo commune insérée en SQL avec `pendingAt` ; la validation est simulée en
SQL (`pendingAt` vidé, `releasedAt` posé), exactement ce qu'écrit `approvePhoto`.

| Test | Comportement attendu |
|---|---|
| `a_pending_photo_is_never_drawn_nor_listed` | 50 ouvertures sans jamais la tirer ; la collection liste 19 photos (18 + bonus) sans elle |
| `completion_ignores_pending_photos` | Posséder les 18 photos publiées complète la collection malgré la photo en attente |
| `an_approved_photo_enters_the_draw` | Validée, elle est tirée (le fan a toutes les autres communes) et apparaît dans la collection |
| `draws_stay_verifiable_across_an_approval` | 20 tirages avant et 40 après la validation : la vérification de la graine ne trouve aucun écart |

# Partie HTTP : les fichiers `api_*.rs`

Ces tests vérifient le **contrat HTTP** des routes de l'économie : le service Rust doit pouvoir remplacer les routes Next
une par une, sans que le front ne voie de différence. On y contrôle les chemins, les en-têtes, la forme du JSON
(camelCase, champs lus par le front), les codes et statuts d'erreur, et **l'ordre des vérifications**, qui décide de
l'erreur qu'un client reçoit quand plusieurs s'appliquent.

### Comment marchent les tests HTTP

- `common::api::api_setup()` monte le vrai routeur (`economy::http::router()` avec les couches communes de `platform` : contrôle d'origine, erreurs traduites) sur une base vierge : collection démo, fan connecté avec la graine client
  « test-seed », `APP_URL=https://onlycase.fr`.
- Le cookie de session est envoyé au milieu d'autres cookies (`theme=dark; oc_session=…`), comme le ferait un
  navigateur. Chaque requête porte `Host: localhost:4001`.
- Les requêtes passent par toute la pile axum (routage, middleware d'origine, handlers, rendu des erreurs) via
  `tower::ServiceExt::oneshot`, sans ouvrir de socket.
- `common/api.rs` ne contient que ce harnais (`call(...)`, `.json()`, `.key()`, `.header()`, `error(code, message)`),
  aucune logique testée.

---

## `api_auth.rs`, seul un membre connecté accède à l'économie

**Fonctionnalité.** La session, c'est le cookie `oc_session` posé par la connexion Next ; seul son SHA-256 est stocké.
Une session compte si elle n'a pas expiré, que l'e-mail est vérifié et que le compte n'est pas banni. Une session
expirée est supprimée quand on la croise. Sans session valide, toutes les routes répondent 401 `UNAUTHENTICATED`, comme
`requireUser()` côté Node.

| Test | Comportement attendu |
|---|---|
| `every_route_needs_a_session` | Les 8 routes répondent 401 « Sign in to continue. » sans cookie |
| `a_valid_session_cookie_is_accepted_among_other_cookies` | Le cookie de session est trouvé parmi les autres cookies et accepté |
| `an_expired_session_an_unverified_email_or_a_ban_is_signed_out` | Session expirée, e-mail non vérifié, compte banni : 401 ; la session expirée est supprimée |
| `an_unknown_token_is_signed_out` | Un jeton inconnu n'ouvre pas de session |

## `api_open.rs`, `POST /api/cases/{slug}/open`

**Fonctionnalité.** Le corps est `{ "quantity": 1 | 10 }`, l'en-tête `Idempotency-Key` est obligatoire. Avec le
paiement mock, les tirages reviennent tout de suite (200) ; avec un vrai fournisseur, la réponse serait 202
`{ redirectUrl }`. Le JSON est celui que lit l'animation d'ouverture du front. Rejouer avec la même clé renvoie les
mêmes tirages.

| Test | Comportement attendu |
|---|---|
| `opening_x10_returns_the_draws_in_the_json_shape_of_the_front_end` | 200 avec `purchaseId`, `shardBalance`, `seriesCompleted`, `pity`, et pour chaque tirage `index`, `nonce`, `isNew`, `shardsGained`, `tier {key,label,color,level,index}`, `photo {id,number,title,imageUrl,kind}` |
| `replaying_an_opening_with_the_same_key_returns_the_same_draws` | Même clé deux fois : réponse identique ; même clé avec une autre quantité : 409 `IDEMPOTENCY_CONFLICT` |
| `opening_checks_its_header_and_body` | Sans clé : 409 « Missing Idempotency-Key header » ; quantité 3, chaîne, absente ou JSON invalide : 500 `INTERNAL` (comme Node) ; clé trop courte : 409 |
| `domain_errors_keep_their_status_and_message` | Une erreur métier garde son statut et son message (limite de dépense : 409) ; caisse inconnue : 404 |

## `api_craft.rs`, `POST /api/cases/{slug}/craft`

**Fonctionnalité.** Pas de corps, l'en-tête `Idempotency-Key` est obligatoire. La réponse contient le résultat de
l'ouverture et son `cost` en shards, au même niveau (aplati), comme l'attend le front.

| Test | Comportement attendu |
|---|---|
| `crafting_needs_shards_then_returns_the_draw_and_its_cost` | Sans shards : 409 `INSUFFICIENT_SHARDS` ; avec 100 shards : 200, 1 ouverture, `cost: 46` à côté de `purchaseId` |
| `crafting_requires_an_idempotency_key` | Sans clé : 409 « Missing Idempotency-Key header » |

## `api_decraft.rs`, `POST /api/decraft`

**Fonctionnalité.** Le corps est `{ "items": [{ "photoId": texte de 1 à 40, "count": entier de 1 à 200 }] }`, avec 1 à
200 entrées (le schéma zod de la route Next). La réponse donne les shards gagnés, le nouveau solde par collection et les
copies restantes par photo.

| Test | Comportement attendu |
|---|---|
| `decrafting_validates_its_body_and_returns_balances_and_quantities` | Corps invalides (liste vide, `count` 0, `photoId` vide, pas de `items`) : 400 `INVALID_BODY` ; décrafter 2 des 3 copies d'une Rare donne exactement `{ gained: 20, balances: { série: 20 }, quantities: { photo: 1 } }` ; la dernière copie est ensuite refusée (409) |

## `api_collection.rs`, `GET /api/series/{slug}/collection`

**Fonctionnalité.** Les données de la page collection. Ici, on vérifie seulement les noms et valeurs des champs ; les
règles derrière ces valeurs sont testées dans `economy/tests/collection.rs`.

| Test | Comportement attendu |
|---|---|
| `the_collection_route_returns_the_collection_or_404` | Fan sans photo : 0 sur 18, solde 0, `completedAt: null`, caisse crafable pour 46, `buyCases` exact (slug, nom, 299, 2690), aucune URL d'image ; collection inconnue : 404 |

## `api_fairness.rs`, les routes `/api/fairness/*`

**Fonctionnalité.** `GET /api/fairness` publie le hash de la graine active et la graine client. `PUT
/api/fairness/client-seed` choisit la graine client. `POST /api/fairness/rotate` révèle la graine et renvoie la
vérification de ses tirages. `GET /api/fairness/seeds/{id}/verify` refait cette vérification plus tard. Les dates sont
au format JavaScript (`…Z`).

| Test | Comportement attendu |
|---|---|
| `the_fairness_routes_publish_the_hash_take_the_client_seed_and_reveal_on_rotation` | Le cycle complet : hash publié (64 hexa), graine client refusée puis acceptée, rotation qui révèle exactement ce hash avec 10 tirages vérifiés, même rapport via la route de vérification, graine inconnue : 404 |
| `the_client_seed_body_is_validated` | `{ clientSeed: 42 }` : 400 `INVALID_BODY` |

## `api_protections.rs`, les protections devant chaque route

**Fonctionnalité.**
- **Interrupteur** : une fonctionnalité coupée par un admin répond 503 `FEATURE_DISABLED`, vérifié **avant** la
  session, comme dans Next.
- **CSRF** : en plus de SameSite=Lax, une requête qui modifie quelque chose (tout sauf GET, HEAD et OPTIONS) et dont
  l'`Origin` n'est ni le `Host` de la requête ni celui d'`APP_URL` est refusée en 403 `FORBIDDEN_ORIGIN`. Sans en-tête
  `Origin`, elle est acceptée. Les hôtes se comparent comme le `URL.host` de JavaScript (port par défaut omis).
- **Rate limit** : au plus 30 ouvertures par minute (et 500 par heure) et par membre, tous types d'ouverture confondus.

| Test | Comportement attendu |
|---|---|
| `a_switched_off_feature_answers_before_the_session_is_checked` | `purchases` coupé : 503 pour tout le monde, connecté ou non |
| `craft_and_decraft_have_their_own_switches` | `craft` et `decraft` coupés : leurs routes répondent 503, l'ouverture payée marche toujours |
| `a_state_changing_request_from_another_site_is_refused` | Origine étrangère ou `null` : 403 ; `https://onlycase.fr` (avec ou sans `:443`), l'hôte de la requête ou pas d'Origin : acceptés ; un GET n'est jamais refusé |
| `openings_are_rate_limited_per_member` | 30 ouvertures en une minute passent, la 31ᵉ reçoit 429 `RATE_LIMITED` |

## `api_trades.rs`, les routes des échanges

**Fonctionnalité.** `GET /api/trades` (ma page d'échanges), `POST /api/trades` (envoyer une offre `{ to, give, take }`,
5 ids de 1 à 40 caractères au plus par côté), `POST /api/trades/{id}` (`{ action: accept | decline | cancel }`),
`GET /api/trades/partners?series=slug`, `GET /api/trades/pending` (badge, 0 quand l'échange est coupé) et
`PUT /api/trades/settings` (`{ optIn }` ; désactiver reste possible quand la fonctionnalité est coupée). Toutes exigent
une session ; toutes sauf `pending` et la désactivation exigent le flag `trading`, vérifié en premier.

| Test | Comportement attendu |
|---|---|
| `every_trading_route_needs_a_session` | Les 6 routes : 401 sans session |
| `a_whole_exchange_over_http` | Offre `{ id }`, badge de Bob à 1, offre reçue listée, acceptation `{ ok: true, completedSeries: 0 }`, badge à 0, historique ACCEPTED |
| `declining_and_cancelling_answer_ok` | Refus et annulation : `{ ok: true }` ; offre close : 404 « This offer is no longer open. » ; action inconnue : 400 |
| `the_offer_body_is_validated` | `to` vide ou trop long, absent, 6 ids, id vide, mauvais type : 400 `INVALID_BODY` ; côté vide : 400 `INVALID_INPUT` (service) |
| `the_trading_flag_switches_the_feature_off` | Flag coupé : 503 (avant la session), badge à 0, désactivation possible, activation 503 |
| `the_settings_body_is_validated` | `optIn` non booléen : 400 |
| `partners_need_a_collection` | Sans `series` ou vide : 400 « Choose a collection. » ; inconnue : 404 ; sinon `{ mySpareCount, partners }` |
| `a_member_who_doesnt_trade_gets_a_translated_refusal` | Non activé : 403 TRADING_OPT_IN_REQUIRED, traduit avec le cookie `oc_locale=fr` |

## `api_billing.rs`, les routes des factures et du budget de test

**Fonctionnalité.** `GET /api/me/invoices` (mes factures : `q`, `from`, `to` — un jour inclut toute la journée —,
`min`/`max` en euros, `order`, `page`, `pageSize`), `GET /api/me/invoices/{id}` (la page imprimable, `?download=1` pour
l'enregistrer ; privée, jamais en cache), `GET`/`POST /api/me/test-budget` (demander répond 201 avec le nouvel état),
`GET /api/admin/budget-requests?status=` et `POST /api/admin/budget-requests/{id}` (super admin uniquement : 404 pour
les autres).

| Test | Comportement attendu |
|---|---|
| `every_billing_route_needs_a_session` | Les 6 routes : 401 sans session |
| `my_invoices_can_be_listed_and_searched` | `{ invoices, total, page, pageSize }` avec les 6 champs par facture ; filtres texte, montants en euros, ordre, jour entier pour `to`, paramètres vides ignorés |
| `the_invoice_query_is_validated` | Montant négatif ou non numérique, `pageSize` hors 5–100, page 0 ou 1,5, ordre ou date invalides : 400 |
| `the_invoice_page_is_served_privately_in_the_readers_language` | HTML, `private, no-store`, `nosniff`, `inline`/`attachment` nommé d'après le numéro, langue du lecteur ; facture d'un autre ou inconnue : 404 |
| `my_test_budget_can_be_read_and_requested` | Sans TEST_BUDGET : `{ enabled: false }`, demande 404 ; avec : 201 et nouvel état, seconde demande 409, corps validé |
| `budget_requests_are_decided_by_the_super_admin_only` | Un ADMIN ordinaire : 404 ; le super admin liste par statut (PENDING par défaut), décide `{ balanceCents }`, note validée (≤ 300 caractères ou null), seconde décision 409 |

## `api_stats.rs`, `GET /api/cases/{slug}/stats`

**Fonctionnalité.** Tout le monde, connecté ou non, peut lire les cotes d'une caisse.

| Test | Comportement attendu |
|---|---|
| `the_stats_are_public` | Sans session : 200 avec les champs de la page, puis 10 ouvertures observées après un ×10 |
| `an_unknown_case_is_not_found` | Caisse inconnue : 404 |

## `api_alerts.rs`, `PUT /api/me/alerts`

**Fonctionnalité.** Corps `{ enabled: booléen }`, réponse `{ enabled }`, session obligatoire.

| Test | Comportement attendu |
|---|---|
| `spending_alerts_can_be_turned_off_and_on` | Sans session : 401 ; non booléen : 400 ; `false` puis `true` : répondus et enregistrés |

# Écarts connus

- **Tri des pseudos des partenaires d'échange** : `localeCompare` (collation ICU) est approché par `locale_compare` :
  sans casse d'abord, ponctuation < chiffres < lettres, minuscule avant majuscule à égalité. Identique pour des pseudos
  ASCII ; des pseudos avec accents ou caractères spéciaux peuvent s'ordonner autrement à score égal.
- **E-mails lents après un paiement** : comme le `Promise.race` de Node, la confirmation répond au bout de 5 s au plus ;
  la tâche d'e-mails continue en arrière-plan sur le runtime tokio (un arrêt du serveur à ce moment l'interrompt, comme
  l'arrêt du processus Node).
- **`setSpendAlertEmails`** (de `src/server/profile.ts`) est porté ici (`spend_alerts::set_spend_alert_emails`) pour la
  route `PUT /api/me/alerts` ; le service identité peut le réutiliser.
- **Montants des factures** : seul l'euro a son symbole (`€`), comme dans toutes les données actuelles ; une autre devise
  s'afficherait avec son code ISO.
- **Date des factures** : formatée dans le fuseau local du serveur, comme `Intl.DateTimeFormat` dans Node.
