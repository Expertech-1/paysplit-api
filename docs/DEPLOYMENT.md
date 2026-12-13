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

### 4. ZeptoMail (email)

The brief issues a ZeptoMail account (SMTP user `emailapikey`). Render's free plan blocks outbound
SMTP ports, so the API sends through ZeptoMail's HTTPS email API with the same credential: the
SMTP password is the send mail token. Set `ZEPTOMAIL_TOKEN` to it and `EMAIL_FROM` to a bare
address on the issued domain (for example `paysplit@talentnation.ai`); `EMAIL_FROM_NAME`
defaults to `PaySplit`. Never paste the token into chat, commits or screenshots.

### 5. Render

1. **New > Blueprint**, pick `Expertech-1/paysplit-api`. Render reads `render.yaml` and asks for:

   | Key                     | Value                                                    |
   | ----------------------- | -------------------------------------------------------- |
   | `DATABASE_URL`          | the API URL (`paysplit_api.<ref>`)                       |
   | `DATABASE_CA_CERT`      | the CA certificate contents                              |
   | `WEB_APP_URL`           | the Vercel URL, e.g. `https://paysplit-web.vercel.app`   |
   | `JWT_PRIVATE_KEY`       | from `pnpm keys:generate`                                |
   | `JWT_PUBLIC_KEY`        | from `pnpm keys:generate`                                |
   | `JWT_KEY_ID`            | from `pnpm keys:generate`                                |
   | `ZEPTOMAIL_TOKEN`       | the ZeptoMail SMTP password from the brief               |
   | `EMAIL_FROM`            | a bare address on the brief's domain                     |
   | `PROXY_SHARED_SECRET`   | `openssl rand -hex 32`; set the same value on Vercel     |
   | `PREMBLY_API_KEY`       | Prembly sandbox secret key (see below)                   |
   | `PREMBLY_APP_ID`        | optional; only if your Prembly dashboard shows an app id |
   | `HEPAID_SECRET_KEY`     | HePaid **test** secret key, `hp_test_sk_...` (see below) |
   | `HEPAID_WEBHOOK_SECRET` | optional; only with HePaid console access (see below)    |
   | `SENTRY_DSN`            | optional; leave empty                                    |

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

### 8. HePaid (salary accounts, payouts and pay-ins)

1. Set `HEPAID_SECRET_KEY` on Render to the HePaid test secret key (`hp_test_sk_...`) issued with
   the brief. The API refuses to start in production without it.
2. Webhooks are optional. Without HePaid console access (the brief issues only the key), leave
   `HEPAID_WEBHOOK_SECRET` empty: the API refuses every webhook and polls HePaid instead. Each
   active salary account's latest credits are read every `PAY_IN_POLL_INTERVAL_SECONDS` (default
   60), and transfers and admin test pay-ins are confirmed by their own status checks (transfers
   first after 10 minutes). Polling only runs while the API is awake, so keep the monitor in step 6.
   With console access, add `https://<service>.onrender.com/webhooks/hepaid` under **Products >
   your product > Webhooks > Add endpoint** (mode **Test**) and copy the `whsec_...` signing
   secret, shown once, into `HEPAID_WEBHOOK_SECRET`: confirmations then arrive at once and
   polling stops. **Send test** delivers a `ping`, which the API stores and ignores.
3. A customer opens their salary account from the dashboard after KYC by entering the BVN or NIN
   they verified: HePaid's Nigerian gateway (Monnify) needs it to reserve the account. The API
   checks it against the last four digits KYC kept, passes it to HePaid and never stores it.
   Monnify allows one account per customer identity.
4. To pay a salary in, send a transfer to the account's **Wema** number from Monnify's bank
   simulator, https://websim.sdk.monnify.com/?#/bankingapp. The next poll (or the
   `virtual_account.credited` webhook) credits the salary account and starts the split.
5. Payouts come from the HePaid product balance, with HePaid's fee added on top. The test key
   belongs to a product other candidates also use: events for their accounts and payments reach
   the webhook too and are ignored because their references are not ours. Polling reads only
   PaySplit's own accounts.

### 9. Admin account and test pay-ins

Admins never sign up. Create one once (safe to repeat) from GitHub, with no setup on your machine:

1. **Settings > Secrets and variables > Actions > New repository secret**: name `ADMIN_PASSWORD`,
   value the admin's password (12+ characters).
2. **Actions > Create admin > Run workflow**: enter the admin's email (not a customer's), first
   name, last name and Nigerian mobile number, then **Run workflow**. It uses the same database
   secrets as the migration job and prints "Admin created."

Or from your machine against the production database, with the variables set only for that
command:

```sh
DATABASE_URL='<owner or paysplit_api pooler URL>' DATABASE_CA_CERT="$(cat prod-ca.crt)" \
ADMIN_EMAIL=ops@example.com ADMIN_PASSWORD='<12+ characters>' ADMIN_FIRST_NAME=Tolu \
ADMIN_LAST_NAME=Admin ADMIN_PHONE_NUMBER=08031234567 pnpm admin:seed
```

The admin signs in on the web app's `/login` (admins land on `/admin`) and can reset the password through the normal
forgot-password email.

Admin test pay-ins (FR-32) need the HePaid **test** key: the API creates a hosted checkout in
HePaid's sandbox with our pay-in id as the reference, and the admin page shows a **Pay in the
sandbox** link. Pay it with the gateway's test card; HePaid's `payment.succeeded` webhook (or, without
webhooks, the next status check, within a few minutes) confirms the pay-in and runs the user's split. With a live key, test pay-ins answer 409.

## Later changes

- New migrations need nothing extra: merge to `main` and CI applies them before Render deploys.
- Rotating signing keys: generate a new pair, set all three values on Render, redeploy. Access
  tokens signed with the old key stop verifying.
- Rate-limit counters are in memory, which is right for one instance. Move them to a shared store
  before running more than one.
