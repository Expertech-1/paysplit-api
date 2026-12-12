import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import {
  createSplitRuleBody,
  listSplitRulesQuery,
  splitRuleParams,
  updateSplitRuleBody,
} from './split-rules.schemas.js';
import type { SplitRulesService } from './split-rules.service.js';

export function createSplitRulesRouter(deps: {
  splitRulesService: SplitRulesService;
  requireAuth: RequestHandler;
}): Router {
  const { splitRulesService: service, requireAuth } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { status } = parse(listSplitRulesQuery, req.query);
    res.json({ rules: await service.list(userId, status) });
  });

  router.post('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const body = parse(createSplitRuleBody, req.body);
    res.status(201).json(await service.create(userId, body, getRequestContext(req)));
  });

  router.get('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(splitRuleParams, req.params);
    res.json(await service.get(userId, id));
  });

  router.patch('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(splitRuleParams, req.params);
    const body = parse(updateSplitRuleBody, req.body);
    res.json(await service.update(userId, id, body, getRequestContext(req)));
  });

  router.delete('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(splitRuleParams, req.params);
    await service.remove(userId, id, getRequestContext(req));
    res.sendStatus(204);
  });

  router.post('/:id/activate', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(splitRuleParams, req.params);
    res.json(await service.activate(userId, id, getRequestContext(req)));
  });

  router.post('/:id/pause', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(splitRuleParams, req.params);
    res.json(await service.pause(userId, id, getRequestContext(req)));
  });

  return router;
}
