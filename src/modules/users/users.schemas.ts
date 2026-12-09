import { z } from 'zod';

export const userSchema = z
  .object({
    id: z.uuid(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.email(),
    role: z.enum(['user', 'admin']),
    emailVerified: z.boolean(),
  })
  .meta({ id: 'User' });

export type UserDto = z.infer<typeof userSchema>;
