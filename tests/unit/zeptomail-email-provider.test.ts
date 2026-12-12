import { afterEach, describe, expect, it, vi } from 'vitest';
import { createZeptomailEmailProvider } from '../../src/adapters/zeptomail/zeptomail-email-provider.js';

const provider = createZeptomailEmailProvider({
  token: 'send-mail-token',
  fromAddress: 'paysplit@mail.example',
  fromName: 'PaySplit',
});

const message = { to: 'ada@example.com', subject: 'Salary received', text: 'Hello Ada' };

function respondWith(status: number, body: unknown) {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ZeptoMail email', () => {
  it('sends a plain text email with the token, tagged with the outbox message id', async () => {
    const fetchMock = respondWith(201, {
      data: [{ code: 'EM_104', message: 'Email request received' }],
    });

    await provider.send(message, 'outbox-message-1');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.zeptomail.com/v1.1/email');
    expect(init.headers).toMatchObject({ Authorization: 'Zoho-enczapikey send-mail-token' });
    expect(JSON.parse(init.body as string)).toEqual({
      from: { address: 'paysplit@mail.example', name: 'PaySplit' },
      to: [{ email_address: { address: 'ada@example.com' } }],
      subject: 'Salary received',
      textbody: 'Hello Ada',
      mime_headers: { 'X-PaySplit-Message-Id': 'outbox-message-1' },
    });
  });

  it('fails without echoing the recipient, so the outbox retries', async () => {
    respondWith(401, { error: { code: 'TM_4001', details: [{ target: 'ada@example.com' }] } });

    const failure = provider.send(message, 'outbox-message-1');
    await expect(failure).rejects.toThrow('ZeptoMail rejected the email with HTTP 401');
    await expect(failure).rejects.not.toThrow(/ada@example\.com/);
  });
});
