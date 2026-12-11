import { z } from 'zod';
import type { ZodOpenApiResponsesObject } from 'zod-openapi';

export const errorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().meta({ examples: ['VALIDATION_ERROR'] }),
      message: z.string(),
      fields: z.record(z.string(), z.string()).optional(),
    }),
  })
  .meta({ id: 'ErrorResponse' });

const errorDescriptions = {
  400: 'Invalid input or token',
  401: 'Not authenticated or invalid credentials',
  403: 'Not allowed',
  404: 'Not found',
  413: 'Request body too large',
  409: 'Conflicts with the current state',
  422: 'Well formed, but the bank has no such account',
  429: 'Too many requests',
  503: 'A provider is temporarily unavailable; nothing was saved',
} as const;

export function errorResponses(
  ...statuses: (keyof typeof errorDescriptions)[]
): ZodOpenApiResponsesObject {
  return Object.fromEntries(
    statuses.map((status) => [
      String(status),
      {
        description: errorDescriptions[status],
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    ]),
  );
}

export const bearerAuth = [{ bearerAuth: [] }];

export function jsonBody(schema: z.ZodType) {
  return { required: true, content: { 'application/json': { schema } } };
}

export function jsonResponse(description: string, schema: z.ZodType) {
  return { description, content: { 'application/json': { schema } } };
}

/** Money on the wire: integer minor units (kobo) as a string, so no client parses it as a float. */
export const moneySchema = z
  .object({
    amountMinor: z
      .string()
      .regex(/^-?\d+$/)
      .meta({ examples: ['25000000'] }),
    currency: z
      .string()
      .length(3)
      .meta({ examples: ['NGN'] }),
  })
  .meta({ id: 'Money' });

export function toMoney(amountMinor: bigint, currency: string): z.infer<typeof moneySchema> {
  return { amountMinor: amountMinor.toString(), currency };
}
