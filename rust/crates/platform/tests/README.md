# Tests du socle commun (`platform`)

`platform` reprend l'infrastructure du code Node dont dépendent tous les services. Côté serveur : erreurs, couche
HTTP, flags, rate limit, mots de passe, sessions, authentification, super admin, listes paginées et journal de
modération. Côté langues : `src/i18n`. Une divergence ici se propagerait partout. Ces tests vérifient donc que chaque
brique se comporte **exactement** comme son équivalent TypeScript, souvent en le comparant au TypeScript lui-même.

```bash
npm run db:start                             # le Postgres de dev (tests avec base)
cargo test -p platform                       # tout
cargo test -p platform --test auth           # un seul fichier
npx tsx rust/tools/platform-golden.ts        # régénère golden.json depuis le code TypeScript
```

## Comment ça marche

- **Vecteurs de référence.** `golden.json` est produit en exécutant le code TypeScript : `interpolate`, `translate`,
  `localeOfRequest`, `new AppError(code)`, `listParams`, `hashPassword`, `assertStrongPassword` et `clientIp`, plus le
  parseur de cookies de Next.js (`RequestCookies`), `new URL().host`, `Number()`, `String(n)` et les méthodes de
  chaînes de JavaScript. Aucune valeur attendue n'est écrite à la main.
- **Mots de passe dans les deux sens.** Les hachages faits par Node sont vérifiés en Rust. Les hachages faits en Rust
  sont vérifiés par le `verifyPassword` de Node : le test lance `npx tsx rust/tools/platform-verify-password.ts`, il
  faut donc Node.
- **Base réelle** pour les sessions, l'authentification, les flags, le journal et le rate limit : une base par test,
  état préparé et relu en SQL, horloge figée quand le temps compte.
