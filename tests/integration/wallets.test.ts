import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { internalTransferPosting } from '../../src/core/ledger/internal-transfer.js';
import { auditEvents, wallets } from '../../src/db/schema/index.js';
import {
  findOrCreatePlatformAccount,
  postLedgerTransaction,
} from '../../src/modules/ledger/ledger.repository.js';
import {
  login,
  newUser,
  registerAndVerify,
  signUpWithApprovedKyc,
  useTestApp,
} from '../support/test-app.js';

const ctx = useTestApp();

const RAINY_DAY = { name: 'Rainy day', category: 'emergency', targetMinor: '10000000' };

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  return {
    list: () => request(ctx.app).get('/v1/wallets').set(auth),
    create: (body: object = RAINY_DAY) => request(ctx.app).post('/v1/wallets').set(auth).send(body),
    get: (id: string) => request(ctx.app).get(`/v1/wallets/${id}`).set(auth),
    update: (id: string, body: object) =>
      request(ctx.app).patch(`/v1/wallets/${id}`).set(auth).send(body),
    remove: (id: string) => request(ctx.app).delete(`/v1/wallets/${id}`).set(auth),
    withdraw: (id: string, body: object) =>
      request(ctx.app).post(`/v1/wallets/${id}/withdrawals`).set(auth).send(body),
  };
}

async function withProfile(user = newUser()) {
  await registerAndVerify(ctx, user);
  const { accessToken } = await login(ctx, user);
  await request(ctx.app)
    .put('/v1/me/profile')
    .set({ Authorization: `Bearer ${accessToken}` })
    .send({ country: 'NG', phoneNumber: '08031234567' })
    .expect(200);
  return as(accessToken);
}

/** Puts money in a wallet straight through the ledger. */
async function fundWallet(walletId: string, amountMinor: bigint) {
  const [wallet] = await ctx.db.select().from(wallets).where(eq(wallets.id, walletId));
  if (!wallet) throw new Error('No such wallet');
  const settlement = await findOrCreatePlatformAccount(ctx.db, 'provider_settlement', 'NGN');
  await postLedgerTransaction(
    ctx.db,
    internalTransferPosting({
      reference: `test:${randomUUID()}`,
      kind: 'wallet_allocation',
      currency: 'NGN',
      amountMinor,
      from: settlement,
      to: wallet.ledgerAccountId,
    }),
  );
}

describe('wallets', () => {
  it('creates, lists, edits and removes a wallet without KYC', async () => {
    const client = await withProfile();

    const created = (await client.create().expect(201)).body;
    expect(created).toMatchObject({
      name: 'Rainy day',
      category: 'emergency',
      balance: { amountMinor: '0', currency: 'NGN' },
      target: { amountMinor: '10000000', currency: 'NGN' },
      targetProgressBps: 0,
    });

    expect((await client.list().expect(200)).body).toEqual({
      wallets: [created],
      totalBalance: { amountMinor: '0', currency: 'NGN' },
    });

    const updated = (await client.update(created.id, { targetMinor: null }).expect(200)).body;
    expect(updated).toMatchObject({ target: null, targetProgressBps: null });

    await client.remove(created.id).expect(204);
    await client.get(created.id).expect(404);
    expect((await client.list().expect(200)).body).toEqual({ wallets: [], totalBalance: null });

    const actions = (await ctx.db.select().from(auditEvents)).map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining(['wallet.created', 'wallet.updated', 'wallet.deleted']),
    );
  });

  it('needs a country first, and rejects bad amounts', async () => {
    const user = newUser();
    await registerAndVerify(ctx, user);
    const client = as((await login(ctx, user)).accessToken);
    expect((await client.create().expect(409)).body.error.code).toBe('PROFILE_INCOMPLETE');

    const withCountry = await withProfile(newUser({ email: 'bola@example.com' }));
    const bad = await withCountry.create({ ...RAINY_DAY, targetMinor: '12.50' }).expect(400);
    expect(bad.body.error.fields.targetMinor).toBe('Enter a whole number of kobo.');
    await withCountry.create({ ...RAINY_DAY, targetMinor: '0' }).expect(400);
    await withCountry.create({ ...RAINY_DAY, extra: true }).expect(400);
  });

  it("never shows or changes another user's wallet", async () => {
    const ada = await withProfile();
    const bola = await withProfile(newUser({ email: 'bola@example.com' }));
    const wallet = (await ada.create().expect(201)).body;

    await bola.get(wallet.id).expect(404);
    await bola.update(wallet.id, { name: 'Mine' }).expect(404);
    await bola.remove(wallet.id).expect(404);
    expect((await bola.list().expect(200)).body.wallets).toEqual([]);
  });

  it('moves money back to the salary account once per key, never more than the balance', async () => {
    const accessToken = await signUpWithApprovedKyc(ctx);
    await ctx.runPaymentJobs();
    const client = as(accessToken);
    const wallet = (await client.create().expect(201)).body;
    await fundWallet(wallet.id, 2_500_000n);

    const tooMuch = await client
      .withdraw(wallet.id, { amountMinor: '2500001', idempotencyKey: randomUUID() })
      .expect(400);
    expect(tooMuch.body.error.fields.amountMinor).toBeDefined();

    const key = randomUUID();
    const moved = await client.withdraw(wallet.id, { amountMinor: '1000000', idempotencyKey: key });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({
      balance: { amountMinor: '1500000' },
      targetProgressBps: 1500,
    });
    const repeated = await client.withdraw(wallet.id, {
      amountMinor: '1000000',
      idempotencyKey: key,
    });
    expect(repeated.body.balance.amountMinor).toBe('1500000');
    const reusedKey = await client.withdraw(wallet.id, {
      amountMinor: '500000',
      idempotencyKey: key,
    });
    expect(reusedKey.status).toBe(409);
    expect(reusedKey.body.error.code).toBe('CONFLICT');

    const salary = await request(ctx.app)
      .get('/v1/salary-account')
      .set({ Authorization: `Bearer ${accessToken}` });
    expect(salary.body.balance.amountMinor).toBe('1000000');

    expect((await client.remove(wallet.id).expect(409)).body.error.code).toBe('WALLET_NOT_EMPTY');
  });

  it('needs KYC to move money', async () => {
    const client = await withProfile();
    const wallet = (await client.create().expect(201)).body;
    const response = await client.withdraw(wallet.id, {
      amountMinor: '100',
      idempotencyKey: randomUUID(),
    });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('KYC_REQUIRED');
  });
});
