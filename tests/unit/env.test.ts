import { describe, expect, it } from 'vitest';
import { TEST_KEYS, testEnv } from '../support/test-env.js';
import { loadEnv } from '../../src/config/env.js';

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

  it('requires email settings and https in production', () => {
    expect(() => testEnv({ NODE_ENV: 'production' })).toThrow(
      /RESEND_API_KEY: required in production[\s\S]*EMAIL_FROM[\s\S]*WEB_APP_URL: must be https/,
    );
  });
});