- **HTTP** : un petit routeur dont chaque route renvoie un type d'erreur, appelé à travers les couches communes
  (contrôle d'origine puis traduction), comme le seront tous les services.
- `common/mod.rs` ne contient que des helpers (chargement des vecteurs, fixtures, envoi de requêtes).

---

## `errors.rs`, le contrat des erreurs

**Fonctionnalité.** Chaque refus a un code et un statut HTTP fixe (`src/server/errors.ts`). Son message est un gabarit
anglais avec des `{placeholders}` : le gabarit sert de clé de traduction, les valeurs sont insérées ensuite. Sans
gabarit, le code est son propre message.

| Test | Comportement attendu |
|---|---|
| `every_code_has_the_status_of_the_typescript_table` | Les 54 codes de `errors.ts` existent en Rust avec le même statut et le même message par défaut, et aucun code en plus |
| `templates_and_vars_are_kept_apart` | Le gabarit et les valeurs restent séparés ; `message()` donne le texte rempli |
| `invalid_and_internal_errors_have_no_app_code` | Corps invalide (avec le chemin du champ) et erreur interne n'ont pas de code métier |
| `a_unique_violation_is_recognised` | Une violation de contrainte unique (P2002) est reconnue, les autres erreurs SQL non |

## `i18n.rs`, l'API parle la langue du membre

**Fonctionnalité.** L'anglais est la langue source et le texte anglais sert de clé. Le français vient du dictionnaire
du code Node, exporté en JSON. Une traduction manquante retombe sur l'anglais, et les `{placeholders}` sont remplis
après traduction. La langue d'une requête est donnée par le cookie `oc_locale`, sinon (visiteur non connecté) par la
meilleure langue proposée d'`Accept-Language`, sinon l'anglais. Les langues sont des données : le registre de
`src/i18n/locales.ts`, exporté dans `locales.json` ; ajouter une langue ne demande pas de code Rust.

| Test | Comportement attendu |
|---|---|
| `interpolate_matches_typescript` | 11 gabarits : placeholders connus remplacés partout ; inconnus, mal formés, avec espaces ou accents laissés tels quels |
| `translate_matches_typescript` | 13 clés dans les deux langues : entrée française si elle existe, clé anglaise sinon |
| `locale_of_request_matches_typescript` | 22 en-têtes `Cookie` : le premier `oc_locale=` en début d'en-tête ou après un `;` décide ; valeur non gérée → anglais |
| `locale_of_reads_every_cookie_header` | Plusieurs en-têtes `Cookie` sont joints comme le fait Node |
| `locales_parse_and_format` | Langue stockée ramenée à une langue gérée ; balises Intl `en-GB` / `fr-FR` ; libellés ; (dé)sérialisation JSON |
| `accept_language_matches_typescript` | 24 en-têtes `Accept-Language` (q, régions, `*`, q mal formé, membre connecté, cookie) : même langue que `localeOfRequest` |
| `only_offered_languages_are_picked` | Une langue dont le flag est coupé n'est prise ni dans l'en-tête ni dans le cookie |
| `registry_is_data` | Registre : anglais et français toujours proposés, espagnol derrière le flag `lang_es` (proposé seulement flag actif), préfixes `""`, `/fr` et `/es` ; textes légaux validés en anglais et français, l'espagnol se rabat sur le français |
| `plural_categories_match_intl` | Catégories CLDR comme `Intl.PluralRules` : anglais « one » pour 1, français pour 0 et 1 (« many » pour les millions), espagnol |
| `plurals_pick_the_form_of_the_language` | `plural` : 0 au singulier en français, clé `…|one` quand l'anglais n'a qu'une forme, repli sur l'anglais |

## `text.rs`, les chaînes comme en JavaScript

**Fonctionnalité.** Les limites de longueur comptent en unités UTF-16, `trim()` suit la définition JavaScript des
espaces, et les nombres s'écrivent comme `String(n)`. Avec les règles de Rust, on n'accepterait pas les mêmes entrées
que Node, ni les mêmes coupures.

| Test | Comportement attendu |
|---|---|
| `trim_length_and_slice_match_javascript` | trim, longueur et `slice(0, n)` identiques au JS sur 13 entrées (accents, emoji, tous les types d'espaces) |
| `slice_never_splits_a_character` | Une coupe qui tomberait au milieu d'un emoji le laisse entièrement de côté |
| `note_trims_cuts_and_drops_empty_notes` | Note facultative : trim, coupe, vide = aucune note |
| `numbers_are_written_like_javascript` | `String(n)` sur 19 nombres, dont les seuils de notation exponentielle, NaN et les infinis |

## `list_query.rs`, les paramètres des listes paginées

**Fonctionnalité.** Paramètres `q` (100 caractères max), `page` (≥ 1), `pageSize` (5 à 100), `order` (asc / desc),
`from` et `to`, tous facultatifs. Les valeurs vides sont ignorées et la dernière valeur d'une clé répétée l'emporte.
Les nombres passent par `Number()`, et un `to` donné en jour couvre toute la journée.

| Test | Comportement attendu |
|---|---|
| `number_coercion_matches_javascript` | `Number(s)` sur 36 chaînes : décimaux, signes, `0x` / `0o` / `0b`, `Infinity`, espaces, NaN pour le reste |
| `list_params_match_zod` | 26 query strings acceptées ou refusées comme zod, avec les mêmes valeurs |
| `a_refused_parameter_is_an_invalid_body_on_that_field` | Un refus est un 400 `INVALID_BODY` sur le bon champ |
| `query_of_drops_empty_values_and_keeps_the_last` | Valeurs vides ignorées, dernière valeur gardée |
| `end_of_day_is_the_last_millisecond_of_the_day` | `endOfDay` : 23:59:59.999 |

## `password.rs`, les mots de passe

**Fonctionnalité.** Hachage scrypt (N = 16384, r = 8, p = 1, 64 octets, sel de 16 octets) au format
`scrypt$16384$8$1$sel$hash`. Les comptes créés par Node doivent continuer à se connecter côté Rust, et
inversement. Un compte inconnu ou un hachage invalide coûte le même calcul et ne correspond jamais. Un nouveau mot de
passe fait 10 à 128 caractères et ne contient pas la partie locale de l'e-mail si elle fait 4 caractères ou plus.

| Test | Comportement attendu |
|---|---|
| `node_hashes_verify_in_rust` | Les hachages de Node se vérifient en Rust avec le bon mot de passe, pas avec un autre |
| `rust_hashes_verify_in_node` | Les hachages Rust ont le format Node et se vérifient avec `verifyPassword` de Node |
| `missing_or_malformed_hashes_never_match` | Pas de hachage, compte Google seul, format inconnu : jamais de correspondance |
| `stored_parameters_are_ignored` | Les N / r / p stockés ne sont pas lus : les paramètres fixes s'appliquent, comme en Node |
| `base64_is_decoded_leniently_like_node` | Décodage base64 tolérant comme `Buffer.from` (deux alphabets, caractères parasites ignorés, arrêt au `=`) |
| `strength_rules_match_typescript` | Même verdict et même message que `assertStrongPassword` sur 12 entrées |

## `settings.rs`, la configuration

**Fonctionnalité.** Les mêmes variables d'environnement que Node, avec la sémantique de `process.env` : une variable
absente n'est pas une variable vide. Les petites fonctions du TS sont reproduites : `appUrl()`, la clé maître (vérifiée
à l'usage), les modes de budget de test, l'e-mail du super admin et le dossier de stockage.

| Test | Comportement attendu |
|---|---|
| `variables_keep_the_difference_between_unset_and_empty` | Absente = `None`, vide = `Some("")` ; `with` / `without` |
| `production_is_node_env_production` | Seul `NODE_ENV=production` compte comme la prod |
| `app_url_defaults_and_loses_its_trailing_slash` | Défaut `http://localhost:3000`, un seul `/` final retiré, une valeur vide reste vide |
| `the_seed_master_key_is_checked_when_used` | Clé valide utilisée ; invalide = erreur ; absente : clé de secours en dev, erreur en prod |
| `test_budget_modes` | `1` = budget, `unlimited` = illimité, autre valeur = ni l'un ni l'autre |
| `super_admin_email_is_normalised` | Trim JavaScript et minuscules ; vide = aucun |
| `storage_dir_defaults_to_storage` | Dossier `storage` par défaut |

## `time.rs`, les dates

**Fonctionnalité.** Prisma stocke en UTC à la milliseconde, le front attend le format `Date.toJSON()`, et les tests
figent l'horloge comme `vi.setSystemTime`.

| Test | Comportement attendu |
|---|---|
| `truncates_to_the_millisecond` | Les microsecondes sont coupées, pas arrondies |
| `formats_like_a_javascript_date` | `2026-10-18T12:34:56.789Z` |
| `the_clock_can_be_frozen_moved_and_released` | Horloge figée, déplacée, puis rendue au système |
| `milliseconds_round_trip` | Millisecondes depuis 1970, dans les deux sens |
| `iso_strings_parse_like_new_date` | Jour seul (minuit UTC), date-heure avec `Z` ou décalage, sans décalage (UTC) ; le reste est refusé |

## `session.rs`, les sessions

**Fonctionnalité.** Une connexion ouvre une session de 30 jours. Le jeton aléatoire va dans le cookie, et seul son
SHA-256 est stocké en base. Une session expirée est supprimée la première fois qu'on la croise.

| Test | Comportement attendu |
|---|---|
| `hashes_and_tokens_have_the_node_format` | SHA-256 en hexadécimal ; jeton de 32 octets en base64url sans padding |
| `a_session_stores_the_token_hash_and_finds_its_user` | 30 jours, seul le hash est stocké, le jeton retrouve son membre |
| `an_expired_session_is_deleted_when_seen` | À l'échéance, la session ne connecte plus et sa ligne est supprimée |
| `delete_session_removes_only_that_session` | La déconnexion ne supprime que la session de ce jeton |
| `secrets_are_compared_like_same_secret` | `same_secret` : égalité en temps constant (`subtle`), longueurs différentes refusées |

## `auth.rs`, qui est connecté et qui peut modérer

**Fonctionnalité.** Un membre est connecté s'il a une session valide, un e-mail vérifié et aucun bannissement. Le
cookie est lu exactement comme Next.js le lit. Avec `SUPER_ADMIN_EMAIL`, ce compte est le seul modérateur : il est
promu à la connexion, les autres ADMIN sont rétrogradés au démarrage, et les routes admin répondent « introuvable » à
tous les autres.

| Test | Comportement attendu |
|---|---|
| `cookies_are_parsed_like_nextjs` | Même valeur que `RequestCookies` de Next.js sur 16 en-têtes : la dernière l'emporte, valeurs décodées, sans `=` → `"true"` |
| `uri_components_decode_like_javascript` | `decodeURIComponent` : échappements UTF-8 ; séquences invalides refusées |
| `only_a_verified_unbanned_member_with_a_valid_session_is_signed_in` | Sans cookie, jeton vide ou inconnu, e-mail non vérifié, banni, expiré : 401 « Sign in to continue. » |
| `without_a_super_admin_every_admin_moderates` | Sans super admin, tout ADMIN modère ; un membre reçoit 404 ; personne n'est super admin |
| `with_a_super_admin_only_that_account_moderates` | Avec super admin (comparé sans casse ni espaces), lui seul modère ; l'autre ADMIN reçoit 404 |
| `the_super_admin_is_promoted_when_signing_in` | Le super admin devient ADMIN à la connexion, en base aussi |
| `other_admins_are_demoted_at_start_up` | Au démarrage, les autres ADMIN redeviennent CREATOR (profil créateur actif) ou USER ; rien ne change sans super admin |
| `session_cookies_have_the_nextjs_attributes` | Cookie de connexion `Path / Expires / Max-Age / HttpOnly / SameSite=lax` (+ `Secure` en prod) ; déconnexion `Max-Age=0` et session supprimée |
| `a_stale_session_cookie_comes_with_its_clearing_cookie` | `current_user_or_stale` (pour `GET /api/me` seulement) : session inconnue, révoquée ou expirée → le `Set-Cookie` qui efface le cookie (`Max-Age=0`), pour que les réécritures suivent de nouveau la langue du navigateur ; session valide, membre non vérifié, cookie vide ou absent : rien |

## `flags.rs`, les interrupteurs

**Fonctionnalité.** Les 35 flags de `src/lib/flags.ts` sont actifs par défaut, sauf `ageGate`, `mcp`, `retentionPurge`, `onboardingTips`, `privateMedia`, `combat`, `shardsOnDecraftOnly`, `lang_es`, `modelReleases`, `clientErrors`, `storageQuota`, `twoFactor`, `loginAlerts`, `subscriptionCancellation`, `excludeHiddenFromDraws`, `dsa`, `retainDeletedIdentity` et `newsletter`. Une ligne de `FeatureFlag` remplace le
défaut, l'état est mis en cache 3 secondes, et un changement est journalisé (`TOGGLE_FLAG`) seulement s'il change
vraiment quelque chose. L'achat et les actions apparentées exigent un âge vérifié, sauf si le flag `ageVerification`
est coupé.

| Test | Comportement attendu |
|---|---|
| `the_flags_are_those_of_typescript` | Les 35 flags du TS, dans le même ordre, actifs par défaut sauf `ageGate`, `mcp`, `retentionPurge`, `onboardingTips`, `privateMedia`, `combat`, `shardsOnDecraftOnly`, `lang_es`, `modelReleases`, `clientErrors`, `storageQuota`, `twoFactor`, `loginAlerts`, `subscriptionCancellation`, `excludeHiddenFromDraws`, `dsa`, `retainDeletedIdentity` et `newsletter`, avec leurs libellés |
| `rows_override_the_defaults` | Une ligne coupe son flag, une ligne inconnue est ignorée ; forme JSON de `GET /api/flags` |
| `the_state_is_cached_until_reset` | Un changement fait ailleurs n'est visible qu'après le cache ou un reset |
| `require_refuses_a_switched_off_feature` | Flag coupé : 503 `FEATURE_DISABLED` « This feature is temporarily unavailable. » |
| `age_verification_depends_on_its_flag` | Âge non vérifié : `AGE_NOT_VERIFIED` (message par défaut ou personnalisé) ; accepté si vérifié ou si le flag est coupé |
| `set_journals_only_real_changes` | off puis on : deux entrées de journal ; même valeur répétée ou valeur par défaut : aucune ; effet immédiat |
| `list_gives_the_admin_listing` | Liste admin : clé, libellé, description, état, défaut |

## `audit.rs`, le journal de modération

**Fonctionnalité.** Chaque action admin (et chaque action automatique) est journalisée : qui, quoi, quelle cible, le
libellé de la cible à ce moment-là, et une note facultative (trim, 300 caractères max, vide = aucune).

| Test | Comportement attendu |
|---|---|
| `entries_keep_their_fields_and_normalise_the_note` | Champs conservés ; note nettoyée et coupée à 300 unités UTF-16 ; action automatique sans admin |
| `unknown_actions_are_refused` | Une action hors `ModerationActionType` est refusée par la base |

## `ratelimit.rs`, la limitation de débit

**Fonctionnalité.** Une fenêtre glissante comptée en base, donc partagée entre instances et services, avec un verrou
par clé pour rester exacte en concurrence. Les ouvertures sont limitées à 500 par heure et 30 par minute. L'adresse du
client est la dernière entrée de `X-Forwarded-For`, puis `X-Real-IP`, puis « local ». Les clés de limite par adresse
en prennent le « seau » : une adresse IPv6 compte pour tout son /64 (un abonné en reçoit au moins autant, il ne
repart pas de zéro en changeant d'adresse), une adresse IPv4 mappée compte comme l'IPv4.

| Test | Comportement attendu |
|---|---|
| `refuses_beyond_the_maximum_within_the_window` | Au-delà du maximum : 429 ; autres clés indépendantes ; une tentative refusée n'est pas comptée ; la fenêtre glisse |
| `holds_under_concurrency` | 10 appels simultanés sur une limite de 4 : exactement 4 passent |
| `openings_are_limited_per_minute_and_per_hour` | 31ᵉ ouverture de la minute refusée ; la fenêtre horaire est vérifiée en premier |
| `client_ip_matches_typescript` | Même adresse que `clientIp` sur 9 jeux d'en-têtes |
| `ip_buckets_match_typescript` | `ip_bucket` donne le même seau que `ipBucket` sur 38 adresses (écritures IPv6, zone, IPv4 en fin, mappées, invalides) ; `limit_ip` prend le seau de l'adresse ajoutée par le proxy |

## `http.rs`, ce que fait chaque route autour de son handler

**Fonctionnalité.** C'est le `handle()` de `src/server/http.ts` :
- les erreurs sont rendues en JSON et traduites dans la langue de la requête ;
- tout ce qui est inattendu donne un 500 nu ;
- une requête qui modifie quelque chose depuis un autre site est refusée ;
- un corps qui n'est pas du JSON donne 400 `INVALID_JSON`, comme `readJson(req)` (`src/server/request-body.ts`).

| Test | Comportement attendu |
|---|---|
| `errors_are_translated_into_the_request_language` | Anglais par défaut, français avec `oc_locale=fr`, placeholders remplis après traduction |
| `invalid_bodies_list_their_issues` | 400 `INVALID_BODY` avec ses `issues`, messages traduits |
| `unexpected_errors_are_a_bare_500` | Erreur interne ou SQL : `{ "error": { "code": "INTERNAL" } }` |
| `translation_keeps_the_other_headers` | La traduction garde les autres en-têtes (`Set-Cookie`) |
| `state_changing_requests_from_other_sites_are_refused` | Origine étrangère ou `null` : 403 traduit ; hôte de la requête ou d'`APP_URL` accepté ; pas d'Origin : accepté ; GET jamais refusé |
| `the_origin_check_follows_node` | GET / HEAD / OPTIONS jamais contrôlés ; `APP_URL` invalide : 500 si une Origin est présente |
| `url_host_matches_new_url` | `new URL().host` sur 12 entrées (ports par défaut, IPv6, sans hôte, invalide) |
| `bodies_must_be_json` | JSON accepté ; corps vide ou invalide : 400 `INVALID_JSON` |
| `integers_are_recognised_like_zod` | `z.int()` : 2 et 2.0 acceptés, 2.5, chaînes et nombres trop grands refusés |
| `headers_are_read_like_node` | En-têtes nettoyés comme `Headers.get` ; plusieurs `Cookie` joints par « ; » |

## `src/request_body.rs` (tests unitaires), les corps de requête plafonnés

**Fonctionnalité.** `src/server/request-body.ts` : un corps n'est jamais lu au-delà de son plafond (64 Kio par défaut ;
256 Kio pour les annonces, 1 Mio pour le webhook KYC). Une taille déclarée trop grande est refusée sans rien lire, un
corps sans taille (chunked) cesse d'être lu au-delà ; le refus (413 `PAYLOAD_TOO_LARGE`) ne sort que quand le handler lit
le corps, après la session, comme dans Node. `cargo test -p platform --lib request_body`.

| Test | Comportement attendu |
|---|---|
| `a_declared_size_over_the_cap_is_refused_unread` | Content-Length au-delà du plafond ou non numérique : 413, corps jamais lu |
| `a_chunked_body_stops_being_read_past_the_cap` | Corps sans fin : 413 après au plus 2 morceaux de 1 Mio |
| `an_honest_body_of_exactly_the_cap_is_read` | Exactement le plafond, déclaré ou en morceaux : lu ; un octet de plus : 413 |
| `a_body_that_is_not_json_is_400_invalid_json` | 400 `INVALID_JSON` ; corps optionnel : `{}`, mais toujours 413 au-delà du plafond |

## `mail_transport.rs`, l'envoi des e-mails

**Fonctionnalité.** Avec `SMTP_URL`, l'e-mail part en SMTP : texte seul, ou texte + HTML en alternatives. Sans
`SMTP_URL`, rien n'est envoyé. Une URL inutilisable fait échouer chaque envoi avec sa raison. En test, les e-mails
sont capturés en mémoire.

| Test | Comportement attendu |
|---|---|
| `memory_transport_captures_emails` | Les e-mails sont gardés dans l'ordre jusqu'au `clear` |
| `unconfigured_and_failing_transports` | Sans SMTP : « No SMTP configured » ; URL invalide : échec avec la raison |
| `smtp_delivers_text_and_html_alternatives` | Un faux serveur SMTP local reçoit expéditeur, destinataire, sujet, corps, et le multipart texte + HTML |
| `invalid_addresses_fail_the_delivery` | Une adresse invalide fait échouer l'envoi au lieu de planter |

## Écarts connus

- **`slice` au milieu d'un emoji.** JavaScript peut couper entre les deux moitiés d'une paire de substitution et
  garder une moitié seule. Une chaîne Rust ne peut pas contenir de demi-caractère : la coupe se fait juste avant
  l'emoji, d'où un caractère de moins dans ce cas limite.
- **Placeholders hérités.** En JS, `interpolate` teste `k in vars`, qui voit aussi les propriétés héritées d'`Object`
  (`{constructor}`, `{toString}`…). Aucun gabarit du projet n'utilise ces noms ; en Rust, ils restent tels quels.
- **`new Date(chaîne)`** accepte en JavaScript des formats libres (« Oct 18 2026 »…). `iso::parse` ne reconnaît que
  les formats ISO réellement envoyés par le front.
- **SMTP en clair.** nodemailer passe en STARTTLS si le serveur le propose sur `smtp://` ; lettre reste en clair. Pour
  un serveur qui exige TLS, il faut utiliser `smtps://` ou `?tls=required`.
