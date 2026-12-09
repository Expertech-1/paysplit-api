import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { useTestApp } from '../support/test-app.js';

const ctx = useTestApp();

describe('HTTP basics', () => {
  it('reports health with a live database', async () => {
    await request(ctx.app).get('/health').expect(200, { status: 'ok' });
  });

  it('serves the OpenAPI document', async () => {
    const response = await request(ctx.app).get('/openapi.json').expect(200);
    expect(response.body).toMatchObject({ openapi: '3.1.0', info: { title: 'PaySplit API' } });
    expect(Object.keys(response.body.paths as object)).toContain('/v1/auth/login');
  });

  it('sets security headers and hides the framework', async () => {
    const response = await request(ctx.app).get('/health');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['strict-transport-security']).toBeDefined();
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('allows CORS only for the web app origin', async () => {
    const allowed = await request(ctx.app).get('/health').set('Origin', 'http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const denied = await request(ctx.app).get('/health').set('Origin', 'https://evil.example');
    expect(denied.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });

  it('returns a JSON 404 for unknown routes', async () => {
    await request(ctx.app)
      .get('/nope')
      .expect(404, {
        error: { code: 'NOT_FOUND', message: 'The requested resource does not exist.' },
      });
  });

  it('rejects malformed JSON with 400', async () => {
    const response = await request(ctx.app)
      .post('/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('BAD_REQUEST');
  });

  it('rejects bodies over 100kb with 413', async () => {
    const response = await request(ctx.app)
      .post('/v1/auth/login')
      .send({ email: 'a@example.com', password: 'x'.repeat(110_000) });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects unknown keys', async () => {
    const response = await request(ctx.app)
      .post('/v1/auth/login')
      .send({ email: 'a@example.com', password: 'whatever', role: 'admin' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });
});
