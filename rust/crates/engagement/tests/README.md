# Tests du service engagement (`engagement`)

Ces tests vérifient l'engagement sur une vraie base PostgreSQL :
- **abonnements aux créateurs** : formules, souscription, ouvertures créditées, renouvellements ;
- **séries de visites** (streaks) : objectifs, check-ins, récompenses ;
- **parrainage** : lien, récompense, ouvertures avec crédits ;
- **espace bêta** : retours, demandes de fonctionnalités, score bêta, quêtes et arbre de quêtes ;
- **page d'une caisse** ;
- **combat de cartes** contre trois entraîneurs (moteur déterministe, consentement des créateurs, badges et niveaux),
  et toutes les routes HTTP correspondantes.

Ils reprennent tous les tests de :
- `src/server/subscriptions.test.ts`, `streaks.test.ts`, `quests.test.ts`, `beta-score.test.ts`, `feature-requests.test.ts` ;
- la partie retours de `beta.test.ts` et la partie parrainage de `referrals.test.ts` ;
- `src/lib/streak.test.ts`, `src/lib/quests.test.ts`, `src/lib/combat/engine.test.ts` et `src/server/combat.test.ts`.

Ils couvrent aussi chaque branche du TypeScript que ces fichiers n'atteignaient pas.

```bash
npm run db:start                                  # le Postgres de dev
cargo test -p engagement                          # tout (188 tests)
cargo test -p engagement --test subscriptions     # un seul fichier
npx tsx rust/tools/engagement-golden.ts           # régénérer golden.json (depuis la racine du dépôt)
npx tsx rust/tools/combat-golden.ts               # régénérer combat_golden.json
```

## Comment ça marche

- **Une base par test**, clonée du modèle construit depuis `prisma/migrations`. Les tests tournent en parallèle et
  chaque base est supprimée à la fin.
- **Point de départ commun** (`common::setup`) :
  - la collection démo publiée « Golden Hour » du créateur `lunarivera` (18 photos et 1 bonus, caisse `golden-hour`) ;
  - un fan prêt à acheter : e-mail et âge vérifiés, renonciation faite, graine client choisie ;
  - un `STORAGE_DIR` temporaire ;
  - `APP_URL=http://app.test` ;
  - les e-mails capturés en mémoire (`p.mailer.sent()`), l'équivalent du `vi.mock("./mail")` du TypeScript.
- **L'horloge est figée** (`ctx.at`, `p.clock.advance`) quand une règle dépend du jour, comme `vi.setSystemTime`.
- **L'état est préparé et relu en SQL direct.** Les règles des autres services (paiement, tirage) passent par leurs
  vraies fonctions.
- **Concurrence réelle** : `tokio::join!` sur le pool de connexions.
- `common/mod.rs` ne contient que des fixtures, des lectures et le harnais HTTP (`call`, `cookie`, `png`, `zip`), aucune
  logique testée.

---

## `golden.rs`, parité avec les règles TypeScript

**Fonctionnalité.** Les règles des séries et des quêtes sont partagées avec le front. Le service Rust doit calculer
exactement les mêmes valeurs, sinon le membre verrait une chose à l'écran et serait payé d'une autre.

**Méthode.** `golden.json` est produit par le code TypeScript lui-même (`rust/tools/engagement-golden.ts`) ; aucune
valeur attendue n'est écrite à la main.

