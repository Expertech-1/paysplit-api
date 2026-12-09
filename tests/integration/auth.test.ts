import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  auditEvents,
  oneTimeTokens,
  outboxMessages,
  sessions,
  users,
} from '../../src/db/schema/index.js';
import {
  PASSWORD,
  login,
  newUser,
  registerAndVerify,
  tokenFromEmail,
  useTestApp,
} from '../support/test-app.js';

const ctx = useTestApp();

const auditActions = async () =>
  (await ctx.db.select({ action: auditEvents.action }).from(auditEvents)).map((row) => row.action);

const me = (accessToken: string) =>
  request(ctx.app).get('/v1/me').set('Authorization', `Bearer ${accessToken}`);

describe('register', () => {
  it('creates an unverified user, queues a verification email and audits it', async () => {
    const response = await request(ctx.app)
      .post('/v1/auth/register')
      .send(newUser({ email: '  Ada@Example.COM ' }))
      .expect(202);
    expect(response.body.message).toMatch(/email/);

    const [user] = await ctx.db.select().from(users);
    expect(user).toMatchObject({ email: 'ada@example.com', role: 'user', emailVerifiedAt: null });
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await tokenFromEmail(ctx.db, 'ada@example.com', '/verify-email')).toBeTruthy();
    expect(await auditActions()).toEqual(['auth.registered']);
  });

  it('answers a duplicate exactly like a new registration and sends nothing', async () => {
    const first = await request(ctx.app).post('/v1/auth/register').send(newUser()).expect(202);
    const second = await request(ctx.app)
      .post('/v1/auth/register')
      .send(newUser({ email: 'ADA@example.com', firstName: 'Eve' }))
      .expect(202);
    expect(second.body).toEqual(first.body);
    expect(await ctx.db.select().from(users)).toHaveLength(1);
    expect(await ctx.db.select().from(outboxMessages)).toHaveLength(1);
  });

  it('returns field errors for invalid input', async () => {
    const response = await request(ctx.app)
      .post('/v1/auth/register')
      .send({ firstName: '', lastName: 'O', email: 'nope', password: 'short' })
      .expect(400);
    expect(response.body.error).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Some fields are invalid.',
      fields: {
        firstName: 'Required.',
        email: 'Enter a valid email address.',
        password: 'Use at least 12 characters.',
      },
    });
  });
});

describe('email verification', () => {
  it('verifies once; the token cannot be reused', async () => {
    await request(ctx.app).post('/v1/auth/register').send(newUser()).expect(202);
    const token = await tokenFromEmail(ctx.db, 'ada@example.com', '/verify-email');

    await request(ctx.app).post('/v1/auth/verify-email').send({ token }).expect(204);
    const [user] = await ctx.db.select().from(users);
    expect(user?.emailVerifiedAt).toBeInstanceOf(Date);

    const reuse = await request(ctx.app).post('/v1/auth/verify-email').send({ token }).expect(400);
    expect(reuse.body.error.code).toBe('INVALID_TOKEN');
  });

  it('rejects an expired token', async () => {
    await request(ctx.app).post('/v1/auth/register').send(newUser()).expect(202);
    const token = await tokenFromEmail(ctx.db, 'ada@example.com', '/verify-email');
    await ctx.db.update(oneTimeTokens).set({ expiresAt: new Date(Date.now() - 1000) });

    await request(ctx.app).post('/v1/auth/verify-email').send({ token }).expect(400);
  });

  it('resending replaces the earlier link and is silent for unknown emails', async () => {
    await request(ctx.app).post('/v1/auth/register').send(newUser()).expect(202);
    const first = await tokenFromEmail(ctx.db, 'ada@example.com', '/verify-email');

    await request(ctx.app)
      .post('/v1/auth/resend-verification')
      .send({ email: 'ada@example.com' })
      .expect(202);
    const second = await tokenFromEmail(ctx.db, 'ada@example.com', '/verify-email');
    expect(second).not.toBe(first);

    await request(ctx.app).post('/v1/auth/verify-email').send({ token: first }).expect(400);
    await request(ctx.app).post('/v1/auth/verify-email').send({ token: second }).expect(204);

    await request(ctx.app)
      .post('/v1/auth/resend-verification')
      .send({ email: 'nobody@example.com' })
      .expect(202);
  });
});

