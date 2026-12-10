import express, { Router, type RequestHandler } from 'express';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import { submitIdentityBody, submitLivenessBody } from './kyc.schemas.js';
import type { KycService } from './kyc.service.js';

// Selfies are the only large bodies the API takes; everything else keeps the global 100 kB cap.
const SELFIE_BODY_LIMIT = '1mb';

export function createKycRouter(deps: {
  kycService: KycService;
  requireAuth: RequestHandler;
  submissionsByUser: RequestHandler;
}): Router {
  const { kycService, requireAuth, submissionsByUser } = deps;
  const router = Router();

  router.get('/', requireAuth, async (req, res) => {
    const { userId } = requireAuthContext(req);
    res.json(await kycService.getStatus(userId));
  });

  router.post('/identity', requireAuth, submissionsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const body = parse(submitIdentityBody, req.body);
    res.json(await kycService.submitIdentity(userId, body, getRequestContext(req)));
  });

  router.post('/liveness', requireAuth, submissionsByUser, async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { selfie } = parse(submitLivenessBody, req.body);
    res.json(await kycService.submitLiveness(userId, selfie, getRequestContext(req)));
  });

  return router;
}

/** Mount before the global JSON parser so the selfie route gets its larger limit. */
export const selfieJsonParser = express.json({ limit: SELFIE_BODY_LIMIT });
