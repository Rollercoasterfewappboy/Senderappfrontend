const { contextBridge, ipcRenderer } = require('electron');

/**
 * Safely expose IPC channels to the renderer process
 * This is the bridge between frontend and backend
 */
contextBridge.exposeInMainWorld('electronAPI', {
  /**
   * Get the backend URL dynamically
   */
  getBackendURL: () => ipcRenderer.invoke('get-backend-url'),

  /**
   * Get the backend status object
   */
  backendStatus: () => ipcRenderer.invoke('backend-status'),
  retryBackend: () => ipcRenderer.invoke('backend-retry'),
  configureBackend: () => ipcRenderer.invoke('backend-configure'),
  provisionBackend: () => ipcRenderer.invoke('provision-backend'),
  getCentralSessionInstallationId: () => ipcRenderer.invoke('session-get-installation-id'),
  storeCentralSession: (payload) => ipcRenderer.invoke('session-store', payload),
  loadCentralSession: () => ipcRenderer.invoke('session-load'),
  clearCentralSession: () => ipcRenderer.invoke('session-clear'),
  centralAuthRequest: (payload) => ipcRenderer.invoke('central-auth-request', payload),

  /**
   * Get the backend port
   */
  getPort: () => ipcRenderer.invoke('get-port'),

  /**
   * Is this an Electron development build?
   */
  getIsDev: () => ipcRenderer.invoke('get-is-dev'),

  /**
   * Get current platform
   */
  getPlatform: () => ipcRenderer.invoke('get-platform'),

  /**
   * Get app version
   */
  getAppVersion: () => ipcRenderer.invoke('app-version'),

  /**
   * Control window
   */
  minimizeWindow: () => ipcRenderer.invoke('minimize-window'),
  maximizeWindow: () => ipcRenderer.invoke('maximize-window'),
  closeWindow: () => ipcRenderer.invoke('close-window'),

  /**
   * Restart backend if needed
   */
  restartBackend: () => ipcRenderer.invoke('restart-backend'),

  chooseSorterExportDirectory: () => ipcRenderer.invoke('sorter-export-select-directory'),
  streamSorterExportFile: (payload) => ipcRenderer.invoke('sorter-export-stream-file', payload),
  finishSorterExportFile: (payload) => ipcRenderer.invoke('sorter-export-finish-file', payload),
  closeSorterExport: (exportId) => ipcRenderer.invoke('sorter-export-close', exportId),
  chooseVerifierExportDirectory: (format) => ipcRenderer.invoke('verifier-export-select-directory', format),
  streamVerifierExportFile: (payload) => ipcRenderer.invoke('verifier-export-stream-file', payload),
  finishVerifierExportFile: (payload) => ipcRenderer.invoke('verifier-export-finish-file', payload),
  closeVerifierExport: (payload) => ipcRenderer.invoke('verifier-export-close', payload),

  /**
   * Listen for app events
   */
  onAppEvent: (channel, func) => {
    const validChannels = ['app-ready', 'app-error'];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (event, ...args) => func(...args));
    }
  },

  /**
   * Remove event listener
   */
  removeListener: (channel) => {
    ipcRenderer.removeAllListeners(channel);
  },
});

contextBridge.exposeInMainWorld('electronUtils', {
  isElectron: true,
  isPackaged: process.env.INBOXGUARANTEED_PACKAGED === '1',
  platform: process.platform,
  isWin32: process.platform === 'win32',
  isDarwin: process.platform === 'darwin',
  isLinux: process.platform === 'linux',
});

// Redirect console methods to main process for debugging
const originalLog = console.log;
const originalWarn = console.warn;
const originalError = console.error;

console.log = function(...args) {
  ipcRenderer.invoke('console-log', args.map(arg => String(arg)));
  originalLog.apply(console, args);
};

console.warn = function(...args) {
  ipcRenderer.invoke('console-warn', args.map(arg => String(arg)));
  originalWarn.apply(console, args);
};

console.error = function(...args) {
  ipcRenderer.invoke('console-error', args.map(arg => String(arg)));
  originalError.apply(console, args);
};

console.log('[Preload] IPC bridge initialized');
