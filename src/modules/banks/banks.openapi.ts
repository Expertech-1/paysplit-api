import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import { bankListSchema, resolveAccountBody, resolvedAccountSchema } from './banks.schemas.js';

export const banksPaths: ZodOpenApiPathsObject = {
  '/v1/banks': {
    get: {
      tags: ['Banks'],
      summary: 'Nigerian banks that accept transfers, sorted by name',
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The banks', bankListSchema),
        ...errorResponses(401, 503),
      },
    },
  },
  '/v1/banks/resolve': {
    post: {
      tags: ['Banks'],
      summary: "Look up an account's holder name at its bank",
      description:
        'Shown to the user to confirm before saving a beneficiary. 422 ACCOUNT_NOT_FOUND when the bank has no such account; 503 PAYMENTS_UNAVAILABLE when the lookup cannot be made. Rate limited per user.',
      security: bearerAuth,
      requestBody: jsonBody(resolveAccountBody),
      responses: {
        '200': jsonResponse('The account holder', resolvedAccountSchema),
        ...errorResponses(400, 401, 422, 429, 503),
      },
    },
  },
};
