import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.js';
import { resolveAccountBody } from './banks.schemas.js';
import type { BanksService } from './banks.service.js';

export function createBanksRouter(deps: {
  banksService: BanksService;
  requireAuth: RequestHandler;
  /** Lookups hit the bank network: limited per user, after requireAuth. */
  lookupsByUser: RequestHandler;
}): Router {
  const { banksService, requireAuth, lookupsByUser } = deps;
  const router = Router();

  router.get('/', requireAuth, async (_req, res) => {
    res.json({ banks: await banksService.list() });
  });

  router.post('/resolve', requireAuth, lookupsByUser, async (req, res) => {
    const { bankCode, accountNumber } = parse(resolveAccountBody, req.body);
    res.json(await banksService.resolve(bankCode, accountNumber));
  });

  return router;
}
