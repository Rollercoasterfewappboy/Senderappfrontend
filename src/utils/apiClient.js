import axios from 'axios';
import { API_URL, getRuntimeApiUrl, isElectronRuntime } from './backendConfig';

const normalizeHost = (url) => {
  if (!url) return '';
  return url.replace(/\/+$/, '');
};

const getLocalBackendHost = () => {
  if (isElectronRuntime() || (typeof window !== 'undefined' && window.location.protocol === 'file:')) return API_URL;
  return getRuntimeApiUrl();
};

export function getBackendHost() {
  return normalizeHost(getLocalBackendHost());
}

const apiPrefixPaths = ['auth', 'global-admin', 'global-license', 'email', 'sms', 'notes', 'users'];

axios.interceptors.request.use((config) => {
  const { baseURL = '', url = '' } = config;
  const normalizedUrl = typeof url === 'string' ? url.trim() : '';

  const baseHasApiPrefix = typeof baseURL === 'string' && /\/api\/?$/.test(baseURL);
  const routePath = normalizedUrl.replace(/^\/api\//, '').replace(/^\/+/, '');
  const routeMatches = apiPrefixPaths.some((prefix) => routePath.startsWith(`${prefix}/`));

  if (baseHasApiPrefix && routeMatches) {
    config.url = routePath;
  }

  return config;
});

/**
 * Initialize API client with dynamic backend URL
 */
export async function initializeAPI() {
  let backendHost = '';

  if (typeof window !== 'undefined' && window.electronAPI) {
    let status;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      status = await window.electronAPI.backendStatus();
      if (status?.ready && status.url === API_URL) break;
      if (status?.error) throw new Error(status.error);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    if (!status?.ready || status.url !== API_URL) {
      throw new Error('The local backend did not become ready on 127.0.0.1:5000');
    }
    backendHost = API_URL;
  } else if (import.meta.env.DEV) {
    backendHost = '';
  } else {
    backendHost = getLocalBackendHost();
  }

  axios.defaults.baseURL = backendHost;
  console.log('[API] Final baseURL set to:', axios.defaults.baseURL || '(relative)');
}

/**
 * Set authorization headers
 */
export function setAuthToken(token) {
  if (token) {
    axios.defaults.headers.common['Authorization'] = `Bearer ${token}`;
  } else {
    delete axios.defaults.headers.common['Authorization'];
  }
}

/**
 * Get current API base URL
 */
export function getAPIBaseURL() {
  return axios.defaults.baseURL;
}

export default axios;
