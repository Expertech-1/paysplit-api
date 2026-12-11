import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonResponse } from '../../openapi/common.js';
import { salaryAccountSchema } from './salary-accounts.schemas.js';

export const salaryAccountPaths: ZodOpenApiPathsObject = {
  '/v1/salary-account': {
    get: {
      tags: ['Salary account'],
      summary: "The user's dedicated salary account, balance and latest receipts",
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The salary account', salaryAccountSchema),
        ...errorResponses(401),
      },
    },
    post: {
      tags: ['Salary account'],
      summary: 'Ask for the salary account again (after a failure, or if KYC was approved before)',
      description:
        'Opening an account starts automatically when KYC is approved. Needs approved KYC (403 KYC_REQUIRED). Safe to repeat: an active account is returned unchanged. The provider answers in the background, so poll GET until status leaves pending. 503 PAYMENTS_UNAVAILABLE when payments are not configured.',
      security: bearerAuth,
      responses: {
        '202': jsonResponse('The salary account, usually pending', salaryAccountSchema),
        ...errorResponses(401, 403, 503),
      },
    },
  },
};
