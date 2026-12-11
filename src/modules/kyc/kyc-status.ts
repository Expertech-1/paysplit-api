import type { KycVerification } from '../../db/schema/index.js';
import { COUNTRIES, type CountryCode } from '../users/countries.js';
import type { KycStatusDto } from './kyc.schemas.js';

export interface KycProfile {
  country: CountryCode | null;
  phoneNumber: string | null;
}

/** The user's KYC as the API reports it, from their profile and saved checks. */
export function toKycStatus(
  profile: KycProfile,
  verification: KycVerification | undefined,
): KycStatusDto {
  return {
    status: verification?.status ?? 'not_started',
    nextStep: nextStep(profile, verification),
    country: profile.country,
    identityNumberTypes: profile.country ? [...COUNTRIES[profile.country].identityNumberTypes] : [],
    identity:
      verification?.idType && verification.idLast4 && verification.identityVerifiedAt
        ? {
            type: verification.idType,
            maskedNumber: maskIdentityNumber(verification.idLast4),
            verifiedAt: verification.identityVerifiedAt.toISOString(),
          }
        : null,
    livenessVerifiedAt: verification?.livenessVerifiedAt?.toISOString() ?? null,
    failure: verification?.status === 'action_required' ? verification.lastFailure : null,
    approvedAt: verification?.approvedAt?.toISOString() ?? null,
  };
}

function nextStep(
  profile: KycProfile,
  verification: KycVerification | undefined,
): KycStatusDto['nextStep'] {
  if (!profile.country || !profile.phoneNumber) return 'profile';
  if (!verification?.identityVerifiedAt) return 'identity';
  if (!verification.livenessVerifiedAt) return 'liveness';
  return null;
}

const IDENTITY_NUMBER_LENGTH = 11;

export function maskIdentityNumber(last4: string): string {
  return last4.padStart(IDENTITY_NUMBER_LENGTH, '*');
}
