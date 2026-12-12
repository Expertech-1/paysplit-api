import type { Database } from '../../db/client.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, emailNotVerified, unauthenticated } from '../../lib/errors.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import { findKycVerification } from '../kyc/kyc.repository.js';
import { toUserDto } from './users.dto.js';
import {
  findUserById,
  findUserByIdForUpdate,
  updateActivityEmails,
  updateUserProfile,
} from './users.repository.js';
import type { NotificationsInput, ProfileInput, UserDto } from './users.schemas.js';

export interface UsersService {
  getMe(userId: string): Promise<UserDto>;
  updateProfile(userId: string, profile: ProfileInput, context: RequestContext): Promise<UserDto>;
  updateNotifications(
    userId: string,
    input: NotificationsInput,
    context: RequestContext,
  ): Promise<UserDto>;
}

export function createUsersService({ db }: { db: Database }): UsersService {
  return {
    async getMe(userId) {
      const user = await findUserById(db, userId);
      if (!user) throw unauthenticated();
      return toUserDto(user);
    },

    async updateProfile(userId, profile, context) {
      return db.transaction(async (tx) => {
        const user = await findUserByIdForUpdate(tx, userId);
        if (!user) throw unauthenticated();
        if (!user.emailVerifiedAt) throw emailNotVerified();
        // KYC runs against the country's provider and rules, so it cannot move mid-way.
        if (user.country !== profile.country && (await findKycVerification(tx, userId))) {
          throw new AppError(
            'COUNTRY_LOCKED',
            409,
            'Your country cannot change after identity verification has started.',
          );
        }
        const updated = await updateUserProfile(tx, userId, profile);
        if (!updated) throw unauthenticated();
        await recordAuditEvent(tx, {
          action: 'profile.updated',
          actorUserId: userId,
          context,
          subjectType: 'user',
          subjectId: userId,
          metadata: { country: profile.country, countryChanged: user.country !== profile.country },
        });
        return toUserDto(updated);
      });
    },

    async updateNotifications(userId, { activityEmails }, context) {
      return db.transaction(async (tx) => {
        const user = await findUserByIdForUpdate(tx, userId);
        if (!user) throw unauthenticated();
        if (!user.emailVerifiedAt) throw emailNotVerified();
        if (user.activityEmails === activityEmails) return toUserDto(user);
        const updated = await updateActivityEmails(tx, userId, activityEmails);
        if (!updated) throw unauthenticated();
        await recordAuditEvent(tx, {
          action: 'notifications.updated',
          actorUserId: userId,
          context,
          subjectType: 'user',
          subjectId: userId,
          metadata: { activityEmails },
        });
        return toUserDto(updated);
      });
    },
  };
}
