import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import { updateProfileBody, userSchema } from './users.schemas.js';

export const usersPaths: ZodOpenApiPathsObject = {
  '/v1/me': {
    get: {
      tags: ['Users'],
      summary: 'The signed-in user',
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The signed-in user', userSchema),
        ...errorResponses(401),
      },
    },
  },
  '/v1/me/profile': {
    put: {
      tags: ['Users'],
      summary: 'Set country and phone number (needs a verified email)',
      description:
        'The phone number is validated for the country and saved in E.164. The country cannot change once KYC has started (409 COUNTRY_LOCKED).',
      security: bearerAuth,
      requestBody: jsonBody(updateProfileBody),
      responses: {
        '200': jsonResponse('The updated user', userSchema),
        ...errorResponses(400, 401, 403, 409),
      },
    },
  },
};
