import { Router } from 'express';
import type { Database } from '../../db/client.js';
import type { Logger } from '../../lib/logger.js';
import { pingDatabase } from './health.repository.js';

export function createHealthRouter({ db, logger }: { db: Database; logger: Logger }): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    try {
      await pingDatabase(db);
      res.json({ status: 'ok' });
    } catch (error) {
      logger.error({ err: error }, 'Health check failed: database unreachable');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  return router;
}
