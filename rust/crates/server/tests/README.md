# Tests du serveur assemblé (`server`)

Le crate `server` assemble les routeurs de tous les services (ou de ceux listés dans `SERVICES`) et lance les tâches
de fond de `src/instrumentation.ts`. Ses tests vérifient quatre choses :
- toutes les routes de Next sont servies ;
- les tâches de fond font leur travail sans jamais s'arrêter ;
- le serveur s'arrête proprement sur SIGTERM ;
- des parcours complets traversent correctement plusieurs services.

```bash
npm run db:start
cargo test -p server
```

## Comment ça marche

- Une base et un dossier de stockage par test (`common::setup()`), avec `APP_URL=http://app.test`.
- `common::app()` construit l'application assemblée, avec un fallback qui répond **599**. Une requête qui reçoit 599
  n'a été routée par aucun service ; une qui reçoit 405 est arrivée sur une route sans cette méthode.
- `common::Browser` envoie les requêtes à toute la pile axum et garde les cookies posés par le serveur, comme un
  navigateur.
- `common::next_routes()` lit les handlers exportés par chaque `src/app/api/**/route.ts`.

---

## `routes.rs`, toutes les routes de Next sont servies

**Fonctionnalité.** Le front appelle les mêmes chemins qu'avant, et rien ne doit tomber dans le vide. Chaque service
peut aussi être servi seul, ou avec d'autres, sur sa propre machine (`SERVICES`).

| Test | Comportement attendu |
|---|---|
| `every_nextjs_endpoint_is_routed` | Les 143 points d'entrée de `src/app/api` sont tous routés ; le test échoue dès qu'une route manque |
| `a_subset_of_services_only_serves_their_routes` | `SERVICES=messaging` : la messagerie répond, l'économie n'est pas servie, `/healthz` reste disponible |
| `an_unknown_service_is_refused` | Chaque nom de service a son routeur ; un nom inconnu fait échouer le démarrage |
| `the_common_layers_apply_to_every_service` | Erreurs traduites avec `oc_locale=fr`, requête d'un autre site refusée (403) |
| `request_bodies_are_capped` | Corps plafonnés (`src/server/request-body.test.ts`) : taille déclarée trop grande 413 traduit, corps chunked coupé, JSON invalide 400 `INVALID_JSON`, corps honnête du plafond exact lu ; sans session 401 d'abord ; webhook KYC jusqu'à 1 Mio |

## `jobs.rs`, les tâches de fond

**Fonctionnalité.** Ce que faisait le serveur Node au démarrage :
- avec `SUPER_ADMIN_EMAIL`, les autres modérateurs sont rétrogradés et leur nombre est journalisé ;
- toutes les 5 minutes (et une fois au démarrage), les abonnements arrivés à échéance sont renouvelés ou arrêtés ;
- toutes les minutes (et une fois au démarrage), les envois aux membres coupés par un redémarrage reprennent ;
- toutes les heures (et une fois au démarrage), les faux fans pointent ;
- tous les jours (et une fois au démarrage), la purge des données expirées passe (à blanc tant que le flag
  `retentionPurge` est coupé).
- toutes les 10 minutes, le Top créateurs est recalculé (en mémoire) une fois 6 h (Paris) passées ; rien au démarrage.

Une exécution en échec est journalisée et n'arrête jamais sa boucle. `JOBS=0` coupe les tâches périodiques sur une
instance qui ne sert que du HTTP.

| Test | Comportement attendu |
|---|---|
| `startup_demotes_the_other_moderators` | Les autres ADMIN deviennent CREATOR (profil créateur actif) ou USER, et sont comptés ; sans super admin, rien ne se passe |
| `the_renewal_sweep_handles_due_subscriptions` | Abonnement échu d'un plan retiré : ENDED / PLAN_WITHDRAWN ; base cassée : erreur journalisée, pas de plantage |
| `the_demo_fans_job_checks_them_in_for_today` | Sans faux fans : rien ; avec : pointage du jour (horloge figée) |
| `a_failing_run_never_stops_the_loop` | Une boucle de 10 ms dont les exécutions échouent ou paniquent continue de tourner |
| `the_top_creators_job_computes_after_6_am` | Rien juste après le démarrage ; un calcul après 6 h, puis plus rien le même jour |
| `start_runs_the_jobs_right_away` | `start` lance les tâches immédiatement |
| `the_retention_job_deletes_only_with_its_flag_on` | Flag coupé : la session expirée reste ; activé : supprimée ; base cassée : erreur journalisée |
| `jobs_can_be_turned_off` | `JOBS=0` coupe les tâches périodiques ; non défini ou autre valeur : elles tournent |

## `shutdown.rs` et `job_stop.rs`, l'arrêt propre sur SIGTERM / SIGINT

**Fonctionnalité.** Ce que font le gestionnaire de signaux de Next et `src/lib/shutdown.ts` côté Node : au signal, plus
aucune connexion n'est acceptée et aucune tâche de fond ne repart ; les requêtes en cours finissent (15 s au plus), une
exécution de tâche en cours a encore 2 s ; le reste est interrompu, le pool de la base est fermé, puis le processus sort
avec le code 0, avant le `TimeoutStopSec=20` de systemd. Un envoi aux membres s'arrête entre deux copies et reprend
après le redémarrage (`moderation`, `broadcasts.rs`). `job_stop.rs` est un binaire à part : l'état « en arrêt » vaut
pour tout le processus.

| Test | Comportement attendu |
|---|---|
| `the_in_flight_request_and_the_running_job_finish_then_everything_stops` | La requête en cours reçoit sa réponse 200, une nouvelle connexion est refusée ; la tâche en cours va au bout, la tâche sans fin est interrompue après le délai ; pool fermé ; durée totale chronométrée |
| `a_hanging_request_cannot_hold_the_stop` | Une requête plus longue que le délai de vidage est coupée : `serve_until` rend la main juste après le délai (chronométré) |
| `the_job_loops_end_on_the_stop_without_a_new_run` (`job_stop.rs`) | Au signal, une boucle en attente s'arrête aussitôt, une boucle en pleine exécution s'arrête à la fin de celle-ci, sans en relancer |

## `flows.rs`, des parcours complets à travers les services

**Fonctionnalité.** Chaque étape est servie par un crate différent (identity, mail, economy, catalog, moderation). Ces
parcours vérifient que les pièces s'emboîtent.

| Test | Comportement attendu |
|---|---|
| `a_member_signs_up_buys_opens_and_decrafts` | Inscription → lien reçu par e-mail (303 vers `/?verified=1`) → connexion → majorité validée par le mock → renonciation → graine client → 3 × 10 ouvertures (nonces 0-29) → collection → décraft d'un doublon (solde augmenté du gain) → déconnexion (401) |
| `a_creator_publishes_a_moderator_approves_and_a_fan_opens` | Mode créateur → collection → 5 photos (une par rareté) → drop → soumission ; avant validation : `CASE_UNAVAILABLE` ; validation par un modérateur ; un fan ouvre le drop, et la page de la caisse le montre actif |
| `errors_come_back_in_the_visitors_language` | Même refus en anglais par défaut et en français avec `oc_locale=fr` |

## Écarts connus

- **Démotion des admins** : elle a lieu au démarrage même avec `JOBS=0`, car elle est idempotente et instantanée.
