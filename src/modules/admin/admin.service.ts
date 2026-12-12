import type { Database } from '../../db/client.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import { toMoney } from '../../openapi/common.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import type { BeneficiariesService } from '../beneficiaries/beneficiaries.service.js';
import { toKycStatus } from '../kyc/kyc-status.js';
import { findKycVerification } from '../kyc/kyc.repository.js';
import { getLedgerAccountBalance } from '../ledger/ledger.repository.js';
import { findSalaryAccount } from '../salary-accounts/salary-accounts.repository.js';
import type { SplitRulesService } from '../split-rules/split-rules.service.js';
import { toExecutionDto } from '../splits/splits.dto.js';
import { findExecutionsBySalaryReceipts, listAllocations } from '../splits/splits.repository.js';
import type { SplitsService } from '../splits/splits.service.js';
import { COUNTRIES, isCountryCode } from '../users/countries.js';
import { toUserDto } from '../users/users.dto.js';
import { findUserByIdForUpdate, updateUserNameAndPhone } from '../users/users.repository.js';
import type { UserDto } from '../users/users.schemas.js';
import type { WalletsService } from '../wallets/wallets.service.js';
import type { AdminPayInsService } from './admin-pay-ins.service.js';
import { toAdminReceipt, toUserSummary } from './admin.dto.js';
import {
  countCustomers,
  findCustomer,
  findReceipt,
  listAuditEvents,
  listCustomers,
  listReceipts,
  sumSalaryReceipts,
} from './admin.repository.js';
import type {
  AdminOverviewDto,
  AdminSalaryReceiptDetailDto,
  AdminSalaryReceiptDto,
  AdminUserDetailDto,
  AdminUserSummaryDto,
  AuditEventDto,
  ListAuditEventsQuery,
  ListSalaryReceiptsQuery,
  UpdateAdminProfileInput,
} from './admin.schemas.js';

const RECENT = 20;

type Page<T, Key extends string> = Record<Key, T[]> & { total: number };

export interface AdminService {
  overview(): Promise<AdminOverviewDto>;
  listUsers(filter: {
    search?: string | undefined;
    limit: number;
    offset: number;
  }): Promise<Page<AdminUserSummaryDto, 'users'>>;
  /** Everything about one customer (FR-30/31). Recorded in the audit log. */
  getUser(
    adminUserId: string,
    userId: string,
    context: RequestContext,
  ): Promise<AdminUserDetailDto>;
  listReceipts(filter: ListSalaryReceiptsQuery): Promise<Page<AdminSalaryReceiptDto, 'receipts'>>;
  getReceipt(id: string): Promise<AdminSalaryReceiptDetailDto>;
  listAuditEvents(filter: ListAuditEventsQuery): Promise<Page<AuditEventDto, 'events'>>;
  /** FR-33: the admin's own name and phone number. */
  updateProfile(
    adminUserId: string,
    input: UpdateAdminProfileInput,
    context: RequestContext,
  ): Promise<UserDto>;
}

/**
 * The admin dashboard's reads (FR-30/31) and settings (FR-33). Callers are admins, checked by the
 * router; customer data comes from the same services the customer app uses, with account
 * numbers masked.
 */
