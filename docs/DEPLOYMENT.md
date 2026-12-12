# Deploying the API

The API runs on Render (free web service, `render.yaml`) against Supabase Postgres, which is used
as a database only. The web app is deployed separately on Vercel (see paysplit-web
`docs/DEPLOYMENT.md`).

## How a deploy works

1. A commit lands on `main`.
2. CI runs lint, typecheck, tests and the build. Then the `migrate` job applies pending
   migrations as the database owner and refreshes the grants of the `paysplit_api` role
   (`src/db/app-role.ts`), so new tables are covered without manual SQL.
3. Render deploys the commit only when every check on it has passed (`checksPass` in
   `render.yaml`), and switches traffic once `GET /health` returns 200. The schema is therefore
   migrated before the new code starts while the old code is still serving, so write migrations
   the old code can live with (add first, remove in a later release).

The owner credentials live only in GitHub secrets. The running API connects as `paysplit_api`,
which can read and write rows but cannot change the schema, update or delete ledger and audit
rows, or bypass the per-table RLS policy.

## One-time setup

### 1. Supabase

1. Create a project in region **Central EU (Frankfurt)**, next to the Render service. Save the
   database password in your password manager.
2. **Project Settings > Data API**: turn the Data API off.
3. **Database Settings > SSL Configuration**: turn on **Enforce SSL** and download the CA
   certificate.
4. **SQL Editor**: run `scripts/sql/app-role.sql` with `CHANGE_ME` replaced by a long random
   password made of letters and digits only (for example `openssl rand -hex 24`), so it needs no
   URL escaping. Do not save the edited query.
5. **Connect** (top bar) > **Session pooler**: copy the URI. You need it twice:
   - Owner URL: `postgresql://postgres.<ref>:<db password>@<pooler host>:5432/postgres`
   - API URL: the same with the user `paysplit_api.<ref>` and the role's password.

   Leave `sslmode` out of both: TLS is verified with the CA certificate instead.

### 2. GitHub secrets (paysplit-api)

**Settings > Secrets and variables > Actions > New repository secret**:

| Secret                   | Value                                    |
| ------------------------ | ---------------------------------------- |
| `MIGRATION_DATABASE_URL` | the owner URL                            |
| `DATABASE_CA_CERT`       | the whole contents of the CA `.crt` file |

Then re-run the latest CI run on `main` (or push to it) so the `migrate` job creates the tables.

### 3. Signing keys

On your own computer, in this repo: `pnpm install && pnpm keys:generate`. It prints three lines.
Paste each value without the surrounding quotes into Render below. Keep them out of chat, commits
and screenshots.

### 4. Resend

Create an API key with sending access. Until you verify a domain, Resend only delivers mail from
`onboarding@resend.dev` to your own Resend account email, so use
`EMAIL_FROM=PaySplit <onboarding@resend.dev>` for now.

### 5. Render

1. **New > Blueprint**, pick `Expertech-1/paysplit-api`. Render reads `render.yaml` and asks for:

   | Key                       | Value                                                    |
   | ------------------------- | -------------------------------------------------------- |
   | `DATABASE_URL`            | the API URL (`paysplit_api.<ref>`)                       |
   | `DATABASE_CA_CERT`        | the CA certificate contents                              |
   | `WEB_APP_URL`             | the Vercel URL, e.g. `https://paysplit-web.vercel.app`   |
   | `JWT_PRIVATE_KEY`         | from `pnpm keys:generate`                                |
   | `JWT_PUBLIC_KEY`          | from `pnpm keys:generate`                                |
   | `JWT_KEY_ID`              | from `pnpm keys:generate`                                |
   | `RESEND_API_KEY`          | the Resend key                                           |
   | `EMAIL_FROM`              | `PaySplit <onboarding@resend.dev>`                       |
   | `PROXY_SHARED_SECRET`     | `openssl rand -hex 32`; set the same value on Vercel     |
   | `PREMBLY_API_KEY`         | Prembly sandbox secret key (see below)                   |
   | `PREMBLY_APP_ID`          | optional; only if your Prembly dashboard shows an app id |
   | `PAYSTACK_SECRET_KEY`     | Paystack **test** secret key, `sk_test_...` (see below)  |
   | `PAYSTACK_WEBHOOK_SECRET` | optional; Paystack `whsec_...` signing secret            |
   | `SENTRY_DSN`              | optional; leave empty                                    |

   If the Vercel URL is not known yet, enter a placeholder such as `https://example.com` and
   change it once Vercel gives you the URL (the API refuses to start without a valid https URL).

