import type { RequestHandler } from 'express';
import { forbidden } from '../../lib/errors.js';
import { requireAuthContext } from './require-auth.js';

/**
 * Lets only admins through. Runs after requireAuth, whose role is read from our users table on
 * every request, so a demoted admin loses access at once.
 */
export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (requireAuthContext(req).role !== 'admin') throw forbidden();
  next();
};
