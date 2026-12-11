import { readFileSync } from 'node:fs';
import type { Express } from 'express';
import request from 'supertest';
import { CUSTOMER_CODE, paystackSignature } from './fake-payment-provider.js';

/**
 * A fixture webhook body. Customer events point at the fake provider's customer; `data`
 * overrides fields of the fixture's data.
 */
export function webhookBody(name: string, data: Record<string, unknown> = {}): string {
  const fixture = JSON.parse(
    readFileSync(new URL(`../fixtures/paystack/${name}.json`, import.meta.url), 'utf8'),
  ) as { event: string; data: Record<string, unknown> & { customer?: object } };
  const customer = fixture.data.customer && {
    customer: { ...fixture.data.customer, customer_code: CUSTOMER_CODE },
  };
  return JSON.stringify({ event: fixture.event, data: { ...fixture.data, ...customer, ...data } });
}

/** Posts a webhook signed as Paystack signs it (or with the given signature). */
export function deliverWebhook(app: Express, body: string, signature = paystackSignature(body)) {
  return request(app)
    .post('/webhooks/paystack')
    .set('Content-Type', 'application/json')
    .set('x-paystack-signature', signature)
    .send(body);
}
