import type { Request, RequestHandler } from 'express';
import { unauthenticated } from '../../lib/errors.js';
import type { AuthService } from '../../modules/auth/auth.service.js';

const BEARER_PREFIX = 'Bearer ';

/** Verifies the Bearer access token and its live session, then sets req.auth. */
export function createRequireAuth(authService: Pick<AuthService, 'authenticate'>): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get('authorization');
    if (!header?.startsWith(BEARER_PREFIX)) throw unauthenticated();
    req.auth = await authService.authenticate(header.slice(BEARER_PREFIX.length).trim());
    next();
  };
}

export function requireAuthContext(req: Request): NonNullable<Request['auth']> {
  if (!req.auth) throw unauthenticated();
  return req.auth;
}
