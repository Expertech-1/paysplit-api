import { createDocument } from 'zod-openapi';
import { adminPaths } from '../modules/admin/admin.openapi.js';
import { authPaths } from '../modules/auth/auth.openapi.js';
import { healthPaths } from '../modules/health/health.openapi.js';
import { banksPaths } from '../modules/banks/banks.openapi.js';
import { beneficiariesPaths } from '../modules/beneficiaries/beneficiaries.openapi.js';
import { kycPaths } from '../modules/kyc/kyc.openapi.js';
import { salaryAccountPaths } from '../modules/salary-accounts/salary-accounts.openapi.js';
import { splitRulesPaths } from '../modules/split-rules/split-rules.openapi.js';
import { splitsPaths } from '../modules/splits/splits.openapi.js';
import { transactionsPaths } from '../modules/transactions/transactions.openapi.js';
import { walletsPaths } from '../modules/wallets/wallets.openapi.js';
import { usersPaths } from '../modules/users/users.openapi.js';

export function buildOpenApiDocument() {
  return createDocument({
    openapi: '3.1.0',
    info: {
      title: 'PaySplit API',
      version: '0.1.0',
      description: 'Salary splitting API. Money amounts are integer minor units (kobo).',
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
    },
    paths: {
      ...healthPaths,
      ...authPaths,
      ...usersPaths,
      ...kycPaths,
      ...salaryAccountPaths,
      ...banksPaths,
      ...beneficiariesPaths,
      ...walletsPaths,
      ...splitRulesPaths,
      ...splitsPaths,
      ...transactionsPaths,
      ...adminPaths,
    },
  });
}
