import { eq, isNull, and } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { users, type User } from '../../db/schema/index.js';

export interface NewUser {
  email: string;
  firstName: string;
  lastName: string;
  passwordHash: string;
}

export async function findUserByEmail(db: Executor, email: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return user;
}

export async function findUserById(db: Executor, id: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return user;
}

/** Returns undefined when the email is already registered (including a concurrent insert). */
export async function insertUser(db: Executor, user: NewUser): Promise<User | undefined> {
  const [created] = await db.insert(users).values(user).onConflictDoNothing().returning();
  return created;
}

export async function markEmailVerified(db: Executor, userId: string, at: Date): Promise<void> {
  await db
    .update(users)
    .set({ emailVerifiedAt: at })
    .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)));
}

export async function updatePasswordHash(
  db: Executor,
  userId: string,
  passwordHash: string,
): Promise<void> {
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
}

export async function updateUserProfile(
  db: Executor,
  userId: string,
  profile: { country: string; phoneNumber: string },
): Promise<User | undefined> {
  const [user] = await db.update(users).set(profile).where(eq(users.id, userId)).returning();
  return user;
}

export async function updateActivityEmails(
  db: Executor,
  userId: string,
  activityEmails: boolean,
): Promise<User | undefined> {
  const [user] = await db
    .update(users)
    .set({ activityEmails })
    .where(eq(users.id, userId))
    .returning();
  return user;
}

export async function findUserByIdForUpdate(db: Executor, id: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1).for('update');
  return user;
}

export async function updateUserNameAndPhone(
  db: Executor,
  userId: string,
  fields: { firstName: string; lastName: string; phoneNumber: string },
): Promise<User> {
  const [user] = await db.update(users).set(fields).where(eq(users.id, userId)).returning();
  if (!user) throw new Error(`User ${userId} was not updated`);
  return user;
}

/** An admin is created verified: there is no sign-up or email step for admins. */
export async function insertAdminUser(
  db: Executor,
  admin: NewUser & { country: string; phoneNumber: string },
): Promise<User> {
  const [created] = await db
    .insert(users)
    .values({ ...admin, role: 'admin', emailVerifiedAt: new Date() })
    .returning();
  if (!created) throw new Error('Admin was not inserted');
  return created;
}
