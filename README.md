# PaySplit API

Express 5 + TypeScript API for PaySplit, a salary splitter: custom auth, a double-entry ledger, and (in later PRs) KYC, salary accounts, wallets, beneficiaries, the split engine and transfers. The web app ([paysplit-web](https://github.com/Expertech-1/paysplit-web)) talks to this API server to server and generates its client from [`openapi.json`](openapi.json).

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

Without `RESEND_API_KEY` and `EMAIL_FROM`, emails are queued in `outbox_messages` and not sent; in development you can read verification links there.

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

Errors always look like `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "fields": { "email": "..." } } }`.

## How it is built

- **Layers.** `src/modules/<feature>/` holds `*.routes.ts` (HTTP only), `*.service.ts` (business rules) and `*.repository.ts` (Drizzle only). `src/core/` is pure domain code. Vendors sit behind `src/ports/` and are implemented in `src/adapters/`.
- **Auth.** argon2id passwords; 15-minute EdDSA access JWTs (`iss`, `aud`, `exp`, `kid` checked); 256-bit opaque refresh tokens stored as SHA-256 hashes, rotated on every use. Reusing a rotated token revokes the whole session family. Every request with a Bearer token also checks that its session is still live, so logout takes effect immediately. Email and reset tokens are hashed, single use and expire (24 h, 30 min). Generic errors and equalised timing keep emails from being probed.
- **Durability.** Emails are written to `outbox_messages` in the same transaction as the change that caused them and delivered by the outbox worker with retries and an idempotency key.
- **Ledger.** `ledger_transactions` and `ledger_entries` store signed bigint minor units with a currency on every row. The database enforces double entry (a deferred trigger checks each transaction sums to zero in one currency at commit), makes ledger and audit tables append-only, and gives each reference and each reversal a unique index. Balances are always `SUM(entries)`.
- **Security.** helmet, a CORS allowlist of `WEB_APP_URL`, 100 kb JSON limit, strict Zod schemas that reject unknown keys, rate limits per IP and per email, pino with redaction of tokens, passwords and identity numbers, optional Sentry. Row level security is on for every table.

## Deploying (summary)

1. Run `pnpm db:migrate:prod` with the owner connection, then `scripts/sql/app-role.sql` in the Supabase SQL editor (set a real password) and turn off the Supabase Data API.
2. Set every key from `.env.example` on the host, with `DATABASE_URL` pointing at the pooler as `paysplit_api`, `NODE_ENV=production` and `TRUST_PROXY=1` on Render.
3. `pnpm build && pnpm start`.

Rate-limit counters are in memory, which is right for a single instance; move them to a shared store before running more than one.

## Contributing

Read [CLAUDE.md](CLAUDE.md) and [docs/ENGINEERING_RULES.md](docs/ENGINEERING_RULES.md). Conventional Commits, small PRs, CI green before merge.
