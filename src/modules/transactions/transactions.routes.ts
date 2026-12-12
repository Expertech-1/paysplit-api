import { Router, type RequestHandler, type Response } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { parse } from '../../http/validate.js';
import {
  listTransactionsQuery,
  statementQuery,
  transactionParams,
} from './transactions.schemas.js';
import type { DownloadableFile, TransactionsService } from './transactions.service.js';

/** Sends a generated document as a download that no cache keeps (it holds financial data). */
function sendFile(res: Response, file: DownloadableFile): void {
  res
    .status(200)
    .type(file.contentType)
    .attachment(file.filename)
    .set('Cache-Control', 'no-store')
    .send(file.body);
}

export function createTransactionsRouter(deps: {
  transactionsService: TransactionsService;
  requireAuth: RequestHandler;
  /** Receipt and statement downloads are limited per user. */
  documentsByUser: RequestHandler;
}): Router {
  const { transactionsService: service, requireAuth, documentsByUser } = deps;
  const router = Router();

  router.get('/transactions', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await service.list(userId, parse(listTransactionsQuery, req.query)));
  });

  router.get('/transactions/:id', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(transactionParams, req.params);
    res.json(await service.get(userId, id));
  });

  router.get('/transactions/:id/receipt', requireAuth, documentsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(transactionParams, req.params);
    sendFile(res, await service.receipt(userId, id));
  });

  router.get('/statements', requireAuth, documentsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    sendFile(res, await service.statement(userId, parse(statementQuery, req.query)));
  });

  return router;
}
