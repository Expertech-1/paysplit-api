import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import { listSplitsQuery, runSplitBody, splitParams } from './splits.schemas.js';
import type { SplitsService } from './splits.service.js';

export function createSplitsRouter(deps: {
  splitsService: SplitsService;
  requireAuth: RequestHandler;
  /** Run Now is limited per IP and per user. */
  runsByIp: RequestHandler;
  runsByUser: RequestHandler;
}): Router {
  const { splitsService: service, requireAuth, runsByIp, runsByUser } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { limit } = parse(listSplitsQuery, req.query);
    res.json({ executions: await service.list(userId, limit) });
  });

  router.get('/preview', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await service.preview(userId));
  });

  router.post('/run', runsByIp, requireAuth, runsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { idempotencyKey } = parse(runSplitBody, req.body);
    const { created, execution } = await service.runNow(
      userId,
      idempotencyKey,
      getRequestContext(req),
    );
    res.status(created ? 201 : 200).json(execution);
  });

  router.get('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(splitParams, req.params);
    res.json(await service.get(userId, id));
  });

  return router;
}
