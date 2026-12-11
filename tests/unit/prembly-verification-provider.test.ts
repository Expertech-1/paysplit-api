import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPremblyVerificationProvider } from '../../src/adapters/prembly/prembly-verification-provider.js';
import { VerificationUnavailableError } from '../../src/ports/verification-provider.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/prembly/${name}.json`, import.meta.url), 'utf8'));

const provider = createPremblyVerificationProvider({
  baseUrl: 'https://api.prembly.com',
  apiKey: 'sandbox-key',
  appId: 'sandbox-app',
});

function respondWith(body: unknown, status = 200) {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentRequest(fetchMock: ReturnType<typeof respondWith>) {
  const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
  return { url: url.toString(), init, body: JSON.parse(init.body as string) as unknown };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Prembly identity checks', () => {
  it('sends a BVN to the BVN endpoint with both credentials', async () => {
    const fetchMock = respondWith(fixture('bvn-verified'));
    const result = await provider.verifyIdentity({ type: 'bvn', number: '54651333604' });

    expect(result).toEqual({
      outcome: 'verified',
      reference: 'c14d243e9-15dd-42f5-852b-89e4a644e90b',
    });
    const { url, init, body } = sentRequest(fetchMock);
    expect(url).toBe('https://api.prembly.com/identitypass/verification/bvn_validation');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'x-api-key': 'sandbox-key', 'app-id': 'sandbox-app' });
    expect(body).toEqual({ number: '54651333604' });
  });

  it('sends only the secret key when the account has no app id', async () => {
    const fetchMock = respondWith(fixture('bvn-verified'));
    await createPremblyVerificationProvider({
      baseUrl: 'https://api.prembly.com',
      apiKey: 'sandbox-key',
    }).verifyIdentity({ type: 'bvn', number: '54651333604' });

    expect(sentRequest(fetchMock).init.headers).not.toHaveProperty('app-id');
  });

  it('sends a NIN to the NIN endpoint', async () => {
    const fetchMock = respondWith(fixture('nin-verified'));
    const result = await provider.verifyIdentity({ type: 'nin', number: '12345678901' });

    expect(result.outcome).toBe('verified');
    expect(sentRequest(fetchMock).url).toBe(
      'https://api.prembly.com/identitypass/verification/vnin-basic',
    );
  });

  it('treats "record not found" as a failed check', async () => {
    respondWith(fixture('record-not-found'), 404);
    await expect(provider.verifyIdentity({ type: 'bvn', number: '00000000000' })).resolves.toEqual({
      outcome: 'not_verified',
      reference: 'e5b0f2d1-9c8a-4b7e-a6d5-4c3b2a1f0e9d',
    });
  });

  it.each([
    ['service unavailable', fixture('service-unavailable'), 200],
    ['an empty wallet', fixture('insufficient-wallet'), 402],
    ['bad credentials', { status: false, message: 'Invalid API key' }, 401],
    [
      'an outage that also says NOT-VERIFIED',
      { status: false, response_code: '02', verification: { status: 'NOT-VERIFIED' } },
      200,
    ],
    ['an unreadable body', 'not json', 502],
  ])('has no verdict on %s', async (_case, body, status) => {
    respondWith(body, status);
    await expect(
      provider.verifyIdentity({ type: 'bvn', number: '54651333604' }),
    ).rejects.toBeInstanceOf(VerificationUnavailableError);
  });

  it('has no verdict when the network fails, without echoing the number', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );
    const error = await provider
      .verifyIdentity({ type: 'bvn', number: '54651333604' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VerificationUnavailableError);
    expect((error as Error).message).not.toContain('54651333604');
  });
});

describe('Prembly liveness', () => {
  it('sends the selfie and passes on VERIFIED', async () => {
    const fetchMock = respondWith(fixture('liveness-verified'));
    const result = await provider.checkLiveness('/9j/selfie');

    expect(result).toEqual({
      outcome: 'verified',
      reference: '067cbed9-acda-4d30-97c2-7f8e0c2ad687',
    });
    const { url, body } = sentRequest(fetchMock);
    expect(url).toBe(
      'https://api.prembly.com/identitypass/verification/biometrics/face/liveliness_check',
    );
    expect(body).toEqual({ image: '/9j/selfie' });
  });

  it('fails on NOT-VERIFIED', async () => {
    respondWith(fixture('liveness-not-verified'));
    await expect(provider.checkLiveness('/9j/selfie')).resolves.toMatchObject({
      outcome: 'not_verified',
    });
  });
});
