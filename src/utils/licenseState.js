import axios from './apiClient';

let currentStatus = null;
const listeners = new Set();

export function setApplicationLicenseStatus(status) {
  currentStatus = status || null;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inbox-license-status-changed', { detail: currentStatus }));
  }
  for (const listener of listeners) listener(currentStatus);
}

export function subscribeApplicationLicenseStatus(listener) {
  listeners.add(listener);
  if (currentStatus) listener(currentStatus);
  return () => listeners.delete(listener);
}

export async function refreshApplicationLicenseStatus() {
  const response = await axios.get('/global-license/status');
  setApplicationLicenseStatus(response.data);
  return response.data;
}
