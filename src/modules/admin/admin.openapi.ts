import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import { userSchema } from '../users/users.schemas.js';
import {
  adminOverviewSchema,
  adminPayInListSchema,
  adminPayInSchema,
  adminSalaryReceiptDetailSchema,
  adminSalaryReceiptListSchema,
  adminUserDetailSchema,
  adminUserListSchema,
  auditEventListSchema,
  createPayInBody,
  idParams,
  listAuditEventsQuery,
  listPayInsQuery,
  listSalaryReceiptsQuery,
  listUsersQuery,
  updateAdminProfileBody,
} from './admin.schemas.js';

const tags = ['Admin'];
const adminOnly = 'Admins only: 403 FORBIDDEN for customers.';
const byId = { path: idParams };

export const adminPaths: ZodOpenApiPathsObject = {
  '/v1/admin/overview': {
    get: {
      tags,
      summary: 'Customer counts and confirmed salary totals (FR-30)',
      description: adminOnly,
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The overview', adminOverviewSchema),
        ...errorResponses(401, 403),
      },
    },
  },
  '/v1/admin/users': {
    get: {
      tags,
      summary: 'Customers, newest first, with KYC status and pay-in eligibility (FR-30)',
      description: adminOnly,
      security: bearerAuth,
      requestParams: { query: listUsersQuery },
      responses: {
        '200': jsonResponse('A page of customers', adminUserListSchema),
        ...errorResponses(400, 401, 403),
      },
    },
  },
  '/v1/admin/users/{id}': {
    get: {
      tags,
      summary: 'One customer with salary, destinations, rules and splits (FR-30/31)',
      description: `${adminOnly} Account numbers are masked. Each view is recorded in the audit log.`,
      security: bearerAuth,
      requestParams: byId,
      responses: {
        '200': jsonResponse('The customer', adminUserDetailSchema),
        ...errorResponses(400, 401, 403, 404),
      },
    },
  },
  '/v1/admin/salary-receipts': {
    get: {
      tags,
      summary: 'Salary payments across the platform, newest first (FR-31)',
      description: adminOnly,
      security: bearerAuth,
      requestParams: { query: listSalaryReceiptsQuery },
      responses: {
        '200': jsonResponse('A page of salary payments', adminSalaryReceiptListSchema),
        ...errorResponses(400, 401, 403),
      },
    },
  },
  '/v1/admin/salary-receipts/{id}': {
    get: {
      tags,
      summary: 'One salary payment with its provider reference and split (FR-31)',
      description: adminOnly,
      security: bearerAuth,
      requestParams: byId,
      responses: {
        '200': jsonResponse('The salary payment', adminSalaryReceiptDetailSchema),
        ...errorResponses(400, 401, 403, 404),
      },
    },
  },
  '/v1/admin/pay-ins': {
    get: {
      tags,
      summary: 'Admin test pay-ins, newest first (FR-32)',
      description: adminOnly,
      security: bearerAuth,
      requestParams: { query: listPayInsQuery },
      responses: {
        '200': jsonResponse('A page of test pay-ins', adminPayInListSchema),
        ...errorResponses(400, 401, 403),
      },
    },
    post: {
      tags,
      summary: 'Start a test salary pay-in for an eligible customer (FR-32)',
      description: `${adminOnly} The customer must be KYC approved with an active salary account (409 PAY_IN_NOT_ALLOWED). Runs only with the payment provider in test mode (409 TEST_PAY_INS_UNAVAILABLE). The pay-in starts queued, then becomes pending with a checkoutUrl: the admin opens it and pays with the sandbox's test card. It is confirmed only by the provider (its pay-in webhook, or a status check when webhooks are off), and then split with the customer's active rules. 201 for a new pay-in; 200 with the same one when the idempotencyKey was used before.`,
      security: bearerAuth,
      requestBody: jsonBody(createPayInBody),
      responses: {
        '200': jsonResponse('The pay-in this key already made', adminPayInSchema),
        '201': jsonResponse('The new pay-in', adminPayInSchema),
        ...errorResponses(400, 401, 403, 404, 409, 503),
      },
    },
  },
  '/v1/admin/pay-ins/{id}': {
    get: {
      tags,
      summary: 'One test pay-in with its split breakdown (FR-32)',
      description: adminOnly,
      security: bearerAuth,
      requestParams: byId,
      responses: {
        '200': jsonResponse('The test pay-in', adminPayInSchema),
        ...errorResponses(400, 401, 403, 404),
      },
    },
  },
  '/v1/admin/audit-events': {
    get: {
      tags,
      summary: 'The audit log, newest first',
      description: `${adminOnly} Insert-only: logins, KYC changes, rule changes, disbursements and admin actions.`,
      security: bearerAuth,
      requestParams: { query: listAuditEventsQuery },
      responses: {
        '200': jsonResponse('A page of audit events', auditEventListSchema),
        ...errorResponses(400, 401, 403),
      },
    },
  },
  '/v1/admin/profile': {
    put: {
      tags,
      summary: "Update the admin's own name and phone number (FR-33)",
      description: `${adminOnly} Recorded in the audit log. Change the password with POST /v1/auth/change-password.`,
      security: bearerAuth,
      requestBody: jsonBody(updateAdminProfileBody),
      responses: {
        '200': jsonResponse('The updated admin', userSchema),
        ...errorResponses(400, 401, 403),
      },
    },
  },
};
