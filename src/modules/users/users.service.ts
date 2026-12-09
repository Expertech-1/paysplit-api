import type { Database } from '../../db/client.js';
import { unauthenticated } from '../../lib/errors.js';
import { toUserDto } from './users.dto.js';
import { findUserById } from './users.repository.js';
import type { UserDto } from './users.schemas.js';

export interface UsersService {
  getMe(userId: string): Promise<UserDto>;
}

export function createUsersService({ db }: { db: Database }): UsersService {
  return {
    async getMe(userId) {
      const user = await findUserById(db, userId);
      if (!user) throw unauthenticated();
      return toUserDto(user);
    },
  };
}
