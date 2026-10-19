# Tests du moteur de tirage (`draw-engine`)

Ces tests portent sur le **calcul pur** du tirage, sans base de données ni réseau. Ils vérifient deux choses :

1. les règles du jeu (probabilités, pity, garanties, anti-doublon, validation des configurations) ;
2. la **parité bit à bit avec le moteur TypeScript** (`src/lib/draw`). C'est indispensable : un membre doit pouvoir
   revérifier en Rust un tirage fait par Node, et un écart d'arrondi ferait passer ce tirage pour truqué.

```bash
cargo test -p draw-engine                 # tout
cargo test -p draw-engine --test golden   # un seul fichier
```

`common/mod.rs` ne contient que des helpers : `pity(l, r)` et `mulberry`, le générateur pseudo-aléatoire des tests
TypeScript, reproduit à l'identique pour que les simulations soient comparables.

---

## `engine.rs`, les probabilités d'une ouverture

**Fonctionnalité.** Chaque caisse a des taux de base par rareté, plus deux protections pour le joueur :
- **pity légendaire** : après `softStart` ouvertures sans la rareté maximale, sa chance augmente de `softStep` à chaque
  ouverture (pity souple). À la `hard`-ième ouverture, elle est certaine (pity dure).
- **garantie « Rare ou mieux »** : au moins une rareté ≥ `rareFrom` toutes les `rareEvery` ouvertures.

Dans la rareté tirée, la photo est choisie **parmi celles que le joueur n'a pas encore**. Il n'obtient un doublon que
s'il les possède toutes.