2. When the deploy finishes, `https://<service>.onrender.com/health` returns `{"status":"ok"}`.

### 6. Keep it awake

Render's free plan sleeps after 15 idle minutes and takes about a minute to wake, which is longer
than the web app waits. Add a free monitor (UptimeRobot or cron-job.org) that requests `/health`
every 5 minutes. While the API sleeps, queued emails are not sent either.

### 7. Prembly (KYC)

In the Prembly dashboard, open **Integrations > API library**, switch the environment toggle to
**Sandbox**, and copy the **secret key** into `PREMBLY_API_KEY`. The public key is for Prembly's
browser widget, which PaySplit does not use. Older accounts also show an **app id**; set it as
`PREMBLY_APP_ID` only if yours does. Add the key on Render under **Environment** before deploying
a build that includes KYC: the API refuses to start in production without it. Sandbox test BVN: `54651333604`.

### 8. Paystack (salary accounts and pay-ins)

1. In the Paystack dashboard, stay in **Test mode** and open **Settings > API Keys & Webhooks**.
   Copy the **Test Secret Key** (`sk_test_...`) into `PAYSTACK_SECRET_KEY` on Render. Add it
   before deploying a build that includes payments: the API refuses to start in production
   without it.
2. On the same page set the **Test Webhook URL** to
   `https://<service>.onrender.com/webhooks/paystack` and save.
3. Optional: if the dashboard offers a **webhook signing secret** (`whsec_...`), generate it and
   set `PAYSTACK_WEBHOOK_SECRET`. The API then accepts only the timestamped `Paystack-Signature`
   header. Without it the API checks the `x-paystack-signature` header, which Paystack signs
   with the secret key.
4. Test mode opens accounts at Paystack's `test-bank` (`PAYSTACK_DVA_BANK`). To pay a salary in,
   send a transfer to the account number shown in PaySplit from Paystack's demo bank,
   https://demobank.paystackintegrations.com/ (test account and PIN are in Paystack's "Test
   payments" docs). The webhook credits the salary account within seconds.

Dedicated accounts must be enabled on the Paystack business. If opening an account fails with
a message about customer validation, the business category needs identity validation; the
failure reason is stored on `salary_accounts.failure_reason`.

### 9. Admin account and test pay-ins

Admins never sign up. Create one once (safe to repeat), from your machine against the production
database, with the variables set only for that command:

```sh
DATABASE_URL='<owner or paysplit_api pooler URL>' DATABASE_CA_CERT="$(cat prod-ca.crt)" \
ADMIN_EMAIL=ops@example.com ADMIN_PASSWORD='<12+ characters>' ADMIN_FIRST_NAME=Tolu \
ADMIN_LAST_NAME=Admin ADMIN_PHONE_NUMBER=08031234567 pnpm admin:seed
```

The admin signs in on the web app's `/login` (admins land on `/admin`) and can reset the password through the normal
forgot-password email.

Admin test pay-ins (FR-32) need the Paystack **test** secret key: the API charges Paystack's
published test card (`4084 0840 8408 4081`, no PIN or OTP) for the user, with our pay-in id as
the reference. Paystack then sends the usual `charge.success` webhook, which confirms the pay-in
and runs the user's split. With a live key, test pay-ins answer 409.

## Later changes

- New migrations need nothing extra: merge to `main` and CI applies them before Render deploys.
- Rotating signing keys: generate a new pair, set all three values on Render, redeploy. Access
  tokens signed with the old key stop verifying.
- Rate-limit counters are in memory, which is right for one instance. Move them to a shared store
  before running more than one.
