import {
  VerificationUnavailableError,
  type CheckResult,
  type IdentityCheck,
  type VerificationProvider,
} from '../../src/ports/verification-provider.js';

type Scripted = CheckResult | 'unavailable';

/** A VerificationProvider whose next answers each test sets, recording what it was sent. */
export class FakeVerificationProvider implements VerificationProvider {
  readonly name = 'fake';
  identityResult: Scripted = { outcome: 'verified', reference: 'identity-ref' };
  livenessResult: Scripted = { outcome: 'verified', reference: 'liveness-ref' };
  readonly identityChecks: IdentityCheck[] = [];
  readonly selfies: string[] = [];

  verifyIdentity(check: IdentityCheck): Promise<CheckResult> {
    this.identityChecks.push(check);
    return answer(this.identityResult);
  }

  checkLiveness(selfieJpegBase64: string): Promise<CheckResult> {
    this.selfies.push(selfieJpegBase64);
    return answer(this.livenessResult);
  }

  reset(): void {
    this.identityResult = { outcome: 'verified', reference: 'identity-ref' };
    this.livenessResult = { outcome: 'verified', reference: 'liveness-ref' };
    this.identityChecks.length = 0;
    this.selfies.length = 0;
  }
}

function answer(result: Scripted): Promise<CheckResult> {
  return result === 'unavailable'
    ? Promise.reject(new VerificationUnavailableError('fake outage'))
    : Promise.resolve(result);
}
