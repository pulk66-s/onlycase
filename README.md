# OnlyCase

Photo case platform: the user opens a case and gets a random photo
(5 rarities), with pity, a collection, shards to craft free case openings, and a verifiable draw.

The visual prototype (opening animation) is in `prototype/index.html`.

## Getting started

Prerequisites: Node 22+, Docker.

```bash
npm install
npm run db:start        # PostgreSQL 17 in Docker (port 5432)
npm run db:create-test  # onlycase_test database for integration tests
npm run db:migrate      # applies migrations + generates the Prisma client
npm run db:seed         # "Golden Hour" series + dev user
npm run dev
```

Copy `.env.example` to `.env` if needed. Payment is simulated (`PAYMENT_PROVIDER=mock`) and adulthood
is validated automatically after email verification (`AGE_VERIFICATION=mock`): both are rejected in production.

**Creator identity (KYC)**: `KYC_VERIFICATION=mock` verifies creators at once (rejected in production). With
`KYC_VERIFICATION=didit` (+ `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET`, see `.env.example`), the studio's
"Verify my identity" button sends the creator to Didit; its webhook (`/api/kyc/webhook/didit`) and the return to the studio
read the outcome from Didit's API. Only the outcome is stored (`KycSession`); account deletion erases the sessions at
Didit too. Another provider = one module implementing `KycProvider` (`src/server/kyc.ts`, `rust/crates/catalog/src/kyc.rs`)
registered under its name.

**Members' age**: with `AGE_VERIFICATION=didit` (+ `DIDIT_AGE_WORKFLOW_ID`, an age-estimation workflow in the same Didit
account), the profile's "Verify my age" button sends the member to Didit; the KYC webhook serves both workflows and the
outcome sets `User.ageVerifiedAt` (only the outcome is stored, `AgeCheckSession`), which buying, crafting, trading… ask for
while the `ageVerification` flag is on (`src/server/age-verification.ts`).

**Didit budget**: Didit bills each check from one monthly credit ($10 free). Every new KYC or age session adds its
estimated cost (33 and 20 cents by default) to the month's total (`ProviderUsage`); past `DIDIT_MONTHLY_BUDGET_CENTS`
(default 1000), new sessions are refused until the next month (UTC) with a clear message (`src/server/verification-budget.ts`).

## Accounts and sign-in

An account is required for everything (API routes return 401 without a session) and its email address must be
verified before signing in.

- **Email + password sign-up**: "18 years old" checkbox and acceptance of the Terms of Use are mandatory, verification link
  valid for 24 h, hashed password (scrypt), 10 characters minimum.
- **Google sign-in** (OAuth 2, code + PKCE): the Google email must be verified. An existing account with the same
  address is linked; a never-verified password is then invalidated (anti account takeover).
- **Forgotten password**: 1-hour link, all sessions are revoked after the change.
- **Session**: `oc_session` cookie, httpOnly, SameSite=Lax, 30 days; only the token hash is stored in the database.
- Attempt rate limiting (in memory: replace with Redis when running several instances) and origin checks
  on state-changing requests.

**Development account** (created by `npm run db:seed`): `dev@onlycase.local` / `onlycase-dev`.

**Emails**: without `SMTP_URL`, links are printed in the server console. For a real local
inbox: `npm run mail:start` (Mailpit), then `SMTP_URL="smtp://localhost:1025"` in `.env` and http://localhost:8025.

