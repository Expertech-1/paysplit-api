import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonResponse } from '../../openapi/common.js';
import { userSchema } from './users.schemas.js';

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
};
