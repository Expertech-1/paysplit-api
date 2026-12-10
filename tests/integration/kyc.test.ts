import { eq } from 'drizzle-orm';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { auditEvents, kycVerifications, outboxMessages, users } from '../../src/db/schema/index.js';
import { createKycService } from '../../src/modules/kyc/kyc.service.js';
import { createVerificationRouter } from '../../src/adapters/router.js';
import { createLogger } from '../../src/lib/logger.js';
import { testEnv } from '../support/test-env.js';
import {
  login,
  newUser,
  registerAndVerify,
  useTestApp,
  type TestContext,
} from '../support/test-app.js';

const ctx = useTestApp({ RATE_LIMIT_KYC_PER_USER: '6' });

const BVN = '54651333604';
const PHONE = '08031234567';
const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString('base64');
const SELFIE = `data:image/jpeg;base64,${JPEG_BASE64}`;

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  return {
    kyc: () => request(ctx.app).get('/v1/kyc').set(auth),
    profile: (body: object) => request(ctx.app).put('/v1/me/profile').set(auth).send(body),
    identity: (body: object = { idType: 'bvn', idNumber: BVN }) =>
      request(ctx.app).post('/v1/kyc/identity').set(auth).send(body),
    liveness: (body: object = { selfie: SELFIE }) =>
      request(ctx.app).post('/v1/kyc/liveness').set(auth).send(body),
  };
}

async function signedIn(context: TestContext, user = newUser()) {
  await registerAndVerify(context, user);
  const { accessToken } = await login(context, user);
  return as(accessToken);
}

async function withProfile(user = newUser()) {
  const client = await signedIn(ctx, user);
  await client.profile({ country: 'NG', phoneNumber: PHONE }).expect(200);
  return client;
}

const auditActions = async () =>
  (await ctx.db.select({ action: auditEvents.action }).from(auditEvents)).map((row) => row.action);

const emailSubjects = async () =>
  (await ctx.db.select().from(outboxMessages)).map((row) => String(row.payload?.subject));

