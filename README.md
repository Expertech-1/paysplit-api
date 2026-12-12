# PaySplit API

Express 5 + TypeScript API for PaySplit, a salary splitter: custom auth, a double-entry ledger, KYC with Prembly, and (in later PRs) salary accounts, wallets, beneficiaries, the split engine and transfers. The web app ([paysplit-web](https://github.com/Expertech-1/paysplit-web)) talks to this API server to server and generates its client from [`openapi.json`](openapi.json).

## Quick start

Requires Node 22 and pnpm 10 (`corepack enable`), plus Docker or any local Postgres 15+.

```bash
pnpm install
cp .env.example .env
pnpm keys:generate          # paste the three JWT_* lines into .env
pnpm db:test                # Postgres in Docker on :5432 (creates database "paysplit")
pnpm db:migrate
pnpm dev                    # http://localhost:4000/health
```

Integration tests use a separate database, `paysplit_test` by default (`TEST_DATABASE_URL` overrides it):

```bash
docker compose exec postgres createdb -U paysplit paysplit_test
pnpm test                   # unit tests, no database
pnpm test:integration       # Supertest against Postgres; migrates first
```

Without `ZEPTOMAIL_TOKEN` and `EMAIL_FROM`, emails are queued in `outbox_messages` and not sent; in development you can read verification links there.

## Scripts

| Script                                     | What it does                                          |
| ------------------------------------------ | ----------------------------------------------------- |
| `pnpm dev`                                 | Start with watch mode (tsx), loading `.env`           |
| `pnpm build` / `pnpm start`                | Compile to `dist/` / run the compiled server          |
| `pnpm lint` / `pnpm typecheck`             | ESLint (strict, type-aware) + Prettier / `tsc`        |
| `pnpm test` / `pnpm test:integration`      | Unit tests / integration tests against Postgres       |
| `pnpm db:generate`                         | Create a migration from schema changes                |
| `pnpm db:migrate` / `pnpm db:migrate:prod` | Apply migrations (idempotent) with tsx / from `dist/` |
| `pnpm openapi`                             | Regenerate `openapi.json` (CI fails if it is stale)   |
| `pnpm keys:generate`                       | Print a new Ed25519 key pair for access tokens        |
| `pnpm admin:seed` / `pnpm admin:seed:prod` | Create the admin from `ADMIN_*` env vars (idempotent) |

## API

`GET /openapi.json` serves the spec. Current routes:

| Method and path                     | Auth   | Purpose                                                   |
| ----------------------------------- | ------ | --------------------------------------------------------- |
| `GET /health`                       |        | Liveness and database check                               |
| `POST /v1/auth/register`            |        | Create an account, email a verification link (always 202) |
| `POST /v1/auth/verify-email`        |        | Verify with the emailed token                             |
| `POST /v1/auth/resend-verification` |        | New verification link (always 202)                        |
| `POST /v1/auth/login`               |        | Access + refresh tokens and the user                      |
| `POST /v1/auth/refresh`             |        | Rotate the refresh token                                  |
| `POST /v1/auth/logout`              |        | End the session that owns a refresh token                 |
| `POST /v1/auth/logout-all`          | Bearer | End every session                                         |
| `POST /v1/auth/forgot-password`     |        | Email a reset link (always 202)                           |
| `POST /v1/auth/reset-password`      |        | Set a new password, end every session                     |
| `POST /v1/auth/change-password`     | Bearer | Change password, end every session                        |
| `GET /v1/me`                        | Bearer | The signed-in user                                        |
| `PUT /v1/me/profile`                | Bearer | Set country and phone number                              |
| `GET /v1/kyc`                       | Bearer | KYC status and next step                                  |
| `POST /v1/kyc/identity`             | Bearer | Verify a BVN or NIN                                       |
| `POST /v1/kyc/liveness`             | Bearer | Selfie liveness check; approves KYC                       |

The full list, including wallets, beneficiaries, split rules, splits and the admin routes under
`/v1/admin` (admins only), is in `openapi.json`.

Errors always look like `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "fields": { "email": "..." } } }`.

## How it is built

- **Layers.** `src/modules/<feature>/` holds `*.routes.ts` (HTTP only), `*.service.ts` (business rules) and `*.repository.ts` (Drizzle only). `src/core/` is pure domain code. Vendors sit behind `src/ports/` and are implemented in `src/adapters/`.
- **Auth.** argon2id passwords; 15-minute EdDSA access JWTs (`iss`, `aud`, `exp`, `kid` checked); 256-bit opaque refresh tokens stored as SHA-256 hashes, rotated on every use. Reusing a rotated token revokes the whole session family. Every request with a Bearer token also checks that its session is still live, so logout takes effect immediately. Email and reset tokens are hashed, single use and expire (24 h, 30 min). Generic errors and equalised timing keep emails from being probed.
- **Durability.** Emails are written to `outbox_messages` in the same transaction as the change that caused them and delivered by the outbox worker with retries and an idempotency key.
- **Ledger.** `ledger_transactions` and `ledger_entries` store signed bigint minor units with a currency on every row. The database enforces double entry (a deferred trigger checks each transaction sums to zero in one currency at commit), makes ledger and audit tables append-only, and gives each reference and each reversal a unique index. Balances are always `SUM(entries)`.
- **KYC.** `VerificationProvider` (`src/ports/`) has a Prembly adapter for Nigeria, picked by country in `src/adapters/router.ts`. Identity (BVN or NIN) comes first, then a selfie liveness check; KYC is approved only when both pass. Only the ID type, last four digits and provider references are stored (a check constraint rejects anything else), selfies are never stored, and every check is audited. A provider outage returns 503 and saves nothing. `KycService.assertApproved` is the FR-06 gate for financial actions.
- **Security.** helmet, a CORS allowlist of `WEB_APP_URL`, 100 kb JSON limit, strict Zod schemas that reject unknown keys, rate limits per IP, per email and per account for KYC checks, pino with redaction of tokens, passwords and identity numbers, optional Sentry. Row level security is on for every table.

## Deploying

Render (`render.yaml`) runs the API against Supabase Postgres. CI migrates the database before Render deploys a commit. The full checklist is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

Rate-limit counters are in memory, which is right for a single instance; move them to a shared store before running more than one.

## Contributing

Read [CLAUDE.md](CLAUDE.md) and [docs/ENGINEERING_RULES.md](docs/ENGINEERING_RULES.md). Conventional Commits, small PRs, CI green before merge.
