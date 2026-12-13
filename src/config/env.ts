import { z } from 'zod';

const pem = (label: 'PRIVATE KEY' | 'PUBLIC KEY' | 'CERTIFICATE') =>
  z
    .string()
    // pnpm keys:generate prints .env lines: drop the quotes around the value if they were
    // pasted too, and restore the newlines hosts often store as a literal "\n".
    .transform((value) =>
      value
        .trim()
        .replace(/^"([\s\S]*)"$/, '$1')
        .replace(/\\n/g, '\n')
        .trim(),
    )
    .refine((value) => value.startsWith(`-----BEGIN ${label}-----`), {
      error: `must be a PEM encoded ${label.toLowerCase()} starting with -----BEGIN ${label}-----`,
    });

const databaseFields = {
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  // CA that signed the database server's certificate (Supabase: Database Settings > SSL
  // Configuration). When set, every connection uses TLS verified against it.
  DATABASE_CA_CERT: pem('CERTIFICATE').optional(),
};

type DatabaseFields = { DATABASE_URL: string; DATABASE_CA_CERT?: string | undefined };

function checkDatabaseTls(env: DatabaseFields, ctx: z.RefinementCtx): void {
  // node-postgres lets sslmode in the URL replace the verified TLS settings built from the CA.
  if (env.DATABASE_CA_CERT && new URL(env.DATABASE_URL).searchParams.has('sslmode')) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'must not set sslmode when DATABASE_CA_CERT is set',
    });
  }
}

const databaseEnvSchema = z.object(databaseFields).superRefine(checkDatabaseTls);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),

    ...databaseFields,

    WEB_APP_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),

    JWT_PRIVATE_KEY: pem('PRIVATE KEY'),
    JWT_PUBLIC_KEY: pem('PUBLIC KEY'),
    JWT_KEY_ID: z.string().min(1),
    JWT_ISSUER: z.string().min(1),
    JWT_AUDIENCE: z.string().min(1),

    // Shared with paysplit-web, which sends it with the browser's IP (src/http/client-ip.ts).
    PROXY_SHARED_SECRET: z.string().min(32).optional(),

    RATE_LIMIT_API_PER_IP: z.coerce.number().int().positive().default(600),
    RATE_LIMIT_AUTH_PER_IP: z.coerce.number().int().positive().default(50),
    RATE_LIMIT_LOGIN_PER_EMAIL: z.coerce.number().int().positive().default(5),
    RATE_LIMIT_KYC_PER_IP: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_KYC_PER_USER: z.coerce.number().int().positive().default(10),

    // ZeptoMail (the brief's SMTP account), sent over its HTTPS API because Render free blocks
    // SMTP ports. The token is the SMTP password; EMAIL_FROM must be on the account's domain.
    ZEPTOMAIL_TOKEN: z.string().min(1).optional(),
    EMAIL_FROM: z.email().optional(),
    EMAIL_FROM_NAME: z.string().min(1).default('PaySplit'),

    // Prembly IdentityPass (Nigerian KYC). Sandbox and live share the URL; the keys decide.
    PREMBLY_BASE_URL: z.url({ protocol: /^https$/ }).default('https://api.prembly.com'),
    PREMBLY_API_KEY: z.string().min(1).optional(),
    // Older Prembly accounts also issue an app id; current dashboards show only the keys.
    PREMBLY_APP_ID: z.string().min(1).optional(),

    // HePaid: salary accounts (virtual accounts), transfers, test pay-ins and webhooks. A test
    // key (hp_test_sk_...) uses the sandbox; the key decides the mode. Only the test server is
    // deployed today.
    HEPAID_BASE_URL: z
      .url({ protocol: /^https$/ })
      .default('https://hepaid-be-dev-14573850302.europe-west1.run.app'),
    HEPAID_SECRET_KEY: z
      .string()
      .regex(/^hp_(test|live)_sk_/)
      .optional(),
    // The webhook endpoint's signing secret, shown once in the HePaid console. Optional: without
    // it webhooks are refused and pay-ins are found by polling instead.
    HEPAID_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
    PAY_IN_POLL_INTERVAL_SECONDS: z.coerce.number().int().min(15).default(60),
    RATE_LIMIT_WEBHOOKS_PER_IP: z.coerce.number().int().positive().default(600),
    RATE_LIMIT_BANK_LOOKUPS_PER_USER: z.coerce.number().int().positive().default(30),
    // Run Now moves money: a few confirmed runs per 15 minutes is plenty for a person.
    RATE_LIMIT_SPLIT_RUNS_PER_IP: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_SPLIT_RUNS_PER_USER: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(60),

    SENTRY_DSN: z.url().optional(),
  })
  .superRefine((env, ctx) => {
    checkDatabaseTls(env, ctx);
    if (env.NODE_ENV !== 'production') return;
    for (const key of [
      'ZEPTOMAIL_TOKEN',
      'EMAIL_FROM',
      'DATABASE_CA_CERT',
      'PROXY_SHARED_SECRET',
      'PREMBLY_API_KEY',
      'HEPAID_SECRET_KEY',
    ] as const) {
      if (!env[key])
        ctx.addIssue({ code: 'custom', path: [key], message: 'required in production' });
    }
    if (!env.WEB_APP_URL.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_APP_URL'],
        message: 'must be https in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;
export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;

/**
 * Parses configuration once at boot. Throws with every invalid key listed (values are never
 * echoed, so secrets cannot leak into logs).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  return parseEnv(envSchema, source);
}

/** Only the database settings: for scripts such as migrations that need nothing else. */
export function loadDatabaseEnv(source: NodeJS.ProcessEnv = process.env): DatabaseEnv {
  return parseEnv(databaseEnvSchema, source);
}

function parseEnv<T extends z.ZodType>(schema: T, source: NodeJS.ProcessEnv): z.infer<T> {
  // Dashboards make it easy to save a blank or space-only value: treat it as not set.
  const blankAsMissing = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const result = schema.safeParse(blankAsMissing);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}
