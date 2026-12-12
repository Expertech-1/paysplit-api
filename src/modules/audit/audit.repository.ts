import type { Executor } from '../../db/client.js';
import { auditEvents } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';

export type AuditAction =
  | 'auth.registered'
  | 'auth.email_verified'
  | 'auth.login_succeeded'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.refresh_token_reused'
  | 'auth.password_reset_requested'
  | 'auth.password_reset'
  | 'auth.password_changed'
  | 'profile.updated'
  | 'notifications.updated'
  | 'kyc.identity_verified'
  | 'kyc.identity_failed'
  | 'kyc.liveness_failed'
  | 'kyc.approved'
  | 'salary_account.requested'
  | 'salary_account.activated'
  | 'salary_account.failed'
  | 'salary.received'
  | 'beneficiary.created'
  | 'beneficiary.updated'
  | 'beneficiary.deleted'
  | 'wallet.created'
  | 'wallet.updated'
  | 'wallet.deleted'
  | 'wallet.withdrawn'
  | 'split_rule.created'
  | 'split_rule.updated'
  | 'split_rule.activated'
  | 'split_rule.paused'
  | 'split_rule.deleted'
  | 'split.executed'
  | 'transfer.succeeded'
  | 'transfer.failed'
  | 'transfer.reversed'
  | 'admin.seeded'
  | 'admin.profile_updated'
  | 'admin.user_viewed'
  | 'admin.pay_in_started'
  | 'admin.pay_in_failed'
  | 'admin.pay_in_confirmed';

export interface AuditEvent {
  action: AuditAction;
  actorUserId: string | null;
  context: RequestContext;
  subjectType?: string;
  subjectId?: string;
  metadata?: Record<string, unknown>;
}

export async function recordAuditEvent(db: Executor, event: AuditEvent): Promise<void> {
  await db.insert(auditEvents).values({
    action: event.action,
    actorUserId: event.actorUserId,
    subjectType: event.subjectType ?? null,
    subjectId: event.subjectId ?? null,
    ip: event.context.ip,
    userAgent: event.context.userAgent,
    metadata: event.metadata ?? {},
  });
}
