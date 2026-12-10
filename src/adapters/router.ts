import type { VerificationProvider } from '../ports/verification-provider.js';
import type { CountryCode } from '../modules/users/countries.js';

/** Picks the verification provider for a user's country. */
export interface VerificationRouter {
  /** Undefined when no provider is configured for the country. */
  providerFor(country: CountryCode): VerificationProvider | undefined;
}

export function createVerificationRouter(
  providers: Partial<Record<CountryCode, VerificationProvider>>,
): VerificationRouter {
  return { providerFor: (country) => providers[country] };
}
