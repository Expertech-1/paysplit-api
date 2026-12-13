import type {
  AdminPayIn,
  KycStatus,
  SalaryAccountStatus,
  SalaryReceipt,
  User,
} from '../../db/schema/index.js';
import { toMoney } from '../../openapi/common.js';
import type {
  AdminPayInDto,
  AdminSalaryReceiptDto,
  AdminUserSummaryDto,
  PayInEligibilityDto,
} from './admin.schemas.js';

export function toPerson(user: User) {
  return { id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email };
}

/** FR-30/32: only a KYC-approved user with an active salary account can get a test pay-in. */
export function payInEligibility(
  kycStatus: KycStatus | null,
  salaryAccountStatus: SalaryAccountStatus | null,
): PayInEligibilityDto {
  if (kycStatus !== 'approved') return { eligible: false, reason: 'kyc_not_approved' };
  if (salaryAccountStatus !== 'active') {
    return { eligible: false, reason: 'salary_account_not_active' };
  }
  return { eligible: true, reason: null };
}

export function toUserSummary(row: {
  user: User;
  kycStatus: KycStatus | null;
  salaryAccountStatus: SalaryAccountStatus | null;
}): AdminUserSummaryDto {
  return {
    ...toPerson(row.user),
    emailVerified: row.user.emailVerifiedAt !== null,
    kycStatus: row.kycStatus ?? 'not_started',
    salaryAccountStatus: row.salaryAccountStatus ?? 'not_requested',
    payInEligibility: payInEligibility(row.kycStatus, row.salaryAccountStatus),
    createdAt: row.user.createdAt.toISOString(),
  };
}

export function toAdminReceipt(row: {
  receipt: SalaryReceipt;
  user: User;
  split: boolean;
}): AdminSalaryReceiptDto {
  const { receipt } = row;
  return {
    id: receipt.id,
    amount: toMoney(receipt.amountMinor, receipt.currency),
    senderName: receipt.senderName,
    senderBank: receipt.senderBank,
    narration: receipt.narration,
    paidAt: receipt.paidAt.toISOString(),
    origin: receipt.origin,
    user: toPerson(row.user),
    provider: receipt.provider,
    providerReference: receipt.providerReference,
    fee: toMoney(receipt.feeMinor, receipt.currency),
    splitStatus: row.split ? 'split' : 'not_split',
  };
}

/** The pay-in's own fields; the caller adds its split. */
export function toPayInFields(
  payIn: AdminPayIn,
  people: { user: User; admin: User },
  receipt: SalaryReceipt | undefined,
): Omit<AdminPayInDto, 'split'> {
  return {
    id: payIn.id,
    status: payIn.status,
    failureReason: payIn.failureReason,
    checkoutUrl: payIn.status === 'pending' ? payIn.checkoutUrl : null,
    user: toPerson(people.user),
    admin: {
      id: people.admin.id,
      firstName: people.admin.firstName,
      lastName: people.admin.lastName,
    },
    submitted: toMoney(payIn.amountMinor, payIn.currency),
    confirmed: receipt ? toMoney(receipt.amountMinor, receipt.currency) : null,
    salaryReceiptId: payIn.salaryReceiptId,
    createdAt: payIn.createdAt.toISOString(),
    confirmedAt: payIn.confirmedAt?.toISOString() ?? null,
  };
}
