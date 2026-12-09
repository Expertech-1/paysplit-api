# PaySplit engineering rules

These rules apply to every change in this repo. They mirror the project's standing instructions. Ask before breaking one.

## How to write code

Act as a senior engineer. Every change must be:

- Clean: easy to read, named for what it does, no dead code, no leftovers.
- Atomic: one change does one thing, completely or not at all. Database writes that belong together go in one transaction; one commit per feature or fix.
- Reliable: works the same every time, handles errors and edge cases, and is covered by tests.
- Durable: what matters survives crashes, restarts and retries. Save it before saying "done", queue outside work through the outbox or jobs (never fire and forget), and keep backups restorable.

## Structure and simplicity

- DRY: every piece of logic or data has one clear home. Don't duplicate code.
- AHA: prefer a little duplication over the wrong abstraction. Wait for a clear pattern before generalizing.
- KISS: choose the straightforward, readable solution over the clever one.
- YAGNI: build only what the task needs. No speculative features.
- SLAP: keep every step in a function at the same level of detail.
- POLA: code behaves the way another developer would expect.

## Architecture and design

- SOLID: one reason to change per module; open to extension, closed to modification; substitutable subtypes; small interfaces; depend on abstractions.
- Separation of concerns: routes (HTTP), services (business rules) and repositories (data access) live in separate files.
- Loose coupling, high cohesion. Law of Demeter: talk to direct dependencies only.
- Providers sit behind ports (VerificationProvider, PaymentProvider, EmailProvider). The split engine, ledger and scheduler never import a vendor SDK.

## Reliability and execution

- Deterministic: same input, same result, in every environment.
- Idempotent: running an operation or script twice equals running it once. Webhooks, transfers, split runs and migrations included.
- Fail fast: validate inputs early (Zod) and return a clear error; never fail silently.
- Defensive: handle edge cases, empty values and unexpected input.
- Tests follow FIRST (Fast, Independent, Repeatable, Self-validating, Timely) and run in CI with the build.
- Observable: structured logs (pino) for what matters, errors to Sentry, so behaviour is easy to trace.

## Money rules (non-negotiable)

- Amounts are integer minor units (kobo) as bigint, with currency on every record. Never floats for money.
- Percentages in basis points; allocations round down; totals never exceed available funds.
- Double-entry ledger: insert-only entries, each transaction sums to zero, balances derived from entries. Corrections are reversal transactions.
- One split execution per (user, pay cycle), enforced by a unique constraint. Every transfer has a unique idempotency reference; uncertain outcomes are reconciled before any retry.

## Security rules (non-negotiable)

- Auth is custom in the API: argon2id password hashing; short-lived access JWTs (15 min, asymmetric keys, iss/aud/exp checked); opaque refresh tokens stored hashed, rotated on every use, with reuse detection that revokes the whole session. Tokens never go in localStorage: the Next.js server keeps them in httpOnly, Secure, SameSite=Lax cookies and forwards the access token as a Bearer header.
- Every protected API route verifies the access token and scopes data by the caller's user id. Admin routes check role from our own table. KYC eligibility is enforced on the backend for every restricted action.
- Validate every body, query and param with Zod; reject unknown keys; cap payload size.
- Secrets live only in env vars on the host and gitignored .env files. Never commit them, log them, or expose them to the browser. Only public URLs may be NEXT_PUBLIC.
- Supabase is only a Postgres host: the web repo holds no Supabase keys, the Data API is turned off, and RLS stays on with deny-by-default. The API connects with a least-privilege role.
- Auth flows: generic errors that don't reveal whether an email exists; rate limits and backoff on login; single-use hashed email-verification and reset tokens with expiry; password reset and password change revoke all sessions; new-login email alert.
- Webhooks: verify signatures on the raw body, store the event with a unique provider event id, respond fast, process in a job.
- PII: never store raw BVN/NIN; mask account numbers; redact tokens, passwords, identity numbers and account numbers from logs.
- helmet, strict CORS, rate limits on auth/KYC/Run Now/webhooks, CSP on the web app, httpOnly/secure/SameSite cookies.
- Audit log (insert-only) for logins, KYC changes, rule changes, disbursements and admin actions.
- Use parameterized queries only (Drizzle). No raw string-built SQL. No eval, no dangerouslySetInnerHTML with user data.
- Add or upgrade a dependency only when needed; keep Next.js on the latest patched 16.5.x.

## Working agreements

- Ask before breaking any rule above. If a change doesn't fit them, say so first.
- The API's OpenAPI spec (generated from Zod) is the contract. The web repo regenerates its client from it; never hand-copy types across repos.
- Every screen ships default, empty, loading, error and success states, and meets WCAG 2.2 AA.
- Conventional Commits; small PRs; CI (lint, typecheck, test, build, CodeQL, gitleaks) must be green before merge.
- Run /security-review and /code-review before every PR that touches auth, money, webhooks or PII.
