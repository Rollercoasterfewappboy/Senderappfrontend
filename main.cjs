const { app, BrowserWindow, Menu, ipcMain, session } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const isPackaged = app.isPackaged;
const isDev =
  process.env.NODE_ENV === 'development' ||
  process.env.ELECTRON_IS_DEV === '1' ||
  process.defaultApp ||
  (!isPackaged && process.env.NODE_ENV !== 'production');
const preferredDevPorts = [
  Number(process.env.VITE_PORT || process.env.PORT || 5173),
  5173,
  5174,
  5175,
  4173,
  5500,
].filter((value, index, array) => Number.isInteger(value) && array.indexOf(value) === index);
const devHost = process.env.VITE_HOST || '127.0.0.1';
const productionIndexPath = path.join(__dirname, '..', 'dist', 'index.html');
const productionIndex = pathToFileURL(productionIndexPath).href;

// Global log file for packaged app diagnostics
const userLogPath = () => {
  try {
    return path.join(app.getPath('userData') || os.tmpdir(), 'electron-startup.log');
  } catch (e) {
    return path.join(os.tmpdir(), 'electron-startup.log');
  }
};

function writeLog(...args) {
  try {
    const line = `[${new Date().toISOString()}] ${args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    fs.appendFileSync(userLogPath(), line);
  } catch (e) {
    // swallow - best-effort logging
  }
}

// Crash and unhandled rejection handlers to capture silent failures in production
process.on('uncaughtException', (err) => {
  console.error('[Main] Uncaught Exception', err && (err.stack || err.message || err));
  writeLog('[Main] Uncaught Exception', err && (err.stack || err.message || err));
});

process.on('unhandledRejection', (reason) => {
  console.error('[Main] Unhandled Rejection', reason);
  writeLog('[Main] Unhandled Rejection', reason);
});

let mainWindow;
let backendProcess;
let backendURL;
let backendPort = 5000;

/**
 * Find an available port starting from the given port
 */
function findAvailablePort(startPort) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(startPort, () => {
      server.once('close', () => {
        resolve(startPort);
      });
      server.close();
    });
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        resolve(findAvailablePort(startPort + 1));
      } else {
        reject(err);
      }
    });
  });
}

/**
 * Start the backend Node.js server
 */
async function startBackend() {
  try {
    // Find an available port
    backendPort = await findAvailablePort(5000);
    backendURL = `http://127.0.0.1:${backendPort}`;
    
    console.log(`[Backend] Starting on port ${backendPort}...`);

    // Determine backend path.
    // Use the local backend folder when running from the source tree or a built-but-unpacked app.
    const devBackendPath = path.join(__dirname, '..', '..', 'senderbackend');
    const packagedBackendPaths = [
      path.join(process.resourcesPath, '..', 'backend'),
      path.join(process.resourcesPath, 'backend'),
      path.join(__dirname, '..', '..', 'backend'),
    ];

    const backendPath = !isPackaged && fs.existsSync(devBackendPath)
      ? devBackendPath
      : packagedBackendPaths.find((candidate) => fs.existsSync(path.join(candidate, 'server.cjs')));

    if (!backendPath) {
      throw new Error(
        `Backend folder not found. Checked: ${[devBackendPath, ...packagedBackendPaths].join(', ')}`
      );
    }

    const serverFile = path.join(backendPath, 'server.cjs');

    if (!fs.existsSync(serverFile)) {
      throw new Error(`Backend entry point not found: ${serverFile}`);
    }

    // Ensure the backend resolves relative paths from its own folder.
    process.chdir(backendPath);

    // Choose how to start the backend process.
    // Dev: spawn 'node' to run the local backend directory
    // Prod: require() the backend entrypoint so the Express server runs inside the Electron main process
    if (isDev) {
      const backendRuntime = 'node';
      backendProcess = spawn(backendRuntime, [serverFile], {
        cwd: backendPath,
        stdio: 'inherit', // Show backend logs in console
        env: {
          ...process.env,
          NODE_ENV: 'development',
          PORT: backendPort,
          CLIENT_URL: 'http://localhost:5173',
        },
      });

      backendProcess.on('error', (err) => {
        console.error('[Backend] Failed to start (dev):', err);
      });

      backendProcess.on('exit', (code) => {
        console.log(`[Backend] Exited with code ${code}`);
        backendProcess = null;
      });
    } else {
      const resolvedServerFile = require.resolve(serverFile);
      const maxStartupAttempts = 5;
      let startupAttempt = 0;

      process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'file://';

      while (startupAttempt < maxStartupAttempts) {
        try {
          // In production, enforce the chosen backend port before loading the backend.
          // The backend server file uses environment variables to determine its listening port.
          process.env.PORT = String(backendPort);

          // In production we `require` the backend file directly. This avoids relying on an external
          // node binary or attempting to spawn the Electron executable to run a plain Node script.
          // Requiring the module will execute it and start the Express server.
          require(serverFile);
          backendProcess = { inProcess: true };
          console.log('[Backend] Started via require() inside Electron main process on port', backendPort);
          break;
        } catch (err) {
          console.error('[Backend] Failed to start (prod) via require():', err);
          delete require.cache[resolvedServerFile];

          const isPortBusy = err.code === 'EADDRINUSE' || String(err.message).includes('EADDRINUSE');
          if (isPortBusy && startupAttempt < maxStartupAttempts - 1) {
            startupAttempt += 1;
            console.warn(`[Backend] Port ${backendPort} busy, retrying startup (${startupAttempt}/${maxStartupAttempts})`);
            backendPort = await findAvailablePort(5000);
            backendURL = `http://127.0.0.1:${backendPort}`;
            continue;
          }

          throw err;
        }
      }

      if (!backendProcess) {
        throw new Error(`Backend failed to start after ${maxStartupAttempts} attempts`);
      }
    }

    // Wait for backend to be ready
    await waitForBackend(backendURL);
    console.log('[Backend] Ready and accepting connections');
    
    return true;
  } catch (error) {
    console.error('[Backend] Startup error:', error);
    return false;
  }
}

