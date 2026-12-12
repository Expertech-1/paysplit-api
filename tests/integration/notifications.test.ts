import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { auditEvents } from '../../src/db/schema/index.js';
import { login, newUser, registerAndVerify, useTestApp } from '../support/test-app.js';

const ctx = useTestApp();

async function signedIn(user = newUser()) {
  await registerAndVerify(ctx, user);
  const auth = { Authorization: `Bearer ${(await login(ctx, user)).accessToken}` };
  return {
    me: () => request(ctx.app).get('/v1/me').set(auth),
    update: (body: object) => request(ctx.app).put('/v1/me/notifications').set(auth).send(body),
  };
}

describe('notification preferences', () => {
  it('sends salary and transfer emails by default', async () => {
    const client = await signedIn();
    expect((await client.me().expect(200)).body.activityEmails).toBe(true);
  });

  it('turns activity emails off and on, auditing only real changes', async () => {
    const client = await signedIn();

    expect((await client.update({ activityEmails: false }).expect(200)).body.activityEmails).toBe(
      false,
    );
    expect((await client.me()).body.activityEmails).toBe(false);
    await client.update({ activityEmails: true }).expect(200);
    await client.update({ activityEmails: true }).expect(200);

    const events = await ctx.db.select().from(auditEvents);
    expect(
      events
        .filter((event) => event.action === 'notifications.updated')
        .map((event) => event.metadata),
    ).toEqual([{ activityEmails: false }, { activityEmails: true }]);
  });

  it('needs a verified email', async () => {
    const user = newUser();
    await request(ctx.app).post('/v1/auth/register').send(user).expect(202);
    const { accessToken } = await login(ctx, user);
    const response = await request(ctx.app)
      .put('/v1/me/notifications')
      .set({ Authorization: `Bearer ${accessToken}` })
      .send({ activityEmails: false });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('changes only the caller', async () => {
    const ada = await signedIn();
    const bola = await signedIn(newUser({ firstName: 'Bola', email: 'bola@example.com' }));
    await ada.update({ activityEmails: false }).expect(200);
    expect((await bola.me()).body.activityEmails).toBe(true);
  });

  it('rejects unknown keys and non-boolean values', async () => {
    const client = await signedIn();
    await client.update({ activityEmails: 'no' }).expect(400);
    await client.update({ activityEmails: false, role: 'admin' }).expect(400);
  });

  it('needs authentication', async () => {
    await request(ctx.app).put('/v1/me/notifications').send({ activityEmails: false }).expect(401);
  });
});
