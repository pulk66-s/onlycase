# Tests de la messagerie (`messaging`)

Ces tests vérifient sur une vraie base PostgreSQL :
- les conversations privées entre un membre et un créateur : ouverture, envoi, boîte de réception, non-lus, lecture ;
- les blocages ;
- les signalements de messages et leur traitement par les modérateurs ;
- les routes HTTP `src/app/api/messages/**` et `src/app/api/admin/message-reports/**`.

Ils reprennent tous les tests de `src/server/messages.test.ts` et `src/server/message-safety.test.ts`, puis couvrent
chaque branche du code TypeScript et chaque route.

```bash
npm run db:start                                  # le Postgres de dev
cargo test -p messaging                           # tout
cargo test -p messaging --test report_review      # un seul fichier
```

## Comment ça marche

- **Une base par test** (`test_support::TestDb`), clonée du modèle construit depuis `prisma/migrations`.
- **Le même point de départ qu'en TypeScript** (`common::setup`, l'équivalent du `beforeEach`) :
  - une créatrice `lea` (profil `lea_x`, nom affiché « Lea ») ;
  - deux membres, `fan` et `other`, et un modérateur `admin` (rôle ADMIN) ;
  - la conversation `fan` ↔ `lea_x`.
- **Horloge figée** au 18/10/2026 12:00 UTC. `Ctx::send` l'avance d'une seconde avant chaque message, pour que chaque
  message ait son propre horodatage : l'ordre des messages et les non-lus en dépendent.
- **L'état est préparé et relu en SQL direct.** Pour observer les effets comme les tests TS, on utilise aussi le
  journal et les compteurs de `moderation` (`list_moderation_log`, `moderation_counts`).
