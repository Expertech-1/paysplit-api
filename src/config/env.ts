import { z } from 'zod';

const pem = (label: 'PRIVATE KEY' | 'PUBLIC KEY') =>
  z
    .string()
    // Hosts often store multi-line values with literal "\n"; restore real newlines.
    .transform((value) => value.replace(/\\n/g, '\n').trim())
    .refine((value) => value.startsWith(`-----BEGIN ${label}-----`), {
      error: `must be a PEM encoded ${label.toLowerCase()}`,
    });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),

    WEB_APP_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),

    JWT_PRIVATE_KEY: pem('PRIVATE KEY'),
    JWT_PUBLIC_KEY: pem('PUBLIC KEY'),
    JWT_KEY_ID: z.string().min(1),
    JWT_ISSUER: z.string().min(1),
    JWT_AUDIENCE: z.string().min(1),

    RATE_LIMIT_API_PER_IP: z.coerce.number().int().positive().default(600),
    RATE_LIMIT_AUTH_PER_IP: z.coerce.number().int().positive().default(50),
    RATE_LIMIT_LOGIN_PER_EMAIL: z.coerce.number().int().positive().default(5),

    RESEND_API_KEY: z.string().min(1).optional(),
    EMAIL_FROM: z.string().min(3).optional(),

    SENTRY_DSN: z.url().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const key of ['RESEND_API_KEY', 'EMAIL_FROM'] as const) {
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

/**
 * Parses configuration once at boot. Throws with every invalid key listed (values are never
 * echoed, so secrets cannot leak into logs).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const emptyAsMissing = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = envSchema.safeParse(emptyAsMissing);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}
