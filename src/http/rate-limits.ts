import type { RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit, type Options } from 'express-rate-limit';
import type { Env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

const WINDOW_MS = 15 * 60 * 1000;

const rejectWithAppError: Options['handler'] = (_req, _res, next) => {
  next(new AppError('RATE_LIMITED', 429, 'Too many attempts. Please wait and try again.'));
};

/** Keys on the submitted email so one account cannot be hammered from many IPs. */
function emailKey(prefix: string): Options['keyGenerator'] {
  return (req) => {
    const body: unknown = req.body;
    const email =
      typeof body === 'object' && body !== null && 'email' in body && typeof body.email === 'string'
        ? body.email.trim().toLowerCase()
        : null;
    return email
      ? `${prefix}:${email}`
      : `${prefix}:ip:${ipKeyGenerator(req.clientIp ?? 'unknown')}`;
  };
}

export interface RateLimiters {
  loginByEmail: RequestHandler;
  emailActionsByEmail: RequestHandler;
  kycSubmissionsByUser: RequestHandler;
  salaryAccountOpeningsByUser: RequestHandler;
  bankLookupsByUser: RequestHandler;
  splitRunsByUser: RequestHandler;
  documentsByUser: RequestHandler;
}

const COMMON_OPTIONS = {
  windowMs: WINDOW_MS,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: rejectWithAppError,
} as const satisfies Partial<Options>;

/** Options for a per-IP limiter; pass to rateLimit() where the routes are mounted. */
export function ipRateLimitOptions(limit: number): Partial<Options> {
  return {
    ...COMMON_OPTIONS,
    limit,
    keyGenerator: (req) => ipKeyGenerator(req.clientIp ?? 'unknown'),
  };
}

/**
 * Per-email and per-user limiters. In-memory counters: correct for the single API instance this project runs. A shared store
 * (Postgres or Redis) is needed before scaling out.
 */
export function createRateLimiters(
  env: Pick<
    Env,
    | 'RATE_LIMIT_LOGIN_PER_EMAIL'
    | 'RATE_LIMIT_KYC_PER_USER'
    | 'RATE_LIMIT_BANK_LOOKUPS_PER_USER'
    | 'RATE_LIMIT_SPLIT_RUNS_PER_USER'
    | 'RATE_LIMIT_DOCUMENTS_PER_USER'
  >,
): RateLimiters {
  const common = COMMON_OPTIONS;
  return {
    // Only failed logins count, so a user who signs in normally is never locked out.
    loginByEmail: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_LOGIN_PER_EMAIL,
      skipSuccessfulRequests: true,
      keyGenerator: emailKey('login'),
    }),
    emailActionsByEmail: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_LOGIN_PER_EMAIL,
      keyGenerator: emailKey('email-action'),
    }),
    // Each check costs money at the provider: cap them per account, whatever the IP. Only
    // checks that got a verdict (200) count; rejected input and provider outages do not.
    // Mount after requireAuth.
    kycSubmissionsByUser: rateLimit({
      ...common,
      skipFailedRequests: true,
      limit: env.RATE_LIMIT_KYC_PER_USER,
      keyGenerator: (req) => `kyc:${req.auth?.userId ?? 'anonymous'}`,
    }),
    // Opening a salary account sends an identity number to the payment provider: as many tries
    // per account as KYC checks, counted apart from them. Mount after requireAuth.
    salaryAccountOpeningsByUser: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_KYC_PER_USER,
      keyGenerator: (req) => `salary-account:${req.auth?.userId ?? 'anonymous'}`,
    }),
    // Account lookups go to the bank network; stop one account from enumerating numbers.
    // Mount after requireAuth.
    bankLookupsByUser: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_BANK_LOOKUPS_PER_USER,
      keyGenerator: (req) => `bank-lookup:${req.auth?.userId ?? 'anonymous'}`,
    }),
    // Run Now moves money. Mount after requireAuth.
    splitRunsByUser: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_SPLIT_RUNS_PER_USER,
      keyGenerator: (req) => `split-run:${req.auth?.userId ?? 'anonymous'}`,
    }),
    // Receipts and statements are drawn on request. Mount after requireAuth.
    documentsByUser: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_DOCUMENTS_PER_USER,
      keyGenerator: (req) => `documents:${req.auth?.userId ?? 'anonymous'}`,
    }),
  };
}
