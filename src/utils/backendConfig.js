export const API_URL = 'http://127.0.0.1:5000';
export const PRODUCTION_API_URL = 'https://senderappbackend.onrender.com';
export const CENTRAL_AUTH_URL = (import.meta.env.VITE_CENTRAL_AUTH_URL || PRODUCTION_API_URL).replace(/\/+$/, '');
export const HOSTED_FRONTEND_URL = 'https://www.inboxguaranteed.xyz';

export function isElectronRuntime() {
  return typeof window !== 'undefined'
    && Boolean(window.electronAPI || window.electronUtils?.isElectron);
}

export function isPackagedElectronRuntime() {
  return isElectronRuntime() && window.electronUtils?.isPackaged === true;
}

export function getRuntimeApiUrl() {
  if (isElectronRuntime()) {
    return isPackagedElectronRuntime() ? PRODUCTION_API_URL : API_URL;
  }
  if (import.meta.env.DEV) return '';
  return (import.meta.env.VITE_API_URL || PRODUCTION_API_URL).replace(/\/+$/, '');
}

export function getRuntimeSocketUrl() {
  return getRuntimeApiUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
}
