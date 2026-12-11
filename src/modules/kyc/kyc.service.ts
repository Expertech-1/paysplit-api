import * as Sentry from '@sentry/node';
import type { VerificationRouter } from '../../adapters/router.js';
import type { Database, Executor } from '../../db/client.js';
import type { KycFailure, KycVerification, User } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, emailNotVerified, unauthenticated } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import {
  VerificationUnavailableError,
  type CheckResult,
  type VerificationProvider,
} from '../../ports/verification-provider.js';
import { recordAuditEvent, type AuditAction } from '../audit/audit.repository.js';
import { enqueueEmail } from '../notifications/email-outbox.js';
import { COUNTRIES, isCountryCode, type CountryCode } from '../users/countries.js';
import { findUserById, findUserByIdForUpdate } from '../users/users.repository.js';
import { kycActionRequiredEmail, kycApprovedEmail } from './kyc.emails.js';
import {
  findKycVerification,
  findKycVerificationForUpdate,
  insertKycVerification,
  updateKycVerification,
  type KycChanges,
} from './kyc.repository.js';
import type { IdentityInput, KycStatusDto } from './kyc.schemas.js';
import { toKycStatus } from './kyc-status.js';

export interface KycService {
  getStatus(userId: string): Promise<KycStatusDto>;
  submitIdentity(
    userId: string,
    input: IdentityInput,
    context: RequestContext,
  ): Promise<KycStatusDto>;
  submitLiveness(
    userId: string,
    selfieJpegBase64: string,
    context: RequestContext,
  ): Promise<KycStatusDto>;
  /** FR-06: throws KYC_REQUIRED unless the user's KYC is approved. Call before any restricted action. */
  assertApproved(db: Executor, userId: string): Promise<void>;
}

interface Applicant {
  user: User;
  country: CountryCode;
}

/** What one check changes, and how it is audited and emailed. */
interface CheckOutcome {
  changes: KycChanges;
  audit: AuditAction;
  email: 'approved' | KycFailure | null;
  auditDetails?: Record<string, unknown>;
}

