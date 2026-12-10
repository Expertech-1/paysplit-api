import type { ErrorEvent } from '@sentry/node';
import { describe, expect, it } from 'vitest';
import { sentryOptions, withoutRequestData } from '../../src/lib/sentry.js';

describe('Sentry options', () => {
  it('never collect bodies, headers or cookies', () => {
    expect(sentryOptions('https://key@example.ingest.sentry.io/1', 'production')).toMatchObject({
      dataCollection: { httpBodies: [], httpHeaders: false, cookies: false },
    });
  });

  it('drop request data that still reaches an event', () => {
    const event: ErrorEvent = {
      type: undefined,
      request: {
        url: 'https://api.example.com/v1/kyc/identity',
        data: { idType: 'bvn', idNumber: '54651333604' },
        headers: { authorization: 'Bearer token' },
        cookies: { session: 'x' },
      },
    };
    expect(withoutRequestData(event).request).toEqual({
      url: 'https://api.example.com/v1/kyc/identity',
    });
  });
});
