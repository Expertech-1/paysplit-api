import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import { describe, expect, it } from 'vitest';
import { ACCESS_TOKEN_TTL_SECONDS, createAccessTokenSigner } from '../../src/lib/access-tokens.js';
import { testEnv } from '../support/test-env.js';

const env = testEnv();
const claims = { userId: randomUUID(), sessionId: randomUUID() };
const content = { ...claims, role: 'user' as const };

describe('access tokens', () => {
  it('round-trips claims and expires after 15 minutes', async () => {
    const signer = await createAccessTokenSigner(env);
    const now = new Date();
    const { token, expiresAt } = await signer.issue(content, now);
    expect(await signer.verify(token)).toEqual(claims);
    expect(expiresAt.getTime() - Math.floor(now.getTime() / 1000) * 1000).toBe(
      ACCESS_TOKEN_TTL_SECONDS * 1000,
    );
  });

  it('carries the role as a routing hint for the web app', async () => {
    const signer = await createAccessTokenSigner(env);
    const { token } = await signer.issue({ ...claims, role: 'admin' });
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    expect(payload).toMatchObject({ sub: claims.userId, sid: claims.sessionId, role: 'admin' });
  });

  it('rejects an expired token', async () => {
    const signer = await createAccessTokenSigner(env);
    const { token } = await signer.issue(content, new Date(Date.now() - 16 * 60 * 1000));
    expect(await signer.verify(token)).toBeNull();
  });

  it('rejects tokens for another audience, issuer or key id', async () => {
    const signer = await createAccessTokenSigner(env);
    for (const override of [
      { JWT_AUDIENCE: 'someone-else' },
      { JWT_ISSUER: 'someone-else' },
      { JWT_KEY_ID: 'old-key' },
    ]) {
      const other = await createAccessTokenSigner({ ...env, ...override });
      const { token } = await other.issue(content);
      expect(await signer.verify(token)).toBeNull();
    }
  });

  it('rejects a token signed with a different key', async () => {
    const signer = await createAccessTokenSigner(env);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const other = await createAccessTokenSigner({
      ...env,
      JWT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      JWT_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    });
    const { token } = await other.issue(content);
    expect(await signer.verify(token)).toBeNull();
  });

  it('rejects tampered, unsigned and malformed tokens', async () => {
    const signer = await createAccessTokenSigner(env);
    const { token } = await signer.issue(content);
    const [header, , signature] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: randomUUID(), sid: claims.sessionId }),
    ).toString('base64url');
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${forgedPayload}.`;

    expect(await signer.verify(`${header ?? ''}.${forgedPayload}.${signature ?? ''}`)).toBeNull();
    expect(await signer.verify(unsigned)).toBeNull();
    expect(await signer.verify('not-a-jwt')).toBeNull();
  });

  it('rejects a validly signed token with a non-uuid subject', async () => {
    const signer = await createAccessTokenSigner(env);
    const key = await importPKCS8(env.JWT_PRIVATE_KEY, 'EdDSA');
    const token = await new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: 'EdDSA', kid: env.JWT_KEY_ID })
      .setSubject('admin')
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
    expect(await signer.verify(token)).toBeNull();
  });
});
