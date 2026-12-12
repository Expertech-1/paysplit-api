import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import {
  listSplitsQuery,
  runSplitBody,
  splitExecutionListSchema,
  splitExecutionSchema,
  splitPreviewSchema,
} from './splits.schemas.js';

const tags = ['Splits'];

export const splitsPaths: ZodOpenApiPathsObject = {
  '/v1/splits': {
    get: {
      tags,
      summary: 'Split history, newest first (FR-20)',
      security: bearerAuth,
      requestParams: { query: listSplitsQuery },
      responses: {
        '200': jsonResponse('The splits with their totals', splitExecutionListSchema),
        ...errorResponses(400, 401),
      },
    },
  },
  '/v1/splits/preview': {
    get: {
      tags,
      summary: 'What Run Now would do now (FR-18 review step)',
      description:
        'Moves no money. blockedReason says why Run Now cannot run; the run checks again when confirmed.',
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The expected allocations', splitPreviewSchema),
        ...errorResponses(401),
      },
    },
  },
  '/v1/splits/run': {
    post: {
      tags,
      summary: 'Run Now: split the unallocated salary',
      description:
        'KYC approved only (403 KYC_REQUIRED). 409 SALARY_ACCOUNT_REQUIRED, NO_ACTIVE_RULES or NOTHING_TO_SPLIT. 201 for a new run; 200 with the same run when the idempotencyKey was used before. Wallet allocations complete at once; beneficiary transfers stay pending until the bank confirms.',
      security: bearerAuth,
      requestBody: jsonBody(runSplitBody),
      responses: {
        '200': jsonResponse('The run this key already made', splitExecutionSchema),
        '201': jsonResponse('The new run', splitExecutionSchema),
        ...errorResponses(400, 401, 403, 409, 429),
      },
    },
  },
  '/v1/splits/{id}': {
    get: {
      tags,
      summary: 'One split with its breakdown per rule',
      security: bearerAuth,
      requestParams: { path: z.object({ id: z.uuid() }) },
      responses: {
        '200': jsonResponse('The split', splitExecutionSchema),
        ...errorResponses(400, 401, 404),
      },
    },
  },
};
