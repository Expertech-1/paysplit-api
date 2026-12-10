import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { useTestApp } from '../support/test-app.js';

const ctx = useTestApp({ RATE_LIMIT_API_PER_IP: '3', RATE_LIMIT_AUTH_PER_IP: '2' });

describe('per-IP rate limits', () => {
  it('limit every /v1 route', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await request(ctx.app).get('/v1/me').expect(401);
    }
    const blocked = await request(ctx.app).get('/v1/me').expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('limit /v1/auth more tightly', async () => {
    const refresh = () => request(ctx.app).post('/v1/auth/refresh').send({ refreshToken: 'x' });
    await refresh().expect(401);
    await refresh().expect(401);
    await refresh().expect(429);
  });

  it('leave health checks alone', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(ctx.app).get('/health').expect(200);
    }
  });
});

describe('client IP from the web app', () => {
  const secret = 'a'.repeat(40);
  const proxied = useTestApp({ RATE_LIMIT_API_PER_IP: '2', PROXY_SHARED_SECRET: secret });

  const me = (headers: Record<string, string>) => request(proxied.app).get('/v1/me').set(headers);
  const fromWeb = (ip: string) => ({
    'X-PaySplit-Proxy-Secret': secret,
    'X-PaySplit-Client-IP': ip,
  });

  it('gives each browser its own bucket when the shared secret matches', async () => {
    await me(fromWeb('198.51.100.1')).expect(401);
    await me(fromWeb('198.51.100.1')).expect(401);
    await me(fromWeb('198.51.100.1')).expect(429);
    await me(fromWeb('198.51.100.2')).expect(401);
  });

  it('ignores the forwarded IP without the right secret', async () => {
    const forged = (ip: string) => ({
      'X-PaySplit-Proxy-Secret': 'b'.repeat(40),
      'X-PaySplit-Client-IP': ip,
    });
    await me(forged('203.0.113.1')).expect(401);
    await me(forged('203.0.113.2')).expect(401);
    await me(forged('203.0.113.3')).expect(429);
  });
});
