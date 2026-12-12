import { z } from 'zod';
import { COUNTRIES, COUNTRY_CODES } from './countries.js';

export const countryCode = z.enum(COUNTRY_CODES).meta({ id: 'CountryCode' });

export const userSchema = z
  .object({
    id: z.uuid(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.email(),
    role: z.enum(['user', 'admin']),
    emailVerified: z.boolean(),
    country: countryCode.nullable(),
    phoneNumber: z.string().nullable().meta({ description: 'E.164, e.g. +2348031234567' }),
    activityEmails: z.boolean().meta({
      description:
        'Whether salary-received and transfer-sent emails are sent. Failed-transfer, account and security emails are always sent.',
    }),
  })
  .meta({ id: 'User' });

export type UserDto = z.infer<typeof userSchema>;

/** Phone numbers are checked against the chosen country's format and returned in E.164. */
export const updateProfileBody = z
  .object({
    country: countryCode,
    phoneNumber: z.string().trim().min(1, { error: 'Required.' }).max(32),
  })
  .strict()
  .transform((profile, ctx) => {
    const phoneNumber = COUNTRIES[profile.country].normalizePhone(profile.phoneNumber);
    if (!phoneNumber) {
      ctx.addIssue({
        code: 'custom',
        path: ['phoneNumber'],
        message: 'Enter a valid mobile number for this country.',
      });
      return z.NEVER;
    }
    return { country: profile.country, phoneNumber };
  })
  .meta({ id: 'UpdateProfileRequest' });

export type ProfileInput = z.output<typeof updateProfileBody>;

export const updateNotificationsBody = z
  .object({ activityEmails: z.boolean() })
  .strict()
  .meta({ id: 'UpdateNotificationsRequest' });

export type NotificationsInput = z.output<typeof updateNotificationsBody>;
