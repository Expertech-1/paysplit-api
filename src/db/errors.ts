import { DrizzleQueryError } from 'drizzle-orm/errors';

/**
 * Drizzle query errors carry the bound parameters (emails, password and token hashes, email
 * bodies) in their message. Strip them before an error reaches logs or Sentry.
 */
export function withoutQueryParams(error: unknown): unknown {
  if (!(error instanceof DrizzleQueryError)) return error;
  const safe = new Error(`Database query failed: ${error.query}`, { cause: error.cause });
  safe.name = 'DatabaseQueryError';
  if (error.stack)
    safe.stack = error.stack.replace(/^[\s\S]*?\n(?=\s+at )/, `${safe.name}: ${safe.message}\n`);
  return safe;
}

/** True when a query failed on a unique index (Postgres 23505), optionally a named one. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (typeof cause !== 'object' || cause === null) return false;
  const pgError = cause as { code?: unknown; constraint?: unknown };
  return pgError.code === '23505' && (!constraint || pgError.constraint === constraint);
}
