export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_NOT_VERIFIED'
  | 'INVALID_TOKEN'
  | 'PROFILE_INCOMPLETE'
  | 'COUNTRY_LOCKED'
  | 'KYC_STEP_NOT_ALLOWED'
  | 'KYC_REQUIRED'
  | 'VERIFICATION_UNAVAILABLE'
  | 'PAYMENTS_UNAVAILABLE'
  | 'ACCOUNT_NOT_FOUND'
  | 'BENEFICIARY_EXISTS'
  | 'WALLET_NOT_EMPTY'
  | 'SPLIT_RULE_EXISTS'
  | 'SALARY_ACCOUNT_REQUIRED'
  | 'NO_ACTIVE_RULES'
  | 'NOTHING_TO_SPLIT'
  | 'PAY_IN_NOT_ALLOWED'
  | 'TEST_PAY_INS_UNAVAILABLE'
  | 'RECEIPT_UNAVAILABLE'
  | 'INTERNAL_ERROR';

/** Field path (e.g. "email") mapped to a human readable message. */
export type FieldErrors = Record<string, string>;

/** An expected failure with a stable code the client can branch on. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly fields?: FieldErrors,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const unauthenticated = () =>
  new AppError('UNAUTHENTICATED', 401, 'Authentication is required.');

export const forbidden = () =>
  new AppError('FORBIDDEN', 403, 'You do not have access to this page.');

export const emailNotVerified = () =>
  new AppError('EMAIL_NOT_VERIFIED', 403, 'Verify your email address first.');
