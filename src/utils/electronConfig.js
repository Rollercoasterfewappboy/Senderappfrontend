import { API_URL, PRODUCTION_API_URL } from './backendConfig';
const CONFIGURED_API_URL = (import.meta.env.VITE_API_URL || PRODUCTION_API_URL).replace(/\/+$/, '');

/**
 * Electron API Configuration
 * Provides utilities and configuration for Electron integration
 */

/**
 * Check if running in Electron environment
 */
export const isElectronApp = () => {
  return typeof window !== 'undefined' && !!window.electronAPI;
};

/**
 * Get API base URL based on environment
 * Handles both web and Electron contexts
 */
const normalizeHost = (url) => {
  if (!url) return '';
  return url.replace(/\/+$/, '');
};

export const getApiBaseUrl = () => {
  if (isElectronApp()) {
    return API_URL;
  }

  if (typeof window !== 'undefined') {
    const { protocol } = window.location;

    if (protocol === 'file:') {
      return API_URL;
    }
  }

  return import.meta.env.DEV ? '' : CONFIGURED_API_URL;
};

/**
 * Create axios configuration for Electron or web environment
 */
export const getAxiosConfig = () => {
  const backendHost = normalizeHost(getApiBaseUrl());

  return {
    baseURL: backendHost ? backendHost : '',
    timeout: 20000,
    withCredentials: true,
    headers: {
      'Content-Type': 'application/json',
    },
  };
};

/**
 * Get backend health status in Electron
 */
export const checkBackendHealth = async () => {
  if (!isElectronApp()) {
    return { status: 'web' };
  }

  try {
    if (window.electronAPI?.backendStatus) {
      const status = await window.electronAPI.backendStatus();
      return status || { running: false };
    }

    const backendUrl = window.electronAPI?.getBackendURL ? await window.electronAPI.getBackendURL() : API_URL;
    const response = await fetch(`${backendUrl}/api/health`);
    return response.ok ? { running: true, url: backendUrl } : { running: false, url: backendUrl };
  } catch (error) {
    console.error('Failed to check backend status:', error);
    return { running: false, error: error.message };
  }
};

/**
 * Wait for backend to be ready
 * Useful on app startup
 */
export const waitForBackend = async (maxAttempts = 14, interval = 200) => {
  if (!isElectronApp()) {
    return true;
  }

  let backendUrl = API_URL;
  try {
    if (window.electronAPI?.backendStatus) {
      const status = await window.electronAPI.backendStatus();
      if (status?.url) {
        backendUrl = status.url;
      }
    } else if (window.electronAPI?.getBackendURL) {
      backendUrl = await window.electronAPI.getBackendURL();
    }
  } catch (error) {
    console.warn('Unable to determine backend URL before health check.', error);
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(`${backendUrl}/api/health`);
      if (response.ok) {
        console.log('✓ Backend is ready');
        return true;
      }
    } catch (error) {
      // Backend not ready yet, try again
      console.log(`⏳ Waiting for backend... (${attempt + 1}/${maxAttempts})`, error?.message || 'no message');
    }
    await new Promise(resolve => setTimeout(resolve, interval));
  }

  console.error('✗ Backend failed to become ready');
  return false;
};

/**
 * Configure Socket.IO for Electron
 */
export const getSocketIOConfig = () => {
  if (isElectronApp()) {
    return {
      url: API_URL,
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: Infinity,
    };
  }

  // Browser sockets use the same backend origin as API requests; development uses Vite's proxy.
  return {
    url: getApiBaseUrl() || undefined,
    autoConnect: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: 5,
  };
};

/**
 * Environment detection utilities
 */
export const ElectronEnv = {
  isElectron: isElectronApp,
  isMacOS: () => window.electronUtils?.isDarwin || false,
  isWindows: () => window.electronUtils?.isWin32 || false,
  isLinux: () => window.electronUtils?.isLinux || false,
  isDev: () => window.electronAPI?.getIsDev?.() || false,
  getPlatform: () => window.electronUtils?.platform || 'web',
  getVersion: () => window.electronAPI?.getAppVersion?.(),
};

/**
 * Common error handling for API calls
 */
export const handleApiError = (error, context = '') => {
  console.error(`API Error (${context}):`, error);

  if (isElectronApp() && error?.message?.includes('ECONNREFUSED')) {
    console.error('Cannot connect to backend. Backend may not be running.');
    return {
      error: 'Backend connection failed',
      type: 'BACKEND_CONNECTION_ERROR',
    };
  }

  if (error?.response?.status === 401 || error?.response?.status === 403) {
    return {
      error: 'Unauthorized',
      type: 'AUTH_ERROR',
    };
  }

  if (error?.response?.status >= 500) {
    return {
      error: 'Server error',
      type: 'SERVER_ERROR',
    };
  }

  return {
    error: error?.message || 'Unknown error',
    type: 'UNKNOWN_ERROR',
  };
};

/**
 * Storage utilities for Electron
 * Uses localStorage in both web and Electron contexts
 */
export const ElectronStorage = {
  set: (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      console.error(`Storage error setting ${key}:`, error);
      return false;
    }
  },

  get: (key, defaultValue = null) => {
    try {
      const item = localStorage.getItem(key);
      return item ? JSON.parse(item) : defaultValue;
    } catch (error) {
      console.error(`Storage error getting ${key}:`, error);
      return defaultValue;
    }
  },

  remove: (key) => {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (error) {
      console.error(`Storage error removing ${key}:`, error);
      return false;
    }
  },

  clear: () => {
    try {
      localStorage.clear();
      return true;
    } catch (error) {
      console.error('Storage error clearing:', error);
      return false;
    }
  },
};

export default {
  isElectronApp,
  getApiBaseUrl,
  getAxiosConfig,
  checkBackendHealth,
  waitForBackend,
  getSocketIOConfig,
  ElectronEnv,
  handleApiError,
  ElectronStorage,
};

