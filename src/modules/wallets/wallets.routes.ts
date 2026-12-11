import { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import {
  createWalletBody,
  updateWalletBody,
  walletParams,
  withdrawFromWalletBody,
} from './wallets.schemas.js';
import type { WalletsService } from './wallets.service.js';

export function createWalletsRouter(deps: {
  walletsService: WalletsService;
  requireAuth: RequestHandler;
}): Router {
  const { walletsService: service, requireAuth } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await service.list(userId));
  });

  router.post('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const body = parse(createWalletBody, req.body);
    res.status(201).json(await service.create(userId, body, getRequestContext(req)));
  });

  router.get('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(walletParams, req.params);
    res.json(await service.get(userId, id));
  });

  router.patch('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(walletParams, req.params);
    const body = parse(updateWalletBody, req.body);
    res.json(await service.update(userId, id, body, getRequestContext(req)));
  });

  router.delete('/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(walletParams, req.params);
    await service.remove(userId, id, getRequestContext(req));
    res.sendStatus(204);
  });

  router.post('/:id/withdrawals', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(walletParams, req.params);
    const body = parse(withdrawFromWalletBody, req.body);
    res.json(await service.withdraw(userId, id, body, getRequestContext(req)));
  });

  return router;
}