| Test | Comportement attendu |
|---|---|
| `streak_days_follow_the_paris_calendar` | Même jour parisien pour 20 instants autour de minuit et des deux changements d'heure |
| `check_ins_and_live_streaks_match` | Même série après un check-in et même série « vivante », pour 3 états × 6 jours |
| `goals_match` | Même refus (même gabarit anglais, mêmes valeurs) et, pour 10 longueurs de série, même palier atteint et mêmes jours restants, sur 56 objectifs |
| `quest_draws_match` | Mêmes quêtes (clés, cibles, ordre) pour 70 jours × 2 périodes × 6 jeux de fonctionnalités actives |
| `days_weeks_and_periods_match` | Même minuit parisien, même lundi, mêmes périodes (clé, bornes, fin) |
| `levels_and_tree_total_match` | Mêmes niveaux (numéro, titre, bornes, progression) pour 16 scores ; même total de l'arbre |
| `ledger_sources_parse_the_same` | Mêmes lectures des identifiants du registre (quête du jour, de la semaine, de l'arbre), entrées bizarres comprises |
| `referral_codes_match` | Même normalisation des codes de parrainage, même code tiré des mêmes octets |

## `rules.rs`, les règles des séries et des quêtes

**Fonctionnalité.**
- Les jours changent à minuit à Paris ; une série compte les jours consécutifs et se casse après un jour manqué.
- Un objectif est atteint une fois, ou à chaque multiple quand il se répète.
- Les quêtes d'une période sont les mêmes pour tout le monde, jamais deux du même type, et seulement pour les
  fonctionnalités actives.
- Chaque niveau demande un peu plus que le précédent.
- L'arbre ne dépend que d'ères antérieures et rapporte plus en avançant.

| Test | Comportement attendu |
|---|---|
| `streak_day_follows_the_paris_calendar_not_utc` | 23 h 30 UTC le 14 octobre, c'est déjà le 15 à Paris ; l'heure d'hiver est UTC+1 |
| `check_in_starts_continues_and_restarts` | Démarre, continue, ignore un 2ᵉ check-in le même jour, repart à 1 après un jour manqué |
| `a_broken_streak_shows_as_zero` | Une série cassée s'affiche 0 ; pas encore de check-in aujourd'hui : toujours vivante |
| `goals_are_reached_once_or_at_every_multiple` | Objectif ponctuel atteint une fois ; répétitif à 7, 14… |
| `goals_count_the_check_ins_left` | Check-ins restants avant la prochaine récompense |
| `goals_have_bounded_terms` | 2 à 365 jours, 1 à 10 caisses |
| `the_week_starts_on_monday` | La semaine commence le lundi (Paris) |
| `days_flip_at_midnight_in_paris` | Minuit à Paris en été, en hiver, et la nuit du changement d'heure |
| `periods_end_at_paris_midnight` | Un jour finit au minuit parisien suivant, une semaine le dimanche soir |
| `everyone_gets_the_same_quests` | Mêmes quêtes pour tous ; la fixe en premier, le bonus de balayage (cible 4) en dernier ; pas deux du même type |
| `daily_quests_rotate` | Les quêtes du jour changent d'un jour à l'autre |
| `only_quests_whose_feature_is_on` | Rien coupé : seulement visite et balayage ; seul `feedback` actif : `feedback1` en plus |
| `a_claim_is_named_by_member_period_and_quest` | L'identifiant d'une réclamation porte le membre, la période et la quête |
| `every_quest_text_is_translated_with_the_same_placeholders` | Chaque titre, niveau, texte de l'arbre et ère a une entrée FR, avec les mêmes `{placeholders}` |
| `levels_climb_with_the_score` | 0 → Newcomer, 20 → Explorer, 35 → mi-chemin, 1 530 → Mythic (jusqu'à 1 880) |
| `each_level_asks_a_bit_more` | L'écart entre deux niveaux ne diminue jamais |
| `the_tree_only_requires_earlier_eras` | Prérequis toujours d'une ère antérieure ; chaque quête mène quelque part ; la 1ʳᵉ ère n'exige rien |
| `never_two_quests_in_the_same_spot` | Jamais deux quêtes au même endroit de l'arbre |
| `further_in_pays_more` | Une quête rapporte au moins autant que ses prérequis ; tout l'arbre ≤ 300 points |
| `tree_claims_are_named_apart` | Les réclamations de l'arbre se distinguent de celles du jour et de la semaine |
| `new_referral_codes_are_valid` | Un nouveau code fait 8 caractères de l'alphabet sans ambiguïté |

## `subscriptions.rs`, les abonnements

**Fonctionnalité.**
- Un créateur propose des formules sur ses caisses : prix 0 € ou entre 0,99 € et 199,99 €, 1 à 90 jours, 1 à 30
  caisses, au plus 5 ouvertes à la fois.
- Souscrire enregistre une période de facturation. C'est une vente : elle compte dans la limite de dépense et a sa
  facture. Une fois payée, elle crédite l'abonnement en caisses.
- Les ouvertures créditées sont des tirages équitables gratuits.
- Un renouvellement facture la période suivante **une seule fois**, à la suite de la précédente, sans jamais facturer les
  périodes manquées.
- Il termine l'abonnement au lieu de facturer quand c'est interdit, avec la raison : annulé, limite de dépense,
  auto-exclusion, formule retirée, caisse hors vente, compte fermé, paiement impossible.

| Test | Comportement attendu |
|---|---|
| `plans_are_created_on_own_drops_with_bounded_terms` | Bornes de prix, fréquence, caisses et nom : `INVALID_PRICE` / `INVALID_INPUT` ; caisse d'un autre créateur : `NOT_FOUND` |
| `only_creators_offer_plans` | Pas créateur : `CREATOR_REQUIRED` |
| `names_and_descriptions_are_cleaned` | Nom sans espaces autour ; description coupée à 300 ; description vide → aucune |
| `plans_are_limited_to_five_open_at_once` | 5 formules ouvertes au plus ; rouvrir une 6ᵉ est refusé aussi |
| `plans_are_edited_withdrawn_and_deleted_only_without_subscribers` | Les abonnés gardent leurs conditions ; avec abonnés : `SERIES_LOCKED` ; retirée : plus proposée ; vide : supprimée |
| `plan_edits_are_checked_and_cleaned` | Une modification est vérifiée comme une création ; `description: null` l'efface, absente la garde ; formule d'un autre : `NOT_FOUND` |
| `plans_report_subscribers_and_revenue` | Abonnés actifs, recette brute 4,99 €, part du créateur 80 % du HT arrondie vers le bas (3,32 €, avant 3,99 €) |
| `public_plans_only_list_what_can_be_bought` | Seulement les formules dont la caisse est en vente, la moins chère d'abord |
| `subscribing_charges_the_first_period_and_credits_its_cases` | Période facturée (facture, dépense), abonnement ACTIVE 7 jours avec 2 crédits, aucun tirage |
| `subscribing_is_idempotent_and_refuses_a_second_active_subscription` | Même clé = même période ; confirmation rejouée sans crédit en plus ; 2ᵉ abonnement actif : `ALREADY_SUBSCRIBED` |
| `simultaneous_subscriptions_with_the_same_key_create_one_period` | Deux requêtes simultanées avec la même clé : une seule période |
| `subscribing_checks_its_key_and_plan` | Clé invalide ou déjà prise ailleurs : `IDEMPOTENCY_CONFLICT` ; formule inconnue : `NOT_FOUND` |
| `subscribing_respects_the_rules_of_a_purchase` | Limite, auto-exclusion, sa propre caisse, renonciation non faite, compte banni, caisse hors vente, formule retirée |
| `opening_credits_draws_debits_and_never_goes_negative` | Tirage normal qui débite ; rejeu sans crédit utilisé ; jamais en négatif ; ni facture ni dépense |
| `opening_credits_is_reserved_to_the_subscriber` | Abonnement d'un autre : `NOT_FOUND` ; auto-exclu : `SELF_EXCLUDED` |
| `several_credits_open_at_once` | 10 crédits s'ouvrent d'un coup |
| `opening_credits_checks_quantity_key_seed_and_drop` | Quantité 1 à 10, clé valide et pas déjà utilisée ailleurs, caisse en vente, graine client |
| `cancel_and_resume` | Payé : annulé en fin de période (annulation réversible) ; jamais payé : terminé tout de suite ; terminé ou formule retirée : pas de reprise |
| `a_cancellation_is_confirmed_by_email_with_the_flag` | Flag `subscriptionCancellation` : un seul e-mail de confirmation par résiliation effective (payé ou jamais payé), aucun e-mail flag coupé |
| `renewals_bill_the_next_period_once` | Deux balayages simultanés : une seule facturation, à la suite de la précédente ; crédits cumulés ; une facture par période |
| `renewals_never_bill_missed_periods` | Après une longue panne : un seul renouvellement, la période repart maintenant |
| `renewals_stop_after_a_cancellation` | Annulé : terminé `CANCELED`, crédits gardés ; se réabonner réutilise l'abonnement |
| `renewals_end_when_something_forbids_the_charge` | Limite, auto-exclusion, formule retirée, créateur désactivé : terminé, seules les 1ʳᵉˢ périodes facturées |
| `renewals_record_why_they_ended` | Caisse hors vente → `CASE_UNAVAILABLE` ; banni → `ACCOUNT_CLOSED` ; pas de fournisseur en prod → `PAYMENT_FAILED` |
| `end_reasons_follow_the_blocking_error` | Correspondance erreur → raison de fin |
| `renewals_happen_when_the_member_lists_their_subscriptions` | Lister ses abonnements renouvelle d'abord ceux qui sont dus |
| `the_member_list_keeps_recent_or_useful_subscriptions` | Actifs, avec crédits, ou terminés il y a moins de 30 jours ; jamais payés : non listés |
| `subscription_credits_for_a_case` | Pour la page de la caisse : abonnements avec crédits sur cette caisse |
| `renewals_are_paid_from_the_test_budget` | `TEST_BUDGET=1` : payé sur le budget (refusé s'il manque) ; renouvellement non couvert → `PAYMENT_FAILED` |
| `free_plans_can_be_offered_at_zero` | 0 € accepté ; en dessous du minimum payant refusé |
| `free_plans_credit_without_any_payment` | Gratuit : ni paiement, ni facture, ni dépense, ni renonciation, même sans budget ; renouvelé gratuitement |
| `free_plans_still_require_age_and_stop_on_self_exclusion` | Âge exigé ; auto-exclusion → `SELF_EXCLUDED` au renouvellement |

## `streaks.rs`, les séries de visites

**Fonctionnalité.**
- Un check-in par jour (Paris) sur la page d'un créateur ; les jours consécutifs forment une série.
- Le créateur fixe des objectifs : bornes, un seul par durée, 5 à la fois.
- Une récompense est gagnée une fois par série, et de nouveau sur une nouvelle série.
- Les récompenses s'ouvrent en tirages gratuits.
- Refusé sur sa propre page, sans âge vérifié, ou en auto-exclusion.

| Test | Comportement attendu |
|---|---|
| `goals_are_bounded_one_per_length_five_at_once` | Bornes, une durée unique, 5 au plus ; caisse d'un autre : `NOT_FOUND` ; pas créateur : `CREATOR_REQUIRED` |
| `goals_are_withdrawn_and_deleted_only_while_nobody_reached_them` | Retiré : disparaît de la page ; atteint : `SERIES_LOCKED` ; le studio compte récompenses et membres en série |
| `goal_edits_are_checked` | Modification vérifiée (durée déjà prise, bornes) ; sa propre durée ne compte pas contre lui ; réouverture vérifiée ; objectif d'un autre : `NOT_FOUND` |
| `check_ins_count_consecutive_days` | Jours consécutifs, une fois par jour, cassée après un jour manqué |
| `a_goal_is_granted_once_per_run` | Accordé une fois par série (ni au rejeu, ni le lendemain), de nouveau sur une nouvelle série |
| `a_repeating_goal_is_granted_at_every_multiple` | Objectif répétitif : paliers 2, 4, 6 |
| `a_goal_added_mid_run_is_granted_at_once` | Objectif ajouté en cours de série : accordé dès qu'il est atteint, même au 2ᵉ check-in du jour |
| `goals_of_a_drop_off_sale_are_not_granted` | Caisse hors vente : objectif ni affiché ni accordé |
| `check_ins_are_refused_when_they_must_be` | Sa page : `OWN_CASE` ; âge : `AGE_NOT_VERIFIED` ; auto-exclusion ; créateur inconnu ou inactif : `NOT_FOUND` ; casse du pseudo ignorée |
| `an_explicit_day_replays_past_days` | Les membres de démo rejouent des jours passés |
| `the_public_block_shows_open_goals_and_the_viewer` | Objectifs ouverts du plus court au plus long, jours restants ; déconnecté : pas de position |
| `rewards_open_as_free_fair_draws` | Tirages gratuits, pas des ventes, idempotents ; jamais au-delà des crédits ; récompense d'un autre : `NOT_FOUND` |
| `reward_openings_check_their_inputs` | Quantité, clé, clé déjà utilisée ailleurs, caisse en vente, auto-exclusion, âge, graine client |
| `rewards_and_streaks_are_listed_on_the_profile` | Séries vivantes et récompenses à ouvrir ; créateur désactivé : série masquée, récompense indisponible |

## `referrals.rs`, le parrainage

**Fonctionnalité.**
- Un code stable par membre et un lien qui le porte.
- Un code ne mène jamais à un membre banni ou supprimé, ni quand le parrainage est coupé.
- Le parrain est crédité une fois l'adresse du filleul vérifiée, une seule fois, 50 filleuls au plus.
- Un crédit ouvre n'importe quelle caisse (pas la sienne) gratuitement.

Les parcours d'inscription qui appellent ces fonctions (mot de passe, Google, invitation bêta) relèvent du service
identité. Ici, une inscription est simulée en SQL.

| Test | Comportement attendu |
|---|---|
| `every_member_gets_one_stable_code_and_link` | Code stable, lien `http://app.test/?ref=CODE` |
| `simultaneous_first_visits_get_the_same_code` | Deux premières visites simultanées : le même code |
| `codes_resolve_to_members_who_can_still_refer` | Casse et espaces ignorés ; pas un code, banni, supprimé, parrainage coupé : personne |
| `the_referrer_of_a_sign_up_comes_from_the_link_or_the_access_request` | Le lien, sinon la demande d'accès bêta de l'adresse ; parrainage coupé : personne |
| `the_referrer_is_credited_once_the_address_is_verified_only_once` | Crédité une fois l'adresse vérifiée, une seule fois ; filleul listé avec son crédit |
| `no_reward_without_referrer_past_the_cap_or_for_a_banned_referrer` | Sans parrain, au-delà de 50, parrain banni, parrainage coupé : rien |
| `the_last_place_goes_to_one_referee_only` | Deux filleuls vérifiés en même temps pour la dernière place : un seul récompensé |
| `deleted_referees_are_not_listed` | Filleul supprimé : non listé |
| `credits_open_any_drop_for_free` | Ouverture gratuite, crédits débités ; rejeu : mêmes tirages |
| `credit_openings_are_refused_when_they_must_be` | Plus de crédits que dispo, sa caisse, auto-exclusion, caisse inconnue ou indisponible, quantité, clé, graine client |

## `quests.rs`, les quêtes bêta

**Fonctionnalité.**
- Des quêtes du jour et de la semaine, mesurées sur ce que le membre a fait pendant la période.
- Une quête se réclame une fois. Le bonus de balayage tombe quand toutes les autres quêtes de la période sont
  réclamées ; « tout réclamer » prend tout, en descendant l'arbre.
- Le tableau affiche aussi la série de quêtes, les jours actifs, le niveau et le rang ; les admins jouent sans
  concourir.

| Test | Comportement attendu |
|---|---|
| `a_quest_pays_once_into_the_beta_score` | Payée une fois (2ᵉ réclamation : 0), visible dans l'historique du score |
| `progress_is_measured_from_what_the_member_did` | Non finie : `QUEST_NOT_DONE` ; pas proposée : `NOT_FOUND` ; un retour envoyé la termine |
| `the_cases_opened_during_the_day_count` | Un ×10 termine la quête d'ouvertures et celle des nouvelles photos |
| `the_sweep_and_claim_all` | Balayage seulement après les autres ; « tout réclamer » = 12 points, puis 0 |
| `the_quest_streak_and_the_active_days` | Jours consécutifs avec une quête du jour réclamée ; jours actifs de la semaine |
| `levels_and_ranks_admins_do_not_compete` | Niveau et rang ; un admin a des points mais pas de rang |
| `the_board_says_when_each_period_ends` | Fin du jour et de la semaine au minuit parisien |
| `every_metric_counts_inside_its_window_only` | Chaque métrique ne compte que sa fenêtre ; l'arbre compte tout l'historique |
| `tree_quests_unlock_in_order_and_pay_once` | Déverrouillée après ses prérequis ; payée une fois |
| `an_unlocked_unfinished_tree_quest_is_not_done` | Messages « Claim the quests it requires first. » / « This quest isn't finished yet. » |
| `claim_all_goes_down_the_tree` | « Tout réclamer » descend plusieurs ères d'un coup |
| `the_master_quest_needs_everything_before_it` | La quête finale demande tout l'arbre ; total = `TREE_TOTAL` |
| `the_best_rarity_is_an_effects_level` | La meilleure rareté se lit en niveau d'effets : un légendaire = 4 |

## `beta.rs`, retours et score bêta

**Fonctionnalité.**
- Un retour est enregistré sans espaces autour, de 1 à 2 000 caractères, avec la page et le navigateur.
- La modération le traite ou le rouvre.
- Une note vaut 5, 15, 30 ou 50 points ; 0 retire les points ; noter marque le retour traité.
- Une demande de fonctionnalité acceptée rapporte 10 points, puis 20 de plus une fois livrée. Ces points sont retirés
  si elle est refusée ou supprimée.
- Classement : les ex æquo partagent le rang, le premier arrivé est listé d'abord. Les admins, bannis et supprimés ne
  concourent pas.

La suppression de compte (qui efface les points) relève du service identité.

| Test | Comportement attendu |
|---|---|
| `feedback_is_recorded_and_handled` | Vide ou > 2 000 : `INVALID_INPUT` (« At most 2000 characters. ») ; traité par qui ; rouvert ; inconnu : `NOT_FOUND` |
| `feedback_context_is_cut_and_lists_are_ordered` | Page coupée à 200, navigateur à 300 ; ouverts du plus ancien, traités du plus récent |
| `the_badge_counts_pending_access_requests` | Le badge compte les demandes d'accès en attente |
| `rating_feedback_replaces_and_takes_back_points` | Re-noter remplace, 0 retire (sans rouvrir), noter marque traité |
| `ratings_outside_the_scale_are_refused` | Hors barème : `INVALID_INPUT` ; inconnu : `NOT_FOUND` |
| `feature_request_points_follow_its_status` | 10 acceptée, 30 livrée, 0 refusée, supprimée : plus rien |
| `the_leaderboard_ranks_members_and_leaves_admins_out` | Ex æquo au même rang ; admin hors classement ; l'historique dit ce qui a rapporté |
| `excluded_members_and_history_texts` | Bannis et supprimés exclus ; retour long coupé à 90 caractères + « … » ; ligne inconnue → OTHER |
| `the_leaderboard_shows_the_top_twenty` | 20 premiers affichés ; un membre plus bas voit son rang |
| `the_admin_view_splits_scores_by_source` | Vue admin par source (retours, demandes, jour, semaine, arbre), qui a validé chaque ligne |
| `the_admin_view_marks_excluded_accounts` | Comptes bannis et supprimés signalés comme tels |
| `each_feedback_emails_the_admins_in_their_language` | Port de « emails the admins each beta feedback… » : FEEDBACK_RECEIVED à l'admin francophone, message cité, page et navigateur, lien vers l'onglet des retours |
| `only_the_super_admin_is_emailed_when_set` | Port de « only emails the super admin when SUPER_ADMIN_EMAIL is set » : l'idée part à cette adresse seule (en français, sans compte), « Idée de @jeanne » ; un autre type dit « Retour de » |

## `feature_requests.rs`, le tableau des demandes

**Fonctionnalité.**
- Titre et description sans espaces autour, 120 / 5 000 caractères au plus.
- 8 fichiers et 50 Mo au plus. Les images sont réencodées, les zips gardés à l'octet près, le reste refusé (et rien
  n'est gardé).
- Les admins sont prévenus par e-mail, sans que le membre attende ; seul le super admin s'il est défini.
- Les images sont visibles par tous ; les zips seulement par l'auteur et les admins.
- Un refus doit être motivé.

| Test | Comportement attendu |
|---|---|
| `a_request_is_stored_with_its_files_and_the_admins_are_emailed` | Fichiers stockés (chemin retiré), e-mail aux admins, image en WebP, zip intact et refusé aux autres |
| `only_the_super_admin_is_emailed_when_one_is_set` | Seul le super admin reçoit l'e-mail (en français s'il n'a pas encore de compte) |
| `without_admins_nobody_is_emailed` | Sans admin : pas d'e-mail, demande enregistrée |
| `bad_requests_are_refused_and_nothing_is_kept` | Autre fichier : `INVALID_IMAGE` ; titre ou description vide, trop long, > 8 fichiers ; rien gardé |
| `more_than_fifty_megabytes_is_refused` | > 50 Mo au total : refusé |
| `file_names_are_cleaned` | Chemin et caractères de contrôle retirés, 120 caractères, « file » si vide |
| `requests_move_along_the_steps` | Étapes et réponse visibles par tous ; refus sans motif refusé ; réponse > 1 000 refusée ; inconnue : `NOT_FOUND` |
| `the_same_status_keeps_when_it_changed` | Même statut : seule la réponse change, la date de changement reste |
| `requests_are_deleted_with_their_files` | Supprimée avec ses fichiers ; auteur supprimé : sans nom |
| `the_board_is_newest_first` | Le tableau commence par la plus récente |

## `feature_discussion.rs`, votes, discussions et e-mails aux abonnés d'une demande

**Fonctionnalité.**
- Un membre vote pour (1) ou contre (-1) une demande, pas la sienne, et peut retirer son vote (0). Le tableau montre le
  score, le vote du lecteur, le nombre de commentaires non supprimés et s'il suit la demande.
- Les commentaires forment des fils (une réponse porte l'id de son parent). Un commentaire supprimé (par son auteur ou
  un modérateur) reste en place, vide, et n'est plus compté.
- L'auteur, les commentateurs et ceux qui votent pour suivent la demande. Un désabonnement est retenu : voter à nouveau
  ne le défait pas, commenter si.
- Les abonnés reçoivent un e-mail à chaque commentaire (au plus un par heure et par demande, créneau réservé en base
  avant l'envoi) et à chaque nouveau statut ou nouvelle réponse (toujours, sans consommer le créneau des commentaires).
  Jamais celui qui agit, ni les comptes supprimés ou suspendus. Les envois partent en arrière-plan.

Port des `describe("votes")`, `describe("comments")` et `describe("follower emails")` de `feature-requests.test.ts` (le
cas de l'effacement de compte est dans `identity`, `account_deletion.rs`). Les vrais gabarits sont utilisés (le TS les
simule), donc les sujets attendus sont ceux des vrais e-mails.

| Test | Comportement attendu |
|---|---|
| `votes_up_or_down_changes_or_takes_the_vote_back` | Port : score et vote renvoyés à chaque vote ; le tableau montre le score, le vote du lecteur et 0 commentaire |
| `refuses_a_vote_on_ones_own_request_or_on_an_unknown_one` | Port : sa propre demande → `FORBIDDEN` « You can't vote on your own request. » ; inconnue → `NOT_FOUND` ; aucun vote enregistré |
| `an_up_vote_follows_a_down_vote_doesnt_and_an_unfollow_is_remembered` | Port : l'auteur suit sa demande ; un vote contre ne suit pas, un vote pour suit ; après un désabonnement, revoter ne réabonne pas ; demande inconnue → `NOT_FOUND` ; suivre à la main |
| `builds_a_thread_with_replies_and_keeps_removed_comments_as_placeholders` | Port : texte nettoyé, réponse de l'admin marquée `team` ; commentaire supprimé vide, sans auteur, non compté ; y répondre ou le resupprimer → `NOT_FOUND` |
| `the_thread_as_each_viewer_sees_it` | `mine` selon le lecteur, ni `mine` ni `team` sur un commentaire supprimé, auteur effacé sans nom, date ISO, `parentId` vide = commentaire de premier niveau |
| `checks_the_text_the_request_and_the_parent` | Port : vide → « Write a comment. », > 2 000 caractères (après trim) → « At most 2000 characters. », demande inconnue, parent d'une autre demande ou inconnu → `NOT_FOUND` |
| `only_its_author_or_a_moderator_removes_a_comment` | Port : un autre membre → `FORBIDDEN` ; l'admin le vide en base ; inconnu → `NOT_FOUND` |
| `commenting_follows_the_request_again` | Commenter réabonne après un désabonnement |
| `a_comment_emails_every_follower_but_its_writer_at_most_once_an_hour` | Port : chaque abonné sauf l'auteur du commentaire, texte « commented » ou « replied », extrait, lien `#feature=<id>` ; un seul e-mail par heure ; une heure plus tard, de nouveau |
| `just_under_an_hour_nobody_is_emailed_again` | Une heure moins une seconde après : pas d'e-mail |
| `a_new_status_or_answer_emails_the_followers` | Port : nouveau statut ou réponse → abonnés (même dans l'heure), ni l'admin qui agit, ni le désabonné, ni le suspendu ; même décision → rien ; nouvelle réponse seule → envoyé |
| `a_status_email_doesnt_use_up_the_hourly_comment_email` | Port : l'e-mail de statut ne touche pas `notifiedAt`, le commentaire suivant part quand même |
| `followers_are_emailed_in_their_language` | Un abonné francophone reçoit « Nouveau commentaire sur « Dark mode » » |
| `notifying_about_a_removed_request_sends_nothing` | Demande disparue : rien n'est envoyé, aucune erreur |

## `case_page.rs`, la page d'une caisse

**Fonctionnalité.** `GET /api/cases/{slug}` montre :
- la caisse et sa collection ;
- les taux de base et réels de chaque rareté ;
- les photos d'aperçu (jamais celles masquées) ;
- les règles de pity et les formules ouvertes.

Pour un membre connecté, la page ajoute sa pity, sa dépense, le résumé de sa collection, ses crédits d'abonnement, de
série et de parrainage (0 sur sa propre caisse).

| Test | Comportement attendu |
|---|---|
| `signed_out_the_page_shows_the_drop_and_its_odds` | Champs exacts de la caisse, de la collection, des raretés, de la pity ; rien de personnel |
| `signed_in_the_page_adds_the_viewer_state` | Dépense, pity, collection, crédits de parrainage (0 sur sa caisse), `series.canReport` (faux sur sa collection ou une collection suspendue) |
| `teasers_availability_effects_and_drafts` | Aperçus masqués exclus ; caisse indisponible signalée ; effets normalisés (invalides → null) ; brouillon : `NOT_FOUND` |
| `a_collection_in_review_is_only_for_its_creator_and_moderators` | Audit d'autorisation : collection en revue → `NOT_FOUND` pour un visiteur et un autre membre ; visible pour son créateur et un modérateur |
| `photos_waiting_for_review_are_left_out` | Une photo ajoutée à la collection publiée et en attente de validation n'apparaît pas : ni dans les comptes de photos, ni comme aperçu |

## `combat.rs`, le moteur du combat de cartes

**Fonctionnalité.** Chaque carte vaut 10 points répartis par SHA-256(« combat-v1: » + collection + « : » + numéro) :
ATK = 2 + (h mod 5), PV = 2 × (10 − ATK), quelle que soit la rareté ou une copie brillante. Le membre joue en premier ; la
cible perd l'ATK de l'attaquante et riposte si elle survit ; 12 tours chacun au plus, puis le total de PV départage.
L'entraîneur met hors jeu s'il peut, sinon frappe la carte qui riposte le moins ; seules ses égalités exactes suivent la
graine du combat (HMAC de la clé serveur et « combat-v1| » + id, jamais une graine de tirage). Valeurs de référence
calculées par le moteur TypeScript (`combat_golden.json`).

| Test | Comportement attendu |
|---|---|
| `stats_seeds_and_ties_match_typescript` | 35 stats de cartes, 3 graines et leur hachage, 5 départages : valeurs du TS |
| `whole_games_match_typescript` | 52 parties entières : 36 contre les entraîneurs (3 decks × 3 entraîneurs × 2 graines × 2 façons de jouer) et 16 décidées à la limite des 12 tours (victoire, défaite, égalité) : mêmes coups, événements, PV et issue ; chacune se rejoue. Le JSON est vérifié à jour par `src/lib/combat/golden.test.ts` |
| `rewards_match_typescript` | 13 parties de suite : même progression, mêmes badges gagnés, mêmes niveaux débloqués |
| `ten_points_per_card_whatever_the_rarity` | 10 points par carte, les 5 profils existent ; entraîneurs à 45, 50, 55 points ; ni rareté ni brillance dans le calcul |
| `illegal_moves_are_refused` | Mauvais camp, carte hors jeu, carte inexistante, deck de 4 : refusés |
| `a_tampered_log_is_refused` | Coup modifié, ajouté, retiré, inversé, decks changés : le rejeu échoue |
| `combat_seeds_are_not_draw_seeds` | La graine de combat diffère de la graine de tirage de la même entrée ; le moteur n'utilise rien du tirage |
| `the_combat_module_never_touches_money_or_draws` | Fil-piège : ni achat, ni ouverture, ni éclats, ni abonnement, ni facture, ni montant, ni série (streak), collection complétée, pity, échange, parrainage ou point bêta dans le code du combat ; il n'écrit que `CombatGame` et `CombatProgress` |
| `rewards_are_badges_and_levels_only` | Une victoire donne badges et entraîneur suivant ; défaite, égalité, abandon ne comptent que la partie ; niveau 3 au plus |

## `api_combat.rs`, le combat de cartes (flag `combat`)

**Fonctionnalité.** `GET /api/combat`, `POST /api/combat/games`, `POST /api/combat/games/{id}` : flag, puis session, puis
corps. Seules les photos possédées des collections dont le créateur a autorisé le combat se jouent ; les cartes
d'entraînement complètent tout deck. Le serveur rejoue chaque partie. Une victoire ne donne que badges et niveaux.

| Test | Comportement attendu |
|---|---|
| `the_flag_is_off_by_default` | Flag coupé par défaut : les trois routes répondent 503 `FEATURE_DISABLED`, avec ou sans session |
| `the_routes` | 401 sans session ; écran (entraîneurs, cartes d'entraînement) ; corps invalides → 400 `INVALID_BODY` ; un coup et la réponse de l'entraîneur ; abandon |
| `creator_consent` | Sans consentement : aucune carte jouable, `INVALID_INPUT` au départ ; autorisée : jouable ; retirée : hors des nouveaux decks, rien n'est perdu ; photo masquée, en attente, non possédée ou collection suspendue : refusée |
| `foil_and_rarity_give_the_same_stats` | Copie brillante et rareté ne changent pas les stats ; la brillance reste un indicateur visuel |
| `games_are_replayed_and_validated` | Hachage de la graine publié ; tour rejoué `IDEMPOTENCY_CONFLICT` ; coup illégal `INVALID_INPUT` ; partie d'un autre `NOT_FOUND` ; journal modifié en base refusé |
| `a_game_in_progress_rechecks_its_photos` | Partie en cours : photo masquée, en relecture, collection non autorisée ou suspendue → ni photo, ni titre, ni numéro (« ? ») ; les stats figées restent et la partie continue |
| `a_new_game_racing_the_last_move` | Nouvelle partie lancée pendant le coup qui termine la précédente (6 fois) : la partie gagnée reste `WON` (ou le coup est refusé et elle est `FORFEIT`) ; parties jouées et victoires comptées une fois chacune |
| `one_game_at_a_time_and_trainers_in_order` | Niveau 2 verrouillé (`FORBIDDEN`) ; 5 cartes différentes ; une nouvelle partie abandonne la précédente |
| `a_finished_game_reveals_its_seed` | Graine révélée à la fin ; le journal stocké se rejoue vers le même résultat |
| `wins_only_grant_badges_and_levels` | Une victoire donne « first-win », « trainer-1 » et le niveau 2 ; achats, ouvertures, éclats, abonnements, factures, points bêta, séries et leurs récompenses, collections complétées, pity, échanges, parrainages, copies, graines de tirage et argent de test inchangés ; l'abandon ne prend rien |
| `self_exclusion_pauses_combat` | Auto-exclusion : écran calme sans cartes ni partie, `SELF_EXCLUDED` avec le message du combat |
| `needs_a_verified_age` | Âge non vérifié (vérification active) : `ageRequired`, `AGE_NOT_VERIFIED` |

## Fichiers `api_*.rs`, les routes HTTP

**Fonctionnalité.** Mêmes chemins, mêmes contrôles dans le même ordre (flag, session, rate limit, en-têtes, corps),
même JSON que les routes Next. Les requêtes passent par tout le routeur, couches communes comprises : origine et
traduction.

| Fichier | Ce qui est vérifié |
|---|---|
| `api_pages.rs` | `GET /api/cases/{slug}` connecté ou non ; `GET /api/creator` (studio, formules, objectifs ; créateur null sinon) ; `GET /api/creators/{handle}` (formules, bloc série null si coupé, 401, 404) |
| `api_subscriptions.rs` | Formules du créateur (entiers exigés, champs inconnus ignorés, `null` interdit sur un champ optionnel) ; souscrire, rejouer, lister, ouvrir, annuler, reprendre ; ordre flag → session → clé → corps ; 503 sans fournisseur de paiement |
| `api_streaks_referrals.rs` | Objectifs, check-ins, profil, ouverture de récompense ; flag avant session ; 60 check-ins par minute ; visite de parrainage (cookie `oc_ref` exact, Secure en prod, 404, 30 par heure et par IP) ; `GET /api/me/referrals` ; ouverture avec crédits |
| `api_beta.rs` | Quêtes et score (flags, sauf admins) ; variantes du corps de réclamation et corps invalides ; retours (navigateur enregistré, enum) ; routes admin (`status` par défaut OPEN, invalide → 400, 404 pour les membres) ; messages traduits avec `oc_locale=fr` |
| `api_feature_requests.rs` | Multipart (fichiers vides ignorés, fichier à la place du titre, > 8 fichiers, corps non multipart → 500 ; taille annoncée au-delà de 50 Mo + l'enveloppe → 400 `INVALID_INPUT` sans lecture du corps) ; quota de stockage (flag `storageQuota`) : pièces jointes comptées sur 24 h, au-delà 409 `STORAGE_QUOTA_REACHED` sans rien créer, une demande sans fichier passe ; en-têtes de téléchargement (inline WebP, zip nommé en ASCII et UTF-8, cache privé, nosniff) ; flag sauf admins ; routes admin |
| `api_feature_discussion.rs` | Vote, suivi, fil et suppression de commentaire : 401 sans session (avant le flag), 503 flag coupé pour un membre mais pas pour un admin ; corps invalides (vote hors -1/0/1 ou en chaîne, booléen manquant, commentaire > 2 000, `parentId` > 64) → 400, corps non JSON → 500 ; JSON exact (`{ score, myVote }`, `{ following }`, commentaire, `{ comments }`, `{ ok: true }`) ; 403 / 404 ; 300 votes et 30 commentaires par heure, vérifiés avant le corps |

---

## Écarts connus

1. **Ordre des pièces jointes.** Prisma crée les pièces jointes d'une demande avec la même date. Le Rust les espace
   d'une milliseconde pour que le tableau les liste toujours dans l'ordre d'envoi. Avec la même date, l'ordre n'était
   pas garanti par la base.
2. **Égalités sans `orderBy` dans le TS.** Le Rust fixe un ordre déterministe là où Prisma laisse l'ordre à la base :
   - classement bêta à score et date égaux, trié par id du membre ;
   - liste admin, triée par id.
3. **Messages `INVALID_BODY`.** Le texte des `issues` n'est pas celui de zod mot pour mot ; le front ne l'affiche pas,
   seul le code compte. Les messages personnalisés des routes sont, eux, identiques.
4. **E-mail de demande de fonctionnalité.** Il est envoyé en tâche de fond (`tokio::spawn`), comme le `void` du TS. Si
   le serveur s'arrête pendant l'envoi, l'e-mail est perdu, comme quand le processus Node s'arrête.
5. **Numéro de jour démesuré dans un identifiant de registre.** Il est borné à `i64::MAX` ; JavaScript en ferait un
   flottant. Ce cas n'arrive jamais : les identifiants sont écrits par le service lui-même.
6. **Échec du paiement d'un renouvellement.** Le cas où la période est créée mais où la confirmation échoue (achat
   marqué FAILED, fin `PAYMENT_FAILED`) n'a pas de test direct. Avec le paiement mock, la confirmation ne peut échouer
   que si la création de la période a déjà échoué ; ce chemin est donc couvert par `renewals_record_why_they_ended`.