- **Les tests HTTP** passent par toute la pile axum (contrôle d'origine, traduction des erreurs), avec un cookie de
  session créé en SQL.
- `common/mod.rs` ne contient que ces fixtures et le harnais HTTP, aucune logique testée.

---

## `conversations.rs`, les conversations privées

**Fonctionnalité.**
- Un membre écrit à une créatrice depuis sa page. Il y a un seul fil par paire (membre, créatrice), créé au premier
  contact et listé dans la boîte de réception dès qu'il contient un message.
- Les deux côtés lisent et répondent dans ce fil. Ouvrir le fil marque comme lus les messages de l'autre côté.
- Le fil est privé : toute autre personne reçoit `NOT_FOUND`.
- Un message est nettoyé de ses espaces et fait de 1 à 2 000 caractères (longueur JavaScript). La limite est de 20
  messages par minute et par membre.
- On ne peut plus écrire à une créatrice qui a coupé son mode créateur, mais elle peut encore répondre dans les fils
  existants.

| Test | Comportement attendu |
|---|---|
| `a_member_writes_to_a_creator_who_answers_in_the_same_thread_with_unread_counts` | Port du test TS : un fil par paire (handle sans tenir compte de la casse), fils vides non listés, non-lus de chaque côté, ouverture = lu, `with` = nom affiché + handle pour le membre, pseudo + `null` pour la créatrice |
| `threads_are_private_input_is_validated_and_self_messaging_or_unknown_creators_are_refused` | Port du test TS : fil d'un autre `NOT_FOUND`, message vide ou de 2 001 caractères `INVALID_INPUT`, s'écrire à soi-même `INVALID_INPUT`, handle inconnu `NOT_FOUND` |
| `refusals_carry_the_messages_of_the_node_service` | Messages exacts : « Message is empty. », « Message is too long (2000 characters max). », « You cannot message yourself. » |
| `the_length_limit_applies_to_the_trimmed_text_in_javascript_units` | 2 000 caractères après nettoyage passent ; 1 000 emojis (= 2 000 unités JS) passent, un caractère de plus est refusé |
| `sending_returns_the_stored_message` | La réponse est le message enregistré : texte nettoyé, `mine: true`, date au format JS |
| `an_inactive_creator_cant_be_written_to_but_can_still_answer` | Créatrice inactive : ouverture et envoi du membre `NOT_FOUND`, mais la créatrice peut répondre |
| `sending_is_limited_to_20_messages_per_minute` | Le 21ᵉ message en une minute reçoit `RATE_LIMITED` ; l'autre côté a sa propre limite ; une minute plus tard, ça repasse |
| `refused_messages_do_not_use_the_rate_limit` | Un message refusé avant la limite n'est pas compté |
| `sending_updates_the_thread_and_the_senders_read_time` | Envoyer fait remonter le fil (`lastMessageAt`) et le marque lu pour l'expéditeur |
| `the_inbox_is_ordered_by_activity_and_cuts_the_last_message` | Boîte triée par activité récente ; dernier message coupé à 140 caractères |
| `the_inbox_shows_at_most_100_threads` | 101 fils en base : 100 listés |
| `unread_counts_add_up_over_threads` | Les non-lus s'additionnent sur tous les fils ; chaque fil ne compte que les messages de l'autre côté après mon heure de lecture |
| `a_thread_shows_its_latest_100_messages_oldest_first` | 105 messages : les 100 derniers, du plus ancien au plus récent |
| `opening_a_thread_only_marks_my_side_as_read` | Ouvrir un fil ne change que mon heure de lecture |
| `handles_are_matched_in_lower_case_and_threads_are_per_pair` | Handle cherché en minuscules ; un fil distinct par paire |

## `blocking.rs`, bloquer l'autre personne

**Fonctionnalité.**
- Chaque côté peut bloquer l'autre : plus personne ne peut écrire dans la conversation, dans les deux sens.
- Le refus est le même quel que soit l'auteur du blocage (« Messaging is unavailable in this conversation. »), pour
  ne pas prévenir la personne bloquée.
- Le fil affiche `blocked: "me"` à celui qui a bloqué et `"locked"` à l'autre. Seul celui qui a bloqué peut lever
  le blocage, et seuls les participants peuvent bloquer.

| Test | Comportement attendu |
|---|---|
| `blocking_stops_messages_both_ways_without_telling_and_can_be_undone` | Port du test TS : envoi refusé dans les deux sens, « me » / « locked », la personne bloquée ne peut pas lever le blocage, celui qui a bloqué le peut |
| `only_participants_can_block` | Port du test TS : un tiers reçoit `NOT_FOUND` (bloquer comme débloquer) |
| `the_refusal_is_the_same_whoever_blocked` | Même message de refus des deux côtés |
| `mutual_blocks_are_independent` | Deux blocages croisés sont indépendants : lever le sien laisse « locked » |
| `blocking_is_idempotent_and_unblocking_without_a_block_is_harmless` | Bloquer deux fois ne crée qu'une ligne ; débloquer sans blocage ne fait rien |
| `nobody_can_block_themselves` | « You cannot block yourself. » |

## `reports.rs`, signaler des messages

**Fonctionnalité.**
- Chaque côté peut signaler un message reçu de l'autre, ou toute la conversation. Le texte du message est conservé
  comme preuve, même si le message disparaît ensuite.
- Le motif est obligatoire (six possibles), et « OTHER » demande des détails. Les détails sont nettoyés et coupés à
  500 caractères.
- On ne signale jamais son propre message. Un message se signale une fois par membre, une conversation une fois tant
  que ce signalement est ouvert. La limite est de 10 signalements par heure et par membre.
- Le signaleur voit ses messages signalés marqués, et lui seul.

| Test | Comportement attendu |
|---|---|
| `either_side_reports_a_message_its_text_is_kept_and_it_is_marked_for_the_reporter` | Port du test TS : `reported: true` pour le signaleur seulement, file de modération avec motif, détails nettoyés, signaleur, signalé, texte conservé, `serious` |
| `own_unknown_duplicate_or_unexplained_reports_are_refused` | Port du test TS : son propre message, message inconnu (`NOT_FOUND`), « OTHER » sans détails, doublon |
| `a_whole_conversation_is_reported_once_and_only_by_participants` | Port du test TS : un tiers `NOT_FOUND`, une seule fois, `messageId` et `message` à `null` |
| `serious_reasons_come_first_in_the_queue` | Port du test TS : MINOR avant SPAM |
| `refusals_carry_the_messages_of_the_node_service` | Messages exacts : « Pick a reason. », « Tell us what is wrong. » (aussi pour des détails vides), « You cannot report your own message. », « You already reported this message. », « You already reported this conversation. » |
| `details_are_trimmed_and_cut_at_500_characters` | Détails nettoyés et coupés à 500 ; détails vides enregistrés à `null` |
| `the_report_targets_the_other_side_and_keeps_the_text` | La personne signalée est l'autre côté ; le texte reste après la suppression du message (`messageId` repasse à `null`) |
| `a_message_of_another_conversation_is_not_found` | Un message d'une autre conversation : `NOT_FOUND` |
| `a_handled_conversation_report_allows_a_new_one` | Une fois le signalement de conversation traité, on peut en refaire un |
| `reports_are_limited_to_10_per_hour` | 11ᵉ signalement en une heure : `RATE_LIMITED` ; les signalements refusés ne comptent pas ; une heure plus tard, ça repasse |
| `the_queue_counts_open_reports_per_person_and_lists_handled_ones_latest_first` | `openAgainstUser` compte les signalements ouverts contre la même personne ; file ouverte du plus ancien au plus récent ; vue « done » du plus récent au plus ancien |
| `a_report_emails_the_moderators` | Chaque signalement prévient les modérateurs en tâche de fond (MESSAGE_REPORTED, lien vers l'onglet des messages) : « urgent » pour une menace ou un mineur ; le message cité, ou « a signalé sa conversation » sans message ; le libellé du motif et les détails cités |
| `reason_labels` | Les libellés des motifs dans l'e-mail (`MESSAGE_REASON_LABEL`) |

## `report_review.rs`, le traitement des signalements par les modérateurs

**Fonctionnalité.**
- Un modérateur voit la file (les signalements ouverts, motifs graves en premier, ou ceux déjà traités).
- Il ouvre la conversation derrière un signalement : 5 messages avant celui signalé, celui-ci et 5 après, ou les 15
  derniers pour un signalement de conversation. Chaque accès à ces messages privés est journalisé
  (`VIEW_CONVERSATION`, « signaleur ↔ signalé »).
- Il tranche une seule fois :
  - « dismiss » : rien à reprocher ;
  - « resolve » : fondé, sans action sur le compte ;
  - « ban_user » : le compte est banni via `banUserTx` de la modération, et tous les signalements ouverts contre lui
    sont réglés.
- Un modérateur ne peut pas être banni. Tout se fait dans une transaction, donc un refus n'enregistre rien.

| Test | Comportement attendu |
|---|---|
| `the_context_shows_the_messages_around_the_reported_one_and_is_journaled` | Port du test TS : 7 messages affichés autour du 4ᵉ, seul le 4ᵉ marqué, tous « reported », accès journalisé « lea ↔ fan » par admin |
| `a_report_is_dismissed_once_and_the_open_count_follows` | Port du test TS : compteur `openMessages`, statut DISMISSED, second traitement `NOT_FOUND`, journal DISMISS_REPORTS avec la note |
| `ban_user_bans_the_account_and_settles_every_open_report_about_it` | Port du test TS : compte banni, les 2 signalements passent ACTIONED, journal BAN_USER et ACTION_MESSAGE_REPORT |
| `banning_a_moderator_is_refused_and_the_report_stays_open` | Port du test TS : `FORBIDDEN`, signalement toujours ouvert, aucune entrée de journal |
| `resolve_settles_only_this_report_and_leaves_the_account_alone` | « resolve » : ce signalement seul, ACTIONED avec modérateur et date, journal « lea → fan » avec la note nettoyée, compte intact |
| `a_ban_from_a_report_revokes_sessions_and_journals_the_ban` | Le bannissement supprime les sessions du membre et journalise BAN_USER avec la note |
| `unknown_or_handled_reports` | Signalement inconnu : `NOT_FOUND` (contexte et décision) ; déjà traité : « This report was already handled. » |
| `the_context_is_five_before_and_five_after` | Sur 14 messages, le contexte du 7ᵉ va du 2ᵉ au 12ᵉ ; les réponses du signaleur sont « reporter » |
| `a_conversation_report_shows_the_latest_15_messages` | Signalement de conversation : les 15 derniers messages, aucun marqué |
| `every_access_to_a_context_is_journaled` | Chaque ouverture du contexte ajoute une entrée VIEW_CONVERSATION |

## `api.rs`, les routes HTTP

**Fonctionnalité.**
- Mêmes chemins, méthodes, ordre des vérifications et JSON que les routes Next.
- Toutes les routes exigent une session. Les routes admin répondent 404 aux non-modérateurs.
- Ouvrir un fil et envoyer un message vérifient d'abord le flag `messaging` (503 même sans session). Lire, bloquer et
  signaler restent possibles quand il est coupé.
- Les corps suivent les schémas zod. Les erreurs sont traduites selon `oc_locale`.

| Test | Comportement attendu |
|---|---|
| `every_route_needs_a_session` | Les 11 points d'entrée répondent 401 « Sign in to continue. » sans session |
| `the_conversation_flow_and_its_json` | Ouverture `{ id }`, envoi `{ id, mine, body, createdAt }`, boîte `{ conversations: [{ id, with, last, unread }] }`, fil `{ id, with, blocked, messages[{…, reported}] }`, `{ unread }` |
| `the_messaging_flag_only_stops_writing` | Flag coupé : ouverture et envoi en 503 (même sans session) ; lecture, non-lus, blocage et signalement fonctionnent |
| `bodies_are_validated_like_the_zod_schemas` | `creator` de 1 à 40, `body` texte, `reason` dans l'énumération, `messageId` de 1 à 40 ou null, `details` ≤ 500, `decision` dans l'énumération, `note` ≤ 300 : sinon 400 `INVALID_BODY` ; corps qui n'est pas du JSON : 500 `INTERNAL` |
| `domain_errors_are_translated` | Avec `oc_locale=fr` : « Le message est vide. », « Le message est trop long (2000 caractères maximum). » ; en anglais sinon ; fil d'un autre 404 |
| `block_and_unblock` | PUT → `{ blocked: "me" }`, DELETE par la personne bloquée → `"locked"`, DELETE par celle qui a bloqué → `null`, tiers 404 |
| `reporting_over_http` | `{ reported: true }` ; doublon 400 avec le message TS ; `messageId: null` = toute la conversation |
| `admin_routes_are_hidden_from_members` | Membre ou créatrice : 404 sur les trois routes admin |
| `the_moderators_flow_over_http` | File (`?view=done` seulement pour les traités, la première valeur compte), forme exacte d'un élément, contexte en POST seulement (GET → 405), décision `{ ok: true }`, second traitement 404 « This report was already handled. » |
| `foreign_origins_are_refused` | POST depuis un autre site : 403 |

## Écarts connus

- **Messages au même horodatage :** comme Prisma, les messages sont triés par `createdAt` seul. Deux messages de la
  même milliseconde ont un ordre non défini, en Node comme en Rust.
- **Conversation disparue pendant une requête :** si la ligne `Conversation` disparaît entre la vérification et la
  mise à jour, le Rust répond 500 avec un message interne, comme le `P2025` de Prisma en Node. Ce cas n'est pas testé,
  il demande une suppression concurrente.
- **Conversations aux heures de lecture identiques :** à l'ouverture d'une conversation, ses quatre dates prennent
  l'heure du service (`p.now()`) au lieu du `DEFAULT CURRENT_TIMESTAMP` de la base, pour suivre l'horloge des tests.
  L'effet est le même en production.
