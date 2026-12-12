import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import {
  createSplitRuleBody,
  listSplitRulesQuery,
  splitRuleListSchema,
  splitRuleSchema,
  updateSplitRuleBody,
} from './split-rules.schemas.js';

const tags = ['Split rules'];
const pathParams = z.object({ id: z.uuid() });

export const splitRulesPaths: ZodOpenApiPathsObject = {
  '/v1/split-rules': {
    get: {
      tags,
      summary: "The user's split rules in execution order",
      security: bearerAuth,
      requestParams: { query: listSplitRulesQuery },
      responses: {
        '200': jsonResponse('The rules', splitRuleListSchema),
        ...errorResponses(400, 401),
      },
    },
    post: {
      tags,
      summary: 'Save a split rule as a draft',
      description:
        'One rule per wallet or beneficiary (409 SPLIT_RULE_EXISTS). Needs a verified email and a country, not KYC; a draft never moves money. Activate it to use it.',
      security: bearerAuth,
      requestBody: jsonBody(createSplitRuleBody),
      responses: {
        '201': jsonResponse('The draft rule', splitRuleSchema),
        ...errorResponses(400, 401, 403, 404, 409),
      },
    },
  },
  '/v1/split-rules/{id}': {
    get: {
      tags,
      summary: 'One split rule',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: {
        '200': jsonResponse('The rule', splitRuleSchema),
        ...errorResponses(400, 401, 404),
      },
    },
    patch: {
      tags,
      summary: 'Change a split rule',
      description: 'Name, allocation or priority; the destination is fixed. Status is unchanged.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      requestBody: jsonBody(updateSplitRuleBody),
      responses: {
        '200': jsonResponse('The updated rule', splitRuleSchema),
        ...errorResponses(400, 401, 403, 404, 409),
      },
    },
    delete: {
      tags,
      summary: 'Remove a split rule (its execution history is kept)',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: { '204': { description: 'Removed' }, ...errorResponses(401, 404) },
    },
  },
  '/v1/split-rules/{id}/activate': {
    post: {
      tags,
      summary: 'Activate a draft or resume a paused rule',
      description: 'KYC approved only (403 KYC_REQUIRED, FR-06). Safe to repeat.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: {
        '200': jsonResponse('The active rule', splitRuleSchema),
        ...errorResponses(401, 403, 404),
      },
    },
  },
  '/v1/split-rules/{id}/pause': {
    post: {
      tags,
      summary: 'Pause an active rule',
      description: 'Future splits skip it. 409 for a draft. Safe to repeat.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: {
        '200': jsonResponse('The paused rule', splitRuleSchema),
        ...errorResponses(401, 404, 409),
      },
    },
  },
};
