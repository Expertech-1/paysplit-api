import { Router, type RequestHandler } from 'express';
import { requireAdmin } from '../../http/middleware/require-admin.js';
import { requireAuthContext } from '../../http/middleware/require-auth.js';
import { getRequestContext } from '../../http/request-context.js';
import { parse } from '../../http/validate.js';
import type { AdminPayInsService } from './admin-pay-ins.service.js';
import {
  createPayInBody,
  idParams,
  listAuditEventsQuery,
  listPayInsQuery,
  listSalaryReceiptsQuery,
  listUsersQuery,
  updateAdminProfileBody,
} from './admin.schemas.js';
import type { AdminService } from './admin.service.js';

/** /v1/admin: admins only (FR-29). The role is checked on every request. */
export function createAdminRouter(deps: {
  adminService: AdminService;
  adminPayInsService: AdminPayInsService;
  requireAuth: RequestHandler;
}): Router {
  const { adminService: service, adminPayInsService: payIns } = deps;
  const router = Router();
  router.use(deps.requireAuth, requireAdmin);

  router.get('/overview', async (_req, res) => {
    res.json(await service.overview());
  });

  router.get('/users', async (req, res) => {
    res.json(await service.listUsers(parse(listUsersQuery, req.query)));
  });

  router.get('/users/:id', async (req, res) => {
    const { userId } = requireAuthContext(req);
    const { id } = parse(idParams, req.params);
    res.json(await service.getUser(userId, id, getRequestContext(req)));
  });

  router.get('/salary-receipts', async (req, res) => {
    res.json(await service.listReceipts(parse(listSalaryReceiptsQuery, req.query)));
  });

  router.get('/salary-receipts/:id', async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await service.getReceipt(id));
  });

  router.get('/pay-ins', async (req, res) => {
    res.json(await payIns.list(parse(listPayInsQuery, req.query)));
  });

  router.post('/pay-ins', async (req, res) => {
    const { userId } = requireAuthContext(req);
    const input = parse(createPayInBody, req.body);
    const { created, payIn } = await payIns.create(userId, input, getRequestContext(req));
    res.status(created ? 201 : 200).json(payIn);
  });

  router.get('/pay-ins/:id', async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await payIns.get(id));
  });

  router.get('/audit-events', async (req, res) => {
    res.json(await service.listAuditEvents(parse(listAuditEventsQuery, req.query)));
  });

  router.put('/profile', async (req, res) => {
    const { userId } = requireAuthContext(req);
    const input = parse(updateAdminProfileBody, req.body);
    res.json(await service.updateProfile(userId, input, getRequestContext(req)));
  });

  return router;
}
