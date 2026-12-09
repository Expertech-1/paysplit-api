import { describe, expect, it } from 'vitest';
import { generateOpaqueToken, hashToken } from '../../src/lib/crypto.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../../src/lib/passwords.js';

describe('passwords', () => {
  it('hashes with argon2id at the OWASP baseline and verifies', async () => {
    const hash = await hashPassword('a long enough password');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(hash, 'a long enough password')).toBe(true);
    expect(await verifyPassword(hash, 'a different password')).toBe(false);
  });

  it('returns false instead of throwing on a corrupt hash', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });

  it('always fails the dummy verification', async () => {
    expect(await verifyAgainstDummy('paysplit-timing-equaliser')).toBe(false);
  });
});

describe('opaque tokens', () => {
  it('are 256-bit, URL safe and unique', () => {
    const token = generateOpaqueToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(token).toMatch(/^[\w-]+$/);
    expect(generateOpaqueToken()).not.toBe(token);
  });

  it('hash deterministically with SHA-256', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
