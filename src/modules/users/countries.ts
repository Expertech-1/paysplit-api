import type { IdentityNumberType } from '../../ports/verification-provider.js';

/** ISO 3166-1 alpha-2 codes of the countries PaySplit onboards. */
export const COUNTRY_CODES = ['NG'] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

export function isCountryCode(value: string | null): value is CountryCode {
  return (COUNTRY_CODES as readonly (string | null)[]).includes(value);
}

interface CountryRules {
  /** Turns what a user typed into E.164, or null when it is not a valid number there. */
  normalizePhone(input: string): string | null;
  /** Identity numbers accepted for KYC; the user picks one. */
  identityNumberTypes: readonly IdentityNumberType[];
  /** ISO 4217 currency of salary accounts in this country. */
  currency: string;
}

// Nigerian mobile numbers: 0 or +234 (people often keep the 0 after it), then 7, 8 or 9,
// then 0 or 1, then eight digits.
const NIGERIAN_MOBILE = /^(?:\+?2340?|0)([789][01]\d{8})$/;

export const COUNTRIES: Record<CountryCode, CountryRules> = {
  NG: {
    normalizePhone(input) {
      const match = NIGERIAN_MOBILE.exec(input.replace(/[\s()-]/g, ''));
      return match ? `+234${match[1]}` : null;
    },
    identityNumberTypes: ['bvn', 'nin'],
    currency: 'NGN',
  },
};