**Google**: in console.cloud.google.com → APIs & Services → Credentials → "OAuth client ID" of type
Web application, authorized redirect URI `http://localhost:3000/api/auth/google/callback`, then set
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` and restart the server.

## MCP (Claude and other AI assistants)

`/api/mcp` is a read-only [MCP](https://modelcontextprotocol.io) server (Streamable HTTP, stateless): an assistant can read
the account's collections, history, fairness seeds and the catalogue and, for moderators, the beta queues. Nothing in it
spends money, opens a case or reaches an image; media URLs and e-mail addresses are stripped from every answer. Off until
the `mcp` flag is switched on in the admin.

```bash
npm run mcp:token -- you@example.com [--admin] [--name "Claude Code"] [--days 90]   # prints the token once + the command below
claude mcp add --transport http onlycase https://onlycase.fr/api/mcp --header "Authorization: Bearer oc_pat_…"
npm run mcp:token -- you@example.com --list | --revoke <id>
```

Bearer token only (the session cookie is not accepted there); tokens are deleted with the sessions (ban, account deletion,
password change or reset). Tools: `src/server/mcp/server.ts`. Plan for what comes next: `docs/MCP_PLAN.md`.

## Checks

```bash
npm test           # unit tests (engine) + integration (real onlycase_test database)
npm run typecheck
npm run lint
```

## Layout

| Folder | Role |
|---|---|
| `src/lib/draw/` | Pure engine: config (zod), draw + pity, verifiable draw (HMAC-SHA256) |
| `src/server/` | Services: purchase, draw distribution, crafting, seeds, stats, collection |
| `src/app/api/` | HTTP routes |
| `prisma/` | Schema, migrations, seed |
| `test/` | Integration test utilities |

## Draw rules (default config)

| | Common | Uncommon | Rare | Epic | Legendary |
|---|---|---|---|---|---|
| Base rate | 60 % | 25 % | 10 % | 4 % | 1 % |
| Actual rate with pity | 57.1 % | 23.8 % | 12.3 % | 5.0 % | 1.8 % |
| Shards per duplicate | 1 | 3 | 10 | 30 | 100 |

- Soft pity: from the 76th opening without a legendary, +6 % per opening. Legendary guaranteed at the 90th.
- Rare or better guaranteed every 10 openings.
- Anti-duplicate: within the drawn rarity, missing photos are prioritized.
- Completing a series grants the bonus photo.
- Shards (earned from duplicates) craft cases: a free opening of a case of the same collection, costing ten times the average shards a duplicate of that case yields (`caseCraftCost`).
- Decrafting turns spare copies back into shards (a duplicate's value per copy), from the collection or right after an
  opening. The last copy of a photo always stays, so progress never goes backwards (`src/server/decraft.ts`, flag `decraft`).

The probabilities (`Case.drawConfig`) and the shard economy (`Series.shardConfig`) are stored
as JSON and validated by zod (`src/lib/draw/config.ts`). **Never modify the `drawConfig` of a case
that already has openings**: verification of past draws depends on it. New config = new case.

## Verifiable draw: what is guaranteed

- **Server seed not found in the database**: it is recomputed on the fly (`HMAC(SEED_MASTER_KEY, salt)`), only the salt and the hash are stored.
  Reading the database does not allow predicting a draw. `SEED_MASTER_KEY` is required in production, must never change
  (otherwise active seeds are lost) and must be backed up separately. Legacy seeds (before this change) stay in plain text until their rotation.
- **Client seed chosen after the hash**: after each rotation, the new server seed has no client seed;
  the browser generates one (or the user picks it) before the first opening. The server therefore cannot
  choose its seed based on yours. Purchase is rejected (409 `CLIENT_SEED_REQUIRED`) until it is set.
- **Rotation blocked** during an in-progress purchase (otherwise a payment could land on a seed without a client seed).
- **Full verification**: at reveal, every draw is recomputed — rarity (seed + pity) **and** photo
  (u2 number + the rarity's photos + collection at draw time, crafts included). Assumption: a series is no longer modified once
  its cases are opened (a photo added later does not change the past). Two events on the same millisecond are flagged "unverifiable", not wrong.

## Technical guarantees

- **One purchase = one transaction**: draws, inventory, shards, pity and nonce are written together or not at all.
- **Idempotency**: `Idempotency-Key` header required to open; a replayed payment webhook
  returns the existing draws instead of redoing them.
- **Concurrency**: `FOR UPDATE` locks (order Purchase → PityState → ServerSeed → ShardBalance);
  unique, consecutive nonces even with parallel purchases.
- **Weekly spending limit** checked under lock (pending purchases count).
- **Append-only draw log**: a PostgreSQL trigger rejects UPDATE/DELETE on `Opening`.
- **Protected photos**: an image is served only to its owner; no URL for a photo not obtained.
- **No metadata in stored media** (`STORAGE_DIR`, files mode 0600): images are re-encoded as WebP (no EXIF/GPS). Videos
  (MP4/MOV, WebM/Matroska) are remuxed without re-encoding by `src/server/video-metadata.ts` (Rust:
  `rust/crates/catalog/src/video_metadata.rs`). It drops GPS (©xyz, QuickTime location keys, XMP), device, dates,
  encoder/muxer, titles and non-audio/video tracks, and puts the MP4 moov first. It is pure TypeScript with no ffmpeg
  and no server package. A video it can't fully parse is refused with `INVALID_IMAGE` (400), never stored as is.
  The parsing runs in a worker thread (384 MB heap, 10 s timeout, 2 at a time), never on the event loop. Declared
  counts are bounded by real bytes and boxes are capped, so a crafted file can't freeze or crash the server.
  Videos stored before this change: `npm run media:strip-video-metadata -- --dry-run`, then without `--dry-run`
  (`--limit N` to go step by step). It is idempotent. It replaces files atomically and keeps their mode and owner, and it skips files owned by another
  user (root is allowed) and videos deleted during the run. On the
  server: `cd /srv/onlycase/app && sudo -u onlycase HOME=/srv/onlycase npm run media:strip-video-metadata -- --dry-run`.
  Fixtures: `test/fixtures/video` (rebuilt by `make-fixtures.sh`, which needs GStreamer).
- **Demo art without metadata** (`STORAGE_DIR/_demo-cache`): the demo seeds cache the art they download (picsum,
  Wikimedia Commons). A JPEG/PNG/WebP is re-encoded in the same format before it is cached, orientation applied, with no
  EXIF/GPS/XMP/IPTC/comments (`src/server/demo-exif.ts`; Rust: `rust/crates/demo/src/demo_exif.rs`). Files cached
  before this change: `npm run media:strip-demo-exif -- --dry-run`, then without `--dry-run` (`--limit N` to go step by
  step). Same guarantees as the video one: idempotent, atomic, mode and owner kept, files of another user refused. On
  the server: `cd /srv/onlycase/app && sudo -u onlycase HOME=/srv/onlycase npm run media:strip-demo-exif -- --dry-run`.

## API

| Method | Route | |
|---|---|---|
| GET | `/api/cases/:slug` | Case, prices, base and actual rates, user's pity |
| POST | `/api/cases/:slug/open` | `{ quantity: 1 \| 10 }` + `Idempotency-Key` header |
| GET | `/api/cases/:slug/stats` | Public stats (announced / actual / observed), no personal data |
| GET | `/api/series/:slug/collection` | Collection, shards, completion |
| POST | `/api/cases/:slug/craft` | Spends shards to open the case once for free; `Idempotency-Key` header |
| GET | `/api/fairness` | Active seed hash, client seed, nonce, revealed seeds |
| PUT | `/api/fairness/client-seed` | `{ clientSeed }` |
| POST | `/api/fairness/rotate` | Reveals the active seed, creates a new one, verifies its draws |
| GET | `/api/fairness/seeds/:id/verify` | Re-verifies a revealed seed |
| GET | `/api/photos/:id/image` | Image (owner only) |

## To do

- Age verification: Didit plugged in (`AGE_VERIFICATION=didit`); whether it meets the Arcom double-anonymity framework is
  for the lawyer (`docs/AVOCAT.md`, question 2)
- Adult-content payment provider + signed webhook — `src/server/payments.ts`
- Private photo storage + signed URLs — `src/app/api/photos/[id]/image/route.ts`
- UI (port of the prototype animation), creator area, moderation back-office
