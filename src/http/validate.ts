import type { z } from 'zod';
import { AppError, type FieldErrors } from '../lib/errors.js';

/** Parses untrusted input or throws a 400 listing each invalid field. */
export function parse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;

  const fields: FieldErrors = {};
  for (const issue of result.error.issues) {
    const path = issue.path.join('.') || '_root';
    fields[path] ??= issue.message;
  }
  throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', fields);
}
