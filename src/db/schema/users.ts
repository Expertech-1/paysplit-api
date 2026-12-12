import { boolean, pgEnum, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';

export const userRole = pgEnum('user_role', ['user', 'admin']);

export const users = pgTable(
  'users',
  {
    id: id(),
    // Stored trimmed and lower-cased by the API, so the unique index is case-insensitive.
    email: text('email').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: userRole('role').notNull().default('user'),
    emailVerifiedAt: timestampTz('email_verified_at'),
    // Set at profile setup: ISO 3166-1 alpha-2 country and an E.164 phone number.
    country: text('country'),
    phoneNumber: text('phone_number'),
    // Salary-received and transfer-sent emails. Failed-transfer, account and security emails always go.
    activityEmails: boolean('activity_emails').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [uniqueIndex('users_email_key').on(table.email)],
);

export type User = typeof users.$inferSelect;
export type UserRole = (typeof userRole.enumValues)[number];
