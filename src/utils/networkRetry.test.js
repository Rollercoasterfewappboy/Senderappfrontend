// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { withNetworkRetry } from './networkRetry';

describe('withNetworkRetry', () => {
  it('retries temporary request failures within the configured bound', async () => {
    const request = vi.fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValue({ data: 'recovered' });
    const statuses = [];

    await expect(withNetworkRetry(request, {
      maxRetries: 2,
      baseDelayMs: 1,
      onStatus: (status) => statuses.push(status),
    })).resolves.toEqual({ data: 'recovered' });

    expect(request).toHaveBeenCalledTimes(3);
    expect(statuses).toContain('Retrying');
    expect(statuses).toContain('Resuming');
  });

  it('waits for connectivity to return before retrying', async () => {
    let online = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    const request = vi.fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValue({ data: 'reconnected' });
    const statuses = [];
    const recovered = withNetworkRetry(request, {
      maxRetries: 1,
      baseDelayMs: 1,
      onStatus: (status) => statuses.push(status),
    });

    await vi.waitFor(() => expect(statuses).toContain('Network Interrupted'));
    online = true;
    window.dispatchEvent(new Event('online'));

    await expect(recovered).resolves.toEqual({ data: 'reconnected' });
    expect(request).toHaveBeenCalledTimes(2);
    expect(statuses).toContain('Reconnecting');
  });

  it('does not retry after the configured attempt limit', async () => {
    const request = vi.fn().mockRejectedValue(new Error('timeout'));

    await expect(withNetworkRetry(request, { maxRetries: 1, baseDelayMs: 1 })).rejects.toThrow('timeout');

    expect(request).toHaveBeenCalledTimes(2);
  });
});
