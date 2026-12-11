import type { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import { kycStatusSchema, submitIdentityBody, submitLivenessBody } from './kyc.schemas.js';

const status = jsonResponse('The KYC status after the request', kycStatusSchema);

function submit(summary: string, description: string, body: z.ZodType) {
  return {
    post: {
      tags: ['KYC'],
      summary,
      description,
      security: bearerAuth,
      requestBody: jsonBody(body),
      responses: {
        '200': status,
        ...errorResponses(400, 401, 403, 409, 413, 429, 503),
      },
    },
  };
}

export const kycPaths: ZodOpenApiPathsObject = {
  '/v1/kyc': {
    get: {
      tags: ['KYC'],
      summary: "The signed-in user's KYC status and next step",
      security: bearerAuth,
      responses: { '200': status, ...errorResponses(401) },
    },
  },
  '/v1/kyc/identity': submit(
    'Verify a BVN or NIN with the provider',
    'Needs a verified email and a profile (409 PROFILE_INCOMPLETE). A failed check returns 200 with status action_required and failure identity_not_verified. Only the last four digits are kept. 503 VERIFICATION_UNAVAILABLE means the provider gave no verdict and nothing was saved.',
    submitIdentityBody,
  ),
  '/v1/kyc/liveness': submit(
    'Run the selfie liveness check; approves KYC when it passes',
    'Needs a verified identity number first (409 KYC_STEP_NOT_ALLOWED). A failed check returns 200 with status action_required and failure liveness_failed. The selfie is sent to the provider and never stored.',
    submitLivenessBody,
  ),
};