/**
 * Poll backend health endpoint until ready
 */
const http = require('http');
const https = require('https');

async function waitForBackend(url, maxRetries = 60, delayMs = 300) {
  const parsed = new URL(url + '/api/health');
  const client = parsed.protocol === 'https:' ? https : http;

  function checkOnce() {
    return new Promise((resolve) => {
      const req = client.get(parsed, (res) => {
        // consume response and resolve based on status code
        res.on('data', () => {});
        res.on('end', () => {
          resolve(res.statusCode >= 200 && res.statusCode < 300);
        });
      });
      req.on('error', () => resolve(false));
      req.setTimeout(5000, () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  for (let i = 0; i < maxRetries; i++) {
    try {
      const ok = await checkOnce();
      if (ok) return true;
    } catch (err) {
      // ignore and retry
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }

  throw new Error(`Backend did not become ready at ${url}`);
}

async function waitForServer(url, maxRetries = 20, delayMs = 200) {
  const parsed = new URL(url);
  const client = parsed.protocol === 'https:' ? https : http;

  function checkOnce() {
    return new Promise((resolve) => {
      const req = client.get(parsed, (res) => {
        res.on('data', () => {});
        res.on('end', () => {
          resolve(res.statusCode >= 200 && res.statusCode < 400);
        });
      });
      req.on('error', () => resolve(false));
      req.setTimeout(5000, () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  for (let i = 0; i < maxRetries; i++) {
    try {
      const ok = await checkOnce();
      if (ok) return true;
    } catch (err) {
      // ignore and retry
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }

  throw new Error(`Server did not become ready at ${url}`);
}

async function resolveDevServerUrl() {
  const hosts = [...new Set([devHost, '127.0.0.1', 'localhost'])];
  const candidates = hosts.flatMap((host) => preferredDevPorts.map((port) => `http://${host}:${port}`));
  const uniqueCandidates = [...new Set(candidates)];

  for (const candidate of uniqueCandidates) {
    try {
      if (await waitForServer(candidate, 3, 250)) {
        return candidate;
      }
    } catch (err) {
      // ignore and try the next candidate
    }
  }

  return null;
}

/**
 * Create the main application window
 */
async function createWindow() {
  const packagedIconPath = path.join(__dirname, '..', 'build', 'icon.ico');
  const packagedResourcesIconPath = path.join(process.resourcesPath, 'build', 'icon.ico');
  const publicIconPath = path.join(__dirname, '..', 'public', 'icon.png');
  const iconPath = fs.existsSync(packagedIconPath)
    ? packagedIconPath
    : fs.existsSync(packagedResourcesIconPath)
      ? packagedResourcesIconPath
      : fs.existsSync(publicIconPath)
        ? publicIconPath
        : undefined;

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: (function resolvePreload() {
        try {
          const candidates = [
            path.join(__dirname, 'preload.cjs'),
            path.join(process.resourcesPath || '', 'preload.cjs'),
            path.join(process.resourcesPath || '', 'app.asar', 'electron', 'preload.cjs'),
            path.join(__dirname, '..', 'electron', 'preload.cjs'),
          ];

          for (const c of candidates) {
            if (c && fs.existsSync(c)) {
              console.log('[Main] Using preload:', c);
              writeLog('[Main] Using preload:', c);
              return c;
            }
          }

          console.warn('[Main] Preload script not found, renderer may be limited');
          writeLog('[Main] Preload script not found, tried:', candidates);
          return path.join(__dirname, 'preload.cjs');
        } catch (e) {
          console.warn('[Main] Error resolving preload path', e && e.message);
          writeLog('[Main] Error resolving preload path', e && e.message);
          return path.join(__dirname, 'preload.cjs');
        }
      })(),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  let startURL = productionIndex;
  if (isDev) {
    try {
      const devUrl = await resolveDevServerUrl();
      if (devUrl) {
        startURL = devUrl;
      } else {
        console.warn('[Window] Dev server not available, falling back to production bundle');
        startURL = productionIndex;
      }
    } catch (err) {
      console.warn('[Window] Dev server probe failed, falling back to production bundle:', err.message || err);
      startURL = productionIndex;
    }
  }

  // Override any incoming restrictive CSP headers so the renderer doesn't get blocked.
  const permissiveCSP = "default-src *; script-src * 'unsafe-inline' 'unsafe-eval'; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data:; media-src *; connect-src *; frame-src 'none';";
  const normalizeCSPHeaders = (headers) => {
    const headerNames = Object.keys(headers);
    headerNames.forEach((name) => {
      if (name.toLowerCase().includes('content-security-policy')) {
        headers[name] = Array.isArray(headers[name])
          ? [permissiveCSP]
          : [String(headers[name] || permissiveCSP)];
      }
    });
  };

  try {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders = details.responseHeaders || {};
      normalizeCSPHeaders(responseHeaders);
      callback({ responseHeaders });
    });
  } catch (err) {
    console.warn('[Window] Failed to attach headers override:', err.message || err);
  }

  // Redirect any DevTools or favicon probe requests to safe local responses to avoid 404/CSP noise.
  try {
    const faviconData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      try {
        const url = (details.url || '').toLowerCase();
        if (url.includes('/.well-known/appspecific/com.chrome.devtools.json')) {
          return callback({ redirectURL: 'data:application/json,{}' });
        }
        if (url.endsWith('/favicon.ico') || url.includes('/favicon.ico?')) {
          return callback({ redirectURL: faviconData });
        }
      } catch (e) {
        // ignore
      }
      callback({});
    });
  } catch (err) {
    console.warn('[Window] Failed to attach request intercepts:', err.message || err);
  }

  if (isDev) {
    console.log(`[Window] Loading URL: ${startURL}`);
    await mainWindow.loadURL(startURL);
    mainWindow.webContents.openDevTools();
  } else {
    const localIndexPath = fs.existsSync(productionIndexPath)
      ? productionIndexPath
      : productionIndex;

    console.log(`[Window] Loading local file: ${localIndexPath}`);
    writeLog('[Window] Loading local file', localIndexPath, { resourcesPath: process.resourcesPath });
    if (fs.existsSync(productionIndexPath)) {
      try {
        await mainWindow.loadFile(localIndexPath);
        try { mainWindow.webContents.openDevTools({ mode: 'detach' }); } catch (e) {}
      } catch (err) {
        console.error('[Window] Failed to load file, fallback to file:// URL:', err && (err.message || err));
        writeLog('[Window] Failed to load file', err && (err.stack || err.message || err));
        await mainWindow.loadURL(productionIndex);
      }
    } else {
      try {
        await mainWindow.loadURL(localIndexPath);
        try { mainWindow.webContents.openDevTools({ mode: 'detach' }); } catch (e) {}
      } catch (err) {
        console.error('[Window] Failed to load file:// URL:', err && (err.message || err));
        writeLog('[Window] Failed to load file:// URL', err && (err.stack || err.message || err));
        await mainWindow.loadURL('data:text/html,<h1>Failed to load application</h1><p>Contact support.</p>');
      }
    }
  }

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame) {
      console.error('[Window] Failed to load renderer:', { errorCode, errorDescription, validatedURL });
    }
  });

  mainWindow.webContents.on('crashed', (event) => {
    console.error('[Window] Renderer process crashed:', event);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * Graceful shutdown
 */
function shutdown() {
  console.log('[Shutdown] Cleaning up...');
  
  if (backendProcess) {
    console.log('[Shutdown] Stopping backend...');
    // Only kill if it's a spawned process (dev mode), not an in-process server (prod mode)
    if (typeof backendProcess.kill === 'function') {
      try {
        backendProcess.kill();
      } catch (err) {
        console.warn('[Shutdown] Error killing backend process:', err.message);
      }
    } else if (backendProcess.inProcess) {
      console.log('[Shutdown] Backend running in-process, will exit with app');
    }
  }

  if (mainWindow) {
    mainWindow.destroy();
  }
}

/**
 * App lifecycle events
 */
app.on('ready', async () => {
  console.log('[App] Starting...');

  const backendReady = await startBackend();
  if (!backendReady) {
    console.error('[App] Backend failed to start');
    app.quit();
    return;
  }

  await createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});

app.on('before-quit', shutdown);

/**
 * IPC handlers for frontend
 */
ipcMain.handle('console-log', (event, args) => {
  console.log('[Renderer]', ...args);
});

ipcMain.handle('console-warn', (event, args) => {
  console.warn('[Renderer]', ...args);
});

ipcMain.handle('console-error', (event, args) => {
  console.error('[Renderer]', ...args);
});

ipcMain.handle('get-backend-url', () => {
  return backendURL;
});

ipcMain.handle('backend-status', () => {
  return {
    url: backendURL,
    port: backendPort,
    running: !!backendProcess,
  };
});

ipcMain.handle('get-port', () => {
  return backendPort;
});

ipcMain.handle('get-is-dev', () => {
  return isDev;
});

ipcMain.handle('app-version', () => {
  return app.getVersion();
});

ipcMain.handle('close-window', () => {
  if (mainWindow) {
    mainWindow.close();
  }
});

ipcMain.handle('restart-backend', async () => {
  if (!backendProcess) {
    return { success: false, error: 'Backend is not running' };
  }

  if (backendProcess.inProcess) {
    return { success: false, error: 'Backend restart unavailable in packaged mode' };
  }

  try {
    backendProcess.kill();
    backendProcess = null;
  } catch (err) {
    console.warn('[Backend] Error while stopping backend for restart:', err.message);
  }

  const restarted = await startBackend();
  return { success: restarted };
});

ipcMain.handle('get-platform', () => {
  return process.platform;
});

ipcMain.handle('minimize-window', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.handle('maximize-window', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

/**
 * Create application menu
 */
function createMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(createMenu);
