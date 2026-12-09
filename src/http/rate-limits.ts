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
    return email ? `${prefix}:${email}` : `${prefix}:ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
  };
}

export interface RateLimiters {
  authByIp: RequestHandler;
  loginByEmail: RequestHandler;
  emailActionsByEmail: RequestHandler;
}

/**
 * In-memory counters: correct for the single API instance this project runs. A shared store
 * (Postgres or Redis) is needed before scaling out.
 */
export function createRateLimiters(
  env: Pick<Env, 'RATE_LIMIT_AUTH_PER_IP' | 'RATE_LIMIT_LOGIN_PER_EMAIL'>,
): RateLimiters {
  const common = {
    windowMs: WINDOW_MS,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: rejectWithAppError,
  } as const;

  return {
    authByIp: rateLimit({
      ...common,
      limit: env.RATE_LIMIT_AUTH_PER_IP,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
    }),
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
  };
}