export function createKycService(deps: {
  db: Database;
  router: VerificationRouter;
  logger: Logger;
  webAppUrl: string;
  /** Runs in the transaction that approves KYC (opens the salary account). */
  onApproved: (tx: Executor, user: User) => Promise<void>;
}): KycService {
  const { db, router, logger, webAppUrl, onApproved } = deps;

  async function loadApplicant(userId: string): Promise<Applicant> {
    const user = await findUserById(db, userId);
    if (!user) throw unauthenticated();
    if (!user.emailVerifiedAt) throw emailNotVerified();
    if (!isCountryCode(user.country) || !user.phoneNumber) {
      throw new AppError(
        'PROFILE_INCOMPLETE',
        409,
        'Add your country and phone number before verifying your identity.',
      );
    }
    return { user, country: user.country };
  }

  function providerFor(country: CountryCode): VerificationProvider {
    const provider = router.providerFor(country);
    if (!provider) throw verificationUnavailable();
    return provider;
  }

  /** Calls the provider outside any transaction, turning an outage into a clear 503. */
  async function runCheck(check: () => Promise<CheckResult>, step: string): Promise<CheckResult> {
    try {
      return await check();
    } catch (error) {
      if (!(error instanceof VerificationUnavailableError)) throw error;
      // An empty provider wallet or bad keys look like this too, so it must reach Sentry.
      logger.error({ err: error, step }, 'Verification provider gave no verdict');
      Sentry.captureException(error);
      throw verificationUnavailable();
    }
  }

  /**
   * Saves a check's outcome with its audit event and email in one transaction. The user and
   * KYC rows are locked so a concurrent profile change or check cannot interleave, and a step
   * already completed by a concurrent request is left as it is.
   */
  async function saveOutcome(
    applicant: Applicant,
    provider: VerificationProvider,
    isStillDue: (current: KycVerification | undefined) => boolean,
    outcome: CheckOutcome,
    context: RequestContext,
  ): Promise<KycStatusDto> {
    return db.transaction(async (tx) => {
      const user = await findUserByIdForUpdate(tx, applicant.user.id);
      if (!user || user.country !== applicant.country) {
        throw new AppError('CONFLICT', 409, 'Your profile changed. Please try again.');
      }
      const current = await findKycVerificationForUpdate(tx, user.id);
      const profile = { country: applicant.country, phoneNumber: user.phoneNumber };
      if (!isStillDue(current)) return toKycStatus(profile, current);

      const saved = current
        ? await updateKycVerification(tx, user.id, outcome.changes)
        : await insertKycVerification(tx, {
            userId: user.id,
            country: applicant.country,
            provider: provider.name,
            status: 'in_progress',
            ...outcome.changes,
          });
      await recordAuditEvent(tx, {
        action: outcome.audit,
        actorUserId: user.id,
        context,
        subjectType: 'kyc_verification',
        subjectId: user.id,
        metadata: { ...auditMetadata(saved, provider.name), ...outcome.auditDetails },
      });
      if (saved.status === 'approved') await onApproved(tx, user);
      if (outcome.email === 'approved') {
        await enqueueEmail(tx, kycApprovedEmail(user, webAppUrl));
      } else if (outcome.email) {
        await enqueueEmail(tx, kycActionRequiredEmail(user, outcome.email, webAppUrl));
      }
      return toKycStatus(profile, saved);
    });
  }

  return {
    async getStatus(userId) {
      const user = await findUserById(db, userId);
      if (!user) throw unauthenticated();
      const country = isCountryCode(user.country) ? user.country : null;
      return toKycStatus(
        { country, phoneNumber: user.phoneNumber },
        await findKycVerification(db, userId),
      );
    },

    async submitIdentity(userId, input, context) {
      const applicant = await loadApplicant(userId);
      if (!COUNTRIES[applicant.country].identityNumberTypes.includes(input.idType)) {
        throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
          idType: 'This ID is not accepted in your country.',
        });
      }
      const identityIsDue = (row: KycVerification | undefined) => !row?.identityVerifiedAt;
      if (!identityIsDue(await findKycVerification(db, userId))) {
        throw stepNotAllowed('Your identity number is already verified.');
      }

      const provider = providerFor(applicant.country);
      const result = await runCheck(
        () => provider.verifyIdentity({ type: input.idType, number: input.idNumber }),
        'identity',
      );
      const outcome: CheckOutcome =
        result.outcome === 'verified'
          ? {
              changes: {
                status: 'in_progress',
                idType: input.idType,
                idLast4: input.idNumber.slice(-4),
                identityReference: result.reference,
                identityVerifiedAt: new Date(),
                lastFailure: null,
              },
              audit: 'kyc.identity_verified',
              email: null,
            }
          : {
              ...failed('identity_not_verified', 'kyc.identity_failed'),
              auditDetails: {
                attemptedIdType: input.idType,
                attemptedIdLast4: input.idNumber.slice(-4),
                attemptReference: result.reference,
              },
            };
      return saveOutcome(applicant, provider, identityIsDue, outcome, context);
    },

    async submitLiveness(userId, selfieJpegBase64, context) {
      const applicant = await loadApplicant(userId);
      const current = await findKycVerification(db, userId);
      const livenessIsDue = (row: KycVerification | undefined) =>
        Boolean(row?.identityVerifiedAt) && !row?.livenessVerifiedAt;
      if (!current?.identityVerifiedAt) {
        throw stepNotAllowed('Verify your identity number before the selfie check.');
      }
      if (!livenessIsDue(current)) throw stepNotAllowed('Your selfie check is already complete.');

      const provider = providerFor(applicant.country);
      const result = await runCheck(() => provider.checkLiveness(selfieJpegBase64), 'liveness');
      const now = new Date();
      const outcome: CheckOutcome =
        result.outcome === 'verified'
          ? {
              changes: {
                status: 'approved',
                livenessReference: result.reference,
                livenessVerifiedAt: now,
                approvedAt: now,
                lastFailure: null,
              },
              audit: 'kyc.approved',
              email: 'approved',
            }
          : {
              ...failed('liveness_failed', 'kyc.liveness_failed'),
              auditDetails: { attemptReference: result.reference },
            };
      return saveOutcome(applicant, provider, livenessIsDue, outcome, context);
    },

    assertApproved: assertKycApproved,
  };
}

/** FR-06: throws KYC_REQUIRED unless the user's KYC is approved. */
export async function assertKycApproved(executor: Executor, userId: string): Promise<void> {
  const verification = await findKycVerification(executor, userId);
  if (verification?.status !== 'approved') {
    throw new AppError(
      'KYC_REQUIRED',
      403,
      'Verify your identity to use this feature. Go to Verify identity to continue.',
    );
  }
}

function failed(failure: KycFailure, audit: AuditAction): CheckOutcome {
  return { changes: { status: 'action_required', lastFailure: failure }, audit, email: failure };
}

function auditMetadata(row: KycVerification, provider: string): Record<string, unknown> {
  return {
    provider,
    status: row.status,
    idType: row.idType,
    idLast4: row.idLast4,
    identityReference: row.identityReference,
    livenessReference: row.livenessReference,
    failure: row.lastFailure,
  };
}

function stepNotAllowed(message: string): AppError {
  return new AppError('KYC_STEP_NOT_ALLOWED', 409, message);
}

function verificationUnavailable(): AppError {
  return new AppError(
    'VERIFICATION_UNAVAILABLE',
    503,
    'Identity verification is temporarily unavailable. Nothing was saved; please try again in a few minutes.',
  );
}
