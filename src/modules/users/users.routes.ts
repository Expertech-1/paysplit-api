import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import { updateNotificationsBody, updateProfileBody } from './users.schemas.js';
import type { UsersService } from './users.service.js';

export function createUsersRouter(deps: {
  usersService: UsersService;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();

  router.get('/me', deps.requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await deps.usersService.getMe(userId));
  });

  router.put('/me/profile', deps.requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const profile = parse(updateProfileBody, req.body);
    res.json(await deps.usersService.updateProfile(userId, profile, getRequestContext(req)));
  });

  router.put('/me/notifications', deps.requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const input = parse(updateNotificationsBody, req.body);
    res.json(await deps.usersService.updateNotifications(userId, input, getRequestContext(req)));
  });

  return router;
}
