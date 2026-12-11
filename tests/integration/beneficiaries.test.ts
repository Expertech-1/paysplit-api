import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { auditEvents, beneficiaries } from '../../src/db/schema/index.js';
import { login, newUser, registerAndVerify, useTestApp } from '../support/test-app.js';

const ctx = useTestApp({ RATE_LIMIT_BANK_LOOKUPS_PER_USER: '8' });

const MAMA = {
  name: 'Mama',
  category: 'family',
  bankCode: '058',
  accountNumber: '0123456789',
  narration: 'Monthly upkeep',
};

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  return {
    banks: () => request(ctx.app).get('/v1/banks').set(auth),
    resolve: (body: object) => request(ctx.app).post('/v1/banks/resolve').set(auth).send(body),
    list: () => request(ctx.app).get('/v1/beneficiaries').set(auth),
    create: (body: object = MAMA) =>
      request(ctx.app).post('/v1/beneficiaries').set(auth).send(body),
    get: (id: string) => request(ctx.app).get(`/v1/beneficiaries/${id}`).set(auth),
    update: (id: string, body: object) =>
      request(ctx.app).patch(`/v1/beneficiaries/${id}`).set(auth).send(body),
    remove: (id: string) => request(ctx.app).delete(`/v1/beneficiaries/${id}`).set(auth),
  };
}

async function signedIn(user = newUser()) {
  await registerAndVerify(ctx, user);
  return as((await login(ctx, user)).accessToken);
}

const auditActions = async () =>
  (await ctx.db.select({ action: auditEvents.action }).from(auditEvents)).map((row) => row.action);

describe('banks', () => {
  it('lists banks and resolves an account holder', async () => {
    const client = await signedIn();

    expect((await client.banks().expect(200)).body.banks).toContainEqual({
      code: '058',
      name: 'Guaranty Trust Bank',
    });
    expect(
      (await client.resolve({ bankCode: '058', accountNumber: '0123456789' }).expect(200)).body,
    ).toEqual({ bankCode: '058', bankName: 'Guaranty Trust Bank', accountName: 'MAMA ADA OKAFOR' });
  });

  it('explains an unknown account, an unknown bank and a bad number on their fields', async () => {
    const client = await signedIn();

    const missing = await client.resolve({ bankCode: '058', accountNumber: '0000000001' });
    expect(missing.status).toBe(422);
    expect(missing.body.error).toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    expect(missing.body.error.fields.accountNumber).toBeDefined();

    const bank = await client.resolve({ bankCode: '000', accountNumber: '0123456789' });
    expect(bank.status).toBe(400);
    expect(bank.body.error.fields.bankCode).toBeDefined();

    const digits = await client.resolve({ bankCode: '058', accountNumber: '12345' }).expect(400);
    expect(digits.body.error.fields.accountNumber).toBe('Enter the 10-digit account number.');
  });

  it('answers 503 when the bank network cannot be reached', async () => {
    const client = await signedIn();
    ctx.payments.bankLookupsDown = true;

    const response = await client.banks();
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('PAYMENTS_UNAVAILABLE');
  });

  it('limits lookups per account', async () => {
    const client = await signedIn();
    const body = { bankCode: '058', accountNumber: '0123456789' };
    for (let attempt = 0; attempt < 8; attempt += 1) await client.resolve(body).expect(200);

    expect((await client.resolve(body).expect(429)).body.error.code).toBe('RATE_LIMITED');
  });

  it('needs a signed-in user', async () => {
    await request(ctx.app).get('/v1/banks').expect(401);
  });
});

