import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import {
  beneficiaryListSchema,
  beneficiarySchema,
  createBeneficiaryBody,
  updateBeneficiaryBody,
} from './beneficiaries.schemas.js';

const tags = ['Beneficiaries'];
const pathParams = z.object({ id: z.uuid() });

export const beneficiariesPaths: ZodOpenApiPathsObject = {
  '/v1/beneficiaries': {
    get: {
      tags,
      summary: "The user's saved beneficiaries, newest first",
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The beneficiaries', beneficiaryListSchema),
        ...errorResponses(401),
      },
    },
    post: {
      tags,
      summary: 'Save a beneficiary after checking the account with its bank',
      description:
        'Needs a verified email; KYC is not required to save one (FR-06). The account name is taken from the bank lookup. 422 ACCOUNT_NOT_FOUND, 409 BENEFICIARY_EXISTS when the account is already saved, 503 PAYMENTS_UNAVAILABLE when the bank cannot be reached. Moves no money.',
      security: bearerAuth,
      requestBody: jsonBody(createBeneficiaryBody),
      responses: {
        '201': jsonResponse('The saved beneficiary', beneficiarySchema),
        ...errorResponses(400, 401, 403, 409, 422, 429, 503),
      },
    },
  },
  '/v1/beneficiaries/{id}': {
    get: {
      tags,
      summary: 'One beneficiary',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: {
        '200': jsonResponse('The beneficiary', beneficiarySchema),
        ...errorResponses(400, 401, 404),
      },
    },
    patch: {
      tags,
      summary: 'Change a beneficiary',
      description:
        'Send only the fields that change. A new bank or account number is checked with the bank again and replaces the account name.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      requestBody: jsonBody(updateBeneficiaryBody),
      responses: {
        '200': jsonResponse('The updated beneficiary', beneficiarySchema),
        ...errorResponses(400, 401, 403, 404, 409, 422, 429, 503),
      },
    },
    delete: {
      tags,
      summary: 'Remove a beneficiary (its transfer history is kept)',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: { '204': { description: 'Removed' }, ...errorResponses(401, 404) },
    },
  },
};
