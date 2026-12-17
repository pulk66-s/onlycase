# Tests du service identité (`identity`)

Ces tests vérifient les comptes : inscription par mot de passe ou Google, vérification de l'adresse, connexion, mot de
passe oublié, bêta fermée (demandes d'accès, décisions, invitations), profil et réglages, export des données et
suppression du compte, double authentification (flag `twoFactor`), alertes de nouvelle connexion (flag `loginAlerts`), identité des comptes fermés (flag `retainDeletedIdentity`), avec les 37 routes correspondantes. Ils reprennent tous les tests de `accounts.test.ts`,
`access-requests.test.ts`, `account-deletion.test.ts` et `profile.test.ts`, plus ce qui concerne l'identité dans
`flags.test.ts` (Google et `signups`), `moderation.test.ts` (connexion refusée après bannissement), `referrals.test.ts`
(parrainage à l'inscription) et `beta.test.ts` (invitations, export et effacement des données bêta).

```bash
npm run db:start
cargo test -p identity                    # tout
cargo test -p identity --test api_google  # un seul fichier
```

## Comment ça marche

- **Une base par test** (`test_support::TestDb`), clonée du schéma Prisma.
- `common::setup()` reproduit le `beforeEach` de `accounts.test.ts` : `APP_URL=http://app.test` (le `appUrl()` simulé
  des tests TS) et le flag `beta` **coupé** (inscription ouverte). `setup_with(settings())` garde les flags par défaut
  (bêta fermée) ; `INVITE_ONLY=1` se règle par les paramètres.
- **E-mails capturés en mémoire** (`p.mailer.sent()`) : on suit leurs liens (`verify_token`, `reset_token`,
  `invite_token`). Les e-mails partis sans être attendus (bienvenue bêta, notification du super admin) sont attendus
  avec `wait_for_mail`.
- **Horloge simulable** (`p.clock`) pour les expirations (lien de 24 h, lien de réinitialisation d'1 h).
- **Faux Google** : un petit serveur axum local joue les points d'entrée `token` et `userinfo` de Google
  (`GOOGLE_TOKEN_URL`, `GOOGLE_USERINFO_URL`) et enregistre ce qu'il reçoit.
- Les achats des tests de profil passent par la vraie économie (`economy::Economy`) sur la collection démo.
- `common/mod.rs` ne contient que des fixtures, des lectures et le harnais HTTP (routeur réel + couches communes de
  `platform` : contrôle d'origine, erreurs traduites).

---

## `golden.rs`, parité avec le TypeScript et Next

**Fonctionnalité.** Les petites fonctions de l'identité se comportent exactement comme en Node. Les valeurs attendues
sont produites par zod, le code TS et le code de cookies de Next eux-mêmes (`npx tsx rust/tools/identity-golden.ts`).

| Test | Comportement attendu |
|---|---|
| `emails_are_validated_like_zod` | `z.string().email().max(254)` (et `.or(z.literal(""))` à l'inscription) accepte et refuse les mêmes adresses |
| `emails_are_normalised_like_the_ts` | `normalizeEmail` : `trim()` JavaScript puis minuscules |
| `cookie_values_are_encoded_like_encode_uri_component` | Valeurs des cookies encodées comme `encodeURIComponent` |
| `google_usernames_start_from_the_same_base` | Pseudo Google : nom en minuscules, `[a-z0-9_]` seulement, 16 caractères, « membre » à défaut |
| `usernames_follow_the_same_format` | `/^[a-zA-Z0-9_]{3,20}$/` |
| `oauth_parameters_are_serialised_like_url_search_params` | Paramètres Google identiques à `URLSearchParams` |
| `cookies_are_written_like_next` | `Set-Cookie` identiques à Next (`normalizeCookie` + `stringifyCookie`) |
| `the_export_is_pretty_printed_like_json_stringify` | L'export est `JSON.stringify(v, null, 2)` |

## `signup.rs`, inscription et vérification de l'adresse

**Fonctionnalité.** L'inscription exige les cases « 18 ans » et CGU, un mot de passe solide et un pseudo libre. Le compte
naît non vérifié et un lien de 24 h est envoyé ; la connexion est refusée avant vérification. Une nouvelle inscription
avec une adresse existante ne révèle rien et renvoie seulement le lien à un compte à mot de passe non vérifié.

| Test | Comportement attendu |
|---|---|
| `creates_an_unverified_account_sends_a_link_and_refuses_sign_in_until_verified` | Compte non vérifié (adresse normalisée, mot de passe haché, CGU datées), un e-mail avec le lien, `EMAIL_NOT_VERIFIED` avec le bon mot de passe, `INVALID_CREDENTIALS` sinon ; la graine serveur du compte existe |
| `the_link_verifies_the_address_and_adulthood_in_mock_mode_only_once` | Le lien vérifie l'adresse et, avec `AGE_VERIFICATION=mock`, l'âge ; il ne sert qu'une fois |
| `age_is_only_validated_by_the_mock_outside_production` | Sans le mock, ou en production, l'âge n'est pas validé |
| `requires_age_and_terms_a_strong_password_and_a_free_username` | `CONSENT_REQUIRED`, `WEAK_PASSWORD`, `USERNAME_TAKEN` |
| `a_second_sign_up_with_the_same_address_reveals_nothing_and_resends_the_link` | Rien de créé, lien renvoyé ; l'ancien lien ne marche plus |
| `nothing_is_resent_to_a_verified_unknown_or_password_less_account` | Aucun e-mail pour une adresse vérifiée, inconnue ou sans mot de passe |
| `an_expired_or_wrong_purpose_link_is_invalid` | Lien expiré, de réinitialisation ou inventé : `INVALID_TOKEN` |
| `the_account_and_its_email_use_the_sign_up_language` | Le compte et l'e-mail sont dans la langue de l'inscription |
| `a_mail_failure_does_not_fail_the_sign_up` | Un échec SMTP ne fait plus échouer l'inscription : le lien part après la réponse (son délai et ses échecs ne trahissent pas l'adresse) ; l'échec est dans le journal des e-mails |

## `login.rs`, connexion et mot de passe oublié

**Fonctionnalité.** La connexion refuse, dans l'ordre : mauvais couple (même réponse pour une adresse inconnue, le
mot de passe est quand même calculé), compte banni, adresse non vérifiée. Le lien de réinitialisation (1 h) ne part
que vers une adresse vérifiée ; il déconnecte tous les appareils.

| Test | Comportement attendu |
|---|---|
| `resets_the_password_signs_out_sessions_and_only_emails_verified_addresses` | Portage du test TS : sessions supprimées, seul le nouveau mot de passe marche, rien pour une adresse inconnue ou non vérifiée |
| `the_reset_link_works_once_expires_after_an_hour_and_needs_a_strong_password` | Lien à usage unique (consommé même si le mot de passe est refusé), expiré après 1 h |
| `a_reset_verifies_an_address_that_was_not_verified_yet` | Une réinitialisation vérifie une adresse qui ne l'était pas |
| `a_banned_account_can_not_sign_in` | `ACCOUNT_BANNED` après le mot de passe |
| `unknown_address_password_less_account_and_wrong_password_answer_alike` | Même `INVALID_CREDENTIALS` dans les trois cas ; adresse insensible à la casse et aux espaces |

## `google.rs`, connexion Google

**Fonctionnalité.** Une identité Google se reconnecte à son compte, se lie au compte de même adresse (un mot de passe
jamais vérifié est effacé), ou crée un compte vérifié avec consentement, inscriptions ouvertes et, en bêta, adresse
approuvée.

| Test | Comportement attendu |
|---|---|
| `creates_an_already_verified_account_only_with_consent` | Compte vérifié sans mot de passe, seulement avec consentement ; reconnexion sans consentement |
| `refuses_an_unverified_google_address` | `EMAIL_NOT_VERIFIED` |
| `links_an_existing_account_and_invalidates_a_never_verified_password` | Liaison, mot de passe jamais vérifié effacé (anti-prise de compte) |
| `a_verified_account_keeps_its_password_when_google_is_linked` | Un compte vérifié garde son mot de passe |
| `refuses_another_google_identity_and_banned_accounts` | Autre identité Google : `INVALID_CREDENTIALS` ; compte banni : `ACCOUNT_BANNED` |
| `blocks_account_creation_when_sign_ups_are_off_but_not_existing_members` | Flag `signups` coupé : pas de création, reconnexion possible |
| `a_taken_username_gets_four_random_digits` | Pseudo pris : 4 chiffres aléatoires ; sans base utilisable : « membre » |
| `lets_an_approved_address_and_only_it_sign_up_with_google_in_the_closed_beta` | En bêta : seule l'adresse approuvée, sa demande est utilisée, e-mail de bienvenue |
| `the_age_mock_applies_to_google_sign_ups_and_links` | Le mock d'âge s'applique à la création et à la liaison |
| `fetches_the_profile_with_the_code_and_the_pkce_verifier` | Échange du code avec secret, URI de retour et vérificateur PKCE ; jeton envoyé en Bearer |
| `an_incomplete_profile_or_a_failing_google_is_an_error` | `email_verified` autre que `true` = non vérifié ; profil incomplet ou Google en erreur = erreur |
| `the_authorization_url_carries_the_state_and_the_challenge` | URL d'autorisation complète, défi S256 du vérificateur, état et vérificateur neufs |
| `google_needs_both_a_client_id_and_a_secret` | Google configuré seulement avec les deux |

## `beta_access.rs`, bêta fermée

**Fonctionnalité.** En bêta fermée (`INVITE_ONLY=1` ou flag `beta`, actif par défaut), seules les adresses approuvées
s'inscrivent (sauf le super admin). Une demande reçoit toujours la même réponse ; l'approbation envoie une invitation
unique de 14 jours qui crée un compte déjà vérifié ; le refus envoie un e-mail poli ; tout est journalisé.

| Test | Comportement attendu |
|---|---|
| `the_beta_is_closed_by_invite_only_or_by_the_flag` | Fermée par `INVITE_ONLY=1` ou le flag ; ouverte sans les deux |
| `refuses_sign_up_until_the_request_is_approved` | Inscription (mot de passe ou Google) refusée jusqu'à l'approbation ; lien `?invite=` ; l'inscription normale utilise la demande |
| `lets_a_declined_address_back_in_only_once_approved` | Redemander ne rouvre pas une demande refusée ; une approbation ultérieure ouvre l'accès |
| `approves_even_when_the_email_can_not_be_sent_and_says_so` | `{ mailed: false }`, demande quand même approuvée |
| `ignores_requests_from_existing_accounts_and_lists_who_signed_up` | Demande d'un membre ignorée ; la liste indique qui s'est inscrit |
| `is_open_to_everyone_outside_the_closed_beta` | Inscription libre hors bêta |
| `the_super_admin_is_notified_of_new_requests_once_per_address` | Une notification par adresse, en français par défaut, avec les liens signés |
| `nobody_is_notified_without_a_super_admin` | Sans `SUPER_ADMIN_EMAIL`, aucune notification |
| `the_super_admin_signs_up_without_a_request_and_is_the_only_moderator` | Le super admin s'inscrit sans demande, seul modérateur ; les autres admins sont rétrogradés |
| `an_approval_emails_a_one_time_link_that_creates_a_verified_account` | Invitation : compte vérifié sous l'adresse invitée, lien usé, journal avec le modérateur, e-mail de bienvenue |
| `keeps_the_invitation_when_the_username_is_taken_and_refuses_an_expired_one` | Pseudo pris : invitation conservée ; expirée : refusée et signalée ; nouvelle approbation = nouveau lien, l'ancien reste mort |
| `answers_the_same_way_for_members_and_repeat_requests_and_emails_a_polite_refusal` | Même réponse, demande en attente rafraîchie (nom nettoyé), refus envoyé et journalisé |
| `decisions_on_refused_used_or_unknown_requests` | Refuser deux fois ne fait rien ; demande utilisée : `INVALID_INPUT` ; inconnue : `NOT_FOUND` |
| `the_welcome_email_is_for_the_closed_beta_only` | Pas d'e-mail de bienvenue hors bêta |
| `an_approved_address_signing_up_normally_is_welcomed` | Une adresse approuvée inscrite normalement est accueillie |

## `referral_signup.rs`, parrainage à l'inscription

**Fonctionnalité.** Le parrain est retenu à l'inscription (cookie `oc_ref`) et crédité une fois l'adresse prouvée :
lien de vérification, inscription Google, invitation bêta (le code voyage avec la demande d'accès).

| Test | Comportement attendu |
|---|---|
| `remembers_the_referrer_at_sign_up_and_credits_them_once_verified` | Retenu à l'inscription, crédité à la vérification, une seule fois |
| `ignores_an_unknown_code_and_a_sign_up_without_a_code` | Code inconnu ignoré, pas de code = pas de parrain |
| `rewards_a_google_sign_up_at_once` | Inscription Google récompensée tout de suite |
| `linking_google_to_an_unverified_referred_account_rewards_the_referrer` | Lier Google à un compte parrainé non vérifié récompense le parrain |
| `keeps_the_referrer_with_the_access_request_and_rewards_them_when_the_invitation_creates_the_account` | Le parrain suit la demande d'accès et est crédité à l'invitation |

## `account_deletion.rs`, effacement du compte (RGPD)

**Fonctionnalité.** La ligne `User` reste, pseudonymisée ; tout ce qui identifie la personne disparaît. Les messages
servant de preuve à un signalement sont vidés au lieu d'être supprimés. Les ventes d'une créatrice s'arrêtent.

| Test | Comportement attendu |
|---|---|
| `wipes_personal_data_and_keeps_the_row_and_needs_the_password` | Mot de passe exigé, données effacées, sessions supprimées, adresse réutilisable, second effacement : `NOT_FOUND` |
| `deletes_messages_and_conversations_but_keeps_those_a_report_relies_on` | Message signalé vidé (« [deleted] »), instantané intact, autres messages et fils supprimés |
| `takes_a_creators_draws_off_sale` | Collections archivées, drops et formules désactivés, profil « Deleted creator » |
| `a_banned_account_can_not_erase_itself` | `FORBIDDEN` |
| `erases_the_beta_data_blocks_tokens_email_log_trades_and_ends_subscriptions` | Demande d'accès, feedback, demandes de fonctionnalités et leurs fichiers, votes et abonnements aux demandes (ses commentaires sur les demandes des autres restent, vidés comme un commentaire supprimé), points bêta, cases favorites (celles des autres restent), parties et progression du combat de cartes, blocages, jetons, journal des e-mails, échanges ouverts ; abonnements terminés (`ACCOUNT_CLOSED`) |
| `erases_the_request_on_account_deletion_and_includes_it_in_the_data_export` | Portage de `beta.test.ts` : l'export contient la demande et le feedback, l'effacement les retire |
| `defers_the_erasure_of_a_held_account_until_the_hold_is_lifted` | Compte gelé : fermé tout de suite (plus de mot de passe ni de session, adresse non vérifiée) mais identifiable, DEFER_ERASURE ; rien de plus tant que le gel tient ; gel levé : effacement terminé, COMPLETE_ERASURE |
| `a_held_conversation_keeps_its_messages_until_the_hold_ends` | Conversation gelée : ses messages et l'identité de leur auteur restent, le reste du compte est effacé ; gel levé : messages effacés, compte pseudonymisé |
| `a_conversation_with_a_held_party_is_kept_whole` | L'autre partie est gelée : la conversation et tous ses messages restent (même prédicat que la purge) ; une conversation non couverte est effacée |
| `held_connection_logs_keep_the_identity_and_a_confidential_hold_is_not_told` | Données de connexion gelées : pseudo, @ de créateur, vérification d'identité et vérifications d'âge gardés ; gel venu d'une réquisition confidentielle : `erasureDeferred` faux, DEFER_ERASURE note la confidentialité |
| `dsa_notices_statements_and_complaints_are_exported_and_the_notifier_anonymised` | DSA : l'export liste les signalements faits (connecté ou avec son adresse), les exposés des motifs reçus et les réclamations ; la suppression du compte efface nom et adresse de l'auteur sur ses signalements, qui restent le temps de leur conservation |
| `erases_the_age_checks_here_and_at_didit` | Portage de `age-verification.test.ts` : les vérifications d'âge du membre sont supprimées et effacées chez Didit (`DELETE`), celles des autres restent ; le crédit dépensé (`ProviderUsage`) reste compté |

## `profile.rs`, profil, limites et réglages

| Test | Comportement attendu |
|---|---|
| `self_exclusion_blocks_purchases_and_crafts_and_can_be_extended_but_not_shortened` | Achats et crafts bloqués, prolongeable, pas raccourcissable, fin à la date |
| `self_exclusion_cancels_a_pending_raise_and_is_confirmed_by_email` | Annule une hausse de limite en attente, e-mail de confirmation |
| `refuses_a_purchase_until_the_withdrawal_waiver_is_given` | Achat refusé jusqu'à la renonciation |
| `asks_for_the_terms_again_until_the_current_version_is_accepted` | `termsOutdated` jusqu'à l'acceptation de la version courante |
| `aggregates_statistics_and_history` | 10 ouvertures, 1 achat, 26,90 € ; un craft est une ouverture, pas un achat |
| `a_fresh_profile_has_empty_statistics` | Profil neuf : statistiques vides |
| `the_profile_reports_the_age_check_at_the_provider` | `ageCheckStatus` : `APPROVED` si l'âge est vérifié, sinon le statut de la dernière session (`null` sans session) ; `ageCheckAvailable` vrai seulement avec un fournisseur d'âge configuré |
| `the_limit_goes_down_at_once_up_only_after_the_delay_and_stays_capped` | Baisse immédiate, hausse après 48 h, plafond 500 € (`INVALID_LIMIT`) |
| `the_profile_reports_the_spending_alert_level` | Niveau d'alerte selon la dépense et la limite |
| `exports_the_users_data_only` | L'export ne contient que les données du membre |
| `includes_messages_and_never_leaks_an_unrevealed_server_seed` | Messages « me / them » ; graine active jamais exportée, graine révélée oui |
| `exports_feature_comments_and_votes` | Commentaires (sauf supprimés) et votes du membre sur le tableau des demandes, avec le titre de la demande, du plus ancien au plus récent |
| `exports_favourite_cases` | Cases favorites du membre (slug, nom, date), de la plus ancienne à la plus récente ; jamais celles d'un autre |
| `the_export_has_the_shape_of_the_node_export` | Clés et ordre de l'export Node |
| `paginates_and_filters_the_history` | Pagination (5 à 100), lots, recherche par numéro, titre, caisse, collection, dates, ordre |
| `changes_the_username_with_format_and_uniqueness_checked` | Format et unicité du pseudo |
| `changes_the_password_only_with_the_current_one_and_revokes_sessions` | Mot de passe actuel exigé, sessions révoquées |
| `a_password_less_account_adds_a_password_without_a_current_one` | Un compte Google ajoute un mot de passe sans l'actuel |

## Les routes : `api_auth.rs`, `api_google.rs`, `api_access.rs`, `api_me.rs`

**Fonctionnalité.** Le contrat HTTP des 31 routes : ordre des vérifications (flag, limite de débit, corps), statuts,
JSON, cookies `Set-Cookie` identiques à Next, redirections 303, pages HTML de décision.

### `api_auth.rs` — Inscription, connexion et comptes (`/api/auth/*`)

| Test | Comportement attendu |
|---|---|
| `register_creates_the_account_with_the_cookies_language_and_referral` | Sign-up answers `{ ok, signedIn: false }`, sends the link in the visitor's language and keeps the referral cookie. |
| `register_checks_the_flag_then_the_rate_limit_then_the_body` | Sign-up checks, in order: the `signups` flag (503), the rate limit (429 after 10 per hour), then the body (400). |
| `register_refusals_keep_their_status_and_message` | Domain refusals of the sign-up keep their status and translated message. |
| `register_with_an_invitation_signs_in_at_once` | An invitation signs in at once (`signedIn: true` and a session cookie), whatever email is typed (even empty). |
| `login_opens_a_session_cookie` | Sign-in opens a session cookie (Path=/, 30 days, HttpOnly, SameSite=lax; Secure only in production) and the session works; wrong pairs are 401 INVALID_CREDENTIALS, an unverified address 403. |
| `login_gives_the_browser_the_accounts_language` | Signing in on a browser without a language cookie gives it the account's language (`oc_locale`, one year); a language already chosen is kept. |
| `login_prefers_the_browsers_language_and_stores_it` | Without a usable cookie, the browser's language (if offered) wins over the account's and goes into both the cookie and the account; an unknown cookie is replaced. |
| `the_session_cookie_is_secure_in_production` | The session cookie is Secure in production. |
| `login_validates_the_body_then_limits_attempts_per_address` | Sign-in: an invalid body is 400 before any rate limit; 8 attempts per address per 15 minutes. |
| `logout_deletes_the_session_and_clears_the_cookie` | Sign-out deletes the session and clears the cookie (`Max-Age=0`), even without a session. |
| `request_access_limits_first_then_validates_and_always_says_ok` | Request-access: rate limit first (5 per hour), then the body; `adult: true` required with its message; same answer for a known address; the name is trimmed. |
| `resend_and_forgot_password_always_say_ok_and_limit_per_address` | Resend and forgot-password: always `{ ok: true }`; 3 per hour per address (after the body check). |
| `reset_password_route_changes_the_password_with_the_emailed_link` | Reset-password: body checked (token 10 to 200 characters), then the link; the new password works. |
| `verify_email_redirects_to_the_sign_in_screen` | The verification link redirects (303) to `/?verified=1`, or `/?error=invalid_link` when used or made up. |
| `auth_config_tells_the_sign_in_screen_what_is_available` | The sign-in screen's configuration. |
| `dev_bypass_creates_a_signed_in_test_account_in_development_only` | Dev bypass: 404 without a body unless MAIL_DEV_LINKS=1 outside production; then a verified `dev-…@onlycase.local` account, signed in. |
| `a_foreign_origin_is_refused` | A state-changing request from another site is refused (403) before anything else. |

### `api_google.rs` — Connexion Google (`/api/auth/google*`)

| Test | Comportement attendu |
|---|---|
| `the_start_route_redirects_to_google_and_keeps_the_flow_in_a_cookie` | The start route redirects to Google and keeps state, verifier and consent in the `oc_oauth` cookie. |
| `without_a_google_client_both_routes_say_unavailable` | Without a Google client: both routes send back home with `google_unavailable`. |
| `the_callback_signs_up_and_signs_in` | A full sign-up through the callback: account created, session cookie set, the flow cookie cleared, back home. |
| `the_callback_sends_an_account_with_two_factor_to_the_code_step` | Flag twoFactor: an account with 2FA comes back to `/?twofactor=1` with the `oc_2fa` cookie and no session (method google kept); flag off: signed in as before. |
| `the_callback_refusals_redirect_with_their_error` | Every refusal of the callback, with its error code in the redirect and the flow cookie cleared. |
| `the_callback_says_access_not_granted_in_the_closed_beta` | During the closed beta an unapproved address gets `access_not_granted`. |
| `an_incomplete_profile_or_the_rate_limit_is_google_failed` | An incomplete Google profile, or too many callbacks from one IP (30 per 15 min), is `google_failed`. |
| `the_referral_cookie_reaches_the_google_sign_up` | The referral cookie reaches the Google sign-up. |
| `a_null_flow_cookie_is_a_500_as_in_node` | A flow cookie holding JSON `null` throws in Node (a 500), once a code is present. |

### `api_access.rs` — Décisions sur les demandes d'accès et invitations

| Test | Comportement attendu |
|---|---|
| `moderators_list_and_decide_from_the_panel` | Moderators list requests by status (PENDING when missing or unknown) and decide; everyone else gets 404. |
| `the_email_link_only_shows_a_confirmation_page` | GET only asks for confirmation (the button posts the same token); nothing is decided. |
| `the_confirmation_button_decides` | The button's POST decides: approval emails the invitation ("Access granted" + note), refusal says "Request declined"; a second click says it was already done. |
| `a_confirmation_from_another_site_gets_the_html_refusal_page` | Le POST de confirmation venant d'un autre site est refusé par la route elle-même avec sa page HTML 403 « Origin not allowed », comme dans Node (route non enveloppée par `handle()`, exemptée du contrôle d'origine commun) ; rien n'est décidé. |
| `the_page_says_when_the_invitation_email_could_not_be_sent` | An approval whose email fails says so on the page. |
| `invalid_links_and_missing_requests_have_their_page` | Invalid, missing or expired links show the error page with its status (400); a deleted request 404; a POST without a form field or with another content type is an invalid link too. |
| `deciding_on_a_used_request_shows_the_refusal` | Deciding on a request already used by an account shows the refusal message with its status (400). |
| `the_invitation_lookup_tells_who_it_is_for` | The invitation lookup: `{ email, name }`, 400 INVALID_TOKEN otherwise, 30 per 15 minutes per IP. |

### `api_me.rs` — Routes du membre, langue et comptes de développement

| Test | Comportement attendu |
|---|---|
| `every_me_route_needs_a_session` | Every `/api/me` route answers 401 without a session. |
| `me_returns_the_profile_and_follows_the_language_cookie` | The profile route returns the profile and aligns the account's language with the cookie; without a cookie the account keeps its language and the browser gets it as its cookie; an unknown language is replaced by the member's language. |
| `the_tips_route_marks_turns_off_and_resets` | The tips route: the `onboardingTips` flag first (503 while off), then the body (400); marks a tip seen once, turns tips off and on, starts over; `/api/me` follows. |
| `the_tips_route_is_rate_limited` | The tips route: 120 changes per hour, then 429. |
| `the_migration_marks_existing_accounts_as_having_seen_every_tip` | The migration's backfill marks every existing account as having seen all the tips; a later account starts with none. |
| `the_settings_routes_validate_and_apply` | Limit, self-exclusion, waiver, terms and username routes validate their body and answer like the service. |
| `the_password_route_keeps_this_device_signed_in` | Changing the password opens a fresh session on this device and ends the others; 10 per hour. |
| `only_the_profile_route_clears_a_stale_session_cookie` | A session the server no longer knows: `GET /api/me` answers 401 and clears the cookie (`Max-Age=0`); any other route answers a plain 401 with no `Set-Cookie`, so a request still in flight after a password change cannot delete the new cookie. |
| `the_delete_route_erases_the_account_and_signs_out` | Erasing: the password is checked; a body that is not JSON reads as `{}`; the cookie is cleared. |
| `the_delete_route_is_rate_limited` | Erasing is limited to 5 attempts per hour. |
| `the_export_route_downloads_a_pretty_json_file` | The export is a pretty-printed JSON attachment. |
| `the_history_route_validates_its_query` | The history route takes the list parameters plus `onlyNew=1` / `bundle=1` (any other value is refused). |
| `the_locale_route_sets_the_cookie_and_the_account` | The language route sets a one-year cookie for everyone and the account of a signed-in member. |
| `the_dev_switcher_lists_and_signs_into_local_accounts_in_development_only` | Dev switcher: 404 unless MAIL_DEV_LINKS=1 outside production; it lists verified unbanned local accounts (newest first) and signs into one of them; anything else is NOT_FOUND. |

## `bruteforce.rs`, force brute et énumération des adresses

**Fonctionnalité.** Mot de passe oublié, renvoi du lien et inscription répondent la même chose, avec le même statut,
pour une adresse connue et une inconnue, sans attendre le serveur de mail (le jeton et l'e-mail partent après la
réponse). À l'inscription, une adresse existante est refusée exactement comme une nouvelle (pseudo pris, bêta fermée).
Chaque route est limitée par adresse IP (un /64 en IPv6) et, quand elle prend une adresse e-mail, par adresse e-mail.
Mot de passe réinitialisé ou changé, compte effacé : les jetons d'API partent avec les sessions, comme en TS.

| Test | Comportement attendu |
|---|---|
| `forgot_and_resend_answer_the_same_for_known_and_unknown_addresses` | 200 `{ ok: true }` pour toute adresse, même serveur de mail en panne (échecs journalisés après la réponse) ; seuls les comptes existants reçoivent un lien |
| `sign_up_answers_the_same_for_new_and_existing_addresses` | Même réponse pour une adresse nouvelle, vérifiée ou non vérifiée ; lien pour la nouvelle et la non vérifiée seulement ; pas de second compte |
| `a_taken_username_is_refused_whatever_the_address` | Pseudo pris : même 409 `USERNAME_TAKEN` que l'adresse existe ou non (même le pseudo du compte lui-même) |
| `closed_beta_refuses_existing_and_unknown_addresses_alike` | Bêta fermée : même 403 `ACCESS_NOT_GRANTED` pour une adresse non approuvée, qu'elle ait un compte ou non |
| `sign_up_is_limited_per_address` | 5 inscriptions par heure et par adresse e-mail, quelle que soit l'IP |
| `access_requests_are_limited_per_network_and_per_address` | Une clé par /64 IPv6 (changer d'adresse dedans ne remet pas à zéro) ; 3 demandes par heure et par adresse e-mail |
| `the_verification_link_is_limited_per_address` | Au-delà de 30 essais en 15 min depuis une adresse, même un bon lien répond comme un mauvais ; il marche depuis une autre |
| `password_reset_change_and_deletion_revoke_api_tokens` | Réinitialisation, changement de mot de passe et effacement du compte suppriment les jetons d'API du membre |
| `the_google_state_must_match_exactly` | `state` différent (même d'une longueur différente) ou qui n'est pas une chaîne : `error=google_failed` |

## `two_factor.rs`, double authentification (flag `twoFactor`)

**Fonctionnalité.** TOTP (RFC 6238 : HMAC-SHA-1, 6 chiffres, 30 s) : secret affiché en base32 et en URI otpauth://,
stocké chiffré par `TWO_FACTOR_KEY` (AES-256-GCM, le `seal` des autorisations signées), activé par un premier code qui
donne 10 codes de secours à usage unique (hachés). À la connexion (mot de passe ou Google), un compte avec 2FA reçoit
`{ twoFactor: true }` et le cookie `oc_2fa` (10 minutes) au lieu d'une session ; `POST /api/auth/two-factor` ouvre la
session, marquée `Session.twoFactorAt`. Pas ±1, jamais un pas déjà utilisé ; 8 essais par compte et 30 par adresse en
15 minutes, 30 par compte et par jour. Activer ou désactiver demande le mot de passe (sans mot de passe : une session de
moins de 10 minutes) ; l'activation déconnecte les autres sessions. Flag actif : une session de modérateur qui n'est pas
passée par la 2FA reçoit TWO_FACTOR_REQUIRED sur les routes de modération et ne voit que ce que voit un membre
(`may_moderate`) ; le super admin réinitialise la 2FA d'un membre (journalisé). Flag coupé : la connexion répond exactement comme avant. Reprend `two-factor.test.ts` et `totp.test.ts`.

| Test | Comportement attendu |
|---|---|
| `hotp_matches_rfc_4226` | Vecteurs de la RFC 4226 (annexe D) |
| `totp_matches_rfc_6238` | Vecteurs de la RFC 6238 (annexe B) en SHA-1, SHA-256 et SHA-512, 8 chiffres ; 6 chiffres pour les applis |
| `base32_matches_rfc_4648_and_the_uri_is_what_apps_read` | Vecteurs base32 de la RFC 4648, URI otpauth:// |
| `match_step_accepts_the_neighbouring_steps_only` | Pas courant ±1 seulement |
| `recovery_codes_are_unambiguous_and_normalized` | Format xxxxx-xxxxx sans caractère ambigu, même hachage que le TS |
| `with_the_flag_off_nothing_changes` | Connexion identique (corps, cookies) même avec une 2FA active ; routes 2FA en FEATURE_DISABLED ; modération sans 2FA |
| `enrolment_shows_the_secret_once_and_activates_on_a_first_code` | Secret chiffré en base, mauvais code refusé, 10 codes de secours hachés, pas de deuxième configuration |
| `without_the_key_enrolment_is_refused` | Sans `TWO_FACTOR_KEY` : TWO_FACTOR_UNAVAILABLE (503), le reste marche |
| `sign_in_asks_for_the_code_before_the_session` | Défi en attente puis code ; cookies exacts ; journal des connexions ; jeton à usage unique |
| `replay_is_refused_and_the_window_is_one_step` | Même code refusé la deuxième fois ; ±1 pas accepté, ±2 refusé ; un pas antérieur refusé |
| `a_recovery_code_works_once` | Code de secours (casse, tiret, espaces indifférents) une seule fois |
| `code_attempts_are_limited_per_account_and_per_address` | 8 essais par compte, 30 par adresse |
| `an_expired_or_missing_challenge_asks_to_log_in_again` | Sans cookie ou défi expiré : INVALID_TOKEN |
| `a_member_turns_it_off_with_a_code` | Désactivation avec un code valide ; connexion au mot de passe seul ensuite |
| `moderators_must_turn_it_on_to_moderate` | TWO_FACTOR_REQUIRED (403) pour un modérateur sans 2FA, routes membre intactes, 404 pour un membre |
| `the_super_admin_resets_a_members_two_factor` | Réinitialisation journalisée (RESET_TWO_FACTOR), 2FA exigée du super admin, 404 pour les autres |
| `the_moderation_gate_is_per_session` | Session volée avant l'activation : déconnectée ; session sans le code : « reconnecte-toi » ; session du code : modère ; 2FA supprimée : plus aucune |
| `a_locked_moderator_session_has_member_visibility` | Session de modérateur sans 2FA : `may_moderate` faux (revue, photos…) ; flag coupé : rien n'est lu |
| `enrolment_needs_the_password_again` | Sans le mot de passe (absent ou faux) : REAUTHENTICATION_REQUIRED à la configuration et à l'activation |
| `a_google_account_needs_a_fresh_session` | Compte sans mot de passe : session de plus de 10 minutes refusée, session récente acceptée |
| `enrolment_is_atomic` | La configuration n'écrase jamais un secret actif ; deux activations simultanées du même code : une seule réussit |
| `code_attempts_are_capped_per_day` | 30 essais par compte et par jour, même erreur RATE_LIMITED |
| `the_first_password_of_a_google_account_needs_a_recent_sign_in` | Flag coupé : comme avant ; flag actif : premier mot de passe refusé depuis une session de plus de 10 minutes, accepté depuis une session récente |
| `a_password_change_keeps_the_two_factor_mark` | Après un changement de mot de passe, la nouvelle session garde la marque 2FA : le modérateur modère toujours |

## `connection_log.rs`, le journal des connexions (LCEN)

**Fonctionnalité.** Chaque tentative de connexion est une ligne de `ConnectionLog`, gardée un an : connexion par mot de
passe (réussie, mauvais mot de passe, adresse inconnue, compte suspendu…), retour de Google (réussi, ou refusé après
l'échange du code), compte créé depuis une invitation bêta (connecté tout de suite). Elle garde le compte concerné (ou
aucun), l'adresse derrière le proxy, le navigateur coupé à 300 caractères, la méthode, le résultat et le code d'erreur ;
jamais de mot de passe, de jeton ni l'adresse saisie. Une tentative refusée avant tout contrôle (limite de débit, Google
annulé) n'est pas journalisée. Les jetons d'API (`token`) restent côté Node : `/api/mcp` n'est pas porté.

| Test | Comportement attendu |
|---|---|
| `password_sign_ins_and_refusals_are_logged` | Réussite, INVALID_CREDENTIALS (compte connu, puis inconnu : sans compte), ACCOUNT_BANNED ; IP = dernière entrée de X-Forwarded-For, navigateur gardé |
| `a_rate_limited_attempt_is_not_logged` | 429 sans ligne |
| `no_password_token_or_typed_address_is_stored` | Ni mot de passe (bon, faux, deviné), ni adresse saisie, ni jeton de session (ni son hash) dans les lignes |
| `an_invited_sign_up_is_a_connection` | Inscription par invitation : une ligne `register` réussie pour le nouveau compte |
| `google_sign_ins_and_refusals_are_logged` | Réussite, puis ACCOUNT_BANNED avec le compte ; Google annulé et limite atteinte : rien |
| `a_google_failure_without_a_profile_has_no_account` | Profil incomplet : ligne sans compte, motif ERROR |
| `long_browsers_are_cut_and_a_broken_log_never_fails` | Navigateur coupé à 300, adresse `local` sans proxy ; une ligne impossible à écrire n'échoue pas |

## `login_alerts.rs`, alertes de nouvelle connexion (flag `loginAlerts`)

**Fonctionnalité.** Après une connexion réussie (mot de passe, Google, ou l'étape du code de double authentification),
un e-mail si l'appareil n'a pas servi sur ce compte depuis 90 jours. Un appareil : famille de navigateur, système (tirés
du User-Agent, sans versions) et réseau (IPv4 /24, IPv6 /64), comparés au journal des connexions (lignes réussies
`password`, `google`, `register`) ; rien de nouveau n'est stocké. Pas d'e-mail pour la première connexion après
l'inscription, au plus un par compte et par heure (limiteur `login-alert:<compte>`), envoyé après la réponse ; aucune
partie de l'adresse IP dans l'e-mail. Flag coupé (défaut) : rien n'est écrit ni envoyé. Port de `login-alerts.test.ts`.

| Test | Comportement attendu |
|---|---|
| `browser_family_and_system_without_versions` | Chrome, Firefox, Safari, Edge, Samsung Internet, Opera ; Windows, Linux, iOS, macOS, Android, ChromeOS ; rien pour curl ou un User-Agent vide |
| `the_network_is_a_slash_24_or_a_slash_64` | `203.0.113.0/24`, `2001:db8:1:2::/64`, IPv4 mappée comme son IPv4, `local` et une adresse invalide telles quelles |
| `the_device_key` | Une mise à jour du navigateur ou une adresse renumérotée dans le même /24 : même appareil ; autre navigateur, système ou réseau : nouveau |
| `the_email` | Date en heure de Paris (été, hiver), appareil approximatif, méthode, lien `/?forgot=1`, texte seul ; français (tutoiement) et espagnol |
| `with_the_flag_off_nothing_changes` | Réponses `{"ok":true}` identiques, rien dans `EmailLog` ni `RateLimitHit`, aucun e-mail |
| `first_sign_in_skipped_known_device_quiet_new_device_alerted` | Première connexion : rien ; appareil connu : rien ; nouvel appareil : un e-mail, journalisé `LOGIN_ALERT`, sans l'adresse |
| `register_rows_failures_and_tokens` | Compte créé depuis une invitation : première connexion ignorée, son appareil connu ; échecs et jetons d'API ne comptent pas |
| `the_ninety_day_window` | Vu il y a 91 jours : nouveau ; il y a 89 jours : connu |
| `one_email_per_hour` | Trois nouveaux appareils de suite : un seul e-mail (`Burst`) ; une heure plus tard, le suivant part |
| `two_factor_completion` | L'alerte part à l'étape du code, avec « then a two-factor code » |
| `google_sign_in` | Première connexion Google (création du compte) ignorée ; nouvel appareil : méthode « Google account » |
| `account_deletion` | La suppression du compte efface le compteur horaire et le journal des e-mails ; plus aucune alerte (`Gone`) |

## `identity_retention.rs`, identité des comptes fermés (flag `retainDeletedIdentity`)

**Fonctionnalité.** Flag activé, la suppression du compte garde d'abord, dans sa transaction, ce que le membre a donné à
l'inscription (e-mail, nom d'utilisateur, identifiant Google, date de création ; pour un créateur, identifiant et nom de
créateur ; jamais le mot de passe), en JSON chiffré AES-256-GCM par `IDENTITY_RETENTION_KEY`, lié à l'id de clé et à l'id
du compte (table `RetainedIdentity`) ; le compte est pseudonymisé comme avant. Flag activé sans clé valable : le compte est
quand même effacé, rien n'est gardé, une ligne `[identity-retention]` est écrite. Flag coupé (défaut) : rien ne change.
Port de `identity-retention.test.ts` (la commande `npm run identity:reveal` n'existe qu'en Node).

| Test | Comportement attendu |
|---|---|
| `reads_what_node_wrote` | Une ligne chiffrée par le TS (clé de test) se déchiffre à l'identique en Rust ; avec un autre id de compte : rien |
| `round_trip_bound_to_the_user_and_the_key` | Chiffré puis déchiffré à l'identique ; autre compte ou autre id de clé : rien ; sans clé : rien n'est chiffré (« IDENTITY_RETENTION_KEY is not set ») |
| `flag_off_keeps_nothing` | Flag coupé, même avec une clé : compte pseudonymisé, aucune ligne `RetainedIdentity`, aucune alerte |
| `flag_on_keeps_the_sign_up_identity_encrypted` | Une ligne, datée de la suppression, illisible en clair, qui se déchiffre en e-mail, nom, identifiant Google et date de création d'avant la pseudonymisation |
| `flag_on_keeps_a_creators_names` | Identifiant et nom de créateur d'avant la suppression |
| `flag_on_without_a_key_still_erases_and_keeps_nothing` | Clé absente ou mal formée : compte pseudonymisé, aucune ligne, le contrôle de la clé l'annonce |
| `flag_on_under_a_legal_hold_the_erasure_is_still_deferred` | Gel judiciaire sur le compte : l'effacement reste reporté (e-mail et pseudo gardés sur le compte), la ligne chiffrée est écrite à la fermeture, avec l'identifiant Google lu avant d'être effacé |

## Écarts connus

- **Tri à égalité** : l'historique trie aussi par achat puis position quand plusieurs ouvertures ont la même date (Prisma
  laisse cet ordre indéfini) ; l'export trie par `id` les listes sans `orderBy` dans le TS.
- **Ordre des clés de l'export** : celui des `select` Prisma.
- **Numéro de photo hors des entiers 32 bits** dans la recherche : 500, comme le refus de Prisma.
- **Points d'entrée Google** réglables (`GOOGLE_AUTH_URL`, `GOOGLE_TOKEN_URL`, `GOOGLE_USERINFO_URL`) pour les tests ;
  non définis, ce sont ceux de Google.
- **Valeurs non textuelles dans le profil Google** (un `sub` numérique, par exemple) : refusées en Rust, acceptées par
  le TS. Google n'en envoie jamais.
