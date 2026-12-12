import { randomUUID } from 'node:crypto';
import type { Database, Executor } from '../../db/client.js';
import type { User, UserRole } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import type { AccessTokenSigner } from '../../lib/access-tokens.js';
import { generateOpaqueToken, hashToken } from '../../lib/crypto.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../../lib/passwords.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import { enqueueEmail } from '../notifications/email-outbox.js';
import { toUserDto } from '../users/users.dto.js';
import {
  findUserByEmail,
  findUserById,
  insertUser,
  markEmailVerified,
  updatePasswordHash,
} from '../users/users.repository.js';
import type { UserDto } from '../users/users.schemas.js';
import {
  newLoginEmail,
  passwordChangedEmail,
  passwordResetEmail,
  verificationEmail,
} from './auth.emails.js';
import { consumeOneTimeToken, replaceOneTimeToken } from './one-time-tokens.repository.js';
import {
  findActiveSessionRole,
  findSessionByTokenHash,
  findSessionByTokenHashForUpdate,
  insertSession,
  markSessionRotated,
  revokeAllUserSessions,
  revokeSessionFamily,
} from './sessions.repository.js';

const HOUR_MS = 60 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 14 * 24 * HOUR_MS;
const EMAIL_VERIFICATION_TTL_MS = 24 * HOUR_MS;
const PASSWORD_RESET_TTL_MS = HOUR_MS / 2;

export interface AuthTokens {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: UserDto;
}

export interface AuthenticatedCaller {
  userId: string;
  sessionId: string;
  role: UserRole;
}

export interface RegisterInput {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

export interface AuthService {
  register(input: RegisterInput, context: RequestContext): Promise<void>;
  verifyEmail(token: string, context: RequestContext): Promise<void>;
  resendVerification(email: string): Promise<void>;
  login(email: string, password: string, context: RequestContext): Promise<AuthTokens>;
  refresh(refreshToken: string, context: RequestContext): Promise<AuthTokens>;
  logout(refreshToken: string, context: RequestContext): Promise<void>;
  logoutAll(userId: string, context: RequestContext): Promise<void>;
  requestPasswordReset(email: string, context: RequestContext): Promise<void>;
  resetPassword(token: string, newPassword: string, context: RequestContext): Promise<void>;
  changePassword(
    userId: string,
    passwords: { currentPassword: string; newPassword: string },
    context: RequestContext,
  ): Promise<void>;
  /** Verifies an access token and that its session is still live. */
  authenticate(accessToken: string): Promise<AuthenticatedCaller>;
}

export interface AuthServiceDeps {
  db: Database;
  signer: AccessTokenSigner;
  webAppUrl: string;
  now?: () => Date;
}

const invalidCredentials = () =>
  new AppError('INVALID_CREDENTIALS', 401, 'Email or password is incorrect.');

const invalidLink = () =>
  new AppError('INVALID_TOKEN', 400, 'This link is invalid or has expired. Request a new one.');

const invalidRefreshToken = () =>
  new AppError('INVALID_TOKEN', 401, 'Your session has ended. Please sign in again.');

export function createAuthService({
  db,
  signer,
  webAppUrl,
  now = () => new Date(),
}: AuthServiceDeps): AuthService {
  const link = (path: string, token: string) =>
    `${webAppUrl}${path}?token=${encodeURIComponent(token)}`;

  async function issueTokens(
    user: User,
    familyId: string,
    context: RequestContext,
    tx: Executor,
  ): Promise<AuthTokens> {
    const issuedAt = now();
    const refreshToken = generateOpaqueToken();
    const refreshTokenExpiresAt = new Date(issuedAt.getTime() + REFRESH_TOKEN_TTL_MS);
    await insertSession(tx, {
      familyId,
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: refreshTokenExpiresAt,
      ip: context.ip,
      userAgent: context.userAgent,
    });
    const access = await signer.issue(
      { userId: user.id, sessionId: familyId, role: user.role },
      issuedAt,
    );
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken,
      refreshTokenExpiresAt,
      user: toUserDto(user),
    };
  }

  async function sendEmailVerification(tx: Executor, user: User): Promise<void> {
    const token = generateOpaqueToken();
    const at = now();
    await replaceOneTimeToken(tx, {
      userId: user.id,
      purpose: 'email_verification',
      tokenHash: hashToken(token),
      expiresAt: new Date(at.getTime() + EMAIL_VERIFICATION_TTL_MS),
      now: at,
    });
    await enqueueEmail(tx, verificationEmail(user, link('/verify-email', token)));
  }

