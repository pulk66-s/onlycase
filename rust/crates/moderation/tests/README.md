# Tests de la modération et des outils d'administration (`moderation`)

Ces tests couvrent le portage de `src/server/moderation.ts`, `src/server/admin-dashboard.ts`, `src/server/broadcasts.ts`,
`src/server/retention.ts`, `src/server/dsa.ts` (avec `/api/dsa/*`), `src/server/dsa-transparency.ts`, `src/server/legal.ts` (autorités), `src/server/client-errors.ts`,
de la partie administration des flags, et de toutes les routes `/api/admin/*` (sauf celles des autres domaines),
`/api/flags`, `/api/client-errors`, `/api/photos/{id}/report`, `/api/series/{slug}/report` et `/api/csp-report`. Ils reprennent les tests de `moderation.test.ts`, `broadcasts.test.ts` (la
partie orchestration ; les gabarits sont testés dans la crate `mail`) et `flags.test.ts`, puis ajoutent un test pour
chaque refus et chaque branche du TypeScript.

```bash
npm run db:start
cargo test -p moderation                    # tout
cargo test -p moderation --test broadcasts  # un seul fichier
```

## Comment ça marche

- **Une base par test** (`test_support::TestDb`), avec le point de départ de `moderation.test.ts` (`common::setup`) :
  - la collection démo « Golden Hour » publiée, de la créatrice `lunarivera` (`luna@onlycase.local`) ;
  - un compte `admin` de rôle ADMIN ;
  - trois fans (`fan0` à `fan2`), un par signalement nécessaire pour atteindre le seuil de masquage, qui possèdent
    chacun la première photo.
- **L'état est préparé et relu en SQL direct** : signalements, statuts, journal de modération, sessions, échanges.
- **E-mails** : capturés en mémoire (`p.mailer.sent()`). Quand un destinataire doit échouer, un faux serveur SMTP
  (`common::fake_smtp`) refuse `broken@x.fr` avec une erreur 550, comme le mock TypeScript levait « mailbox unavailable ».
- **Horloge** : figée quand une date compte (`p.clock.set`), comme `vi.setSystemTime`.
- **HTTP** : les requêtes passent par tout le routeur, couches communes comprises (contrôle d'origine, erreurs traduites
  avec le cookie `oc_locale`).
- `common/mod.rs` ne contient que des fixtures, des lectures SQL et le harnais HTTP, aucune logique testée.

---

## `reports.rs`, les signalements de photos et les décisions

**Fonctionnalité.** Un membre peut signaler une photo qu'il possède (jamais sa propre création), une seule fois, avec un
motif ; « OTHER » exige des détails. Un motif grave (MINOR, NON_CONSENSUAL, ILLEGAL) masque la photo tout de suite ; les
autres la masquent au troisième signalement ouvert. Le masquage automatique est journalisé au nom de « system ». Une
photo masquée reste comptée comme possédée, sans image. Les modérateurs voient une file (graves d'abord, puis les plus
anciennes) et tranchent tous les signalements ouverts d'une photo d'un coup.

