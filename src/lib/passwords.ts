import { hash, verify } from '@node-rs/argon2';

// OWASP argon2id baseline: m=19 MiB, t=2, p=1. The library's default algorithm is argon2id
// (a unit test pins it).
const ARGON2_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burns the same time as a real verification so login timing does not reveal whether an
 * email is registered.
 */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHash ??= hashPassword('paysplit-timing-equaliser');
  await verifyPassword(await dummyHash, password);
  return false;
}
