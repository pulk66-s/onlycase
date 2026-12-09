# Tests du service e-mails (`mail`)

Ces tests vérifient que **chaque e-mail envoyé par le service Rust est identique, octet pour octet, à celui qu'envoie
Node**. Ils couvrent le sujet, le texte et le HTML, dans les deux langues, avec des dates et des montants formatés comme
`Intl`. Ils vérifient aussi l'envoi lui-même (SMTP, console en développement, refus en production, journal de chaque
tentative), le journal des e-mails du panneau admin et les deux routes du service.

```bash
npm run db:start                     # le Postgres de dev (pour send_mail, email_log, api)
cargo test -p mail                   # tout
cargo test -p mail --test golden     # un seul fichier
```

## Comment ça marche

- **Vecteurs de référence** : `golden.json` est produit par **les gabarits TypeScript eux-mêmes**
  (`TZ=Europe/Paris APP_URL=https://onlycase.fr npx tsx rust/tools/mail-golden.ts` depuis la racine). Aucune valeur
  attendue n'est écrite à la main. Il faut le régénérer quand un gabarit TS change, et réexporter le dictionnaire FR
  (`npx tsx rust/tools/export-i18n.ts`) quand une traduction change.
- **Sans base** pour les gabarits (`common::offline`) : une plateforme dont la base n'est jamais contactée.
- **Avec base** pour l'envoi et le journal : une base Postgres par test (`test_support::TestDb`), et un transport choisi
  par test : en mémoire (capture ce qui part), non configuré (pas de SMTP), ou en échec.
- `common/mod.rs` ne contient que ces aides, aucune logique testée.

---

## `golden.rs`, chaque e-mail est celui de Node

**Fonctionnalité.** Après la migration, un membre doit recevoir exactement le même e-mail qu'avant.

