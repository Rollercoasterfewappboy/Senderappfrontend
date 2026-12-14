/**
 * useElectron Hook
 * Provides Electron-specific functionality and information to React components
 * 
 * Usage:
 * const electron = useElectron();
 * 
 * if (electron.isElectron) {
 *   const version = await electron.getAppVersion();
 * }
 */

import { useEffect, useState, useCallback } from 'react';
import { API_URL } from '../utils/backendConfig';
import { getApiBaseUrl as getConfiguredApiBaseUrl } from '../utils/electronConfig';

export const useElectron = () => {
  const [isElectron, setIsElectron] = useState(false);
  const [platform, setPlatform] = useState('web');
  const [appVersion, setAppVersion] = useState('');
  const [isDev, setIsDev] = useState(false);
  const [backendStatus, setBackendStatus] = useState(null);

  // Initialize Electron detection
  useEffect(() => {
    const electronAPI = window.electronAPI;
    const electronUtils = window.electronUtils;

    if (electronAPI && electronUtils) {
      setIsElectron(electronUtils.isElectron);
      setPlatform(electronUtils.platform);

      // Get app version
      electronAPI.getAppVersion().then(version => {
        setAppVersion(version);
      });

      // Get development status
      electronAPI.getIsDev().then(dev => {
        setIsDev(dev);
      });

      // Get initial backend status
      electronAPI.backendStatus().then(status => {
        setBackendStatus(status);
      });
    }
  }, []);

  // Platform detection helpers
  const isMac = useCallback(() => {
    return window.electronUtils?.isDarwin || platform === 'darwin';
  }, [platform]);

  const isWindows = useCallback(() => {
    return window.electronUtils?.isWin32 || platform === 'win32';
  }, [platform]);

  const isLinux = useCallback(() => {
    return window.electronUtils?.isLinux || platform === 'linux';
  }, [platform]);

  // Window control functions
  const minimizeWindow = useCallback(async () => {
    if (isElectron && window.electronAPI?.minimizeWindow) {
      return window.electronAPI.minimizeWindow();
    }
  }, [isElectron]);

  const maximizeWindow = useCallback(async () => {
    if (isElectron && window.electronAPI?.maximizeWindow) {
      return window.electronAPI.maximizeWindow();
    }
  }, [isElectron]);

  const closeWindow = useCallback(async () => {
    if (isElectron && window.electronAPI?.closeWindow) {
      return window.electronAPI.closeWindow();
    }
  }, [isElectron]);

  // Backend management functions
  const checkBackendStatus = useCallback(async () => {
    if (isElectron && window.electronAPI?.backendStatus) {
      const status = await window.electronAPI.backendStatus();
      setBackendStatus(status);
      return status;
    }
    return null;
  }, [isElectron]);

  const restartBackend = useCallback(async () => {
    if (isElectron && window.electronAPI?.restartBackend) {
      const result = await window.electronAPI.restartBackend();
      // Update status after restart
      setTimeout(() => checkBackendStatus(), 2000);
      return result;
    }
    return null;
  }, [isElectron, checkBackendStatus]);

  // Badge/notification functions (macOS)
  const setBadge = useCallback(async (count) => {
    if (isElectron && window.electronAPI?.setBadgeCount && isMac()) {
      return window.electronAPI.setBadgeCount(count);
    }
  }, [isElectron, isMac]);

  // Event listener functions
  const onUpdateAvailable = useCallback((callback) => {
    if (isElectron && window.electronAPI?.onUpdateAvailable) {
      window.electronAPI.onUpdateAvailable(callback);
    }
  }, [isElectron]);

  const onUpdateDownloaded = useCallback((callback) => {
    if (isElectron && window.electronAPI?.onUpdateDownloaded) {
      window.electronAPI.onUpdateDownloaded(callback);
    }
  }, [isElectron]);

  // Get API base URL
  const getApiBaseUrl = useCallback(() => {
    if (isElectron && backendStatus) {
      return backendStatus.url || API_URL;
    }
    return getConfiguredApiBaseUrl();
  }, [isElectron, backendStatus]);

  return {
    // Status
    isElectron,
    platform,
    appVersion,
    isDev,
    backendStatus,

    // Platform detection
    isMac,
    isWindows,
    isLinux,

    // Window controls
    minimizeWindow,
    maximizeWindow,
    closeWindow,

    // Backend management
    checkBackendStatus,
    restartBackend,
    backendReady: backendStatus?.running || !isElectron,

    // Notifications
    setBadge,

    // Events
    onUpdateAvailable,
    onUpdateDownloaded,

    // Utilities
    getApiBaseUrl,
  };
};

// Export for direct use in non-React contexts
export const getElectronAPI = () => {
  return window.electronAPI || null;
};

export const getElectronUtils = () => {
  return window.electronUtils || null;
};

export default useElectron;
