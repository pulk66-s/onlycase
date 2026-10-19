# Guide de migration TypeScript → Rust

Règles communes à tout le portage. Le code TypeScript n'est **jamais modifié** : il est la spécification.

## 1. Fidélité : la logique doit être identique

- **Une fonction exportée en TS = une `pub fn` Rust** au nom en snake_case, dans un module nommé d'après le fichier
  (`src/server/feature-requests.ts` → `feature_requests.rs`, `reportPhoto` → `report_photo`). Les autres crates
  appellent ces fonctions : garde les signatures proches du TS.
- **Mêmes règles, même ordre** : les vérifications se font dans le même ordre que le TS (c'est l'ordre qui décide de
  l'erreur renvoyée), les verrous (`FOR UPDATE`, advisory locks) sont pris dans le même ordre, les transactions ont le
  même périmètre.
- **Erreurs** : même `ErrorCode`, et **exactement le même gabarit anglais** (c'est la clé de traduction du dictionnaire
  FR) avec les mêmes `{placeholders}` : `Error::msg(code, "…")`, `Error::with_vars(code, "… {max} …", vars!{"max" => n})`,
  `Error::app(code)` quand le TS n'a pas de message. Le TS laisse remonter une exception non prévue ? `Error::internal(…)`
  (500 `INTERNAL`). `findUniqueOrThrow` qui échoue = 500, comme Node.
- **Validation zod** : mêmes contraintes (types, min/max, enums, coercions, `.trim()` qui transforme). En cas d'échec :
  `Error::invalid(&["champ"], "message")` → 400 `INVALID_BODY` (le message exact de zod n'est pas affiché par le front,
  sauf messages personnalisés du schéma : garde ceux-là mot pour mot). Un corps qui n'est pas du JSON :
  `platform::http::json_body` → 500, comme `await req.json()`.
- **JSON** : mêmes noms de champs (camelCase), mêmes valeurs, `null` au même endroit ; dates au format `Date.toJSON()`
  (`platform::time::iso`) ; les champs `undefined` du TS sont **absents** (`#[serde(skip_serializing_if = "Option::is_none")]`).
- **Chaînes** : sémantique JavaScript pour les longueurs et coupes (`platform::text::{js_len, js_slice, js_trim, note}`).
  `Math.round` ≠ `f64::round` sur les négatifs (`x.5` → vers +∞ en JS).
- **Temps** : toujours `p.now()` (horloge simulable des tests, comme `vi.setSystemTime`), jamais `Utc::now()`. Si le
  TS utilise `now()` **dans le SQL**, garde `now()` dans le SQL.
- **Prisma → SQL** : `@default(cuid())` → `platform::db::new_id()` ; `@updatedAt` est rempli par Prisma, donc à remplir
  toi-même ; `@default(now())` peut rester au défaut SQL mais préfère `p.now()` quand la valeur est relue/comparée ;
  enums : `$1::"EnumName"` en écriture, `"col"::text` en lecture ; `createMany({ skipDuplicates })` → `ON CONFLICT DO
  NOTHING` ; `upsert` → `INSERT … ON CONFLICT … DO UPDATE` ; `contains` → `LIKE ('%' || $1 || '%')` **sans échappement** de `%`/`_` (c'est ce que génère Prisma),
  avec `mode: "insensitive"` → `ILIKE` ; `in` + `insensitive` → `LOWER(x) IN (LOWER($1)…)` ; un `findMany` avec `take` mais
  sans `orderBy` trie par `id ASC` ; `P2002` → `Error::is_unique_violation()` ; `P2025` (update/delete sans ligne) → 500 sauf si
  le TS l'attrape.
- **Variables d'environnement** : `p.settings.var("X")` (même sémantique que `process.env.X`), et les helpers
  (`production()`, `app_url()`, `super_admin_email()`, `storage_dir()`, `test_budget_enabled()`…).
- **Traductions** : `platform::i18n::{translate, t, Locale}` avec le dictionnaire FR exporté du TS
  (`npx tsx rust/tools/export-i18n.ts` le régénère). Les e-mails se traduisent comme dans le TS.
- **Écarts impossibles à éviter** (ex. octets d'une image recompressée par une autre bibliothèque que sharp) : documente-
  les dans le README des tests de ta crate, section « Écarts connus », avec la raison.

## 2. Organisation

- Chaque domaine est une crate de `crates/` : la logique dans `src/<module>.rs`, ses routes dans `src/http.rs`
  (`pub fn router() -> Router<AppState>`, chemins identiques à `src/app/api`). Le binaire `server` les assemble.
- Fonctions de service : `pub async fn f(p: &AppState, …)` (`AppState = Arc<Platform>`) ; les aides qui travaillent dans
  la transaction de l'appelant prennent `conn: &mut PgConnection` (comme les `…Tx`/`tx` du TS).
- Pour appeler l'économie : `economy::Economy::new(p.clone())` ou ses fonctions libres (`economy::draw::fulfill_in_tx`,
  `lock_purchase`, `lock_shard_balance`, `purchases::weekly_spend_cents`, `limit::*`, `seeds::*`…).
- **Tu ne modifies que ta (tes) crate(s)**, plus éventuellement `rust/tools/<ta-crate>-*.ts` pour des vecteurs de
  référence. Tu ne touches ni au `Cargo.toml` racine, ni à `platform`, ni à `test-support`, ni aux autres crates : s'il
  te manque quelque chose ailleurs, implémente-le localement si c'est trivial, sinon signale-le dans ton rapport final.
  Une dépendance supplémentaire va dans le `Cargo.toml` de ta crate, avec une version explicite.

## 3. `platform` en bref

| Besoin | API |
|---|---|
| Base | `p.pool`, `platform::db::{new_id, connect}`, `Error::is_unique_violation()` |
| Erreurs | `Error::{app, msg, with_vars, invalid, internal}`, `ErrorCode::*`, `vars!{}` |
| Membre connecté | `platform::auth::{current_user, require_user, require_admin, require_super_admin, may_moderate, is_super_admin, start_session, end_session, cookie}` → `platform::users::User` (toutes les colonnes ; `USER_COLUMNS` pour tes requêtes, alias `u`) |
| Sessions, jetons | `platform::session::{sha256, new_token, create_session, find_session_user, delete_session}` |
| Mots de passe | `platform::password::{hash_password, verify_password, assert_strong_password}` (compatibles Node) |
| Flags | `p.flags.{require, is_enabled, state, state_json, list, set, assert_age_verified, reset}`, `Flag::*` |
| Journal de modération | `platform::audit::log(conn, admin_id, "ACTION", "type", id, label, note, now)` |
| Rate limit | `platform::ratelimit::{rate_limit, limit_openings, client_ip}` |
| Temps | `p.now()`, `p.clock.{set, advance}`, `platform::time::{iso, from_millis, millis}` |
| HTTP | `platform::http::{json_body, as_int, js_number, json, assert_same_origin}` ; `Error` implémente `IntoResponse` ; les couches communes (origine + traduction) sont ajoutées par `server` (et par `platform::http::with_common_layers` dans tes tests) |
| Listes paginées | `platform::list_query::{query_of, list_params, end_of_day}` |
| Langue | `platform::i18n::{Locale, as_locale, locale_of, translate, t, LOCALE_COOKIE}` |
| E-mails (transport) | `p.mailer.deliver(OutgoingMail)` ; en test `p.mailer.sent()` / `clear()` (la construction, le journal et `sendMail` sont dans la crate `mail`) |

## 4. Tests : tout comportement doit être testé

- **Chaque `it(...)` des fichiers `src/server/*.test.ts` et `src/lib/*.test.ts` de ton périmètre est porté** (même
  intention, mêmes chiffres), puis complété : **chaque branche** du TS (chaque `throw`, chaque `if` qui change le
  résultat), **chaque route** (session absente, admin requis, flag coupé, corps invalide, succès avec la forme JSON
  exacte, erreurs métier), et la concurrence là où le TS prend des verrous.
- Fonctions pures (formatage, gabarits d'e-mails, calculs) : génère des **vecteurs de référence avec le TS lui-même**
  (`rust/tools/<crate>-golden.ts`, exécuté par `npx tsx` ; ce fichier est inclus dans le `tsc` et l'`eslint` du projet Node,
  il doit les passer, qui écrit `crates/<crate>/tests/golden.json`) et compare à
  l'identique, comme `draw-engine/tests/golden.rs`.
- Base : `test_support::TestDb::new()` (une base par test), `Platform::for_tests(pool, Settings::development()…)`
  (e-mails capturés en mémoire). Fixtures de `test-support` (`create_user`, `create_fan`, `create_demo_series`,
  `create_session`) ; les tiennes vont dans `tests/common/mod.rs` de ta crate. Prépare et relis l'état **en SQL
  direct**.
- Format : en-tête de chaque fichier `//! # Feature: …` / `## What is tested` / `## How`, une ligne `///` par test qui
  énonce le comportement attendu ; aucun test dans `src/` ; un `tests/README.md` **en français** (fonctionnalité,
  méthode, tableau test → comportement attendu, et « Écarts connus » s'il y en a).
- Avant de rendre : `cargo test -p <crate>` vert, `cargo clippy -p <crate> --all-targets` sans avertissement.
