import { describe, expect, it } from 'vitest';
import type { KycVerification } from '../../src/db/schema/index.js';
import { toKycStatus } from '../../src/modules/kyc/kyc-status.js';
import { submitIdentityBody, submitLivenessBody } from '../../src/modules/kyc/kyc.schemas.js';
import { COUNTRIES } from '../../src/modules/users/countries.js';
import { updateProfileBody } from '../../src/modules/users/users.schemas.js';

describe('Nigerian phone numbers', () => {
  it.each([
    ['08031234567', '+2348031234567'],
    ['+2348031234567', '+2348031234567'],
    ['2347011234567', '+2347011234567'],
    ['0903 123 4567', '+2349031234567'],
    ['(0810)-123-4567', '+2348101234567'],
    ['+234 0803 123 4567', '+2348031234567'],
  ])('normalizes %s to E.164', (input, expected) => {
    expect(COUNTRIES.NG.normalizePhone(input)).toBe(expected);
  });

  it.each(['0803123456', '080312345678', '06031234567', '08231234567', '+448031234567', 'abc'])(
    'rejects %s',
    (input) => {
      expect(COUNTRIES.NG.normalizePhone(input)).toBeNull();
    },
  );

  it('reports an invalid number on the phone field', () => {
    const result = updateProfileBody.safeParse({ country: 'NG', phoneNumber: '12345' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['phoneNumber']);
  });

  it('rejects unsupported countries and unknown keys', () => {
    expect(updateProfileBody.safeParse({ country: 'GH', phoneNumber: '08031234567' }).success).toBe(
      false,
    );
    expect(
      updateProfileBody.safeParse({ country: 'NG', phoneNumber: '08031234567', role: 'admin' })
        .success,
    ).toBe(false);
  });
});

describe('identity numbers', () => {
  it('accept exactly 11 digits', () => {
    expect(submitIdentityBody.parse({ idType: 'bvn', idNumber: ' 54651333604 ' })).toEqual({
      idType: 'bvn',
      idNumber: '54651333604',
    });
    for (const idNumber of ['5465133360', '546513336041', '5465133360a']) {
      expect(submitIdentityBody.safeParse({ idType: 'nin', idNumber }).success).toBe(false);
    }
  });
});

describe('selfies', () => {
  const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]).toString('base64');

  it('accept a JPEG data URL and return bare base64', () => {
    expect(submitLivenessBody.parse({ selfie: `data:image/jpeg;base64,${jpegBase64}` })).toEqual({
      selfie: jpegBase64,
    });
  });

  it.each([
    ['a PNG', `data:image/png;base64,${jpegBase64}`],
    ['bare base64', jpegBase64],
    ['non-JPEG bytes', `data:image/jpeg;base64,${Buffer.from('hello').toString('base64')}`],
    ['invalid base64', 'data:image/jpeg;base64,!!!'],
    ['an oversized photo', `data:image/jpeg;base64,${'A'.repeat(700_000)}`],
  ])('reject %s', (_case, selfie) => {
    expect(submitLivenessBody.safeParse({ selfie }).success).toBe(false);
  });
});

describe('KYC status', () => {
  const profile = { country: 'NG' as const, phoneNumber: '+2348031234567' };
  const at = new Date('2026-12-10T10:00:00Z');
  const row = (overrides: Partial<KycVerification>): KycVerification => ({
    userId: '00000000-0000-0000-0000-000000000001',
    country: 'NG',
    provider: 'prembly',
    status: 'in_progress',
    idType: null,
    idLast4: null,
    identityReference: null,
    identityVerifiedAt: null,
    livenessReference: null,
    livenessVerifiedAt: null,
    lastFailure: null,
    approvedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });

  it('starts at the profile step', () => {
    expect(toKycStatus({ country: null, phoneNumber: null }, undefined)).toMatchObject({
      status: 'not_started',
      nextStep: 'profile',
      identityNumberTypes: [],
    });
  });

  it('moves to identity once the profile is set', () => {
    expect(toKycStatus(profile, undefined)).toMatchObject({
      status: 'not_started',
      nextStep: 'identity',
      identityNumberTypes: ['bvn', 'nin'],
    });
  });

  it('keeps a failed identity check as action required', () => {
    const status = toKycStatus(
      profile,
      row({ status: 'action_required', lastFailure: 'identity_not_verified' }),
    );
    expect(status).toMatchObject({ nextStep: 'identity', failure: 'identity_not_verified' });
  });

  it('masks the verified number and asks for liveness', () => {
    const status = toKycStatus(
      profile,
      row({ idType: 'bvn', idLast4: '3604', identityVerifiedAt: at }),
    );
    expect(status).toMatchObject({
      nextStep: 'liveness',
      failure: null,
      identity: { type: 'bvn', maskedNumber: '*******3604', verifiedAt: at.toISOString() },
    });
  });

  it('has no next step once approved', () => {
    const status = toKycStatus(
      profile,
      row({
        status: 'approved',
        idType: 'nin',
        idLast4: '8901',
        identityVerifiedAt: at,
        livenessVerifiedAt: at,
        approvedAt: at,
      }),
    );
    expect(status).toMatchObject({ status: 'approved', nextStep: null, failure: null });
  });
});
