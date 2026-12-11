import { describe, expect, it } from 'vitest';
import { TEST_KEYS, testEnv } from '../support/test-env.js';
import { loadDatabaseEnv, loadEnv } from '../../src/config/env.js';

const CA_CERT = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';

describe('loadEnv', () => {
  it('parses a valid configuration and applies defaults', () => {
    const env = testEnv();
    expect(env.PORT).toBe(4000);
    expect(env.TRUST_PROXY).toBe(0);
    expect(env.RATE_LIMIT_LOGIN_PER_EMAIL).toBe(5);
  });

  it('restores PEM newlines written as literal \\n', () => {
    const env = testEnv({ JWT_PUBLIC_KEY: TEST_KEYS.JWT_PUBLIC_KEY.replace(/\n/g, '\\n') });
    expect(env.JWT_PUBLIC_KEY).toBe(TEST_KEYS.JWT_PUBLIC_KEY.trim());
  });

  it('accepts a PEM pasted with the quotes pnpm keys:generate prints', () => {
    const quoted = `"${TEST_KEYS.JWT_PRIVATE_KEY.trim().replace(/\n/g, '\\n')}"`;
    expect(testEnv({ JWT_PRIVATE_KEY: quoted }).JWT_PRIVATE_KEY).toBe(
      TEST_KEYS.JWT_PRIVATE_KEY.trim(),
    );
  });

  it('treats space-only values as missing', () => {
    expect(testEnv({ SENTRY_DSN: '  ' }).SENTRY_DSN).toBeUndefined();
  });

  it('strips a trailing slash from WEB_APP_URL', () => {
    expect(testEnv({ WEB_APP_URL: 'https://app.example.com/' }).WEB_APP_URL).toBe(
      'https://app.example.com',
    );
  });

  it('lists every missing key without echoing values', () => {
    expect(() => loadEnv({ JWT_PRIVATE_KEY: 'super-secret-value' })).toThrow(
      /DATABASE_URL[\s\S]*JWT_PRIVATE_KEY: must be a PEM/,
    );
    expect(() => loadEnv({ JWT_PRIVATE_KEY: 'super-secret-value' })).not.toThrow(
      /super-secret-value/,
    );
  });

  it('treats empty strings as missing', () => {
    expect(() => testEnv({ JWT_ISSUER: '' })).toThrow(/JWT_ISSUER/);
  });

  it('requires email, KYC and payment provider settings and https in production', () => {
    expect(() => testEnv({ NODE_ENV: 'production' })).toThrow(
      /RESEND_API_KEY: required in production[\s\S]*EMAIL_FROM[\s\S]*DATABASE_CA_CERT: required in production[\s\S]*PROXY_SHARED_SECRET: required in production[\s\S]*PREMBLY_API_KEY: required in production[\s\S]*PAYSTACK_SECRET_KEY: required in production[\s\S]*WEB_APP_URL: must be https/,
    );
  });

  it('rejects sslmode in DATABASE_URL when a CA is given, since it would replace verified TLS', () => {
    expect(() =>
      testEnv({
        DATABASE_URL: 'postgres://u:p@db.example.com:5432/postgres?sslmode=require',
        DATABASE_CA_CERT: CA_CERT,
      }),
    ).toThrow(/DATABASE_URL: must not set sslmode/);
    expect(testEnv({ DATABASE_CA_CERT: CA_CERT }).DATABASE_CA_CERT).toBe(CA_CERT);
  });
});

describe('loadDatabaseEnv', () => {
  it('needs only the database settings', () => {
    const env = loadDatabaseEnv({ DATABASE_URL: 'postgres://u:p@localhost:5432/db' });
    expect(env.DATABASE_POOL_MAX).toBe(10);
    expect(env.DATABASE_CA_CERT).toBeUndefined();
  });

  it('applies the same TLS check as the server', () => {
    expect(() =>
      loadDatabaseEnv({
        DATABASE_URL: 'postgres://u:p@localhost:5432/db?sslmode=verify-full',
        DATABASE_CA_CERT: CA_CERT,
      }),
    ).toThrow(/must not set sslmode/);
  });
});
