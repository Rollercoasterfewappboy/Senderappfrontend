import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearIPCache, getPublicIP } from './ipHelper';

describe('getPublicIP', () => {
  afterEach(() => {
    clearIPCache();
    vi.unstubAllGlobals();
  });

  it('ignores a private result and continues to the next public IP service', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ip: '127.0.0.1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ip: '8.8.8.8' }) });
    vi.stubGlobal('fetch', fetchMock);

    await expect(getPublicIP({ forceRefresh: true })).resolves.toBe('8.8.8.8');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('accepts a public IPv6 result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ip: '2001:4860:4860::8888' }),
    }));

    await expect(getPublicIP({ forceRefresh: true })).resolves.toBe('2001:4860:4860::8888');
  });

  it('refreshes instead of reusing a cached IP after the network changes', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ip: '8.8.8.8' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ip: '1.1.1.1' }) });
    vi.stubGlobal('fetch', fetchMock);

    await expect(getPublicIP({ forceRefresh: true })).resolves.toBe('8.8.8.8');
    await expect(getPublicIP({ forceRefresh: true })).resolves.toBe('1.1.1.1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
