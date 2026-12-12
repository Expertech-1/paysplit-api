import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { bearerAuth, errorResponses, jsonResponse } from '../../openapi/common.js';
import {
  listTransactionsQuery,
  statementQuery,
  transactionListSchema,
  transactionParams,
  transactionSchema,
} from './transactions.schemas.js';

const tags = ['Transactions'];

const binary = z.string().meta({ format: 'binary' });
const attachment = 'Sent as an attachment with Cache-Control: no-store.';

export const transactionsPaths: ZodOpenApiPathsObject = {
  '/v1/transactions': {
    get: {
      tags,
      summary: 'Transaction history, newest first (FR-22)',
      description:
        "Every movement of the caller's money from the ledger: salary received, wallet allocations, wallet-to-salary moves, beneficiary transfers and reversals, including pending, retrying and failed ones. Dates are Africa/Lagos days.",
      security: bearerAuth,
      requestParams: { query: listTransactionsQuery },
      responses: {
        '200': jsonResponse('A page of transactions', transactionListSchema),
        ...errorResponses(400, 401),
      },
    },
  },
  '/v1/transactions/{id}': {
    get: {
      tags,
      summary: 'One transaction with its provider reference, fee and split (FR-23)',
      security: bearerAuth,
      requestParams: { path: transactionParams },
      responses: {
        '200': jsonResponse('The transaction', transactionSchema),
        ...errorResponses(400, 401, 404),
      },
    },
  },
  '/v1/transactions/{id}/receipt': {
    get: {
      tags,
      summary: 'PDF receipt for a successful transaction (FR-23)',
      description: '409 RECEIPT_UNAVAILABLE until the transaction is successful.',
      security: bearerAuth,
      requestParams: { path: transactionParams },
      responses: {
        '200': {
          description: `The receipt. ${attachment}`,
          content: { 'application/pdf': { schema: binary } },
        },
        ...errorResponses(400, 401, 404, 409),
      },
    },
  },
  '/v1/statements': {
    get: {
      tags,
      summary: 'Account statement for a period, as PDF or CSV (FR-22/23)',
      description:
        'The salary account and wallets together, over Africa/Lagos days from..to (at most 366 days). Opening balance + money in - money out = closing balance; moves between your own accounts are listed but change neither.',
      security: bearerAuth,
      requestParams: { query: statementQuery },
      responses: {
        '200': {
          description: `The statement. ${attachment}`,
          content: {
            'application/pdf': { schema: binary },
            'text/csv': { schema: binary },
          },
        },
        ...errorResponses(400, 401),
      },
    },
  },
};
