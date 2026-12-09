import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import {
  sessions,
  users,
  type Session,
  type SessionRevokeReason,
  type UserRole,
} from '../../db/schema/index.js';

export interface NewSession {
  familyId: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  ip: string | null;
  userAgent: string | null;
}

export async function insertSession(db: Executor, session: NewSession): Promise<void> {
  await db.insert(sessions).values(session);
}

/** Locks the row so two concurrent refreshes of one token cannot both rotate it. */
export async function findSessionByTokenHashForUpdate(
  db: Executor,
  tokenHash: string,
): Promise<Session | undefined> {
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1)
    .for('update');
  return session;
}

export async function findSessionByTokenHash(
  db: Executor,
  tokenHash: string,
): Promise<Session | undefined> {
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);
  return session;
}

export async function markSessionRotated(db: Executor, id: string, at: Date): Promise<void> {
  await db.update(sessions).set({ rotatedAt: at }).where(eq(sessions.id, id));
}

export async function revokeSessionFamily(
  db: Executor,
  familyId: string,
  reason: SessionRevokeReason,
  at: Date,
): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: at, revokedReason: reason })
    .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
}

export async function revokeAllUserSessions(
  db: Executor,
  userId: string,
  reason: SessionRevokeReason,
  at: Date,
): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: at, revokedReason: reason })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

/** The caller's role if the session family still has a live, unrotated refresh token. */
export async function findActiveSessionRole(
  db: Executor,
  { familyId, userId, now }: { familyId: string; userId: string; now: Date },
): Promise<UserRole | undefined> {
  const [row] = await db
    .select({ role: users.role })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.familyId, familyId),
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        isNull(sessions.rotatedAt),
        gt(sessions.expiresAt, now),
      ),
    )
    .limit(1);
  return row?.role;
}
