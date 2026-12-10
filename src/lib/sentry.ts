import type { ErrorEvent, NodeOptions } from '@sentry/node';

/**
 * Sentry options that keep personal data out of events. Request and response bodies (BVN/NIN,
 * selfies, passwords, the identity number sent to the KYC provider), headers (Bearer tokens,
 * the proxy secret) and cookies are never collected; any request body that still reaches an
 * event is dropped before sending.
 */
export function sentryOptions(dsn: string, environment: string): NodeOptions {
  return {
    dsn,
    environment,
    dataCollection: { httpBodies: [], httpHeaders: false, cookies: false, userInfo: false },
    beforeSend: withoutRequestData,
  };
}

export function withoutRequestData(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.data;
    delete event.request.headers;
    delete event.request.cookies;
  }
  return event;
}