**Méthode.** Valeurs exactes de part et d'autre de chaque seuil (le nombre aléatoire `u` est choisi juste avant ou juste
après). Les garanties sont vérifiées en balayant `u` sur [0, 1[ ou sur 100 000 tirages pseudo-aléatoires. Les taux
réels sont vérifiés sur 400 000 tirages simulés.

| Test | Comportement attendu |
|---|---|
| `legendary_chance_equals_the_base_rate_before_soft_pity` | Jusqu'à la 75ᵉ ouverture sans légendaire, la chance reste à 1 % |
| `legendary_chance_increases_by_soft_step_under_soft_pity` | 7 % à la 76ᵉ, 13 % à la 77ᵉ (+6 % par ouverture) |
| `legendary_chance_equals_one_at_hard_pity` | À la 90ᵉ, le légendaire est certain |
| `roll_rarity_splits_the_unit_interval_by_base_rates` | Sans pity, [0, 1[ est découpé : légendaire (1 %), puis commune, peu commune, rare, épique selon leurs taux |
| `roll_rarity_always_gives_a_legendary_at_hard_pity` | À la pity dure, toute valeur de `u` donne le légendaire |
| `roll_rarity_gives_rare_or_better_when_the_guarantee_triggers` | Garantie déclenchée : uniquement Rare, Épique ou Légendaire, et les trois sont atteignables |
| `next_pity_resets_the_counters_depending_on_the_rarity` | Légendaire : les deux compteurs repartent à 0 ; Rare / Épique : seul le compteur de garantie repart à 0 ; sinon les deux augmentent |
| `simulation_respects_hard_pity_and_the_rare_guarantee` | Sur de longues séries, jamais plus de 90 ouvertures entre deux légendaires, jamais 10 d'affilée sans Rare+ |
| `simulation_gives_the_expected_rates_for_the_default_config` | Taux réels, pity comprise : ~1,81 % de légendaire, ~5 % d'épique (les taux affichés sur la page de la caisse) |
| `pick_photo_favors_missing_photos` | Avec « a » et « c » possédées, on obtient toujours « b » |
| `pick_photo_falls_back_to_the_whole_pool_when_everything_is_owned` | Tout possédé : choix uniforme sur toutes les photos ; pool vide : rien |
| `custom_three_tiers_draw_according_to_their_rates` | Avec 3 raretés définies par le créateur, le découpage suit leurs taux |
| `custom_tiers_guarantee_the_top_at_hard_pity_and_rare_from_every_rare_every` | La pity dure vise la rareté la plus haute, quel que soit leur nombre ; la garantie donne une rareté ≥ `rareFrom` |
| `two_tiers_observed_rates_match_the_stated_rates` | Protections désactivées, 2 raretés à 80 / 20 % sortent à leurs taux |

## `config.rs`, la configuration d'une caisse et d'une collection

**Fonctionnalité.** Les cotes d'une caisse (`Case.drawConfig`) et la valeur en shards des doublons d'une collection
(`Series.shardConfig`) sont du JSON écrit par le studio créateur. Elles sont validées à chaque lecture : une
configuration invalide ne doit jamais servir à un tirage. Crafter une caisse coûte 10 fois ce que rapporte en moyenne un
doublon de cette caisse, pour qu'un créateur ne puisse pas rendre le craft quasi gratuit.

**Méthode.** Les règles de validation sont les mêmes que le schéma zod `drawConfigSchema`. Chaque test casse une seule
règle à partir de la configuration par défaut. L'accord avec zod lui-même est vérifié dans `golden.rs`.

| Test | Comportement attendu |
|---|---|
| `accepts_the_default_config` | La configuration par défaut (60 / 25 / 10 / 4 / 1 %, pity 75 / 6 % / 90, Rare+ toutes les 10) est valide |
| `rejects_rates_whose_sum_is_not_one_or_out_of_range` | Les taux doivent faire 1 au total (à 1e-9 près), chacun dans [0, 1] |
| `rejects_fewer_than_two_or_more_than_seven_rates` | Entre 2 et 7 raretés |
| `rejects_hard_not_above_soft_start` | La pity dure doit venir après le début de la pity souple |
| `rejects_out_of_range_pity_parameters` | `softStep` dans ]0, 1], `softStart` ≥ 1, `rareFrom` ≥ 1 |
| `rejects_a_guarantee_with_no_covered_tier_but_accepts_it_disabled` | Une garantie Rare+ sans aucune rareté couverte est refusée, sauf si elle est désactivée (`rareEvery = 1 000 000`) |
| `parses_the_json_column` | Clés en camelCase, `rareFrom` optionnel, clés inconnues ignorées ; mauvaise forme ou compteur non entier refusés |
| `validates_shard_configs` | 2 à 7 valeurs, aucune négative ; une rareté inconnue vaut 0 |
| `craft_costs_ten_average_duplicates_rounded_up` | Caisse par défaut : 10 × 4,55 = 45,5, arrondi à 46 ; jamais moins de 1 |

## `rarity.rs`, les raretés définies par le créateur

**Fonctionnalité.** Une collection a 2 à 7 raretés, de la plus commune à la plus rare. Chacune a une clé (stockée sur
les photos et les ouvertures), un nom, une couleur et une valeur en shards. La plus rare déclenche toujours les effets
d'ouverture maximaux (niveau 4), la plus commune les plus discrets (niveau 0).

**Méthode.** JSON construit à la main, une règle cassée à la fois (mêmes règles que le schéma zod `tiersSchema`).

| Test | Comportement attendu |
|---|---|
| `parses_the_default_tiers` | Les 5 raretés par défaut (COMMON … LEGENDARY) sont lues sans perte |
| `rejects_duplicate_names_case_insensitively` | Deux raretés ne peuvent partager ni une clé, ni un nom (sans tenir compte de la casse) |
| `rejects_bad_counts_keys_colors_and_shards` | Au moins 2 raretés ; clés en A-Z a-z 0-9 _ ; couleurs `#rrggbb` ; shards de 1 à 10 000 |
| `trims_labels_and_refuses_empty_ones` | Les noms sont enregistrés sans espaces autour ; un nom vide est refusé |
| `tier_info_gives_the_effects_level_and_falls_back_to_the_most_common` | La plus rare a le niveau 4, les autres sont réparties entre 0 et 4 ; une clé inconnue retombe sur la plus commune |

## `fairness.rs`, les briques du tirage vérifiable

**Fonctionnalité.** Chaque ouverture utilise deux nombres tirés de HMAC-SHA256(graine serveur, « graineClient:nonce »).
Le hash de la graine serveur est publié avant les tirages et la graine révélée après : le membre peut tout recalculer.
La graine serveur vaut HMAC(clé maître, sel). Avec la base seule, qui ne contient que le sel, personne ne peut prédire un
tirage.

**Méthode.** Propriétés (déterminisme, sensibilité à chaque entrée, intervalle [0, 1[) et un vecteur SHA-256 publié.
L'égalité exacte avec le `crypto` de Node est vérifiée dans `golden.rs`.

| Test | Comportement attendu |
|---|---|
| `draw_floats_is_deterministic_and_depends_on_every_input` | Mêmes entrées, mêmes nombres ; changer la graine serveur, la graine client ou le nonce les change ; les trois sont dans [0, 1[ |
| `foil_roll_and_spare_copies` | Un tirage sur 20 est foil (u3 < 0,05) ; un membre garde un exemplaire et toutes ses foils quand il cède des copies normales, et un exemplaire quand il cède des foils |
| `hash_seed_is_sha256_in_hexadecimal` | Le hash publié est le SHA-256 en hexadécimal minuscule (vecteur officiel pour « abc ») |
| `salts_are_64_hex_characters_and_random` | Un sel fait 64 caractères hexadécimaux et change à chaque fois |
| `server_seeds_depend_on_the_master_key_and_the_salt` | La graine serveur dépend de la clé maître et du sel |

## `golden.rs`, la parité avec le TypeScript

**Fonctionnalité.** Les tirages déjà faits par le service Node doivent rester vérifiables après la migration.

**Méthode.** `golden.json` est produit **par le code TypeScript lui-même** (`npx tsx rust/tools/gen-golden.ts` depuis la
racine du dépôt) : aucune valeur attendue n'est écrite à la main. Les nombres à virgule sont comparés avec `==`, sans
tolérance. Il faut régénérer le fichier si le moteur TypeScript change.

| Test | Comportement attendu |
|---|---|
| `draw_floats_match_the_typescript_hmac` | Mêmes u1 / u2 / u3 que Node pour 3 graines serveur × 3 graines client × 8 nonces |
| `server_seeds_and_hashes_match` | Même graine dérivée et même hash que Node |
| `legendary_chances_and_rarities_match` | 3 796 cas (4 configurations × 13 états de pity × 73 valeurs de `u`) : même chance au dernier bit, même rareté |
| `craft_costs_match` | Même coût de craft pour 4 cotes × 4 configurations de shards |
| `whole_draw_sequences_replay_identically` | 420 tirages enchaînés comme en production (rareté, photo, « nouvelle », foil, pity avant chaque tirage) : identiques |
| `simulations_give_the_same_counts` | 200 000 tirages : même nombre par rareté, mêmes écarts entre légendaires |
| `config_validation_accepts_and_rejects_the_same_configs` | zod et le Rust acceptent et refusent exactement les mêmes configurations |
| `effects_levels_match` | Même niveau d'effets pour chaque position, de 1 à 7 raretés |
| `foil_chance_and_spares_match` | Même chance de foil, mêmes copies cessibles (normales et foil) que le TypeScript pour chaque détention jusqu'à 6 exemplaires |
