import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import { openSalaryAccountBody } from './salary-accounts.schemas.js';
import type { SalaryAccountService } from './salary-accounts.service.js';

export function createSalaryAccountRouter(deps: {
  salaryAccountService: SalaryAccountService;
  requireAuth: RequestHandler;
  /** Opening sends an identity number to the provider: limited like KYC checks. */
  requestsByUser: RequestHandler;
}): Router {
  const { salaryAccountService, requireAuth, requestsByUser } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await salaryAccountService.get(userId));
  });

  router.post('/', requireAuth, requestsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { idType, idNumber } = parse(openSalaryAccountBody, req.body);
    res
      .status(202)
      .json(
        await salaryAccountService.request(
          userId,
          { type: idType, number: idNumber },
          getRequestContext(req),
        ),
      );
  });

  return router;
}
