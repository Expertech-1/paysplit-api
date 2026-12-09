import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { jsonResponse } from '../../openapi/common.js';

const healthSchema = z.object({ status: z.enum(['ok', 'unavailable']) }).meta({ id: 'Health' });

export const healthPaths: ZodOpenApiPathsObject = {
  '/health': {
    get: {
      tags: ['Health'],
      summary: 'Liveness and database connectivity',
      responses: {
        '200': jsonResponse('The API and its database are up', healthSchema),
        '503': jsonResponse('The database is unreachable', healthSchema),
      },
    },
  },
};
