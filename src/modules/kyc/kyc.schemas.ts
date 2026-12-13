import { z } from 'zod';
import { countryCode } from '../users/users.schemas.js';

export const identityNumberType = z.enum(['bvn', 'nin']).meta({ id: 'IdentityNumberType' });

export const kycStatusSchema = z
  .object({
    status: z
      .enum(['not_started', 'in_progress', 'action_required', 'approved'])
      .meta({ description: 'Overall KYC status. Only approved unlocks financial actions.' }),
    nextStep: z
      .enum(['profile', 'identity', 'liveness'])
      .nullable()
      .meta({ description: 'What the user does next; null once approved.' }),
    country: countryCode.nullable(),
    identityNumberTypes: z
      .array(identityNumberType)
      .meta({ description: "Identity numbers accepted in the user's country." }),
    identity: z
      .object({
        type: identityNumberType,
        maskedNumber: z.string().meta({ examples: ['*******3604'] }),
        verifiedAt: z.iso.datetime(),
      })
      .nullable(),
    livenessVerifiedAt: z.iso.datetime().nullable(),
    failure: z
      .enum(['identity_not_verified', 'liveness_failed'])
      .nullable()
      .meta({ description: 'Why the last check failed, when status is action_required.' }),
    approvedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'KycStatus' });

export type KycStatusDto = z.infer<typeof kycStatusSchema>;

export const elevenDigits = z
  .string()
  .trim()
  .regex(/^\d{11}$/, { error: 'Enter the 11-digit number.' });

export const submitIdentityBody = z
  .object({ idType: identityNumberType, idNumber: elevenDigits })
  .strict()
  .meta({ id: 'SubmitIdentityRequest' });

export type IdentityInput = z.output<typeof submitIdentityBody>;

const JPEG_DATA_URL_PREFIX = 'data:image/jpeg;base64,';
// A 640 px selfie at JPEG quality 0.85 is well under this.
export const MAX_SELFIE_BYTES = 512 * 1024;
const MAX_SELFIE_BASE64_LENGTH = Math.ceil(MAX_SELFIE_BYTES / 3) * 4;
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

/** A selfie as a JPEG data URL, returned as bare base64 for the provider. */
const selfie = z
  .string()
  .max(JPEG_DATA_URL_PREFIX.length + MAX_SELFIE_BASE64_LENGTH, {
    error: 'The photo is too large.',
  })
  .refine((value) => value.startsWith(JPEG_DATA_URL_PREFIX), {
    error: 'Send the photo as a JPEG data URL.',
  })
  .transform((value) => value.slice(JPEG_DATA_URL_PREFIX.length))
  .refine(isJpegBase64, { error: 'The photo is not a valid JPEG image.' })
  .meta({ description: 'JPEG data URL (data:image/jpeg;base64,...), at most 512 KiB.' });

function isJpegBase64(value: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return JPEG_MAGIC.every((byte, index) => bytes[index] === byte);
}

export const submitLivenessBody = z
  .object({ selfie })
  .strict()
  .meta({ id: 'SubmitLivenessRequest' });