describe('login', () => {
  it('returns tokens and the user, and alerts the user by email', async () => {
    await registerAndVerify(ctx);
    const response = await request(ctx.app)
      .post('/v1/auth/login')
      .set('User-Agent', 'vitest')
      .send({ email: 'ada@example.com', password: PASSWORD })
      .expect(200);

    expect(response.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      user: { email: 'ada@example.com', firstName: 'Ada', role: 'user', emailVerified: true },
    });
    expect(Date.parse(response.body.accessTokenExpiresAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(response.body.refreshTokenExpiresAt)).toBeGreaterThan(
      Date.parse(response.body.accessTokenExpiresAt),
    );

    const [session] = await ctx.db.select().from(sessions);
    expect(session?.tokenHash).not.toBe(response.body.refreshToken);
    expect(session?.userAgent).toBe('vitest');

    const emails = await ctx.db.select().from(outboxMessages);
    expect(emails.map((row) => row.payload?.subject)).toContain(
      'New sign-in to your PaySplit account',
    );
    expect(await auditActions()).toContain('auth.login_succeeded');
  });

  it('lets an unverified user sign in with emailVerified false', async () => {
    await request(ctx.app).post('/v1/auth/register').send(newUser()).expect(202);
    const { user } = (await login(ctx)) as unknown as { user: { emailVerified: boolean } };
    expect(user.emailVerified).toBe(false);
  });

  it('gives the same generic error for a wrong password and an unknown email', async () => {
    await registerAndVerify(ctx);
    const wrongPassword = await request(ctx.app)
      .post('/v1/auth/login')
      .send({ email: 'ada@example.com', password: 'not the password' })
      .expect(401);
    const unknown = await request(ctx.app)
      .post('/v1/auth/login')
      .send({ email: 'ghost@example.com', password: PASSWORD })
      .expect(401);

    expect(wrongPassword.body).toEqual(unknown.body);
    expect(unknown.body.error).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: 'Email or password is incorrect.',
    });
    expect((await auditActions()).filter((a) => a === 'auth.login_failed')).toHaveLength(2);
  });

  it('rate limits failed logins per email', async () => {
    await registerAndVerify(ctx);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(ctx.app)
        .post('/v1/auth/login')
        .send({ email: 'ada@example.com', password: 'wrong password' })
        .expect(401);
    }
    const blocked = await request(ctx.app)
      .post('/v1/auth/login')
      .send({ email: 'ADA@example.com', password: PASSWORD })
      .expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('access tokens and /me', () => {
  it('returns the caller and nobody else', async () => {
    await registerAndVerify(ctx);
    await registerAndVerify(ctx, newUser({ email: 'bola@example.com', firstName: 'Bola' }));
    const ada = await login(ctx);
    const bola = await login(ctx, newUser({ email: 'bola@example.com' }));

    expect((await me(ada.accessToken).expect(200)).body.email).toBe('ada@example.com');
    expect((await me(bola.accessToken).expect(200)).body.email).toBe('bola@example.com');
  });

  it('rejects missing, malformed and garbage tokens', async () => {
    await request(ctx.app).get('/v1/me').expect(401);
    await request(ctx.app).get('/v1/me').set('Authorization', 'Basic abc').expect(401);
    await me('garbage').expect(401);
  });
});

describe('refresh rotation', () => {
  it('rotates the refresh token; the old one stops working', async () => {
    await registerAndVerify(ctx);
    const first = await login(ctx);

    const rotated = await request(ctx.app)
      .post('/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(200);
    expect(rotated.body.refreshToken).not.toBe(first.refreshToken);
    await me(rotated.body.accessToken as string).expect(200);
  });

  it('treats reuse of a rotated token as theft and ends the whole session', async () => {
    await registerAndVerify(ctx);
    const first = await login(ctx);
    const rotated = await request(ctx.app)
      .post('/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(200);

    const replay = await request(ctx.app)
      .post('/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(401);
    expect(replay.body.error.code).toBe('INVALID_TOKEN');

    // The legitimate holder's newer tokens are revoked too.
    await request(ctx.app)
      .post('/v1/auth/refresh')
      .send({ refreshToken: rotated.body.refreshToken })
      .expect(401);
    await me(rotated.body.accessToken as string).expect(401);

    const revoked = await ctx.db.select().from(sessions);
    expect(revoked.every((row) => row.revokedReason === 'refresh_token_reuse')).toBe(true);
    expect(await auditActions()).toContain('auth.refresh_token_reused');
  });

  it('lets only one of two concurrent refreshes with the same token win', async () => {
    await registerAndVerify(ctx);
    const { refreshToken } = await login(ctx);
    const results = await Promise.all([
      request(ctx.app).post('/v1/auth/refresh').send({ refreshToken }),
      request(ctx.app).post('/v1/auth/refresh').send({ refreshToken }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it('rejects unknown and expired refresh tokens', async () => {
    await request(ctx.app).post('/v1/auth/refresh').send({ refreshToken: 'unknown' }).expect(401);

    await registerAndVerify(ctx);
    const { refreshToken } = await login(ctx);
    await ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    await request(ctx.app).post('/v1/auth/refresh').send({ refreshToken }).expect(401);
  });
});

describe('logout', () => {
  it('ends the session and is idempotent', async () => {
    await registerAndVerify(ctx);
    const tokens = await login(ctx);
    const other = await login(ctx);

    await request(ctx.app)
      .post('/v1/auth/logout')
      .send({ refreshToken: tokens.refreshToken })
      .expect(204);
    await request(ctx.app)
      .post('/v1/auth/logout')
      .send({ refreshToken: tokens.refreshToken })
      .expect(204);

    await me(tokens.accessToken).expect(401);
    await request(ctx.app)
      .post('/v1/auth/refresh')
      .send({ refreshToken: tokens.refreshToken })
      .expect(401);
    await me(other.accessToken).expect(200);
  });

  it('logout-all ends every session of the user', async () => {
    await registerAndVerify(ctx);
    const a = await login(ctx);
    const b = await login(ctx);

    await request(ctx.app)
      .post('/v1/auth/logout-all')
      .set('Authorization', `Bearer ${a.accessToken}`)
      .expect(204);
    await me(a.accessToken).expect(401);
    await me(b.accessToken).expect(401);
  });
});

describe('password reset', () => {
  it('resets once with the emailed token and signs out everywhere', async () => {
    await registerAndVerify(ctx);
    const session = await login(ctx);

    await request(ctx.app)
      .post('/v1/auth/forgot-password')
      .send({ email: 'ada@example.com' })
      .expect(202);
    const token = await tokenFromEmail(ctx.db, 'ada@example.com', '/reset-password');
    const newPassword = 'a brand new passphrase';

    await request(ctx.app)
      .post('/v1/auth/reset-password')
      .send({ token, password: newPassword })
      .expect(204);
    await request(ctx.app)
      .post('/v1/auth/reset-password')
      .send({ token, password: 'yet another passphrase' })
      .expect(400);

    await me(session.accessToken).expect(401);
    await login(ctx, newUser({ password: newPassword }));
    await request(ctx.app)
      .post('/v1/auth/login')
      .send({ email: 'ada@example.com', password: PASSWORD })
      .expect(401);
  });

  it('responds identically for unknown emails and sends nothing', async () => {
    const response = await request(ctx.app)
      .post('/v1/auth/forgot-password')
      .send({ email: 'ghost@example.com' })
      .expect(202);
    expect(response.body.message).toMatch(/email/);
    expect(await ctx.db.select().from(outboxMessages)).toHaveLength(0);
  });

  it('expires reset tokens after 30 minutes', async () => {
    await registerAndVerify(ctx);
    await request(ctx.app).post('/v1/auth/forgot-password').send({ email: 'ada@example.com' });
    const [row] = await ctx.db
      .select({
        lifetime: sql<number>`extract(epoch from ${oneTimeTokens.expiresAt} - ${oneTimeTokens.createdAt})`,
      })
      .from(oneTimeTokens)
      .where(eq(oneTimeTokens.purpose, 'password_reset'));
    expect(Math.round(Number(row?.lifetime))).toBe(30 * 60);
  });
});

describe('change password', () => {
  it('requires the current password', async () => {
    await registerAndVerify(ctx);
    const { accessToken } = await login(ctx);
    const response = await request(ctx.app)
      .post('/v1/auth/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'wrong one', newPassword: 'a brand new passphrase' })
      .expect(400);
    expect(response.body.error.fields).toEqual({
      currentPassword: 'Current password is incorrect.',
    });
  });

  it('changes the password, signs out everywhere and notifies by email', async () => {
    await registerAndVerify(ctx);
    const { accessToken } = await login(ctx);
    await request(ctx.app)
      .post('/v1/auth/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: 'a brand new passphrase' })
      .expect(204);

    await me(accessToken).expect(401);
    await login(ctx, newUser({ password: 'a brand new passphrase' }));
    const subjects = (await ctx.db.select().from(outboxMessages)).map(
      (row) => row.payload?.subject,
    );
    expect(subjects).toContain('Your PaySplit password was changed');
    expect(await auditActions()).toContain('auth.password_changed');
  });
});