describe('beneficiaries', () => {
  it('saves a beneficiary with the name from the bank, before KYC', async () => {
    const client = await signedIn();
    const created = await client.create().expect(201);

    expect(created.body).toMatchObject({
      name: 'Mama',
      category: 'family',
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber: '0123456789',
      accountName: 'MAMA ADA OKAFOR',
      narration: 'Monthly upkeep',
    });
    expect((await client.list()).body.beneficiaries).toHaveLength(1);
    expect((await client.get(created.body.id).expect(200)).body).toEqual(created.body);
    expect(await auditActions()).toContain('beneficiary.created');
  });

  it('never takes the account name from the client', async () => {
    const client = await signedIn();
    const response = await client.create({ ...MAMA, accountName: 'Someone Else' }).expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(await ctx.db.select().from(beneficiaries)).toHaveLength(0);
  });

  it('refuses an account the bank does not know', async () => {
    const client = await signedIn();
    await client.create({ ...MAMA, accountNumber: '0000000001' }).expect(422);
    expect(await ctx.db.select().from(beneficiaries)).toHaveLength(0);
  });

  it('refuses the same account twice, but allows it again once removed', async () => {
    const client = await signedIn();
    const first = await client.create().expect(201);

    const duplicate = await client.create({ ...MAMA, name: 'Mum' }).expect(409);
    expect(duplicate.body.error.code).toBe('BENEFICIARY_EXISTS');

    await client.remove(first.body.id).expect(204);
    await client.create().expect(201);
  });

  it('checks a new account number with the bank and replaces the account name', async () => {
    const client = await signedIn();
    const { body } = await client.create().expect(201);

    const updated = await client
      .update(body.id, { bankCode: '057', accountNumber: '0000000000', category: 'rent' })
      .expect(200);

    expect(updated.body).toMatchObject({
      bankName: 'Zenith Bank',
      accountName: 'ZENITH TEST ACCOUNT',
      category: 'rent',
      name: 'Mama',
    });
    expect(ctx.payments.lookups.at(-1)).toEqual({ bankCode: '057', accountNumber: '0000000000' });
  });

  it('renames without a bank lookup, and clears an empty narration', async () => {
    const client = await signedIn();
    const { body } = await client.create().expect(201);
    const lookups = ctx.payments.lookups.length;

    const updated = await client.update(body.id, { name: 'Mummy', narration: '' }).expect(200);

    expect(updated.body).toMatchObject({ name: 'Mummy', narration: null });
    expect(ctx.payments.lookups).toHaveLength(lookups);
    expect(await auditActions()).toContain('beneficiary.updated');
  });

  it('refuses a change that duplicates another saved account', async () => {
    const client = await signedIn();
    await client.create().expect(201);
    const other = await client
      .create({ ...MAMA, name: 'Landlord', bankCode: '057', accountNumber: '0000000000' })
      .expect(201);

    const response = await client
      .update(other.body.id, { bankCode: '058', accountNumber: '0123456789' })
      .expect(409);
    expect(response.body.error.code).toBe('BENEFICIARY_EXISTS');
  });

  it('keeps a removed beneficiary in the database for history', async () => {
    const client = await signedIn();
    const { body } = await client.create().expect(201);

    await client.remove(body.id).expect(204);

    await client.get(body.id).expect(404);
    expect((await client.list()).body.beneficiaries).toEqual([]);
    const [row] = await ctx.db.select().from(beneficiaries);
    expect(row?.deletedAt).toBeInstanceOf(Date);
    expect(await auditActions()).toContain('beneficiary.deleted');
  });

  it("hides one user's beneficiaries from another", async () => {
    const ada = await signedIn();
    const { body } = await ada.create().expect(201);
    const bola = await signedIn(newUser({ email: 'bola@example.com', firstName: 'Bola' }));

    expect((await bola.list()).body.beneficiaries).toEqual([]);
    await bola.get(body.id).expect(404);
    await bola.update(body.id, { name: 'Mine now' }).expect(404);
    await bola.remove(body.id).expect(404);
    expect((await ada.get(body.id).expect(200)).body.name).toBe('Mama');
  });

  it('needs a verified email to save one', async () => {
    const user = newUser();
    await request(ctx.app).post('/v1/auth/register').send(user).expect(202);
    const client = as((await login(ctx, user)).accessToken);

    expect((await client.create().expect(403)).body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('rejects an id that is not a uuid', async () => {
    const client = await signedIn();
    await client.get('not-a-uuid').expect(400);
  });
});
