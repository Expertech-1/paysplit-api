import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { auditEvents } from '../../src/db/schema/index.js';
import {
  login,
  newUser,
  registerAndVerify,
  KYC_IDENTITY,
  signUpWithApprovedKyc,
  useTestApp,
} from '../support/test-app.js';

const ctx = useTestApp();

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  return {
    openSalaryAccount: () =>
      request(ctx.app).post('/v1/salary-account').set(auth).send(KYC_IDENTITY),
    createWallet: async (name = 'Savings') =>
      (
        await request(ctx.app)
          .post('/v1/wallets')
          .set(auth)
          .send({ name, category: 'savings' })
          .expect(201)
      ).body as { id: string },
    createBeneficiary: async () =>
      (
        await request(ctx.app)
          .post('/v1/beneficiaries')
          .set(auth)
          .send({ name: 'Mama', category: 'family', bankCode: '058', accountNumber: '0123456789' })
          .expect(201)
      ).body as { id: string },
    removeWallet: (id: string) => request(ctx.app).delete(`/v1/wallets/${id}`).set(auth),
    removeBeneficiary: (id: string) => request(ctx.app).delete(`/v1/beneficiaries/${id}`).set(auth),
    list: (query = '') => request(ctx.app).get(`/v1/split-rules${query}`).set(auth),
    create: (body: object) => request(ctx.app).post('/v1/split-rules').set(auth).send(body),
    get: (id: string) => request(ctx.app).get(`/v1/split-rules/${id}`).set(auth),
    update: (id: string, body: object) =>
      request(ctx.app).patch(`/v1/split-rules/${id}`).set(auth).send(body),
    remove: (id: string) => request(ctx.app).delete(`/v1/split-rules/${id}`).set(auth),
    activate: (id: string) => request(ctx.app).post(`/v1/split-rules/${id}/activate`).set(auth),
    pause: (id: string) => request(ctx.app).post(`/v1/split-rules/${id}/pause`).set(auth),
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

const fixed = (amountMinor: string) => ({ method: 'fixed', amountMinor });
const percent = (basisPoints: number) => ({ method: 'percentage', basisPoints });

describe('split rules', () => {
  it('saves drafts for wallets and beneficiaries and lists them in execution order', async () => {
    const client = await withProfile();
    const wallet = await client.createWallet();
    const mama = await client.createBeneficiary();

    const rent = (
      await client
        .create({
          name: 'Mama upkeep',
          destinationType: 'beneficiary',
          destinationId: mama.id,
          allocation: fixed('5000000'),
          priority: 2,
        })
        .expect(201)
    ).body;
    const save = (
      await client
        .create({
          name: 'Save 20%',
          destinationType: 'wallet',
          destinationId: wallet.id,
          allocation: percent(2000),
          priority: 1,
        })
        .expect(201)
    ).body;

    expect(save).toMatchObject({
      status: 'draft',
      destination: { type: 'wallet', id: wallet.id, name: 'Savings', category: 'savings' },
      allocation: { method: 'percentage', basisPoints: 2000 },
      priority: 1,
      blockedReason: 'kyc_required',
    });
    expect(rent.allocation).toEqual({
      method: 'fixed',
      amount: { amountMinor: '5000000', currency: 'NGN' },
    });

    const listed = (await client.list().expect(200)).body.rules as { id: string }[];
    expect(listed.map((rule) => rule.id)).toEqual([save.id, rent.id]);
    expect((await client.list('?status=active').expect(200)).body.rules).toEqual([]);
  });

  it('allows one rule per destination', async () => {
    const client = await withProfile();
    const wallet = await client.createWallet();
    const body = {
      name: 'Save',
      destinationType: 'wallet',
      destinationId: wallet.id,
      allocation: fixed('100000'),
      priority: 1,
    };
    await client.create(body).expect(201);
    const second = await client.create({ ...body, name: 'Again' }).expect(409);
    expect(second.body.error.code).toBe('SPLIT_RULE_EXISTS');
    expect(second.body.error.fields.destinationId).toBeDefined();
  });

  it('rejects invalid allocations, priorities and destinations', async () => {
    const client = await withProfile();
    const wallet = await client.createWallet();
    const valid = {
      name: 'Save',
      destinationType: 'wallet',
      destinationId: wallet.id,
      allocation: percent(2500),
      priority: 1,
    };
    for (const allocation of [
      percent(0),
      percent(10_001),
      percent(12.5),
      fixed('0'),
      fixed('1.5'),
    ]) {
      await client.create({ ...valid, allocation }).expect(400);
    }
    await client.create({ ...valid, priority: 11 }).expect(400);
    await client.create({ ...valid, destinationType: 'beneficiary' }).expect(404);
  });

  it('activates only after KYC, then pauses and resumes', async () => {
    const draftOnly = await withProfile(newUser({ email: 'bola@example.com' }));
    const bolaWallet = await draftOnly.createWallet();
    const bolaRule = (
      await draftOnly
        .create({
          name: 'Save',
          destinationType: 'wallet',
          destinationId: bolaWallet.id,
          allocation: fixed('100000'),
          priority: 1,
        })
        .expect(201)
    ).body;
    expect((await draftOnly.activate(bolaRule.id).expect(403)).body.error.code).toBe(
      'KYC_REQUIRED',
    );
    await draftOnly.pause(bolaRule.id).expect(409);

    const client = as(await signUpWithApprovedKyc(ctx));
    const wallet = await client.createWallet();
    const rule = (
      await client
        .create({
          name: 'Save',
          destinationType: 'wallet',
          destinationId: wallet.id,
          allocation: fixed('100000'),
          priority: 1,
        })
        .expect(201)
    ).body;
    // Until the user opens the salary account, the rule waits on it.
    expect(rule.blockedReason).toBe('salary_account_required');
    await client.openSalaryAccount().expect(202);

    expect((await client.activate(rule.id).expect(200)).body).toMatchObject({
      status: 'active',
      blockedReason: null,
    });
    expect((await client.pause(rule.id).expect(200)).body.status).toBe('paused');
    expect((await client.activate(rule.id).expect(200)).body.status).toBe('active');

    const updated = (
      await client.update(rule.id, { allocation: percent(1000), priority: 3 }).expect(200)
    ).body;
    expect(updated).toMatchObject({
      status: 'active',
      priority: 3,
      allocation: { method: 'percentage', basisPoints: 1000 },
    });

    const actions = (await ctx.db.select().from(auditEvents)).map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'split_rule.created',
        'split_rule.activated',
        'split_rule.paused',
        'split_rule.updated',
      ]),
    );
  });

  it('removes a rule with its destination, freeing the destination for a new one', async () => {
    const client = await withProfile();
    const wallet = await client.createWallet();
    const mama = await client.createBeneficiary();
    for (const [destinationType, destinationId] of [
      ['wallet', wallet.id],
      ['beneficiary', mama.id],
    ]) {
      await client
        .create({
          name: 'Rule',
          destinationType,
          destinationId,
          allocation: fixed('100'),
          priority: 1,
        })
        .expect(201);
    }
    await client.removeWallet(wallet.id).expect(204);
    await client.removeBeneficiary(mama.id).expect(204);
    expect((await client.list().expect(200)).body.rules).toEqual([]);

    const other = await client.createWallet('Rent');
    const rule = (
      await client
        .create({
          name: 'Rent',
          destinationType: 'wallet',
          destinationId: other.id,
          allocation: fixed('100'),
          priority: 1,
        })
        .expect(201)
    ).body;
    await client.remove(rule.id).expect(204);
    await client.get(rule.id).expect(404);
  });

  it("never shows or changes another user's rule or uses their destinations", async () => {
    const ada = await withProfile();
    const bola = await withProfile(newUser({ email: 'bola@example.com' }));
    const wallet = await ada.createWallet();
    const rule = (
      await ada
        .create({
          name: 'Save',
          destinationType: 'wallet',
          destinationId: wallet.id,
          allocation: fixed('100'),
          priority: 1,
        })
        .expect(201)
    ).body;

    await bola.get(rule.id).expect(404);
    await bola.update(rule.id, { name: 'Mine' }).expect(404);
    await bola.remove(rule.id).expect(404);
    await bola.pause(rule.id).expect(404);
    await bola
      .create({
        name: 'Steal',
        destinationType: 'wallet',
        destinationId: wallet.id,
        allocation: fixed('100'),
        priority: 1,
      })
      .expect(404);
    expect((await bola.list().expect(200)).body.rules).toEqual([]);
  });
});
