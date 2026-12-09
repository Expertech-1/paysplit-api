import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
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

  return router;
}