  return {
    async register(input, context) {
      // Hash before looking the email up so both outcomes take the same time.
      const passwordHash = await hashPassword(input.password);
      await db.transaction(async (tx) => {
        const user = await insertUser(tx, {
          email: input.email,
          firstName: input.firstName,
          lastName: input.lastName,
          passwordHash,
        });
        // Already registered: respond exactly as for a new account so emails cannot be probed.
        if (!user) return;
        await sendEmailVerification(tx, user);
        await recordAuditEvent(tx, {
          action: 'auth.registered',
          actorUserId: user.id,
          context,
        });
      });
    },

    async verifyEmail(token, context) {
      await db.transaction(async (tx) => {
        const at = now();
        const userId = await consumeOneTimeToken(tx, {
          tokenHash: hashToken(token),
          purpose: 'email_verification',
          now: at,
        });
        if (!userId) throw invalidLink();
        await markEmailVerified(tx, userId, at);
        await recordAuditEvent(tx, { action: 'auth.email_verified', actorUserId: userId, context });
      });
    },

    async resendVerification(email) {
      await db.transaction(async (tx) => {
        const user = await findUserByEmail(tx, email);
        if (!user || user.emailVerifiedAt) return;
        await sendEmailVerification(tx, user);
      });
    },

    async login(email, password, context) {
      const user = await findUserByEmail(db, email);
      const passwordMatches = user
        ? await verifyPassword(user.passwordHash, password)
        : await verifyAgainstDummy(password);

      if (!user || !passwordMatches) {
        await recordAuditEvent(db, {
          action: 'auth.login_failed',
          actorUserId: user?.id ?? null,
          context,
        });
        throw invalidCredentials();
      }

      return db.transaction(async (tx) => {
        const familyId = randomUUID();
        const tokens = await issueTokens(user, familyId, context, tx);
        await recordAuditEvent(tx, {
          action: 'auth.login_succeeded',
          actorUserId: user.id,
          subjectType: 'session',
          subjectId: familyId,
          context,
          metadata: { role: user.role },
        });
        if (user.emailVerifiedAt) await enqueueEmail(tx, newLoginEmail(user, context, now()));
        return tokens;
      });
    },

    async refresh(refreshToken, context) {
      const outcome = await db.transaction(async (tx) => {
        const at = now();
        const session = await findSessionByTokenHashForUpdate(tx, hashToken(refreshToken));
        if (!session || session.revokedAt || session.expiresAt <= at) {
          return { ok: false } as const;
        }

        if (session.rotatedAt) {
          // A rotated token came back: it was stolen or replayed. End the whole session.
          await revokeSessionFamily(tx, session.familyId, 'refresh_token_reuse', at);
          await recordAuditEvent(tx, {
            action: 'auth.refresh_token_reused',
            actorUserId: session.userId,
            subjectType: 'session',
            subjectId: session.familyId,
            context,
          });
          return { ok: false } as const;
        }

        const user = await findUserById(tx, session.userId);
        if (!user) return { ok: false } as const;
        await markSessionRotated(tx, session.id, at);
        return {
          ok: true,
          tokens: await issueTokens(user, session.familyId, context, tx),
        } as const;
      });

      // Thrown after the transaction so a reuse revocation is committed, not rolled back.
      if (!outcome.ok) throw invalidRefreshToken();
      return outcome.tokens;
    },

    async logout(refreshToken, context) {
      const session = await findSessionByTokenHash(db, hashToken(refreshToken));
      if (!session || session.revokedAt) return;
      await db.transaction(async (tx) => {
        await revokeSessionFamily(tx, session.familyId, 'logout', now());
        await recordAuditEvent(tx, {
          action: 'auth.logout',
          actorUserId: session.userId,
          subjectType: 'session',
          subjectId: session.familyId,
          context,
        });
      });
    },

    async logoutAll(userId, context) {
      await db.transaction(async (tx) => {
        await revokeAllUserSessions(tx, userId, 'logout_all', now());
        await recordAuditEvent(tx, { action: 'auth.logout_all', actorUserId: userId, context });
      });
    },

    async requestPasswordReset(email, context) {
      await db.transaction(async (tx) => {
        const user = await findUserByEmail(tx, email);
        if (!user) return;
        const token = generateOpaqueToken();
        const at = now();
        await replaceOneTimeToken(tx, {
          userId: user.id,
          purpose: 'password_reset',
          tokenHash: hashToken(token),
          expiresAt: new Date(at.getTime() + PASSWORD_RESET_TTL_MS),
          now: at,
        });
        await enqueueEmail(tx, passwordResetEmail(user, link('/reset-password', token)));
        await recordAuditEvent(tx, {
          action: 'auth.password_reset_requested',
          actorUserId: user.id,
          context,
        });
      });
    },

    async resetPassword(token, newPassword, context) {
      const passwordHash = await hashPassword(newPassword);
      await db.transaction(async (tx) => {
        const at = now();
        const userId = await consumeOneTimeToken(tx, {
          tokenHash: hashToken(token),
          purpose: 'password_reset',
          now: at,
        });
        if (!userId) throw invalidLink();
        await updatePasswordHash(tx, userId, passwordHash);
        await revokeAllUserSessions(tx, userId, 'password_reset', at);
        await recordAuditEvent(tx, { action: 'auth.password_reset', actorUserId: userId, context });
      });
    },

    async changePassword(userId, { currentPassword, newPassword }, context) {
      const user = await findUserById(db, userId);
      if (!user) throw unauthenticated();
      if (!(await verifyPassword(user.passwordHash, currentPassword))) {
        throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
          currentPassword: 'Current password is incorrect.',
        });
      }
      const passwordHash = await hashPassword(newPassword);
      await db.transaction(async (tx) => {
        const at = now();
        await updatePasswordHash(tx, userId, passwordHash);
        await revokeAllUserSessions(tx, userId, 'password_change', at);
        await recordAuditEvent(tx, {
          action: 'auth.password_changed',
          actorUserId: userId,
          context,
        });
        await enqueueEmail(tx, passwordChangedEmail(user, at));
      });
    },

    async authenticate(accessToken) {
      const claims = await signer.verify(accessToken);
      if (!claims) throw unauthenticated();
      const role = await findActiveSessionRole(db, {
        familyId: claims.sessionId,
        userId: claims.userId,
        now: now(),
      });
      if (!role) throw unauthenticated();
      return { ...claims, role };
    },
  };
}
