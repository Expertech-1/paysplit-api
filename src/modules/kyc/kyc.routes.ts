import express, { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import { submitIdentityBody, submitLivenessBody } from './kyc.schemas.js';
import type { KycService } from './kyc.service.js';

// Selfies are the only large bodies the API takes; everything else keeps the global 100 kB cap,
// which app.ts skips for this path.
export const SELFIE_PATH = '/v1/kyc/liveness';
const selfieJsonParser = express.json({ limit: '1mb' });

export function createKycRouter(deps: {
  kycService: KycService;
  requireAuth: RequestHandler;
  submissionsByIp: RequestHandler;
  submissionsByUser: RequestHandler;
}): Router {
  const { kycService, requireAuth, submissionsByIp, submissionsByUser } = deps;
  // Status reads are not limited beyond /v1; checks are billed, so they are.
  const checkGuards = [requireAuth, submissionsByIp, submissionsByUser];
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await kycService.getStatus(userId));
  });

  router.post('/identity', ...checkGuards, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const body = parse(submitIdentityBody, req.body);
    res.json(await kycService.submitIdentity(userId, body, getRequestContext(req)));
  });

  router.post('/liveness', ...checkGuards, selfieJsonParser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { selfie } = parse(submitLivenessBody, req.body);
    res.json(await kycService.submitLiveness(userId, selfie, getRequestContext(req)));
  });

  return router;
}
