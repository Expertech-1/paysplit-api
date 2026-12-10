import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request, RequestHandler } from 'express';

export const PROXY_SECRET_HEADER = 'x-paysplit-proxy-secret';
export const CLIENT_IP_HEADER = 'x-paysplit-client-ip';

/**
 * Works out the browser's IP for rate limits and audit events. The web app calls the API from
 * its own servers, so `req.ip` is the web host's address for every user. The web app sends the
 * browser's IP with the shared secret; the IP is believed only when the secret matches, so a
 * direct caller cannot pick its own rate-limit bucket. Anything else falls back to `req.ip`.
 */
export function createClientIpResolver(sharedSecret: string | undefined): RequestHandler {
  const expected = sharedSecret ? Buffer.from(sharedSecret) : null;

  return (req, _res, next) => {
    req.clientIp = (expected && forwardedIp(req, expected)) ?? req.ip ?? 'unknown';
    next();
  };
}

function forwardedIp(req: Request, expected: Buffer): string | null {
  const secret = req.get(PROXY_SECRET_HEADER);
  const ip = req.get(CLIENT_IP_HEADER)?.trim();
  if (!secret || !ip || isIP(ip) === 0) return null;
  const given = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected) ? ip : null;
}
