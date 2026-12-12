import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonBody, jsonResponse } from '../../openapi/common.js';
import {
  createWalletBody,
  updateWalletBody,
  walletListSchema,
  walletSchema,
  withdrawFromWalletBody,
} from './wallets.schemas.js';

const tags = ['Wallets'];
const pathParams = z.object({ id: z.uuid() });

export const walletsPaths: ZodOpenApiPathsObject = {
  '/v1/wallets': {
    get: {
      tags,
      summary: "The user's wallets with balances, newest first",
      security: bearerAuth,
      responses: {
        '200': jsonResponse('The wallets and their total balance', walletListSchema),
        ...errorResponses(401),
      },
    },
    post: {
      tags,
      summary: 'Create a wallet',
      description:
        'Needs a verified email and a country (409 PROFILE_INCOMPLETE); KYC is not required (FR-06). Starts at a zero balance.',
      security: bearerAuth,
      requestBody: jsonBody(createWalletBody),
      responses: {
        '201': jsonResponse('The new wallet', walletSchema),
        ...errorResponses(400, 401, 403, 409),
      },
    },
  },
  '/v1/wallets/{id}': {
    get: {
      tags,
      summary: 'One wallet',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: {
        '200': jsonResponse('The wallet', walletSchema),
        ...errorResponses(400, 401, 404),
      },
    },
    patch: {
      tags,
      summary: 'Change a wallet',
      description: 'Send only the fields that change; targetMinor null removes the target.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      requestBody: jsonBody(updateWalletBody),
      responses: {
        '200': jsonResponse('The updated wallet', walletSchema),
        ...errorResponses(400, 401, 403, 404, 409),
      },
    },
    delete: {
      tags,
      summary: 'Remove an empty wallet and its split rule',
      description: '409 WALLET_NOT_EMPTY while it holds money. Its history is kept.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      responses: { '204': { description: 'Removed' }, ...errorResponses(401, 404, 409) },
    },
  },
  '/v1/wallets/{id}/withdrawals': {
    post: {
      tags,
      summary: 'Move money from the wallet back to the salary account (FR-11)',
      description:
        'KYC approved only (403 KYC_REQUIRED); 409 SALARY_ACCOUNT_REQUIRED without a salary account; 400 when the amount is above the balance. Repeating an idempotencyKey moves nothing more; reusing it with another amount is 409 CONFLICT.',
      security: bearerAuth,
      requestParams: { path: pathParams },
      requestBody: jsonBody(withdrawFromWalletBody),
      responses: {
        '200': jsonResponse('The wallet after the move', walletSchema),
        ...errorResponses(400, 401, 403, 404, 409),
      },
    },
  },
};
