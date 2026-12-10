import type { UserRole } from '../db/schema/users.js';

declare global {
  namespace Express {
    interface Request {
      /** The browser's IP, set for every request by createClientIpResolver. */
      clientIp?: string;
      /** Set by requireAuth after the access token and its session are verified. */
      auth?: {
        userId: string;
        sessionId: string;
        role: UserRole;
      };
    }
  }
}

export {};
