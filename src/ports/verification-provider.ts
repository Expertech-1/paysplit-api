/** Identity numbers PaySplit can verify. Each country lists the ones it accepts. */
export type IdentityNumberType = 'bvn' | 'nin';

export interface IdentityCheck {
  type: IdentityNumberType;
  /** The full number. Adapters send it to the provider and never keep or log it. */
  number: string;
}

/**
 * A provider's verdict on one check. `reference` is the provider's id for the check, kept for
 * support and reconciliation.
 */
export type CheckResult =
  | { outcome: 'verified'; reference: string | null }
  | { outcome: 'not_verified'; reference: string | null };

/**
 * Identity verification (KYC) for one region. Adapters map their provider's answers onto
 * CheckResult and throw VerificationUnavailableError when there is no verdict (outage, timeout,
 * provider account problem), so a failure on our side is never recorded against the user.
 */
export interface VerificationProvider {
  readonly name: string;
  verifyIdentity(check: IdentityCheck): Promise<CheckResult>;
  /** Passive liveness on one selfie: is this a live person in front of the camera? */
  checkLiveness(selfieJpegBase64: string): Promise<CheckResult>;
}

export class VerificationUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'VerificationUnavailableError';
  }
}
