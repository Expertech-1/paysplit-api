import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import type { SalaryAccountService } from './salary-accounts.service.js';

export function createSalaryAccountRouter(deps: {
  salaryAccountService: SalaryAccountService;
  requireAuth: RequestHandler;
}): Router {
  const { salaryAccountService, requireAuth } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await salaryAccountService.get(userId));
  });

  router.post('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.status(202).json(await salaryAccountService.request(userId, getRequestContext(req)));
  });

  return router;
}
