import { z } from 'zod';
import {
  VerificationUnavailableError,
  type CheckResult,
  type IdentityNumberType,
  type VerificationProvider,
} from '../../ports/verification-provider.js';

export interface PremblyConfig {
  baseUrl: string;
  apiKey: string;
  /** Sent as app-id only when the account has one. */
  appId?: string | undefined;
}

const REQUEST_TIMEOUT_MS = 20_000;

// Prembly IdentityPass (https://docs.prembly.com). Sandbox and live share one base URL; the
// key decides the environment.
const IDENTITY_PATHS: Record<IdentityNumberType, string> = {
  bvn: '/identitypass/verification/bvn_validation',
  nin: '/identitypass/verification/vnin-basic',
};
const LIVENESS_PATH = '/identitypass/verification/biometrics/face/liveliness_check';

const SUCCESS = '00';
/** response_code "01" is "record not found": a verdict on the number, not an outage. */
const RECORD_NOT_FOUND = '01';

/**
 * Only the fields that decide the outcome are read. The rest of the body (names, birth date,
 * phone, photo) is personal data PaySplit does not need, so it is dropped unparsed.
 */
const premblyResponse = z.object({
  status: z.boolean(),
  response_code: z.string().optional(),
  verification: z
    .object({
      status: z.string().optional(),
      reference: z.string().optional(),
    })
    .optional(),
});

type PremblyResponse = z.infer<typeof premblyResponse>;

export function createPremblyVerificationProvider(config: PremblyConfig): VerificationProvider {
  async function post(path: string, body: Record<string, string>): Promise<PremblyResponse> {
    let response: Response;
    try {
      response = await fetch(new URL(path, config.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': config.apiKey,
          ...(config.appId && { 'app-id': config.appId }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new VerificationUnavailableError('Prembly request failed', { cause: error });
    }
    // Bodies can echo the identity number, so errors carry only the status.
    const parsed = premblyResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new VerificationUnavailableError(
        `Prembly returned an unreadable response with HTTP ${response.status}`,
      );
    }
    return parsed.data;
  }

  return {
    name: 'prembly',

    async verifyIdentity(check) {
      return toCheckResult(await post(IDENTITY_PATHS[check.type], { number: check.number }));
    },

    async checkLiveness(selfieJpegBase64) {
      return toCheckResult(await post(LIVENESS_PATH, { image: selfieJpegBase64 }));
    },
  };
}

/**
 * A verdict needs response_code 00 (VERIFIED passes, NOT-VERIFIED fails) or 01 "record not
 * found" (fails). Anything else (02 service unavailable, 03 empty wallet, PENDING, auth errors)
 * has no verdict, so it is never recorded against the user.
 */
export function toCheckResult(body: PremblyResponse): CheckResult {
  const reference = body.verification?.reference ?? null;
  const verificationStatus = body.verification?.status;
  if (body.response_code === SUCCESS) {
    if (body.status && verificationStatus === 'VERIFIED') return { outcome: 'verified', reference };
    if (verificationStatus === 'NOT-VERIFIED') return { outcome: 'not_verified', reference };
  }
  if (body.response_code === RECORD_NOT_FOUND) return { outcome: 'not_verified', reference };
  throw new VerificationUnavailableError(
    `Prembly gave no verdict (response_code ${body.response_code ?? 'none'}, verification ${verificationStatus ?? 'none'})`,
  );
}
