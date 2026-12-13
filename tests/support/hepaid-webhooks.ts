import { readFileSync } from 'node:fs';
import { desc } from 'drizzle-orm';
import type { Express } from 'express';
import request from 'supertest';
import type { Database } from '../../src/db/client.js';
import { salaryAccounts } from '../../src/db/schema/index.js';
import { HEPAID_SIGNATURE_HEADER, hepaidSignature } from './fake-payment-provider.js';

interface Fixture {
  id: string;
  type: string;
  data: Record<string, unknown> & { transaction?: Record<string, unknown> };
}

/**
 * A fixture webhook body. `data` overrides fields of the event's object (the transaction, for a
 * virtual account credit); `accountReference` names the credited salary account. The event id
 * follows the object's id, so a different payment is a different event and the same one repeats.
 */
export function webhookBody(
  name: string,
  data: Record<string, unknown> = {},
  accountReference?: string,
): string {
  const fixture = JSON.parse(
    readFileSync(new URL(`../fixtures/hepaid/${name}.json`, import.meta.url), 'utf8'),
  ) as Fixture;
  const { transaction } = fixture.data;
  const body: Record<string, unknown> = transaction
    ? {
        ...fixture.data,
        transaction: { ...transaction, ...data },
        virtualAccount: {
          ...(fixture.data.virtualAccount as object),
          ...(accountReference && { reference: accountReference }),
        },
      }
    : { ...fixture.data, ...data };
  const objectId = String(transaction ? { ...transaction, ...data }.id : body.id);
  return JSON.stringify({ ...fixture, id: `evt_${fixture.type}_${objectId}`, data: body });
}

/** Posts a webhook signed as HePaid signs it (or with the given signature). */
export function deliverWebhook(app: Express, body: string, signature = hepaidSignature(body)) {
  return request(app)
    .post('/webhooks/hepaid')
    .set('Content-Type', 'application/json')
    .set(HEPAID_SIGNATURE_HEADER, signature)
    .send(body);
}

/** A bank transfer into the newest salary account (or the one with the given reference). */
export async function salaryPaymentBody(
  db: Database,
  data: Record<string, unknown> = {},
  accountReference?: string,
): Promise<string> {
  const [newest] = await db
    .select({ reference: salaryAccounts.customerReference })
    .from(salaryAccounts)
    .orderBy(desc(salaryAccounts.createdAt))
    .limit(1);
  const reference = accountReference ?? newest?.reference;
  if (!reference) throw new Error('No salary account to pay into');
  return webhookBody('virtual-account-credited', data, reference);
}
