import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';
import { withoutQueryParams } from '../../src/db/errors.js';

describe('withoutQueryParams', () => {
  it('drops bound parameters but keeps the query and cause', () => {
    const cause = new Error('duplicate key');
    const error = new DrizzleQueryError(
      'insert into users values ($1, $2)',
      ['ada@example.com', '$argon2id$secret'],
      cause,
    );
    const safe = withoutQueryParams(error) as Error;

    expect(safe.message).toBe('Database query failed: insert into users values ($1, $2)');
    expect(safe.cause).toBe(cause);
    expect(JSON.stringify({ message: safe.message, stack: safe.stack })).not.toMatch(
      /ada@example|argon2id/,
    );
  });

  it('passes other errors through unchanged', () => {
    const error = new Error('boom');
    expect(withoutQueryParams(error)).toBe(error);
  });
});
