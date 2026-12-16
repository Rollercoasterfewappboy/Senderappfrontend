function isRetryableNetworkError(error) {
  if (!error?.response) return true;
  const status = Number(error.response.status);
  return status === 408 || status === 429 || status >= 500;
}

function waitForOnline(onStatus, signal) {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return Promise.resolve();
  onStatus('Network Interrupted');
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.removeEventListener('online', onOnline);
      signal?.removeEventListener('abort', onAbort);
    };
    const onOnline = () => {
      cleanup();
      onStatus('Reconnecting');
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason || new Error('Request retry was cancelled.'));
    };
    window.addEventListener('online', onOnline, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error('Request retry was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withNetworkRetry(request, {
  maxRetries = 3,
  baseDelayMs = 500,
  maxDelayMs = 5000,
  timeoutMs = 15000,
  onStatus = () => {},
  signal,
} = {}) {
  let retries = 0;
  while (true) {
    try {
      const response = await request(timeoutMs);
      if (retries > 0) onStatus('Resuming');
      return response;
    } catch (error) {
      if (!isRetryableNetworkError(error) || retries >= maxRetries) throw error;
      retries += 1;
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      onStatus(offline ? 'Network Interrupted' : 'Retrying');
      if (offline) await waitForOnline(onStatus, signal);
      else onStatus('Reconnecting');
      const backoff = Math.min(maxDelayMs, baseDelayMs * (2 ** (retries - 1)));
      await delay(backoff, signal);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        await waitForOnline(onStatus, signal);
      }
      onStatus('Resuming');
    }
  }
}

export function createClientRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
