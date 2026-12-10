import { pino, type Logger } from 'pino';
import type { Env } from '../config/env.js';

/** Paths that must never reach a log line (tokens, passwords, identity and account numbers). */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.confirmPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.bvn',
  '*.nin',
  '*.idNumber',
  '*.selfie',
  '*.image',
  '*.accountNumber',
];

export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'NODE_ENV'>): Logger {
  return pino({
    level: env.LOG_LEVEL,
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    ...(env.NODE_ENV === 'development' && { transport: { target: 'pino-pretty' } }),
  });
}

export type { Logger };
