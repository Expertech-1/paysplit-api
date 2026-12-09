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