describe('profile', () => {
  it('saves country and phone in E.164 and audits it', async () => {
    const client = await signedIn(ctx);
    const response = await client.profile({ country: 'NG', phoneNumber: '0803 123 4567' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ country: 'NG', phoneNumber: '+2348031234567' });
    expect(await auditActions()).toContain('profile.updated');
  });

  it('rejects an invalid phone number on its field', async () => {
    const client = await signedIn(ctx);
    const response = await client.profile({ country: 'NG', phoneNumber: '12345' }).expect(400);
    expect(response.body.error.fields.phoneNumber).toBeDefined();
  });

  it('needs a verified email', async () => {
    const user = newUser();
    await request(ctx.app).post('/v1/auth/register').send(user).expect(202);
    const { accessToken } = await login(ctx, user);
    const response = await as(accessToken).profile({ country: 'NG', phoneNumber: PHONE });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('still lets the phone number change once KYC has started', async () => {
    const client = await withProfile();
    await client.identity().expect(200);
    await client.profile({ country: 'NG', phoneNumber: '09031234567' }).expect(200);
  });
});

describe('KYC flow', () => {
  it('reports the next step from the start', async () => {
    const client = await signedIn(ctx);
    expect((await client.kyc().expect(200)).body).toMatchObject({
      status: 'not_started',
      nextStep: 'profile',
    });
    await client.profile({ country: 'NG', phoneNumber: PHONE }).expect(200);
    expect((await client.kyc().expect(200)).body).toMatchObject({
      status: 'not_started',
      nextStep: 'identity',
      identityNumberTypes: ['bvn', 'nin'],
    });
  });

  it('approves after identity and liveness, emailing and auditing each step', async () => {
    const client = await withProfile();

    const identity = await client.identity().expect(200);
    expect(identity.body).toMatchObject({
      status: 'in_progress',
      nextStep: 'liveness',
      identity: { type: 'bvn', maskedNumber: '*******3604' },
    });
    expect(ctx.verification.identityChecks).toEqual([{ type: 'bvn', number: BVN }]);

    const liveness = await client.liveness().expect(200);
    expect(liveness.body).toMatchObject({ status: 'approved', nextStep: null, failure: null });
    expect(ctx.verification.selfies).toEqual([JPEG_BASE64]);

    expect(await auditActions()).toEqual(
      expect.arrayContaining(['kyc.identity_verified', 'kyc.approved']),
    );
    expect(await emailSubjects()).toContain('Your identity is verified');
  });

  it('never stores the full identity number', async () => {
    const client = await withProfile();
    await client.identity().expect(200);

    const [row] = await ctx.db.select().from(kycVerifications);
    expect(row).toMatchObject({
      idType: 'bvn',
      idLast4: '3604',
      identityReference: 'identity-ref',
    });
    const everything = JSON.stringify({
      kyc: await ctx.db.select().from(kycVerifications),
      audit: await ctx.db.select().from(auditEvents),
      outbox: await ctx.db.select().from(outboxMessages),
    });
    expect(everything).not.toContain(BVN);
  });

  it('asks for action when the number is not verified, and allows a retry', async () => {
    const client = await withProfile();
    ctx.verification.identityResult = { outcome: 'not_verified', reference: 'bad-ref' };

    const failed = await client.identity().expect(200);
    expect(failed.body).toMatchObject({
      status: 'action_required',
      nextStep: 'identity',
      failure: 'identity_not_verified',
      identity: null,
    });
    expect(await emailSubjects()).toContain('Action needed to finish verifying your identity');

    ctx.verification.identityResult = { outcome: 'verified', reference: 'good-ref' };
    const retried = await client.identity({ idType: 'nin', idNumber: '12345678901' }).expect(200);
    expect(retried.body).toMatchObject({
      status: 'in_progress',
      failure: null,
      nextStep: 'liveness',
    });
    expect(await auditActions()).toEqual(
      expect.arrayContaining(['kyc.identity_failed', 'kyc.identity_verified']),
    );
  });

  it('asks for a new selfie when liveness fails, keeping the verified identity', async () => {
    const client = await withProfile();
    await client.identity().expect(200);
    ctx.verification.livenessResult = { outcome: 'not_verified', reference: null };

    const failed = await client.liveness().expect(200);
    expect(failed.body).toMatchObject({
      status: 'action_required',
      nextStep: 'liveness',
      failure: 'liveness_failed',
      identity: { maskedNumber: '*******3604' },
    });

    ctx.verification.livenessResult = { outcome: 'verified', reference: 'live' };
    expect((await client.liveness().expect(200)).body.status).toBe('approved');
  });

  it('saves nothing and answers 503 when the provider has no verdict', async () => {
    const client = await withProfile();
    ctx.verification.identityResult = 'unavailable';

    const response = await client.identity().expect(503);
    expect(response.body.error.code).toBe('VERIFICATION_UNAVAILABLE');
    expect(await ctx.db.select().from(kycVerifications)).toEqual([]);
  });
});

describe('KYC rules', () => {
  it('needs a profile first', async () => {
    const client = await signedIn(ctx);
    const response = await client.identity().expect(409);
    expect(response.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(ctx.verification.identityChecks).toEqual([]);
  });

  it('needs a verified identity before liveness', async () => {
    const client = await withProfile();
    const response = await client.liveness().expect(409);
    expect(response.body.error.code).toBe('KYC_STEP_NOT_ALLOWED');
  });

  it('does not repeat completed steps (and does not pay the provider again)', async () => {
    const client = await withProfile();
    await client.identity().expect(200);
    await client.identity().expect(409);
    await client.liveness().expect(200);
    await client.liveness().expect(409);
    expect(ctx.verification.identityChecks).toHaveLength(1);
    expect(ctx.verification.selfies).toHaveLength(1);
  });

  it('locks the country once KYC has started', async () => {
    const client = await withProfile();
    await client.identity().expect(200);
    await ctx.db.update(users).set({ country: null });
    const response = await client.profile({ country: 'NG', phoneNumber: PHONE });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('COUNTRY_LOCKED');
  });

  it('rejects bad input before calling the provider', async () => {
    const client = await withProfile();
    const short = await client.identity({ idType: 'bvn', idNumber: '123' }).expect(400);
    expect(short.body.error.fields.idNumber).toBeDefined();
    await client.identity({ idType: 'passport', idNumber: BVN }).expect(400);
    await client.identity({ idType: 'bvn', idNumber: BVN, userId: 'x' }).expect(400);
    await client.identity().expect(200);
    await client.liveness({ selfie: 'data:image/png;base64,AAAA' }).expect(400);
    expect(ctx.verification.identityChecks).toHaveLength(1);
    expect(ctx.verification.selfies).toHaveLength(0);
  });

  it('takes a selfie larger than the global body limit but caps it', async () => {
    const client = await withProfile();
    await client.identity().expect(200);
    const bigJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200_000)]);
    await client
      .liveness({ selfie: `data:image/jpeg;base64,${bigJpeg.toString('base64')}` })
      .expect(200);

    const tooBig = await request(ctx.app)
      .post('/v1/kyc/identity')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ idType: 'bvn', idNumber: BVN, padding: 'x'.repeat(150_000) }));
    expect(tooBig.status).toBe(413);
  });

  it('rejects an unauthenticated selfie before reading its body', async () => {
    const response = await request(ctx.app)
      .post('/v1/kyc/liveness')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ selfie: 'x'.repeat(2_000_000) }));
    expect(response.status).toBe(401);
  });

  it('does not count status reads or rejected input against the check limit', async () => {
    const client = await withProfile();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await client.kyc().expect(200);
      await client.identity({ idType: 'bvn', idNumber: '1' }).expect(400);
    }
    await client.identity().expect(200);
  });

  it('needs authentication', async () => {
    await request(ctx.app).get('/v1/kyc').expect(401);
    await request(ctx.app)
      .post('/v1/kyc/identity')
      .send({ idType: 'bvn', idNumber: BVN })
      .expect(401);
  });

  it('only ever shows a user their own KYC', async () => {
    const ada = await withProfile();
    await ada.identity().expect(200);
    const bola = await withProfile(newUser({ email: 'bola@example.com', firstName: 'Bola' }));
    expect((await bola.kyc().expect(200)).body).toMatchObject({
      status: 'not_started',
      identity: null,
    });
  });

  it('limits checks per user', async () => {
    const client = await withProfile();
    ctx.verification.identityResult = { outcome: 'not_verified', reference: null };
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await client.identity().expect(200);
    }
    const blocked = await client.identity().expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(ctx.verification.identityChecks).toHaveLength(6);
  });
});

describe('financial eligibility (FR-06)', () => {
  const env = testEnv();
  const kycService = () =>
    createKycService({
      db: ctx.db,
      router: createVerificationRouter({ NG: ctx.verification }),
      logger: createLogger(env),
      webAppUrl: env.WEB_APP_URL,
    });
  async function userId(): Promise<string> {
    const [user] = await ctx.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, 'ada@example.com'));
    if (!user) throw new Error('Ada is not registered');
    return user.id;
  }

  it('blocks a user until KYC is approved', async () => {
    const client = await withProfile();
    await expect(kycService().assertApproved(ctx.db, await userId())).rejects.toMatchObject({
      code: 'KYC_REQUIRED',
      status: 403,
    });
    await client.identity().expect(200);
    await expect(kycService().assertApproved(ctx.db, await userId())).rejects.toMatchObject({
      code: 'KYC_REQUIRED',
    });
    await client.liveness().expect(200);
    await expect(kycService().assertApproved(ctx.db, await userId())).resolves.toBeUndefined();
  });
});
