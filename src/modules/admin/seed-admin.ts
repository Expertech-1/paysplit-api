import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { loadDatabaseEnv } from '../../config/env.js';
import { createDatabase, type Database } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { hashPassword } from '../../lib/passwords.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import { password, personName } from '../auth/auth.schemas.js';
import { COUNTRIES } from '../users/countries.js';
import { findUserByEmail } from '../users/users.repository.js';

/** The admin to create, from ADMIN_* environment variables. */
const adminSchema = z.object({
  ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email()),
  ADMIN_PASSWORD: password,
  ADMIN_FIRST_NAME: personName,
  ADMIN_LAST_NAME: personName,
  ADMIN_PHONE_NUMBER: z
    .string()
    .transform((value) => COUNTRIES.NG.normalizePhone(value))
    .pipe(z.string({ error: 'Use a Nigerian mobile number.' })),
});

export type SeedAdminOutcome = 'created' | 'already_admin';

/**
 * Creates the admin account (FR-29: admins are never self-registered). Idempotent: an existing
 * admin with the email is left as it is. Refuses an email a customer already uses, so a customer
 * account never turns into an admin by accident.
 */
export async function seedAdmin(
  db: Database,
  source: NodeJS.ProcessEnv,
): Promise<SeedAdminOutcome> {
  const admin = adminSchema.parse(source);
  return db.transaction(async (tx) => {
    const existing = await findUserByEmail(tx, admin.ADMIN_EMAIL);
    if (existing?.role === 'admin') return 'already_admin';
    if (existing) throw new Error('A customer account already uses this email');
    const [created] = await tx
      .insert(users)
      .values({
        email: admin.ADMIN_EMAIL,
        firstName: admin.ADMIN_FIRST_NAME,
        lastName: admin.ADMIN_LAST_NAME,
        passwordHash: await hashPassword(admin.ADMIN_PASSWORD),
        role: 'admin',
        emailVerifiedAt: new Date(),
        country: 'NG',
        phoneNumber: admin.ADMIN_PHONE_NUMBER,
      })
      .returning();
    if (!created) throw new Error('Admin was not inserted');
    await recordAuditEvent(tx, {
      action: 'admin.seeded',
      actorUserId: null,
      context: { ip: null, userAgent: null },
      subjectType: 'user',
      subjectId: created.id,
    });
    return 'created';
  });
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  const { db, pool } = createDatabase({ ...loadDatabaseEnv(), DATABASE_POOL_MAX: 1 });
  try {
    const outcome = await seedAdmin(db, process.env);
    process.stdout.write(
      outcome === 'created'
        ? 'Admin created.\n'
        : 'An admin with this email exists; nothing changed.\n',
    );
  } finally {
    await pool.end();
  }
}
