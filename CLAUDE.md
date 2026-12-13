# paysplit-api

Express 5 + TypeScript API for PaySplit: auth, KYC, salary accounts, wallets, beneficiaries, split engine, double-entry ledger, scheduler, transfers, webhooks, statements, admin. The web app lives in a separate repo (`paysplit-web`) and consumes this API's OpenAPI spec.

Follow the project rules in `docs/ENGINEERING_RULES.md` (clean code, money and security rules). Ask before breaking one.

## Commands

- `pnpm dev` start with watch (tsx)
- `pnpm build` / `pnpm start`
- `pnpm lint` / `pnpm typecheck` / `pnpm test` (unit) / `pnpm test:integration` (needs Postgres; `TEST_DATABASE_URL`, default `postgres://paysplit:paysplit@localhost:5432/paysplit_test`)
- `pnpm db:generate` create a migration from schema changes; `pnpm db:migrate` apply it
- `pnpm openapi` write `openapi.json` (commit it; the web repo generates its client from it)
- `pnpm db:test` start a local Postgres (Docker) for integration tests
- `pnpm keys:generate` create an Ed25519 key pair for signing access tokens (paste into env, never commit)

## Stack

Node 22, Express 5, TypeScript strict (ESM), Drizzle ORM + drizzle-kit on Supabase Postgres, custom auth (argon2id via @node-rs/argon2, JWT access tokens via `jose`, rotating refresh tokens), Zod 4 + zod-openapi, pg-boss jobs, pino logs, Sentry, HePaid (sandbox: virtual accounts, transfers, webhooks), Prembly (sandbox), ZeptoMail (HTTPS email API), pdfkit, Vitest + Supertest.

## Layout

- `src/modules/<feature>/` → `*.routes.ts` (HTTP only) → `*.service.ts` (business rules) → `*.repository.ts` (Drizzle only). Routes never touch the DB; repositories hold no business rules.
- `src/core/money`, `src/core/ledger`, `src/core/split-engine`: pure domain code. No Express, no SDKs, no env access.
- `src/ports/` interfaces; `src/adapters/<vendor>/` the only place vendor SDKs or HTTP calls are imported. `src/adapters/router.ts` picks an adapter by country.
- `src/webhooks/` verify signature on raw body → insert `provider_events` (unique provider event id) → enqueue → 200.
- Without `HEPAID_WEBHOOK_SECRET` (no HePaid console access) webhooks are refused and `src/jobs/pay-in-poller.ts` polls each active salary account's credits; transfers and admin test pay-ins are confirmed by their outbox status checks. Recording a pay-in is idempotent by provider reference, so webhook and poll can both run.
- `src/http/` Express plumbing: `parse()` (Zod → 400 with `fields`), `requireAuth`, rate limits, error handler.
- `src/jobs/` background work. `outbox-worker.ts` delivers `outbox_messages` (FOR UPDATE SKIP LOCKED, backoff, at-least-once with the message id as idempotency key). Scheduled jobs (transfer reconciler, monthly summary) will use pg-boss.
- `src/config/env.ts` parses `process.env` with Zod at boot; the app refuses to start on bad config.

## Auth (custom, no Supabase Auth)

- `src/modules/auth/`: register, verify-email, resend-verification, login, refresh, logout, logout-all, forgot-password, reset-password, change-password, optional TOTP MFA.
- Passwords: argon2id (memory ≥ 19 MiB, t=2); enforce length ≥ 12 and a breached-password check if time allows.
- Access token: JWT signed with EdDSA (Ed25519), 15 min, claims `sub`, `sid`, `role`, `iss`, `aud`, `kid` header for rotation. Verify alg, iss, aud, exp on every request.
- Refresh token: 256-bit random, opaque, stored only as SHA-256 hash in `sessions` (user, family id, expiry 14 days, IP and user agent). Rotate on every refresh; a reused old token revokes the whole family and writes an audit event.
- Login returns tokens in the JSON body to the Next.js server only (server-to-server). The browser never receives raw tokens.
- Email-verification and reset tokens: random, hashed at rest, single use, 24 h and 30 min expiry. Reset and password change revoke all sessions.
- Generic auth errors ("Email or password is incorrect"); identical timing for unknown emails; rate limit per IP and per email with backoff.
- Admins are created by a seed script only; there is no public admin sign-up. Admin login uses the same flow and is checked by role.

## Money and ledger

- Money is `bigint` kobo with an explicit currency. Never `number` for amounts; never floats. Use `src/core/money` helpers only.
- Percent rules are basis points; allocation = floor(salary * bps / 10000). Leftover stays in the salary account.
- `ledger_entries` are insert-only; each `ledger_transaction` sums to zero (deferred constraint trigger). Balances = SUM of entries. Reversals are new transactions.
- `split_executions` has a unique `(user_id, pay_cycle)` guard for automatic runs; Run Now only allocates unallocated salary, once per idempotency key. Pay-ins, splits and wallet moves lock the user's `salary_accounts` row (`FOR UPDATE`) first, so they run one at a time per user.
- A transfer's ledger reservation has reference `split:<executionId>:<ruleId>`; the provider reference (and HePaid `Idempotency-Key`) is the `transfers.id` UUID, unique per allocation. On a timeout or refusal, call verify before any retry. Status never regresses after a final state (only successful → reversed).

## Security

- `requireAuth` middleware (verifies our access JWT and that the session is not revoked) on every non-public route; `requireRole('admin')` on `/admin/*`; `requireKyc` in services for restricted actions (FR-06).
- Every repository query filters by `userId` from the verified token, never from the request body.
- Zod `.strict()` schemas on body, query and params; 100kb JSON limit; raw body only on webhook routes.
- helmet, CORS allowlist = `WEB_ORIGIN`, express-rate-limit on `/auth`, `/kyc`, `/splits/run`, `/webhooks`.
- Never log tokens, passwords, BVN/NIN or full account numbers (pino `redact`). Store BVN/NIN as last 4 + provider ref only.
- Write `audit_events` for logins, KYC changes, rule create/update/delete, disbursements, admin actions.
- Supabase is only Postgres: connect with `DATABASE_URL` (pooler) as a least-privilege role, keep RLS on, turn off the Supabase Data API.
- Secrets only from env. `.env.example` lists every key with empty values.

## Testing

- Unit-test `core/` exhaustively (allocation order, ties, insufficient funds, rounding, percentage base, ledger balance).
- Integration tests run against a local Postgres with Supertest: auth scoping (user A cannot read B), KYC gating, webhook idempotency (same event twice), duplicate Run Now, transfer retry.
- Provider adapters get contract tests against recorded sandbox responses; the delivered app always calls the real sandbox.

## Conventions

- Conventional Commits, one concern per PR. Errors are typed (`AppError` with code + HTTP status) and handled by one error middleware that returns `{ error: { code, message } }` with no stack traces in production.
- Dates stored UTC; pay-cycle math uses `Africa/Lagos`.