| Test | Comportement attendu |
|---|---|
| `every_template_matches_the_typescript_email` | Les 129 e-mails de référence (vérification, réinitialisation, accès bêta accordé / approuvé / refusé / demandé, demande de fonctionnalité, commentaire et nouveau statut d'une demande suivie (extrait de 500 unités UTF-16 qui peut couper un emoji, comme `slice`), alertes de modération (photo et collection signalées, signalement et réclamation DSA), e-mails DSA (accusé de réception, décision à l'auteur du signalement, exposé des motifs, suite d'une réclamation), auto-exclusion, reçu, alerte de dépense, alerte de nouvelle connexion (heure de Paris été et hiver), confirmation de résiliation d'abonnement (payant, gratuit, jamais payé), broadcast texte et HTML, bienvenue bêta), en anglais et en français : même destinataire, type, sujet, texte et HTML |
| `beta_welcome_matches` | Le texte et le HTML de bienvenue avec une autre URL (l'hôte affiché sans `http://`) |
| `html_to_text_matches` | La conversion HTML → texte : blocs cachés, commentaires, liens, sauts de ligne, listes, entités nommées / décimales / hexadécimales / inconnues, espaces |
| `rich_text_esc_and_personalize_match` | Liens cliquables, échappement HTML, et `{username}` remplacé avec la sémantique JavaScript |
| `broadcast_footer_and_frame_match` | Le pied de page et le cadre d'un broadcast dans les deux langues |
| `access_request_html_matches` | Le HTML de la notification de demande d'accès, avec et sans boutons, date en heure de Paris |
| `decision_pages_match` | La page de confirmation d'une décision (avec la demande, une note, un formulaire accepter ou refuser) |
| `signed_tokens_match` | Un jeton signé par Node et par Rust est la même chaîne, et sa vérification donne le même résultat (valide, expiré pile à 14 jours, falsifié, signature tronquée, n'importe quoi, parties en trop, vide) |

## `intl.rs`, dates et montants comme `Intl`

**Fonctionnalité.** Les reçus, alertes, e-mails d'auto-exclusion et de demande d'accès affichent des dates et des
montants au format `Intl` de Node 22, dans le fuseau du serveur (`TZ`), et toujours à l'heure de Paris pour la demande
d'accès. Les espaces insécables du français font partie du format.

| Test | Comportement attendu |
|---|---|
| `long_dates_per_locale` | « October 18, 2026 » (en), « 18 October 2026 » (en-GB), « 18 octobre 2026 » (fr), « 1 février 2026 » |
| `long_dates_with_short_times` | « October 18, 2026 at 2:05 PM », « 18 October 2026 at 14:05 », « 18 octobre 2026 à 14:05 » |
| `twelve_hour_clock_and_day_change` | Minuit = 12 AM, midi = 12 PM ; le jour local peut différer du jour UTC |
| `daylight_saving_time_is_applied` | Paris est à UTC+2 en juillet, à UTC+1 en janvier |
| `money_formats` | « €1,234,567.89 » et « 1 234 567,89 € » (espaces fines insécables entre les groupes, espace insécable avant €), montants négatifs, autres devises écrites avec leur code |
| `rates_with_at_most_two_decimals` | Taux de TVA : 20, 5.5, 20,5, 0,01 |
| `spanish_formats` | Espagnol, prêt avant d'être proposé : « 18 de octubre de 2026 a las 14:05 », « 1234,56 € » mais « 12.345,67 € » (groupes à partir de 5 chiffres) |
| `styles_by_tag` | Une balise prend sa ligne exacte, sinon celle de sa langue (`fr-CA` → français), sinon l'anglais américain |
| `time_zone_comes_from_tz` | Le fuseau vient de `TZ` ; un fuseau inconnu ou vide vaut UTC, comme dans Node |

## `access_email.rs`, décider d'une demande d'accès en un clic

**Fonctionnalité.** L'e-mail « nouvelle demande d'accès » contient des liens signés (HMAC-SHA256 avec
`EMAIL_ACTION_SECRET`, valables 14 jours) pour accepter ou refuser. Un lien n'ouvre qu'une page de confirmation, parce
que les antivirus de messagerie ouvrent tous les liens. Un lien falsifié, échangé ou expiré est refusé avec
`INVALID_TOKEN`. En production sans secret, il n'y a pas de liens, seulement le panneau ; en développement, un secret de
repli est utilisé. Ce qu'a tapé le demandeur est échappé. La route `/api/access-requests/decide` appartient au service
identité et y est testée.

| Test | Comportement attendu |
|---|---|
| `round_trips_and_rejects_a_tampered_swapped_or_expired_token` | Un jeton se vérifie ; une charge falsifiée avec la vraie signature, une signature modifiée, un jeton expiré et n'importe quoi sont refusés |
| `expiry_is_inclusive` | Valide jusqu'à l'instant d'expiration inclus, refusé une milliseconde après |
| `the_refusal_is_invalid_token_with_its_message` | Refus : « This link is invalid or has expired. » (400) |
| `the_secret_comes_from_email_action_secret` | Production sans secret (ou secret vide) : aucun lien ; avec secret : ça marche ; un jeton signé avec un autre secret est refusé |
| `extra_dot_separated_parts_are_ignored` | Comme `token.split(".")` déstructuré, ce qui suit un deuxième point est ignoré |
| `a_signed_but_malformed_payload_is_refused` | Une charge bien signée doit quand même être un objet avec un id texte, approve/reject et une expiration numérique ; une charge `null` donne un 500, comme Node |
| `escapes_what_the_requester_typed_in_the_email` | Nom, message et URL des liens échappés dans le HTML |
| `no_buttons_without_signed_links` | Sans liens signés : pas de boutons, seulement le lien du panneau, « No message » si aucun message |

## `broadcast_email.rs`, les broadcasts du super admin

**Fonctionnalité.** Le super admin écrit un message aux membres, en texte (encadré par OnlyCase, liens rendus
cliquables) ou en HTML complet (envoyé tel quel, avec une partie texte qui en est tirée). `{username}` est remplacé pour
chaque destinataire, et échappé quand il atterrit dans du HTML. Chaque copie se termine par un pied de page dans la langue
du membre. L'envoi à l'audience et les compteurs relèvent du service modération.

| Test | Comportement attendu |
|---|---|
| `a_text_broadcast_is_personalized_and_framed` | Sujet et corps personnalisés, pied de page en français, liens cliquables dans le HTML |
| `an_html_broadcast_is_sent_as_written_with_a_derived_text_part` | HTML envoyé tel quel, pseudo échappé, pas de cadre ; la partie texte commence par le texte lisible et le lien écrit en clair |
| `escapes_the_text_and_only_links_real_urls` | Le texte est échappé, un point final n'entre pas dans le lien |
| `personalize_replaces_every_placeholder_like_replace_all` | Tous les `{username}` sont remplacés ; dans le pseudo, `$&`, `$$`, `` $` `` et `$'` ont le sens qu'ils ont dans `replaceAll` |
| `html_to_text_writes_links_lists_and_paragraphs` | Lien dont le libellé est l'URL écrit une fois, libellé différent : « libellé (url) », puces de liste, au plus deux sauts de ligne, entités invalides laissées telles quelles |

## `templates.rs`, ce que dit chaque e-mail

**Fonctionnalité.** Ce sur quoi le métier s'appuie : le reçu est la facture sur support durable (numéro, TVA,
quantité, renonciation au droit de rétractation) dans la langue du membre ; l'alerte de dépense prévient à 80 % de la
limite hebdomadaire, à la limite, et au-delà de 100 € par semaine sans limite ; l'e-mail d'auto-exclusion donne la date
de fin.

| Test | Comportement attendu |
|---|---|
| `the_receipt_details_the_invoice` | Numéro dans le sujet, « Total excl. VAT … VAT (20 %) », « Quantity: 10 », droit de rétractation, lien de la facture |
| `the_receipt_is_written_in_the_members_language` | En français : « Total HT », « droit de rétractation » |
| `the_waiver_date_falls_back_to_the_issue_date` | Sans date de renonciation, la date d'émission est affichée à sa place |
| `spend_alert_levels` | Rien sous 80 %, NEAR_LIMIT dès 80 %, LIMIT_REACHED à la limite, rien avec une limite à 0, HIGH_SPEND dès 100 € sans limite |
| `each_spend_alert_has_its_message` | Une phrase par niveau, puis l'aide et comment couper les alertes |
| `self_exclusion_gives_the_end_date` | La date de fin dans la langue du membre |
| `access_request_text_lines` | Ligne « créateur » seulement pour un créateur, message cité seulement s'il existe, liens en un clic seulement s'ils existent, puis le lien du panneau |
| `feature_request_lists_attachments` | Pièces jointes listées seulement s'il y en a |
| `account_emails_carry_their_link_and_kind` | Chaque e-mail de compte porte son lien et son type (VERIFY, RESET…) pour le journal |

## `send_mail.rs`, envoyer un e-mail et journaliser chaque tentative

**Fonctionnalité.** `send_mail` confie l'e-mail au serveur SMTP, depuis `MAIL_FROM` (par défaut « OnlyCase
<no-reply@onlycase.local> »). Sans SMTP, l'e-mail est affiché dans la console en développement et refusé en production
(`MAIL_UNAVAILABLE`, 503). Chaque tentative est journalisée (destinataire en minuscules, type, sujet, SENT ou FAILED avec
l'erreur), jamais le corps. En développement avec `MAIL_DEV_LINKS=1`, le premier lien de chaque e-mail est gardé par
destinataire.

| Test | Comportement attendu |
|---|---|
| `delivers_and_logs_sent` | Envoyé depuis l'expéditeur par défaut, avec texte et HTML, journalisé SENT avec l'adresse en minuscules |
| `the_sender_comes_from_mail_from` | `MAIL_FROM` remplace l'expéditeur |
| `without_smtp_in_production_the_email_is_refused_and_logged_failed` | Production sans SMTP : `MAIL_UNAVAILABLE` « No SMTP configured », journalisé FAILED |
| `without_smtp_in_development_the_email_is_printed_and_logged_sent` | Développement sans SMTP : affiché dans la console, journalisé SENT |
| `a_transport_failure_is_returned_and_logged` | Un échec du serveur remonte à l'appelant (500) et est journalisé FAILED avec son message |
| `the_log_never_keeps_the_body` | Le journal ne contient jamais le corps ni son lien à usage unique |
| `long_subjects_and_errors_are_cut` | Sujet coupé à 300 caractères, erreur à 500 |
| `a_broken_log_never_stops_an_email` | Si la base refuse la ligne du journal, l'e-mail part quand même |
| `dev_links_keep_the_latest_link_per_recipient` | Seulement avec `MAIL_DEV_LINKS=1` hors production ; premier lien gardé par destinataire ; un e-mail sans lien garde le précédent |

## `email_log.rs`, le journal des e-mails du panneau admin

**Fonctionnalité.** Le super admin voit qui a reçu quel e-mail (du plus récent au plus ancien, 100 par page), retrouve
un destinataire par adresse ou par pseudo, filtre les échecs, et voit combien d'e-mails sont partis ou ont échoué sur 7
jours. Les entrées de plus de 180 jours sont supprimées à chaque lecture.

| Test | Comportement attendu |
|---|---|
| `records_every_email_with_its_template_and_recipient` | Chaque e-mail envoyé est listé avec son type, son statut et le pseudo du compte qui a cette adresse (quelle que soit la casse) ; compteurs à jour |
| `finds_a_recipient_by_address_or_username_and_filters_the_failures` | Recherche par morceau de pseudo ou d'adresse (sans tenir compte de la casse pour le pseudo), filtre FAILED |
| `the_search_keeps_prisma_wildcards` | Comme le `contains` de Prisma, `_` et `%` restent des jokers |
| `drops_entries_older_than_the_retention_period` | Les entrées de plus de 180 jours disparaissent à la lecture |
| `pages_of_one_hundred_with_a_before_cursor` | 100 par page, `more` s'il en reste, `before` donne la page suivante, une date invalide est ignorée |
| `counters_cover_the_last_seven_days` | Les compteurs ne comptent que les 7 derniers jours |

## `api.rs`, les routes du service

| Test | Comportement attendu |
|---|---|
| `the_email_log_is_for_the_super_admin_only` | `GET /api/admin/emails` : 401 sans session, 404 pour un membre ou un ADMIN qui n'est pas le super admin ; pour le super admin, le journal (forme JSON, dates `…Z`), filtrable par statut (une valeur inconnue est ignorée) et par destinataire |
| `the_dev_mail_helper_only_exists_in_development` | `GET /api/auth/dev-mail` : 404 sans corps si les liens de dev sont coupés ou en production ; sinon `{ link }` ou `{ link: null }` |

## `review_alerts.rs`, les e-mails aux modérateurs

**Fonctionnalité.** Un retour bêta, le signalement d'une photo ou d'un message, une collection ou des photos soumises
à relecture, une demande de budget de test : chacun envoie un e-mail au super admin (`SUPER_ADMIN_EMAIL`), ou à tous
les admins non supprimés s'il n'est pas défini. Sans compte pour l'adresse du super admin, elle reçoit quand même
l'e-mail, en français. L'e-mail est écrit dans la langue du destinataire, avec un lien vers le bon onglet du panneau
(`/#admin=<section>`). Il part en tâche de fond et une erreur d'envoi est seulement journalisée (`src/server/review-alerts.ts`).

**Méthode.** Admins écrits en SQL ; transport en mémoire, ou en échec pour vérifier que rien ne remonte. Les points
d'appel (retours, signalements, soumissions, budget) sont testés dans leurs crates.

| Test | Comportement attendu |
|---|---|
| `the_email_lists_the_lines_then_the_link` | Objet et lignes dans la langue du destinataire, lignes nulles retirées, lignes vides gardées, puis une ligne vide et le lien ; journalisé sous le type de l'alerte |
| `recipients_are_the_super_admin_or_every_admin` | Sans super admin : tous les admins non supprimés ; avec : seulement ce compte ; sans compte : l'adresse elle-même en français ; personne sans admin |
| `notifies_each_moderator_in_their_language` | Chaque modérateur reçoit l'e-mail dans sa langue, avec le lien vers l'onglet sur `APP_URL` |
| `never_fails` | Un serveur d'e-mails en panne n'interrompt rien (l'échec est dans le journal) |
| `the_spawned_version_runs_in_the_background` | La version lancée en tâche de fond rend la main tout de suite ; l'e-mail arrive ensuite |

## Écarts connus

- **Fuseau horaire** : Node formate dans le fuseau du processus (`TZ`, sinon celui du système). Le Rust fait pareil
  (`TZ`, sinon le fuseau système via `iana-time-zone`). Un fuseau `TZ` inconnu vaut UTC dans les deux cas.
- **Devises autres que l'euro** : seul l'euro a son symbole (« €2.99 », « 2,99 € »), comme dans tous les usages actuels.
  Une autre devise est écrite avec son code, alors qu'ICU utiliserait parfois un symbole (« $US »).
- **Entités HTML invalides** dans un broadcast HTML (`&#1114112;`, surrogates) : `String.fromCodePoint` lève une
  exception dans Node, ce qui fait échouer l'envoi ; le Rust laisse l'entité telle quelle dans la partie texte.
- **Décodage base64url laxiste** d'un jeton : Node ignore les caractères hors alphabet ; le Rust les ignore aussi, mais
  un jeton malformé à ce point est de toute façon refusé, puisque la signature porte sur la chaîne brute.
- **Recherche du journal** : Prisma n'échappe pas `%` et `_` dans `contains` (vérifié sur le SQL généré) ; le Rust non
  plus.
