import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import {
  beneficiaryParams,
  createBeneficiaryBody,
  updateBeneficiaryBody,
} from './beneficiaries.schemas.js';
import type { BeneficiariesService } from './beneficiaries.service.js';

export function createBeneficiariesRouter(deps: {
  beneficiariesService: BeneficiariesService;
  requireAuth: RequestHandler;
  /** Creating or changing bank details runs a bank lookup: limited per user. */
  lookupsByUser: RequestHandler;
}): Router {
  const { beneficiariesService: service, requireAuth, lookupsByUser } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json({ beneficiaries: await service.list(userId) });
  });

  router.post('/', requireAuth, lookupsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const body = parse(createBeneficiaryBody, req.body);
    res.status(201).json(await service.create(userId, body, getRequestContext(req)));
  });

  router.get('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(beneficiaryParams, req.params);
    res.json(await service.get(userId, id));
  });

  router.patch('/:id', requireAuth, lookupsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(beneficiaryParams, req.params);
    const body = parse(updateBeneficiaryBody, req.body);
    res.json(await service.update(userId, id, body, getRequestContext(req)));
  });

  router.delete('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(beneficiaryParams, req.params);
    await service.remove(userId, id, getRequestContext(req));
    res.sendStatus(204);
  });

  return router;
}
