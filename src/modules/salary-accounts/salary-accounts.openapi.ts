import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import { openSalaryAccountBody, salaryAccountSchema } from './salary-accounts.schemas.js';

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
      summary: 'Open the salary account (or try again after a failure)',
      description:
        'Needs approved KYC (403 KYC_REQUIRED) and the same BVN or NIN the user verified (400 VALIDATION_ERROR naming idType or idNumber otherwise). The provider needs the number to open the account; it is passed through and never stored. Safe to repeat: an active account is returned unchanged. Usually answers with the account active; if it is still pending, poll GET until status leaves pending. Rate limited per user like KYC checks (429). 503 PAYMENTS_UNAVAILABLE when payments are not configured.',
      security: bearerAuth,
      requestBody: jsonBody(openSalaryAccountBody),
      responses: {
        '202': jsonResponse('The salary account', salaryAccountSchema),
        ...errorResponses(400, 401, 403, 429, 503),
      },
    },
  },
};