export function createAdminService(deps: {
  db: Database;
  walletsService: Pick<WalletsService, 'list'>;
  beneficiariesService: Pick<BeneficiariesService, 'list'>;
  splitRulesService: Pick<SplitRulesService, 'list'>;
  splitsService: Pick<SplitsService, 'list'>;
  adminPayInsService: Pick<AdminPayInsService, 'list'>;
}): AdminService {
  const { db } = deps;

  async function salaryAccountOf(userId: string): Promise<AdminUserDetailDto['salaryAccount']> {
    const account = await findSalaryAccount(db, userId);
    if (!account) {
      return {
        status: 'not_requested',
        bankName: null,
        accountName: null,
        accountNumberLast4: null,
        balance: null,
      };
    }
    // Salary owed to the user is a credit (negative) on their salary ledger account.
    const balance = -(await getLedgerAccountBalance(db, account.ledgerAccountId));
    return {
      status: account.status,
      bankName: account.bankName,
      accountName: account.accountName,
      accountNumberLast4: account.accountNumber?.slice(-4) ?? null,
      balance: toMoney(balance, account.currency),
    };
  }

  return {
    async overview() {
      const users = await countCustomers(db);
      const totals = await sumSalaryReceipts(db);
      const byOrigin = (origin: string) =>
        totals
          .filter((row) => row.origin === origin)
          .map((row) => toMoney(row.amountMinor, row.currency));
      return {
        users: { ...users, unverified: users.total - users.verified },
        confirmedSalary: byOrigin('collection_account'),
        confirmedTestPayIns: byOrigin('admin_test'),
      };
    },

    async listUsers(filter) {
      const { rows, total } = await listCustomers(db, filter);
      return { users: rows.map(toUserSummary), total };
    },

    async getUser(adminUserId, userId, context) {
      const customer = await findCustomer(db, userId);
      if (!customer) throw new AppError('NOT_FOUND', 404, 'This user does not exist.');
      const { user } = customer;
      const country = isCountryCode(user.country) ? user.country : null;
      const [verification, salaryAccount, receipts, wallets, beneficiaries, rules, splits, payIns] =
        await Promise.all([
          findKycVerification(db, userId),
          salaryAccountOf(userId),
          listReceipts(db, { userId, limit: RECENT, offset: 0 }),
          deps.walletsService.list(userId),
          deps.beneficiariesService.list(userId),
          deps.splitRulesService.list(userId),
          deps.splitsService.list(userId, RECENT),
          deps.adminPayInsService.list({ userId, limit: RECENT, offset: 0 }),
        ]);
      await recordAuditEvent(db, {
        action: 'admin.user_viewed',
        actorUserId: adminUserId,
        context,
        subjectType: 'user',
        subjectId: userId,
      });
      return {
        user: { ...toUserSummary(customer), country, phoneNumber: user.phoneNumber },
        kyc: toKycStatus({ country, phoneNumber: user.phoneNumber }, verification),
        salaryAccount,
        salaryReceipts: receipts.rows.map(toAdminReceipt),
        wallets: wallets.wallets,
        beneficiaries: beneficiaries.map(({ accountNumber, ...beneficiary }) => ({
          ...beneficiary,
          accountNumberLast4: accountNumber.slice(-4),
        })),
        splitRules: rules,
        splits,
        payIns: payIns.payIns,
      };
    },

    async listReceipts(filter) {
      const { rows, total } = await listReceipts(db, filter);
      return { receipts: rows.map(toAdminReceipt), total };
    },

    async getReceipt(id) {
      const row = await findReceipt(db, id);
      if (!row) throw new AppError('NOT_FOUND', 404, 'This salary payment does not exist.');
      const [execution] = await findExecutionsBySalaryReceipts(db, [id]);
      return {
        ...toAdminReceipt(row),
        // A test pay-in's provider reference is its admin pay-in id.
        adminPayInId: row.receipt.origin === 'admin_test' ? row.receipt.providerReference : null,
        split: execution
          ? toExecutionDto(execution, await listAllocations(db, [execution.id]))
          : null,
      };
    },

    async listAuditEvents(filter) {
      const { rows, total } = await listAuditEvents(db, filter);
      return {
        total,
        events: rows.map(({ event, actor }) => ({
          id: event.id,
          occurredAt: event.occurredAt.toISOString(),
          action: event.action,
          actor: actor && {
            id: actor.id,
            firstName: actor.firstName,
            lastName: actor.lastName,
            email: actor.email,
            role: actor.role,
          },
          subjectType: event.subjectType,
          subjectId: event.subjectId,
          ip: event.ip,
          userAgent: event.userAgent,
          metadata: event.metadata,
        })),
      };
    },

    async updateProfile(adminUserId, input, context) {
      return db.transaction(async (tx) => {
        const admin = await findUserByIdForUpdate(tx, adminUserId);
        if (!admin) throw unauthenticated();
        const country = isCountryCode(admin.country) ? admin.country : 'NG';
        const phoneNumber = COUNTRIES[country].normalizePhone(input.phoneNumber);
        if (!phoneNumber) {
          throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
            phoneNumber: 'Enter a valid mobile number.',
          });
        }
        const updated = await updateUserNameAndPhone(tx, adminUserId, { ...input, phoneNumber });
        await recordAuditEvent(tx, {
          action: 'admin.profile_updated',
          actorUserId: adminUserId,
          context,
          subjectType: 'user',
          subjectId: adminUserId,
          metadata: {
            changed: (['firstName', 'lastName', 'phoneNumber'] as const).filter(
              (field) => admin[field] !== updated[field],
            ),
          },
        });
        return toUserDto(updated);
      });
    },
  };
}
