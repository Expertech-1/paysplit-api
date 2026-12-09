import { importPKCS8, importSPKI, jwtVerify, SignJWT, type CryptoKey } from 'jose';
import { z } from 'zod';
import type { Env } from '../config/env.js';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const ALGORITHM = 'EdDSA';

const claimsSchema = z.object({
  sub: z.uuid(),
  sid: z.uuid(),
});

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

export interface IssuedAccessToken {
  token: string;
  expiresAt: Date;
}

export interface AccessTokenSigner {
  issue(claims: AccessTokenClaims, now?: Date): Promise<IssuedAccessToken>;
  /** Returns the claims, or null for any invalid, expired or foreign token. */
  verify(token: string): Promise<AccessTokenClaims | null>;
}

type JwtConfig = Pick<
  Env,
  'JWT_PRIVATE_KEY' | 'JWT_PUBLIC_KEY' | 'JWT_KEY_ID' | 'JWT_ISSUER' | 'JWT_AUDIENCE'
>;

export async function createAccessTokenSigner(config: JwtConfig): Promise<AccessTokenSigner> {
  const privateKey: CryptoKey = await importPKCS8(config.JWT_PRIVATE_KEY, ALGORITHM);
  const publicKey: CryptoKey = await importSPKI(config.JWT_PUBLIC_KEY, ALGORITHM);

  return {
    async issue({ userId, sessionId }, now = new Date()) {
      const issuedAt = Math.floor(now.getTime() / 1000);
      const expiresAt = issuedAt + ACCESS_TOKEN_TTL_SECONDS;
      const token = await new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: ALGORITHM, kid: config.JWT_KEY_ID, typ: 'JWT' })
        .setSubject(userId)
        .setIssuer(config.JWT_ISSUER)
        .setAudience(config.JWT_AUDIENCE)
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .sign(privateKey);
      return { token, expiresAt: new Date(expiresAt * 1000) };
    },

    async verify(token) {
      try {
        const { payload, protectedHeader } = await jwtVerify(token, publicKey, {
          algorithms: [ALGORITHM],
          issuer: config.JWT_ISSUER,
          audience: config.JWT_AUDIENCE,
          requiredClaims: ['exp', 'iat', 'sub'],
        });
        if (protectedHeader.kid !== config.JWT_KEY_ID) return null;
        const claims = claimsSchema.safeParse(payload);
        return claims.success ? { userId: claims.data.sub, sessionId: claims.data.sid } : null;
      } catch {
        return null;
      }
    },
  };
}