| Test | Comportement attendu |
|---|---|
| `is_only_possible_for_the_owner_of_a_photo_once_with_a_valid_reason` | Inconnu ou créatrice : `NOT_FOUND` ; OTHER sans détails (ou blancs) : `INVALID_INPUT` ; détails enregistrés sans espaces autour ; second signalement : `ALREADY_REPORTED` |
| `refuses_an_unknown_reason` | Motif inconnu : `INVALID_INPUT` « Pick a reason. » |
| `cuts_the_details_at_500_characters` | Les détails sont coupés à 500 caractères |
| `hides_the_photo_at_once_for_a_serious_reason_and_after_several_members_for_the_others` | 2 COPYRIGHT : visible ; le 3ᵉ masque ; MINOR masque tout de suite ; deux HIDE_PHOTO par « system », notes « Automatic: 3 reports » et « Automatic: serious report », libellé `#1 Morning coffee (Golden Hour)` |
| `reporting_an_already_hidden_photo_changes_nothing_more` | Une photo déjà masquée répond `hidden: true` sans nouvelle entrée au journal |
| `keeps_a_hidden_photo_counted_as_owned_but_without_its_image` | Dans la collection : quantité 1, `removed`, pas d'URL d'image ni de miniature |
| `reports_are_rate_limited_per_member` | Au-delà de 10 signalements par heure : `RATE_LIMITED` |
| `lists_reported_photos_with_their_reports_serious_ones_first` | File ouverte : la photo grave d'abord, ses signalements (motif, pseudo, détails) ; compteurs 2 photos signalées, 1 masquée |
| `non_urgent_entries_come_oldest_first_with_their_context` | Sans urgence : le plus ancien dernier signalement d'abord ; photo, collection et créatrice complètes |
| `dismissing_restores_an_automatically_hidden_photo_and_closes_the_reports` | Classer sans suite ré-affiche la photo, signalements DISMISSED avec le modérateur, journal RESTORE_PHOTO + DISMISS_REPORTS, passage dans la vue « done » ; une seconde décision : « These reports were already handled. » |
| `dismissing_a_visible_photo_only_closes_the_reports` | Photo visible : seulement DISMISS_REPORTS |
| `removes_a_photo_then_restores_it` | Retrait : masquée, ACTIONED, note du journal sans espaces ; restauration ; seconde restauration ou photo inconnue : `NOT_FOUND` |
| `suspends_the_collection_taking_it_off_sale_and_restores_it` | Suspension de la collection, puis restauration en LIVE |
| `deciding_without_open_reports_is_not_found_and_changes_nothing` | Photo inconnue ou sans signalement ouvert : `NOT_FOUND`, rien ne change |
| `a_failing_decision_rolls_everything_back` | Une suspension impossible (brouillon) annule toute la décision : signalements ouverts, photo visible, journal vide |
| `a_report_emails_the_moderators` | Chaque signalement prévient les modérateurs en tâche de fond (PHOTO_REPORTED, lien vers l'onglet des signalements) : « urgent » dans l'objet pour un motif grave ; le texte nomme le membre, la photo et la collection, le motif, les détails, et précise si la photo est masquée |
| `reason_labels` | Les libellés des motifs dans l'e-mail (`PHOTO_REASON_LABEL`) |

## `series_reports.rs`, les signalements de collections et les décisions

**Fonctionnalité.** Tout membre qui voit une collection (LIVE ou ARCHIVED) peut la signaler, qu'il en possède des
photos ou non, une seule fois, avec un motif ; « OTHER » exige des détails ; sa créatrice ne le peut pas. Un signalement
ne retire jamais la collection tout seul, même pour un motif grave : un modérateur décide. La file liste une entrée par
collection (graves d'abord, puis les plus anciennes) ; une décision tranche tous ses signalements ouverts d'un coup.

| Test | Comportement attendu |
|---|---|
| `is_open_to_any_member_who_can_see_it_owner_or_not_once_but_not_to_its_creator` | Créatrice : `INVALID_INPUT` « You cannot report your own collection. » ; slug inconnu : `NOT_FOUND` ; OTHER sans détails ou motif inconnu : `INVALID_INPUT` ; un membre sans photo peut signaler, détails sans espaces autour ; second signalement : `ALREADY_REPORTED` |
| `refuses_a_collection_that_is_not_on_public_view` | SUSPENDED, DRAFT, IN_REVIEW : `NOT_FOUND` ; ARCHIVED reste signalable |
| `reports_are_rate_limited_per_member` | Même limite de 10 par heure que les photos (clé `report:<id>`) : `RATE_LIMITED` |
| `never_takes_the_collection_down_by_itself_even_for_a_serious_reason` | Trois MINOR : la collection reste LIVE, journal vide |
| `lists_reported_collections_serious_first_and_settles_them` | File ouverte (grave, couverture, nombre de photos, signalements) ; compteur `openSeries` ; classer : DISMISSED avec le modérateur, collection LIVE, DISMISS_REPORTS (note sans espaces), passage en « done » ; seconde décision : « These reports were already handled. » ; collection inconnue : `NOT_FOUND` |
| `suspends_the_collection_or_bans_its_creator` | Suspension : SUSPENDED, ACTIONED ; après restauration et nouveau signalement, bannir la créatrice suspend et bannit ; SUSPEND_SERIES et BAN_USER au journal |
| `a_report_emails_the_moderators` | SERIES_REPORTED : objet « Collection reported: … » (« Urgent collection report: … » pour un motif grave), membre, collection, créatrice, motif, détails, lien `#admin=collections` |
| `the_routes` | `POST /api/series/{slug}/report` (corps zod, 404 pour un slug inconnu, `{ ok: true }`), `GET /api/admin/series-reports` (404 pour un membre, `?view=done`), `POST /api/admin/series-reports/{seriesId}` (décision `remove` refusée) |

## `series.rs`, suspendre les collections et les relire avant publication

**Fonctionnalité.** Un modérateur suspend une collection publique (jamais un brouillon) et la restaure, sauf si la
créatrice est bannie. Les collections soumises attendent en IN_REVIEW. Approuver les met en vente, rejeter les renvoie en
brouillon avec un motif obligatoire.

| Test | Comportement attendu |
|---|---|
| `suspends_once_and_journals_it` | SUSPEND_SERIES journalisé avec le titre et la note ; une seconde suspension ne change rien |
| `refuses_a_draft_and_an_unknown_collection` | Inconnue : `NOT_FOUND` ; brouillon : « A draft is not public: there is nothing to suspend. » ; une collection archivée se suspend |
| `restores_only_a_suspended_collection_of_a_creator_in_good_standing` | Non suspendue ou inconnue : `NOT_FOUND` ; créatrice bannie : « The creator is banned: lift the ban first. » ; sinon LIVE et RESTORE_SERIES |
| `lists_the_collections_waiting_for_review` | Seules les collections IN_REVIEW, avec date de soumission, créatrice, KYC, caisses et photos par numéro (URL de miniature) |
| `approving_puts_the_collection_on_sale` | Hors relecture : `NOT_FOUND` ; créatrice bannie : « The creator is banned. » ; sinon LIVE, note de relecture effacée, APPROVE_SERIES |
| `rejecting_sends_back_to_draft_with_a_reason` | Sans motif (ou blanc) : « Give the creator a reason. », vérifié avant tout ; hors relecture : `NOT_FOUND` ; motif coupé à 300 caractères, enregistré et journalisé |

## `bans.rs`, bannir et débannir

**Fonctionnalité.** Un bannissement révoque toutes les sessions et les jetons d'API, ferme les échanges en attente, désactive le mode
créateur (caisses hors vente, collections LIVE et ARCHIVED suspendues) et enregistre le motif. On ne bannit ni un
modérateur ni soi-même. Lever le bannissement laisse les collections suspendues.

| Test | Comportement attendu |
|---|---|
| `bans_the_creator_then_unban_reopens_the_account` | Le portage du test TS : session supprimée et compte plus connecté, collection suspendue, créatrice et caisse désactivées, restauration refusée, liste des bannis, débannissement, journal complet |
| `never_bans_a_moderator_or_oneself` | Modérateur : `FORBIDDEN` « Moderators cannot be banned. » ; soi-même : `FORBIDDEN` « You cannot ban yourself. » ; inconnu : `NOT_FOUND` |
| `ban_closes_pending_trades_and_is_idempotent` | Les échanges en attente passent CANCELLED ; motif coupé à 300 ; un second bannissement ne change rien ; motif vide → null |
| `ban_revokes_api_tokens` | Les jetons d'API (MCP) du membre banni sont supprimés, ceux des autres restent (comme `banUserTx`) |
| `ban_suspends_only_public_collections` | Une collection en relecture n'est pas suspendue, mais les caisses passent hors vente |
| `unban_needs_a_banned_account` | Compte non banni ou inconnu : `NOT_FOUND` |

## `lookups.rs`, les recherches des modérateurs

**Fonctionnalité.** La liste de tous les comptes, du plus récent au plus ancien, 50 par page (`skip`), avec le total ;
filtrée par pseudo ou e-mail (sans tenir compte de la casse, `%` et `_` servant de jokers comme dans le SQL de Prisma,
requête nettoyée et coupée à 60 caractères) et/ou aux comptes bannis (le dernier banni d'abord). Chaque compte montre
son rôle, son bannissement, s'il est vérifié, supprimé ou de démo, sa date de création, ses signalements et ses
collections publiques. Aussi les contenus retirés, les compteurs du panneau et le journal.

| Test | Comportement attendu |
|---|---|
| `lists_every_account_newest_first_and_searches_case_insensitively` | Tous les comptes du plus récent au plus ancien, avec le total ; « FAN » trouve fan2, fan1, fan0 ; recherche par e-mail |
| `pages_of_fifty_with_skip` | 50 par page, `skip` donne la suite (un `skip` négatif vaut 0), le total compte tout |
| `percent_and_underscore_are_wildcards` | `f_n1` et `a%n2` servent de jokers |
| `the_query_is_cut_at_60_characters` | Seuls les 60 premiers caractères comptent |
| `a_hit_shows_the_account_state_and_its_public_collections` | Rôle, bannissement, signalements faits, compte de démo (`@onlycase.local`), vérifié / supprimé, collections non brouillon de la créatrice ; les champs JSON dans l'ordre du TS |
| `the_banned_filter_lists_the_banned_accounts_latest_first` | `banned` : les bannis, le plus récent d'abord, avec leur motif ; la recherche s'applique aussi |
| `lists_the_takedowns` | Collections suspendues (avec la créatrice), photos masquées (libellé `#n titre`), la plus récente d'abord |
| `counts_what_is_waiting_and_what_is_taken_down` | Les compteurs du panneau, à vide puis avec des données, en camelCase |
| `the_journal_lists_the_latest_100_entries` | 100 entrées au plus, la plus récente d'abord, `by` = pseudo ou « system », dates ISO |

## `pending_photos.rs`, décider des photos ajoutées à une collection publiée

**Fonctionnalité.** Une photo ajoutée à une collection publiée attend un modérateur. La file les regroupe par collection,
la plus ancienne d'abord (rareté par son nom, miniature). Valider la fait entrer au tirage à partir de maintenant
(`releasedAt`, journal APPROVE_PHOTO). Refuser exige un motif : la photo et ses fichiers sont supprimés (personne ne
l'a jamais tirée), le motif est montré à la créatrice (`#n titre : motif` comme note de relecture), journal
REJECT_PHOTO. Chaque collection en attente compte pour un élément de la file du tableau de bord.

**Méthode.** La collection démo (publiée) avec des photos passées en attente en SQL, exactement ce qu'écrit `addPhoto`,
et un fichier dans un `STORAGE_DIR` temporaire pour le voir supprimé.

| Test | Comportement attendu |
|---|---|
| `lists_the_waiting_photos_by_collection` | Regroupées par collection selon la plus ancienne photo en attente, avec numéro, titre, nom de rareté, date et miniature ; vide quand rien n'attend |
| `approving_releases_the_photo` | `pendingAt` vidé, `releasedAt` = maintenant, journal APPROVE_PHOTO avec la note ; une photo qui n'attend pas : NOT_FOUND |
| `refusing_deletes_the_photo_and_tells_the_creator_why` | Motif obligatoire (« Give the creator a reason. ») ; photo et fichier supprimés, note `#2 Balcony: Blurry`, journal REJECT_PHOTO ; une photo qui n'attend pas : NOT_FOUND |
| `the_counters_and_the_dashboard_count_them` | `pendingPhotos` dans les compteurs ; la file du tableau de bord compte une collection en attente et l'âge de sa plus ancienne photo |
| `deciding_over_http` | `POST /api/admin/photos/{id}` : admins seulement (404 sinon), `approve` ou `reject` (sinon INVALID_BODY), refus sans motif : 400 |

## `dashboard.rs`, le tableau de bord des modérateurs

**Fonctionnalité.** Ce qui attend et depuis combien de jours, la vitesse de traitement sur 30 jours, les actions des 7
derniers jours, et la santé de la plateforme (membres, créatrices actives, collections en ligne, inscriptions, revenu
payé hors fournisseurs gratuits, ouvertures) avec la tendance par rapport aux 7 jours précédents et 14 points
journaliers.

| Test | Comportement attendu |
|---|---|
| `trend_and_js_numbers` | `trend` : rapport d'évolution, null sans valeur précédente ; un nombre entier s'écrit `3`, pas `3.0` |
| `fill_days_covers_every_day_of_the_window` | 14 jours UTC consécutifs finissant aujourd'hui, 0 les jours vides, les valeurs hors fenêtre ignorées |
| `an_empty_platform` | Files à 0, âges et moyennes null, tendances null, 14 points |
| `every_figure_of_a_busy_week` | Chaque chiffre avec des données datées par rapport à l'horloge figée : âge des files, urgences, signalements de collections (une collection, âge 6 j), moyennes 2 h, 8 h et 4 h, actions par type, membres supprimés exclus, tendance 1,5, revenu 2,99 € contre 1,00 € (tendance 1,99), crafts exclus, points journaliers |

## `broadcasts.rs`, les e-mails du super admin aux membres

**Fonctionnalité.** Le super admin écrit à tous, aux créatrices actives ou à une liste choisie. Seuls les comptes
joignables reçoivent l'e-mail : e-mail vérifié, ni banni ni supprimé, jamais un compte démo `@onlycase.local`. L'envoi est
enregistré et journalisé avant le départ du premier message, puis un e-mail personnalisé par destinataire, dans sa
langue. Un échec est compté sans arrêter les autres. Un envoi « en cours » depuis moins d'une heure bloque le suivant.
Chaque copie est réservée avant de partir : un envoi arrêté par un redémarrage reprend une minute plus tard
(`resume_broadcasts`), sans que personne ne reçoive l'e-mail deux fois. Pendant qu'une copie part, sa réservation est
rafraîchie (toutes les 20 s) : un serveur SMTP lent ne fait jamais démarrer un second envoi. Un envoi qui a encore des
copies à envoyer bloque le suivant quel que soit son âge ; un envoi bloqué « en cours » sans aucune ligne de
destinataire est clos par la reprise, avec les compteurs du journal des e-mails.

Compromis assumé, « au plus une fois » : une copie coupée en plein envoi par un plantage, ou partie mais dont
l'écriture au journal a échoué, est comptée en échec et jamais renvoyée. `sentCount` peut donc être un peu sous-estimé,
mais personne ne reçoit l'e-mail deux fois.

| Test | Comportement attendu |
|---|---|
| `reaches_only_verified_active_real_accounts` | 4 membres joignables, 1 créatrice ; bannis, supprimés, non vérifiés et comptes démo exclus |
| `sends_a_personalized_copy_to_every_member_and_keeps_the_counters` | `{username}` remplacé, pied de page en français pour alice, liens cliquables, SENT avec 4/0, journal SEND_BROADCAST « all · 4 » |
| `recipients_come_oldest_first_with_their_language` | Destinataires du plus ancien compte au plus récent, avec leur langue |
| `sends_to_the_creators_or_to_the_hand_picked_members_only` | CREATORS : la créatrice active ; SELECTED : les membres choisis, dédoublonnés, les injoignables écartés ; notes « creators · 1 », « selected · 1 » |
| `counts_the_failures_without_stopping` | Un destinataire refusé par le serveur SMTP : 2 envoyés, 1 échec, l'échec dans le journal des e-mails |
| `delivers_beyond_the_intermediate_saves` | 12 destinataires : tous servis, compteurs finaux exacts |
| `stops_between_two_copies_and_resumes_without_mailing_anyone_twice` | Arrêt (extinction du serveur) après 2 copies : SENDING 2/0 ; juste après le redémarrage, pas de reprise ; une minute plus tard, reprise : chacun a reçu une seule copie, SENT 4/0, lignes de destinataires supprimées |
| `never_mails_a_copy_twice_when_two_deliveries_run_at_once` | Deux envois simultanés du même message : chaque copie ne part qu'une fois, SENT 4/0 |
| `a_slow_copy_keeps_its_claim_fresh_so_no_second_delivery_starts` | Copie retenue par un serveur SMTP lent, lignes datées de 2 min : la réservation est rafraîchie, la reprise ne démarre pas de second envoi ; une seule copie chacun, SENT 3/0 |
| `a_broadcast_with_copies_left_blocks_a_new_one_however_old` | Envoi vieux de 2 h avec des copies restantes : `BROADCAST_IN_PROGRESS` ; sans ligne restante : un nouvel envoi passe |
| `closes_a_broadcast_stuck_sending_with_no_recipient_row` | Envoi « en cours » sans ligne de destinataire : bloque le suivant jusqu'à la reprise, qui le clôt SENT avec 2/1 lus dans le journal (les autres types d'e-mails ne comptent pas) |
| `counts_as_failed_without_resending_a_copy_cut_by_a_crash_and_a_member_banned_meanwhile` | Copie restée SENDING depuis 10 min (plantage) : comptée en échec, pas renvoyée ; membre banni avant son tour : échec, pas d'e-mail ; envoi inconnu : NOT_FOUND |
| `refuses_an_empty_message_an_empty_selection_and_a_second_broadcast_while_one_is_sending` | « Write a subject. », « Write a message. », « Select at least one member. », « No member can receive this email. », « This message is too long. », « Too many members selected. » ; `BROADCAST_IN_PROGRESS` pendant un envoi, même après une heure tant qu'il reste des copies ; sans ligne de destinataire, un envoi de plus d'une heure ne bloque plus |
| `sends_an_html_email_as_written_with_the_username_escaped_and_a_plain_text_part` | HTML envoyé tel quel, pseudo échappé, partie texte tirée du HTML, journal « all · html · 4 » |
| `sends_a_test_to_the_admin_only_without_recording_anything` | Seul l'admin reçoit le test (type BROADCAST_TEST), rien n'est enregistré ; le message est quand même vérifié |
| `the_history_lists_the_broadcasts_newest_first` | Historique du plus récent au plus ancien, tous les champs, `by` null si le compte admin a disparu |
| `searches_the_recipients` | Membres joignables seulement, par pseudo ou e-mail, ordre alphabétique ; sans requête, le plus récent d'abord ; 30 au plus |
| `parses_the_request_body_like_the_zod_schema` | Types, longueurs (200 / 20 000), enum, `html` et `userIds` optionnels mais pas null, 1 000 identifiants au plus |
| `cleans_the_message` | Textes nettoyés, `html` faux par défaut, identifiants dédoublonnés dans leur ordre d'apparition |
| `lists_who_each_broadcast_went_to_from_the_email_log` | Les destinataires d'un envoi lus dans le journal des e-mails (`broadcasts.test.ts`) : dans l'ordre, avec statut et erreur ; un envoi de test n'en fait pas partie ; le second envoi s'arrête au membre choisi ; envoi inconnu : NOT_FOUND |
| `a_copy_to_an_unknown_address_has_no_username` | Une copie envoyée à une adresse sans compte n'a pas de pseudo ; la fenêtre d'un envoi en cours s'arrête une seconde après maintenant |

## `flags.rs`, les interrupteurs côté administration

**Fonctionnalité.** Un flag sans ligne garde sa valeur par défaut (actif). Un changement s'applique tout de suite et
n'est journalisé que s'il change vraiment la valeur.

| Test | Comportement attendu |
|---|---|
| `uses_the_default_when_nothing_is_stored` | Sans ligne en base, `signups` est actif |
| `switches_live_the_guard_refuses_while_off_and_passes_again_once_on` | Coupé : 503 `FEATURE_DISABLED` ; remis : la garde laisse passer |
| `lets_a_member_without_a_verified_age_buy_once_age_verification_is_switched_off` | `AGE_NOT_VERIFIED`, puis l'achat passe une fois le flag coupé |
| `journals_only_real_changes` | off, off, on : deux entrées « off » puis « on » |

## `api_access.rs`, qui peut appeler les routes

**Fonctionnalité.** Toute route `/api/admin/*` exige un modérateur connecté : 401 sans session, 404 pour les autres
(comme une route inexistante). Avec SUPER_ADMIN_EMAIL, seul ce compte modère. Les envois aux membres exigent le super admin
lui-même.

| Test | Comportement attendu |
|---|---|
| `every_route_needs_a_session` | 401 « Sign in to continue. » sur toutes les routes, signalement compris |
| `a_member_gets_not_found_on_admin_routes` | Un membre reçoit 404 `NOT_FOUND` partout sous `/api/admin` |
| `with_a_super_admin_only_that_account_moderates` | Un ADMIN ordinaire : 404 ; le super admin (adresse comparée sans casse ni espaces) : 200, et il est promu ADMIN |
| `broadcasts_are_for_the_super_admin_only` | Sans SUPER_ADMIN_EMAIL, même un ADMIN reçoit 404 ; le super admin : 200 |
| `the_public_flags_need_nothing_and_are_not_cached` | `GET /api/flags` sans session, `Cache-Control: no-store`, les 35 flags |

## `api_moderation.rs`, les routes de modération

**Fonctionnalité.** Mêmes chemins, corps et réponses que les routes Next.

| Test | Comportement attendu |
|---|---|
| `the_report_queue_and_a_decision` | Signalement, file ouverte (tous les champs), `?view=` inconnu = file ouverte, décision `{ ok: true }`, vue « done », erreur traduite en français avec `oc_locale=fr` |
| `the_decision_body_is_validated` | Décision inconnue, absente, note non texte ou trop longue, tableau : 400 `INVALID_BODY` ; corps non JSON : 500 `INTERNAL` ; note null acceptée |
| `restoring_a_photo_takes_an_optional_body` | Sans corps, corps non JSON ou note : accepté ; note trop longue ou `null` : 400 ; photo visible : 404 |
| `actions_on_a_collection` | suspend, restore, approve, reject (motif obligatoire, 400 sinon), action inconnue : 400 |
| `listing_banning_and_unbanning_accounts` | `{ users, total }` avec `?q=` (première valeur d'un paramètre répété), `?banned=1`, `?skip=` (non numérique : 0 ; décimal : 500 comme Prisma) ; ban avec motif, unban, second unban : 404, action inconnue : 400, bannir un modérateur : 403 |
| `the_journal_and_the_dashboard` | Le journal et le tableau de bord en JSON |
| `the_overview_of_the_panel` | Compteurs fusionnés (modération dont les photos en attente, demandes d'accès, retours ouverts, accès en attente, budgets null), contenus retirés, file de relecture (collections et photos ajoutées après publication) ; super admin + TEST_BUDGET=1 : budgets visibles |
| `the_flags_admin` | Liste des 34 flags, changement journalisé et visible dans `/api/flags`, clé inconnue : « Unknown feature. », corps invalides : 400 |
| `reporting_a_photo_over_http` | Corps invalides : 400 ; OTHER sans détails : 400 avec le message ; MINOR : `hidden: true` ; doublon : 409 ; inconnu : 404 |
| `a_foreign_origin_is_refused` | Origine étrangère : 403, rien ne change |

## `api_broadcasts.rs`, les routes d'envoi aux membres

| Test | Comportement attendu |
|---|---|
| `records_answers_then_delivers_in_the_background` | Réponse immédiate `{ id, recipients: 4 }`, envoi en arrière-plan, historique SENT avec 4 envois et compteurs d'audience |
| `refusals_over_http` | Audience inconnue : 400 `INVALID_BODY` ; sujet vide : 400 « Write a subject. » ; envoi en cours : 409 |
| `recipients_and_test_send` | Recherche de destinataires, envoi test `{ to }` personnalisé, corps incomplet : 400 |
| `the_largest_honest_draft_fits_the_broadcast_cap` | Le plus long brouillon (200 + 20 000 caractères de 3 octets, 1 000 destinataires) dépasse 64 Kio et passe ; au-delà de 256 Kio : 413 `PAYLOAD_TOO_LARGE` |
| `lists_the_recipients_of_a_sent_broadcast` | `GET /api/admin/broadcasts/{id}/recipients` : super admin seulement (404 pour un autre modérateur), `{ recipients }` lus dans le journal, 404 pour un envoi inconnu |

## `retention.rs`, la purge des données expirées

**Fonctionnalité.** Chaque jour, les lignes gardées au-delà de leur durée de conservation (`platform::retention::Period`,
docs/RETENTION.md) sont supprimées table par table, par lots courts. Ce qui sert encore est épargné (graine derrière une
ouverture, conversation signalée, retour récompensé de points bêta, signalement ouvert, demande d'accès en attente ou devenue
compte, invitation encore valable) ; les signalements de message pour mineur ou menace restent 5 ans. Chaque lot est pris
`FOR UPDATE … SKIP LOCKED` et le DELETE répète la règle. Une vérification d'identité n'est supprimée qu'après son effacement
chez le fournisseur ; factures, achats, ouvertures, éclats et comptes ne sont jamais touchés. Une vraie passe qui a
supprimé quelque chose écrit une entrée RETENTION_PURGE dans le journal. Flag `retentionPurge` coupé : la passe du jour ne
fait que compter.

| Test | Comportement attendu |
|---|---|
| `never_has_a_rule_on_protected_tables` | Aucune règle sur `Invoice`, `InvoiceCounter`, `Purchase`, `Opening`, `ShardTransaction`, `User` ; 23 durées, 365 jours pour les connexions et pour l'identité des comptes fermés, 5 ans pour les signalements graves ; résumé (échecs compris) ou « nothing » ; forme du DELETE par lot |
| `a_dry_run_counts_and_deletes_nothing` | Deux lignes par règle (un jour après / un jour avant l'échéance) : les comptes par table sont exacts, aucune ligne ni aucun fichier ne disparaît, aucune entrée de journal |
| `a_real_run_deletes_only_what_is_past_its_period_and_is_idempotent` | Lots d'une ligne : seules les lignes échues partent, le fichier joint purgé est effacé, le journal reçoit les comptes ; une deuxième passe ne trouve rien |
| `the_daily_job_needs_the_flag_to_delete` | Flag coupé : comptes sans suppression ; flag activé : suppression |
| `connection_logs_are_kept_one_year` | 364 jours : gardé ; 366 et 800 jours : purgés |
| `rows_another_transaction_is_changing_are_skipped` | Une vieille conversation qui reçoit un message (transaction ouverte) garde la conversation et ses 3 messages |
| `identity_and_age_checks_go_only_after_the_provider_erased_them` | Faux Didit, vérifications d'identité (KYC) et d'âge : effacement réussi → ligne supprimée ; échec → ligne gardée, comptée, journalisée, supprimée à la passe suivante ; la passe à blanc n'appelle pas le fournisseur |
| `the_legal_hold_exclusion_is_the_same_sql_as_node` | Pour chaque règle, dans l'ordre : la condition complète avec l'exclusion des gels (`with_holds`) est exactement celle de Node (`tests/retention_holds.json`, écrit par `rust/tools/retention-holds-golden.ts`) |
| `the_purge_deletes_nothing_held_rule_by_rule_until_the_holds_end` | Un gel sur chaque compte, chaque adresse et chaque photo : règle par règle, la passe à blanc et la vraie passe ne suppriment rien (ni ligne ni fichier) ; gels levés, tout ce qui est échu part |
| `a_narrow_hold_keeps_only_what_it_covers` | Gel d'une conversation (et de ses messages), d'une adresse, des données de connexion d'un compte : seules ces lignes restent, le reste est purgé normalement |

## `legal.rs`, les autorités : retrait d'urgence, gels judiciaires, registre des réquisitions

**Fonctionnalité.** Un modérateur retire d'urgence une photo, une collection ou un compte (contenu pédopornographique,
ou injonction inscrite au registre) : masqué partout tout de suite, preuves gelées, journalisé, exposé des motifs envoyé
sauf confidentialité exigée par l'autorité (alors une date ou une condition, et l'envoi se fait à la main plus tard).
Rien ne le réaffiche (rétablir, lever le ban, réclamation) tant que le retrait ou le gel tient. Le super admin tient le
registre (les comptes visés sont gelés), ses fichiers privés, et exporte un paquet JSON par réquisition dont le SHA-256
est inscrit ; chaque consultation et chaque export sont journalisés.

| Test | Comportement attendu |
|---|---|
| `a_photo_is_taken_down_at_once_with_its_evidence_held` | Photo masquée ; gels : la photo, les données de connexion et le compte de la créatrice ; EMERGENCY_TAKEDOWN ; exposé des motifs REMOVED / ILLEGAL envoyé ; « Rétablir » et un second retrait refusés ; retrait levé : rétablissement possible, les gels restent |
| `a_collection_is_taken_down_with_all_its_photos` | Collection SUSPENDED et marquée, toutes ses photos masquées ; rétablissement refusé ; levée : plus marquée |
| `an_account_is_taken_down_and_an_order_needs_the_register` | Injonction sans réquisition : `INVALID_INPUT` ; compte banni et marqué, levée du ban refusée, ses photos sous retrait |
| `a_confidential_takedown_sends_the_statement_later` | Confidentiel sans date ni condition : `INVALID_INPUT` ; aucun exposé, liste « retenu » ; envoi à la main une fois, la seconde refusée |
| `a_complaint_reversal_never_undoes_a_held_takedown` | Réclamation annulée : `restored` faux, la photo reste masquée |
| `the_register_holds_journals_and_exports_one_hashed_package` | Comptes et conversations visés gelés ; seule la conversation visée est exportée (`requisition.messages` = `named`) ; la consultation du registre est journalisée ; VIEW_REQUISITION ; PDF gardé octet pour octet sous `legal/`, HTML refusé, téléchargement journalisé ; paquet : format, référence, identité, données de connexion, statut KYC sans le lien du fournisseur, rien de non demandé ; SHA-256 et taille inscrits, EXPORT_REQUISITION |
| `in_production_the_register_needs_super_admin_email` | `NODE_ENV=production` sans SUPER_ADMIN_EMAIL : `access` = `{ register: false, fallback: false, missing: true }`, le registre répond 404 même à un ADMIN |
| `a_taken_down_collection_cannot_be_approved` | Collection retirée puis soumise : l'approbation est refusée (`INVALID_INPUT`) |
| `the_register_is_the_super_admins_only` | Avec SUPER_ADMIN_EMAIL, un autre ADMIN reçoit 404 ; sans, accès avec `fallback` ; l'export par la route renvoie `X-Content-SHA256` égal à celui du registre ; gel d'une adresse mise en minuscules |

## `dsa.rs`, le règlement sur les services numériques : signalements, exposés des motifs, réclamations

**Fonctionnalité.** Toute personne, avec ou sans compte, signale un contenu illicite (photo, collection, créateur, message
privé) : nom et e-mail obligatoires sauf pour un contenu pédopornographique, déclaration de bonne foi toujours ; accusé de
réception par e-mail. Une décision qui retire ou restreint un contenu ou suspend un compte envoie l'exposé des motifs à la
personne visée (aussi après une décision sur des signalements de membres) ; l'auteur du signalement reçoit la décision.
Réclamation interne dans les 6 mois avec le lien signé de l'e-mail, sans compte ; un modérateur maintient ou annule.

| Test | Comportement attendu |
|---|---|
| `notices_are_accepted_without_an_account_and_journaled` | Sans compte : ligne `Notice` (cible, libellé, emplacement par défaut `photo:<id>`), RECEIVE_NOTICE par « system », file ouverte avec `receivedAt` et les décisions possibles pour une photo, compteur `openNotices` |
| `notices_are_rate_limited_per_address` | 5 par heure et par adresse, puis `RATE_LIMITED` ; une autre adresse passe ; les identifiants inconnus comptent aussi |
| `only_child_sexual_abuse_notices_can_be_anonymous` | Anonyme accepté pour CHILD_SEXUAL_ABUSE seulement ; sans nom ou e-mail, e-mail invalide, explication vide, sans bonne foi, motif inconnu : `INVALID_INPUT` ; cible inconnue : `NOT_FOUND` ; note de journal « (anonymous) » |
| `the_notifier_gets_an_acknowledgement_without_their_text_a_few_a_day` | Accusé de réception en français (vouvoiement) : référence, catégorie, heure de réception (UTC) et lien `/dsa`, jamais le texte de l'auteur (ni emplacement ni explication : pas de relais d'hameçonnage) ; aucun pour un signalement anonyme ; 3 par jour au plus par adresse, le signalement étant enregistré quand même |
| `ipv6_addresses_are_limited_per_64` | `ip_bucket` : IPv6 ramenée à son /64, IPv4 (même mappée) telle quelle ; par la route, cinq adresses du même /64 épuisent la limite, un autre /64 passe |
| `notices_only_target_what_the_notifier_can_see` | Message privé : seulement par un participant connecté ; photo masquée, créateur inactif, collection suspendue : `NOT_FOUND` |
| `moderator_alerts_are_throttled` | Cinq signalements : deux e-mails aux modérateurs (un par canal, urgent ou non) avec les compteurs |
| `notices_target_photos_collections_creators_and_messages` | Collection depuis son adresse, créateur par @handle, message par id (copie gardée) ; `target_key` |
| `removing_a_photo_sends_the_statement_and_tells_the_notifier` | Photo masquée, `Statement` enregistré, exposé des motifs à la créatrice (décision, contenu, faits, fondement, aucun moyen automatisé, art. 21, lien `s`), décision à l'auteur (lien `n`), journal complet, seconde décision `NOT_FOUND` |
| `no_action_tells_only_the_notifier_and_actions_need_their_reasons` | Action sans faits ou inadaptée : `INVALID_INPUT` ; aucune mesure : pas d'exposé, l'auteur est prévenu |
| `restricts_a_collection_deletes_a_message_suspends_an_account` | Collection SUSPENDED, message supprimé (copie gardée), créatrice bannie ; un exposé par décision, au bon destinataire |
| `decisions_on_member_reports_send_a_statement` | `decide_on_photo` « remove » sans faits pour la personne : `INVALID_INPUT`, rien ne change ; avec : exposé fondé sur les CGU, faits = motifs des signalements + faits écrits, jamais la note interne |
| `the_person_affected_contests_and_a_reversal_restores_the_photo` | Mauvais jeton `INVALID_TOKEN`, texte vide `INVALID_INPUT`, deuxième réclamation `ALREADY_REPORTED` ; annulation : photo réaffichée, e-mail de résultat, journal ; seconde décision `NOT_FOUND` |
| `suspended_members_and_notifiers_can_contest_within_six_months` | Compte banni : réclamation possible ; l'auteur du signalement aussi, et il reçoit le résultat ; après 6 mois : `INVALID_INPUT` |
| `reversing_a_suspension_lifts_the_ban` | Annuler une suspension de compte lève le bannissement |
| `a_later_ban_is_not_lifted_by_a_reversal` | Banni de nouveau par une décision ultérieure : l'annulation ne lève pas ce bannissement (`restored` faux) et l'e-mail dit que l'état actuel résulte d'une autre décision |
| `a_photo_hidden_again_later_stays_hidden` | Photo masquée de nouveau plus tard : elle reste masquée |
| `an_archived_collection_goes_back_to_archived` | Collection ARCHIVED restreinte puis annulation : de nouveau ARCHIVED, pas LIVE |
| `reversing_a_suspension_over_a_photo_restores_everything_it_did` | Compte suspendu pour une photo : photo, collection, profil créateur et caisses rétablis, bannissement levé |
| `reversing_a_creator_restriction_and_a_deleted_message` | Créateur restreint : ses collections reviennent ; message supprimé : annulation partielle (`restored` faux) |
| `acknowledgements_are_capped_per_mailbox_and_site_wide` | `mailbox_key` (minuscules, sans `+étiquette`, sans points pour Gmail) : 4 orthographes d'une même boîte n'ont que 3 accusés ; au-delà de 200 accusés par heure sur le site, le signalement est enregistré sans e-mail |
| `reversing_a_later_decision_keeps_a_photo_hidden_by_an_earlier_one` | Photo masquée par une décision A, décision B sur la même photo puis annulée : elle reste masquée ; une photo masquée automatiquement par les signalements tranchés appartient à la décision |
| `a_statement_without_effects_reverses_as_partial` | Exposé antérieur aux `effects` (`{}`) : rien n'est défait, résultat PARTIAL, e-mail exact |
| `two_complaints_at_once_file_only_one` | Deux réclamations simultanées sur la même décision : une enregistrée, l'autre `ALREADY_REPORTED` (index unique) |
| `the_public_routes_need_a_same_origin_request_not_a_session` | `POST /api/dsa/notices` et `/api/dsa/complaints` : 403 sans Origin, d'un autre site, ou d'un site qui n'est pas APP_URL même avec un Host assorti, 200 sans session, membre connecté gardé comme auteur, 400 sans bonne foi, `INVALID_TOKEN` pour un lien faux |
| `the_moderation_routes_are_for_moderators_only` | Routes `/api/admin/notices` et `/api/admin/complaints` : 401 sans session, 404 pour un membre ; décision invalide 400 (le signalement reste ouvert) ; `?view=done` ; compteurs `openNotices`/`openComplaints` de `/api/admin/overview` |

## `dsa_transparency.rs`, le rapport de transparence DSA (art. 15 et 24)

**Fonctionnalité.** Sur une période (jours UTC, bornes incluses ; par défaut l'année civile précédente), ce qu'a fait la
modération : signalements par catégorie et par origine, décisions sur signalement par type et par motif, délais médian
et P90, actions de notre propre initiative tirées du journal (sans ce qu'ont fait les décisions sur signalement),
exposés des motifs, réclamations et leur issue, suspensions de compte, moyens automatisés. Des nombres et des durées
seulement : de 1 à 4, la case affiche « <5 », et une case de plus est masquée quand une seule pourrait se déduire du
total ; les durées ne sont données qu'à partir de 5 valeurs.

| Test | Comportement attendu |
|---|---|
| `counts_notices_decisions_own_initiatives_complaints_and_suspensions` | Le scénario du test TS (8 signalements, 7 décisions, un masquage automatique puis un retrait sur signalements de membres, un bannissement, 3 réclamations dont une annulée en partie) : chiffres exacts, puis rapport publié (« <5 », médiane 4 h, P90 10 h) sans aucun identifiant, e-mail, pseudo, libellé ni texte libre |
| `small_counts_and_durations` | Plancher « <5 », suppression secondaire, zéros affichés ; médiane et P90 en heures, `None` sous 5 valeurs |
| `the_period_bounds` | Bornes au jour près en UTC (31 décembre 23:59:59.999 inclus, 1er janvier suivant exclu) ; période par défaut ; date invalide, période inversée ou de plus de trois ans : `INVALID_INPUT` |
| `the_route_is_for_moderators_only` | `GET /api/admin/transparency` : 401 sans session, 404 pour un membre, 200 et `Cache-Control: no-store` pour un modérateur, `?from=&to=` respectés, 400 pour une date invalide |

## `client_errors.rs`, les erreurs du navigateur

**Fonctionnalité.** Flag `clientErrors`, coupé par défaut. Les pages envoient les erreurs JavaScript à
`POST /api/client-errors`. Flag coupé : 204, rien de compté, stocké ni écrit. Activé : corps de plus de 8 Kio refusé
(413, annoncé ou lu), limites par adresse (30 / 10 min) et par cookie de session (20 / 10 min) (429), autre site refusé
(403 FORBIDDEN_ORIGIN), corps qui n'est pas un rapport : 204 sans rien stocker. Le rapport est réduit à nouveau (message
nettoyé, frames `/_next/static` du site, chemin sans requête, navigateur et version majeure, jamais qui) et stocké en une
ligne par empreinte et jour UTC (upsert : une avalanche ne fait monter que `count`). Purgé 30 jours après le dernier
rapport. Les tests unitaires du module (`src/client_errors.rs`) reprennent ceux de `src/lib/client-errors.test.ts`
(nettoyage, frames, chemins, navigateurs, lecture du corps, ligne de journal).

| Test | Comportement attendu |
|---|---|
| `flag_off_stores_and_counts_nothing` | Flag coupé : 204, aucune ligne `ClientError` ni `RateLimitHit` |
| `a_storm_raises_one_rows_count` | 10 rapports de la même erreur (dont un connecté) : une ligne, `count` 10, `signedInCount` 1, e-mail et requête retirés, navigateur « Chrome 131 », empreinte = `fingerprint_of` ; une autre erreur : une deuxième ligne |
| `a_new_day_starts_a_new_row` | 23:59:00 et 23:59:30 : une ligne comptée 2 (premier et dernier vu) ; 00:00:10 le lendemain : une nouvelle ligne |
| `a_body_over_the_cap_is_refused` | Plus de 8 Kio, annoncé (Content-Length) ou seulement lu : 413, rien de stocké |
| `rate_limited_per_address_and_per_session` | 31e rapport d'une adresse : 429 RATE_LIMITED, une autre adresse passe ; 21e d'un même cookie de session sur des adresses différentes : 429 |
| `other_sites_and_non_reports` | Origin d'un autre site : 403 FORBIDDEN_ORIGIN ; « garbage », `[]`, message vide : 204 sans ligne |
| `rows_are_purged_after_thirty_days` | Vu il y a 31 jours : purgé ; il y a 29 jours : gardé |

## `model_releases.rs`, l'ouverture des autorisations signées par les modérateurs

**Fonctionnalité.** Flag `modelReleases` : seul un modérateur liste les personnes représentées d'une collection et ouvre
une autorisation signée, avec un motif ; chaque ouverture est inscrite dans `ReleaseAccessLog` et le journal
(`VIEW_MODEL_RELEASE`) avant le déchiffrement en mémoire. Partie « moderator access » de `src/server/model-releases.test.ts`.

**Méthode.** La collection de démo, une personne « Alice » et son autorisation déposées par le code du catalogue, puis
les requêtes passent par le routeur (réponse lue en octets).

| Test | Comportement attendu |
|---|---|
| `only_moderators_open_releases` | Sans session 401 ; membre ou créateur 404 (ouverture et liste) ; rien de journalisé |
| `a_moderator_opens_a_release_with_a_reason` | Motif trop court ou absent : 400 ; sinon le PDF d'origine, `attachment`, `nosniff`, `no-store` ; une ligne `ReleaseAccessLog` et une entrée de journal ; la liste compte l'ouverture et ne montre aucune clé |
| `unreadable_releases_give_one_error` | Clé absente, mauvaise clé, fichier altéré, type stocké hors PDF/JPEG/PNG : la même `RELEASE_UNREADABLE`, chaque tentative journalisée ; autorisation inconnue 404 |

## `csp_report.rs`, les rapports de la CSP

**Fonctionnalité.** `POST /api/csp-report` (`src/server/csp-report.ts`) : les navigateurs y envoient les violations de
la CSP en report-only, aux formats `report-uri` et `report-to`. Une ligne de journal compacte par violation (directive,
origine bloquée, chemin de la page : jamais d'URL complète, de requête ni d'extrait de script), rien n'est stocké.
Exemptée du contrôle d'origine (`ORIGIN_CHECK_EXEMPT`), comme la route Node, qui n'est pas enveloppée par `handle()`.
Le corps est lu (16 Kio au plus) et analysé avant tout : sans violation, ou avec le seul bruit connu des coquilles
statiques (`inline:react-shell`, `inline:next-shell`), la réponse est 204 sans toucher à la base ; la limite par
adresse ne compte que ce qui sera journalisé.

**Méthode.** Requêtes brutes à travers tout le routeur, avec leurs propres `Content-Type`, `Origin` et
`X-Forwarded-For` ; les lignes du limiteur sont insérées en SQL. La réduction des champs est testée dans le module
(`src/csp_report.rs`, `cargo test -p moderation --lib`).

| Test | Comportement attendu |
|---|---|
| `takes_both_formats_whatever_the_origin` | `report-uri` avec `Origin: null`, lot `report-to` d'une autre origine, corps illisible : 204 |
| `refuses_a_body_over_the_cap` | Plus de 16 Kio, annoncés par `Content-Length` ou non : 413 |
| `is_rate_limited_per_address` | 61ᵉ rapport d'une adresse en 10 minutes : 429 ; une autre adresse passe |
| `known_noise_is_answered_without_the_database` | Script de frontière de React ou script de coquille de Next (reconnus à leur extrait) : 204 sans compter, même pour une adresse déjà limitée |

## Écarts connus

- **`GET /api/admin/overview`** : `betaCounts` (`src/server/beta.ts`) et `pendingAccessCount` (`src/server/access-requests.ts`)
  appartiennent aux crates engagement et identité, pas encore portées. Ce sont deux comptages d'une ligne, reproduits à
  l'identique dans `http.rs` (`beta_counts`). Une fois ces crates portées, la route pourra appeler leurs fonctions.
- **Envoi en arrière-plan** : `after()` de Next devient un `tokio::spawn` ; la réponse part avant les e-mails, comme en Node.
- **Course entre deux envois simultanés** : comme dans le TypeScript, la vérification « un envoi est en cours » n'est pas
  verrouillée. Deux `POST` exactement simultanés peuvent donc passer tous les deux. La logique est gardée telle quelle,
  et seul le cas séquentiel est testé.
- **DSA** : à date égale, les files de signalements et de réclamations sont triées par `id` ; zod rapporte toutes les
  erreurs d'un corps invalide, le Rust la première.
- **Ordre des listes imbriquées sans `orderBy`** (caisses d'une collection en relecture, collections d'une créatrice dans
  la recherche) : Prisma ne fixe pas d'ordre ; le Rust trie par `id` pour être déterministe.
- **Paramètre de requête répété** (`?q=a&q=b`) : `searchParams.get` prend la première valeur, l'extracteur axum la
  dernière. Le front n'en envoie jamais deux.
- **`GET /api/flags`** n'est pas enveloppée par `handle()` en Node : une panne de base y donne la page 500 de Next ; en
  Rust c'est la réponse JSON `INTERNAL` commune.
- **`login()` → `ACCOUNT_BANNED`** (test TS du bannissement) appartient à la crate identité. Ici on vérifie l'effet
  observable équivalent : session supprimée et compte plus reconnu comme connecté.
