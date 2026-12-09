import { generateKeyPairSync } from 'node:crypto';
import { loadEnv, type Env } from '../../src/config/env.js';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://paysplit:paysplit@localhost:5432/paysplit_test';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

export const TEST_KEYS = {
  JWT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  JWT_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
};

export function testEnv(overrides: NodeJS.ProcessEnv = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    WEB_APP_URL: 'http://localhost:3000',
    JWT_KEY_ID: 'test-key',
    JWT_ISSUER: 'paysplit-api-test',
    JWT_AUDIENCE: 'paysplit-web-test',
    RATE_LIMIT_API_PER_IP: '10000',
    RATE_LIMIT_AUTH_PER_IP: '10000',
    ...TEST_KEYS,
    ...overrides,
  });
}
