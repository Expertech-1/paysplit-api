import { z } from 'zod';
import { userSchema } from '../users/users.schemas.js';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address.' }).max(254))
  .meta({ examples: ['ada@example.com'] });

// 12+ characters per NIST 800-63B; the upper bound keeps argon2 hashing cheap to call.
export const password = z
  .string()
  .min(12, { error: 'Use at least 12 characters.' })
  .max(128, { error: 'Use at most 128 characters.' });

export const personName = z.string().trim().min(1, { error: 'Required.' }).max(100);

const token = z.string().min(1).max(256);

export const registerBody = z
  .object({ firstName: personName, lastName: personName, email, password })
  .strict()
  .meta({ id: 'RegisterRequest' });

export const loginBody = z
  .object({ email, password: z.string().min(1).max(128) })
  .strict()
  .meta({ id: 'LoginRequest' });

export const emailBody = z.object({ email }).strict().meta({ id: 'EmailRequest' });

export const tokenBody = z.object({ token }).strict().meta({ id: 'TokenRequest' });

export const refreshTokenBody = z
  .object({ refreshToken: token })
  .strict()
  .meta({ id: 'RefreshTokenRequest' });

export const resetPasswordBody = z
  .object({ token, password })
  .strict()
  .meta({ id: 'ResetPasswordRequest' });

export const changePasswordBody = z
  .object({ currentPassword: z.string().min(1).max(128), newPassword: password })
  .strict()
  .meta({ id: 'ChangePasswordRequest' });

export const authTokensResponse = z
  .object({
    accessToken: z.string(),
    accessTokenExpiresAt: z.iso.datetime(),
    refreshToken: z.string(),
    refreshTokenExpiresAt: z.iso.datetime(),
    user: userSchema,
  })
  .meta({ id: 'AuthTokens' });

export const acceptedResponse = z.object({ message: z.string() }).meta({ id: 'Accepted' });
