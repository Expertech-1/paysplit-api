/** `value` with LIKE's escape character and wildcards taken literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** `value` as a LIKE pattern that matches it anywhere. */
export function containing(value: string): string {
  return `%${escapeLike(value)}%`;
}
