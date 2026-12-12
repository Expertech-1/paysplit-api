import type { User } from '../../db/schema/index.js';
import { isCountryCode } from './countries.js';
import type { UserDto } from './users.schemas.js';

export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerifiedAt !== null,
    country: isCountryCode(user.country) ? user.country : null,
    phoneNumber: user.phoneNumber,
    activityEmails: user.activityEmails,
  };
}
