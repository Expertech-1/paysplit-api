import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPayInPoller } from '../../src/jobs/pay-in-poller.js';

const logger = pino({ level: 'silent' });

afterEach(() => {
  vi.useRealTimers();
});

describe('pay-in poller', () => {
  it('polls on every interval and keeps going after a failed poll', async () => {
    vi.useFakeTimers();
    const poll = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('outage'));
    poll.mockResolvedValue(1);
    const poller = createPayInPoller({ logger, intervalMs: 60_000, poll });

    poller.start();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(poll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(2);

    await poller.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(poll).toHaveBeenCalledTimes(2);
  });
});
