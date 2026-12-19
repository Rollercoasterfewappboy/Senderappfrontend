const { app, BrowserWindow, Menu, ipcMain, session, dialog, safeStorage } = require('electron');
const { pathToFileURL } = require('url');
const { randomUUID } = require('crypto');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const isPackaged = app.isPackaged;
if (isPackaged) process.env.INBOXGUARANTEED_PACKAGED = '1';
const isDev =
  process.env.NODE_ENV === 'development' ||
  process.env.ELECTRON_IS_DEV === '1';
const preferredDevPorts = [
  Number(process.env.VITE_PORT || 5173),
  5173,
  5174,
  5175,
  4173,
  5500,
].filter((value, index, array) => Number.isInteger(value) && array.indexOf(value) === index);
const devHost = process.env.VITE_HOST || '127.0.0.1';

for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.on === 'function') {
    stream.on('error', (error) => {
      if (error?.code !== 'EPIPE') {
        try { fs.appendFileSync(path.join(os.tmpdir(), 'inboxguaranteed-stream-error.log'), `${error?.stack || error}\n`); } catch {}
      }
    });
  }
}

// Production `dist/index.html` is always located one level up from the electron folder.
// In packaged mode this resolves to `app.asar/dist/index.html`.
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
const backendPort = 5000;
const centralAuthURL = 'https://senderappbackend.onrender.com';
const electronCredentialPath = () => path.join(app.getPath('userData'), 'inboxguaranteed-session.enc');
const electronInstallationPath = () => path.join(app.getPath('userData'), 'inboxguaranteed-installation-id');
const backendConfigPath = () => path.join(app.getPath('userData'), 'inboxguaranteed-backend.env.enc');
let backendReady = false;
let backendOwned = false;
let backendError = null;
let frontendOrigin = 'null';
const sorterExportSessions = new Map();
const verifierExportSessions = new Map();

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function isBackendPortInUse() {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: backendPort });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', (error) => {
      socket.destroy();
      if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') {
        resolve(false);
      } else {
        reject(error);
      }
    });
  });
}

/**
 * Start the backend Node.js server
 */
async function startBackend(origin = 'null') {
  try {
    frontendOrigin = origin || 'null';
    backendURL = `http://127.0.0.1:${backendPort}`;
    if (process.env.INBOXGUARANTEED_SERVICES_STARTED === '1') {
      backendReady = false;
      await waitForBackend(backendURL, 200, 300);
      backendReady = true;
      console.log('[Backend] External local development services confirmed ready');
      return true;
    }
    backendReady = false;
    backendError = null;

    if (await isBackendPortInUse()) {
      throw new Error('Port 5000 is already in use. Close the other service and restart InboxGuaranteed.');
    }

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
          PORT: String(backendPort),
          HOST: '127.0.0.1',
          FRONTEND_URL: frontendOrigin,
          CLIENT_URL: frontendOrigin,
          CENTRAL_AUTH_VALIDATE_URL: `${centralAuthURL}/api/auth/session/validate`,
        },
      });
      backendOwned = true;

      backendProcess.on('error', (err) => {
        console.error('[Backend] Failed to start (dev):', err);
      });

      backendProcess.on('exit', (code) => {
        console.log(`[Backend] Exited with code ${code}`);
        backendProcess = null;
        backendReady = false;
      });
    } else {
      process.env.PORT = String(backendPort);
      process.env.HOST = '127.0.0.1';
      process.env.FRONTEND_URL = frontendOrigin;
      process.env.CLIENT_URL = frontendOrigin;
      process.env.CENTRAL_AUTH_VALIDATE_URL = `${centralAuthURL}/api/auth/session/validate`;
      process.env.ELECTRON_IS_PACKAGED = '1';
      process.env.INBOXGUARANTEED_PACKAGED = '1';

      const encryptedBackendConfig = backendConfigPath();
      if (fs.existsSync(encryptedBackendConfig)) {
        try {
          const dotenv = require(path.join(backendPath, 'node_modules', 'dotenv'));
          const decrypted = safeStorage.decryptString(fs.readFileSync(encryptedBackendConfig));
          const parsed = dotenv.parse(decrypted);
          for (const [key, value] of Object.entries(parsed)) {
            if (!process.env[key]) process.env[key] = value;
          }
        } catch (envError) {
          throw new Error(`Unable to load packaged backend environment: ${envError.message || envError}`);
        }
      }

      const backendModule = require(serverFile);
      backendProcess = { inProcess: true, stopServer: backendModule.stopServer };
      backendOwned = true;
      const serverStarted = await backendModule.serverStartup;
      if (!serverStarted) throw new Error('The packaged backend failed to bind to 127.0.0.1:5000.');
      console.log('[Backend] Started via require() inside Electron main process on port', backendPort);
    }

    // Wait for backend to be ready
    await waitForBackend(backendURL, 200, 300);
    backendReady = true;
    console.log('[Backend] Ready and accepting connections');
    
    return true;
  } catch (error) {
    console.error('[Backend] Startup error:', error);
    backendError = error.message || String(error);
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
      req.on('error', (err) => {
        console.debug(`[Backend] Health check error: ${err.code || err.message}`);
        resolve(false);
      });
      req.setTimeout(5000, () => {
        req.destroy();
        console.debug('[Backend] Health check timeout');
        resolve(false);
      });
    });
  }

  console.log(`[Backend] Waiting for health endpoint at ${url}/api/health (max ${maxRetries} retries, ${delayMs}ms delay)`);
  for (let i = 0; i < maxRetries; i++) {
    try {
      const ok = await checkOnce();
      if (ok) {
        console.log(`[Backend] Health check passed after ${i} attempts`);
        return true;
      }
    } catch (err) {
      // ignore and retry
    }
    if (i < maxRetries - 1) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  throw new Error(`Backend did not become ready at ${url} after ${maxRetries * delayMs}ms`);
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
async function createWindow(resolvedDevUrl = null, backendAvailable = true) {
  const defaultIconPath = path.join(__dirname, '..', isPackaged ? 'dist' : 'public', 'icon.png');
  const iconPath = fs.existsSync(defaultIconPath)
    ? defaultIconPath
    : path.join(process.resourcesPath, 'icon.png');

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

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  });

  let startURL = productionIndex;
  if (isDev) {
    try {
      const devUrl = resolvedDevUrl || await resolveDevServerUrl();
      if (devUrl) {
        startURL = devUrl;
      } else {
        console.error('[Window] Local frontend development server is unavailable.');
        startURL = 'data:text/html,' + encodeURIComponent('<h1>InboxGuaranteed local frontend unavailable</h1><p>Start the local frontend (npm run dev) and restart Electron. The hosted Vercel frontend will not be loaded.</p>');
      }
    } catch (err) {
      console.error('[Window] Dev server probe failed:', err.message || err);
      startURL = 'data:text/html,' + encodeURIComponent('<h1>InboxGuaranteed local frontend unavailable</h1><p>Start the local frontend and restart Electron. The hosted Vercel frontend will not be loaded.</p>');
    }
  }

  if (!backendAvailable) {
    startURL = 'data:text/html,' + encodeURIComponent('<h1>InboxGuaranteed local backend unavailable</h1><p>The local backend could not start on http://127.0.0.1:5000. Electron will not fall back to the hosted Render backend.</p>');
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
    if (!backendAvailable) {
      console.error('[Window] Packaged local backend unavailable:', backendError);
      await mainWindow.loadFile(path.join(__dirname, 'backend-error.html'));
      return;
    }
    // Production mode: load from dist folder
    const distIndexPath = productionIndexPath;
    console.log('[Window] Production mode:', {
      isPackaged,
      distExists: fs.existsSync(distIndexPath),
      distPath: distIndexPath,
      distFileURL: productionIndex,
      resourcesPath: process.resourcesPath,
    });
    writeLog('[Window] Production mode', { isPackaged, distExists: fs.existsSync(distIndexPath), distPath: distIndexPath, resourcesPath: process.resourcesPath });

    if (fs.existsSync(distIndexPath)) {
      try {
        console.log(`[Window] Loading file: ${distIndexPath}`);
        writeLog('[Window] Loading file', distIndexPath);
        await mainWindow.loadFile(distIndexPath);
      } catch (err) {
        console.error('[Window] Failed to load file, fallback to file:// URL:', err.message || err);
        writeLog('[Window] Failed to load file', err && (err.stack || err.message || err));
        await mainWindow.loadURL(productionIndex);
      }
    } else {
      console.warn(`[Window] Dist file not found at ${distIndexPath}, attempting file:// URL: ${productionIndex}`);
      writeLog('[Window] Dist file not found', distIndexPath, productionIndex);
      try {
        await mainWindow.loadURL(productionIndex);
      } catch (err) {
        console.error('[Window] Failed to load file:// URL:', err.message || err);
        writeLog('[Window] Failed to load file:// URL', err && (err.stack || err.message || err));
        // Last resort: show an error page
        await mainWindow.loadURL('data:text/html,<h1>Failed to load application</h1><p>Contact support.</p>');
      }
    }
  }

  if (process.env.INBOXGUARANTEED_DEVTOOLS === '1') {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame) {
      console.error('[Window] Failed to load renderer:', { errorCode, errorDescription, validatedURL });
    }
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (level >= 2) {
      writeLog('[Renderer] Console error', { message, line, sourceId });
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
async function shutdown() {
  if (!backendProcess || !backendOwned) return;
  console.log('[Shutdown] Stopping owned backend...');

  if (backendProcess.inProcess) {
    if (backendProcess.stopServer) await backendProcess.stopServer();
    return;
  }

  if (typeof backendProcess.kill === 'function') {
    const child = backendProcess;
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 5000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
}

/**
 * App lifecycle events
 */
app.on('ready', async () => {
  if (!hasSingleInstanceLock) return;
  console.log('[App] Starting...');

  const devUrl = isDev ? await resolveDevServerUrl() : null;
  const backendStarted = await startBackend(devUrl || 'null');
  await createWindow(devUrl, backendStarted);

  if (!backendStarted) {
    console.warn('[App] Backend did not start successfully');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('backend-error', {
        message: backendError || 'Backend service failed to start. Some features may be unavailable.',
      });
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', async () => {
  if (mainWindow === null) {
    if (!backendReady) await startBackend(frontendOrigin);
    await createWindow(isDev ? await resolveDevServerUrl() : null, backendReady);
  }
});

let shutdownPromise;
app.on('before-quit', (event) => {
  if (!backendProcess || !backendOwned) return;
  event.preventDefault();
  if (shutdownPromise) return;
  shutdownPromise = shutdown()
    .catch((error) => console.error('[Shutdown] Backend shutdown failed:', error))
    .finally(() => {
      backendProcess = null;
      backendOwned = false;
      app.quit();
    });
});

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

ipcMain.handle('sorter-export-select-directory', async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot select an export directory.');
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose a folder for provider exports',
  });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };
  const exportId = randomUUID();
  const directory = path.resolve(result.filePaths[0]);
  sorterExportSessions.set(exportId, directory);
  return { cancelled: false, exportId, directoryName: path.basename(directory) || directory };
});

ipcMain.handle('sorter-export-stream-file', async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot export sorter results.');
  }
  const { exportId, filename, url, authorization, expectedCount } = payload || {};
  const directory = sorterExportSessions.get(exportId);
  if (!directory) throw new Error('Sorter export session expired. Choose the destination folder again.');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.(csv|txt)$/i.test(filename || '')) {
    throw new Error('Invalid provider export filename.');
  }
  if (typeof authorization !== 'string' || !/^Bearer\s+\S{8,}$/.test(authorization) || authorization.length > 8192) {
    throw new Error('A valid user session is required to export sorter results.');
  }
  if (!Number.isInteger(expectedCount) || expectedCount < 1) {
    throw new Error('Invalid expected provider record count.');
  }
  const requestedUrl = new URL(url);
  const configuredBackendUrl = backendURL && new URL(backendURL);
  if (!configuredBackendUrl || requestedUrl.origin !== configuredBackendUrl.origin
    || !/^\/sorter\/jobs\/[a-f\d]{24}\/export$/i.test(requestedUrl.pathname)
    || !['csv', 'txt'].includes(requestedUrl.searchParams.get('format'))
    || !requestedUrl.searchParams.get('provider')) {
    throw new Error('Invalid sorter export request.');
  }
  const client = requestedUrl.protocol === 'https:' ? https : http;
  const temporaryPath = path.join(directory, `${filename}.${exportId}.tmp`);
  await fs.promises.rm(temporaryPath, { force: true });
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(temporaryPath, { flags: 'wx' });
    const request = client.get(requestedUrl, { headers: { Authorization: authorization } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        output.destroy();
        fs.promises.rm(temporaryPath, { force: true }).finally(() => {
          reject(new Error(`Sorter export failed with HTTP ${response.statusCode || 'unknown'}.`));
        });
        return;
      }
      let exportedCount = 0;
      response.on('data', (chunk) => {
        for (const byte of chunk) {
          if (byte === 10) exportedCount += 1;
        }
      });
      response.pipe(output);
      output.once('finish', () => {
        if (exportedCount !== expectedCount) {
          fs.promises.rm(temporaryPath, { force: true }).finally(() => {
            reject(new Error(`Provider export count mismatch: expected ${expectedCount}, received ${exportedCount}.`));
          });
          return;
        }
        resolve({ success: true, count: exportedCount });
      });
      output.once('error', (error) => {
        fs.promises.rm(temporaryPath, { force: true }).finally(() => reject(error));
      });
    });
    request.setTimeout(60000, () => request.destroy(new Error('Sorter export request timed out.')));
    request.once('error', (error) => {
      output.destroy();
      fs.promises.rm(temporaryPath, { force: true }).finally(() => reject(error));
    });
  });
});

ipcMain.handle('sorter-export-finish-file', (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot finalize sorter exports.');
  }
  const { exportId, filename, success } = payload || {};
  const directory = sorterExportSessions.get(exportId);
  if (!directory || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.(csv|txt)$/i.test(filename || '')) {
    throw new Error('Invalid sorter export session or filename.');
  }
  const temporaryPath = path.join(directory, `${filename}.${exportId}.tmp`);
  if (success) {
    const destination = path.join(directory, filename);
    fs.rmSync(destination, { force: true });
    fs.renameSync(temporaryPath, destination);
  } else {
    fs.rmSync(temporaryPath, { force: true });
  }
  return { success: true };
});

ipcMain.handle('sorter-export-close', (event, exportId) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot close sorter exports.');
  }
  sorterExportSessions.delete(exportId);
  return { success: true };
});

ipcMain.handle('verifier-export-select-directory', async (event, format) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot select a verifier export directory.');
  }
  if (!['csv', 'txt'].includes(format)) throw new Error('Invalid verifier export format.');
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose a folder for verification exports',
  });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };

  const parentDirectory = path.resolve(result.filePaths[0]);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const directory = path.join(parentDirectory, `Verifier Export ${timestamp}-${randomUUID().slice(0, 8)}`);
  await fs.promises.mkdir(directory);
  const exportId = randomUUID();
  const filenames = ['Valid', 'Invalid', 'Risky'].map((classification) => `${classification}.${format}`);
  verifierExportSessions.set(exportId, { directory, format, filenames, completedFiles: new Set() });
  return { cancelled: false, exportId, directoryName: path.basename(directory) };
});

ipcMain.handle('verifier-export-stream-file', async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot export verifier results.');
  }
  const { exportId, filename, url, authorization, expectedCount } = payload || {};
  const exportSession = verifierExportSessions.get(exportId);
  if (!exportSession || !exportSession.filenames.includes(filename)) {
    throw new Error('Invalid verifier export session or filename.');
  }
  if (typeof authorization !== 'string' || !/^Bearer\s+\S{8,}$/.test(authorization) || authorization.length > 8192) {
    throw new Error('A valid user session is required to export verifier results.');
  }
  if (expectedCount !== null && expectedCount !== undefined
    && (!Number.isSafeInteger(expectedCount) || expectedCount < 0)) {
    throw new Error('Invalid expected verifier result count.');
  }
  let requestedUrl;
  try {
    requestedUrl = new URL(url);
  } catch {
    throw new Error('Invalid verifier export request URL.');
  }
  const configuredBackendUrl = backendURL && new URL(backendURL);
  const classification = filename.split('.')[0];
  if (!configuredBackendUrl || requestedUrl.origin !== configuredBackendUrl.origin
    || !/^\/email-verifier\/jobs\/[a-f\d]{24}\/export$/i.test(requestedUrl.pathname)
    || requestedUrl.searchParams.get('format') !== exportSession.format
    || requestedUrl.searchParams.get('classification') !== classification) {
    throw new Error('Invalid verifier export request.');
  }

  const client = requestedUrl.protocol === 'https:' ? https : http;
  const temporaryPath = path.join(exportSession.directory, `${filename}.${exportId}.tmp`);
  return new Promise((resolve, reject) => {
    let settled = false;
    let exportedCount = 0;
    const output = fs.createWriteStream(temporaryPath, { flags: 'wx' });
    const fail = (error) => {
      if (settled) return;
      settled = true;
      output.destroy();
      fs.promises.rm(temporaryPath, { force: true }).finally(() => reject(error));
    };
    const request = client.get(requestedUrl, { headers: { Authorization: authorization } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        fail(new Error(`Verifier export failed with HTTP ${response.statusCode || 'unknown'}.`));
        return;
      }
      const responseCount = Number(response.headers['x-export-count']);
      if (!Number.isSafeInteger(responseCount) || responseCount < 0) {
        response.resume();
        fail(new Error(`Invalid X-Export-Count header: ${response.headers['x-export-count'] || 'missing'}.`));
        return;
      }
      if (expectedCount !== null && expectedCount !== undefined && responseCount !== expectedCount) {
        response.resume();
        fail(new Error(`Verifier export count mismatch: expected ${expectedCount}, server reported ${responseCount}.`));
        return;
      }
      response.on('data', (chunk) => {
        for (const byte of chunk) {
          if (byte === 10) exportedCount += 1;
        }
      });
      response.once('aborted', () => fail(new Error('Verifier export response was interrupted.')));
      response.once('error', fail);
      output.once('finish', () => {
        if (settled) return;
        if (exportedCount !== responseCount) {
          fail(new Error(`Verifier export count mismatch: expected ${responseCount}, received ${exportedCount}.`));
          return;
        }
        settled = true;
        resolve({ success: true, count: exportedCount });
      });
      response.pipe(output);
    });
    request.setTimeout(300000, () => request.destroy(new Error('Verifier export request timed out.')));
    request.once('error', fail);
    output.once('error', fail);
  });
});

ipcMain.handle('verifier-export-finish-file', async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot finalize verifier exports.');
  }
  const { exportId, filename, success } = payload || {};
  const exportSession = verifierExportSessions.get(exportId);
  if (!exportSession || !exportSession.filenames.includes(filename)) {
    throw new Error('Invalid verifier export session or filename.');
  }
  const temporaryPath = path.join(exportSession.directory, `${filename}.${exportId}.tmp`);
  if (success) {
    const destination = path.join(exportSession.directory, filename);
    await fs.promises.copyFile(temporaryPath, destination, fs.constants.COPYFILE_EXCL);
    await fs.promises.rm(temporaryPath);
    exportSession.completedFiles.add(filename);
  } else {
    await fs.promises.rm(temporaryPath, { force: true });
  }
  return { success: true };
});

ipcMain.handle('verifier-export-close', async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot close verifier exports.');
  }
  const { exportId, success } = payload || {};
  const exportSession = verifierExportSessions.get(exportId);
  if (!exportSession) return { success: true };
  if (success) {
    const complete = exportSession.completedFiles.size === exportSession.filenames.length
      && exportSession.filenames.every((filename) => exportSession.completedFiles.has(filename));
    if (!complete) throw new Error('Verifier export is incomplete; all three classification files must be saved.');
  } else {
    try {
      await fs.promises.rm(exportSession.directory, { recursive: true, force: true });
    } finally {
      verifierExportSessions.delete(exportId);
    }
  }
  verifierExportSessions.delete(exportId);
  return { success: true };
});

ipcMain.handle('get-backend-url', () => {
  return backendURL;
});

ipcMain.handle('session-get-installation-id', () => {
  try {
    if (fs.existsSync(electronInstallationPath())) {
      const existing = fs.readFileSync(electronInstallationPath(), 'utf8').trim();
      if (existing) return existing;
    }
    const installationId = randomUUID();
    fs.writeFileSync(electronInstallationPath(), installationId, { encoding: 'utf8', mode: 0o600 });
    return installationId;
  } catch (error) {
    throw new Error(`Unable to persist Electron installation ID: ${error.message || error}`);
  }
});

ipcMain.handle('session-store', (event, payload) => {
  if (!payload?.token || !payload?.sessionId) throw new Error('Incomplete Electron session credentials.');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable.');
  const encrypted = safeStorage.encryptString(JSON.stringify(payload));
  fs.writeFileSync(electronCredentialPath(), encrypted);
  return { success: true };
});

ipcMain.handle('session-load', () => {
  if (!fs.existsSync(electronCredentialPath()) || !safeStorage.isEncryptionAvailable()) return null;
  const decrypted = safeStorage.decryptString(fs.readFileSync(electronCredentialPath()));
  return JSON.parse(decrypted);
});

ipcMain.handle('session-clear', () => {
  fs.rmSync(electronCredentialPath(), { force: true });
  return { success: true };
});

async function provisionBackendFromCentralSession() {
  if (!fs.existsSync(electronCredentialPath()) || !safeStorage.isEncryptionAvailable()) {
    throw new Error('A valid centralized Electron session is required before local backend configuration can be provisioned.');
  }
  const stored = JSON.parse(safeStorage.decryptString(fs.readFileSync(electronCredentialPath())));
  if (!stored?.token || !stored?.sessionId) {
    throw new Error('The centralized Electron session is incomplete.');
  }
  const response = await fetch(`${centralAuthURL}/api/auth/session/config`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${stored.token}`,
    },
    body: JSON.stringify({ sessionId: stored.sessionId }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || 'Unable to provision the local backend configuration.');
  }
  const config = data.config || {};
  if (!config.MONGODB_URI || !config.JWT_SECRET) {
    throw new Error('The central authentication service did not return complete local backend configuration.');
  }
  const content = [
    `MONGODB_URI=${JSON.stringify(config.MONGODB_URI)}`,
    `JWT_SECRET=${JSON.stringify(config.JWT_SECRET)}`,
  ].join('\n');
  fs.writeFileSync(backendConfigPath(), safeStorage.encryptString(content));
  const started = await startBackend(frontendOrigin);
  if (!started) throw new Error(backendError || 'The local backend could not start.');
  return { success: true };
}

ipcMain.handle('provision-backend', async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot provision the local backend.');
  }
  return provisionBackendFromCentralSession();
});

ipcMain.handle('central-auth-request', async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot use central authentication.');
  }
  const pathName = String(payload?.path || '');
  if (!/^\/api\/auth\/session\/(login|validate|heartbeat|logout|config)$/.test(pathName)) {
    throw new Error('Invalid central authentication endpoint.');
  }
  const requestUrl = new URL(pathName, centralAuthURL);
  const client = requestUrl.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.request(requestUrl, {
      method: payload.method || 'POST',
      headers: payload.headers || { 'Content-Type': 'application/json' },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({
        ok: response.statusCode >= 200 && response.statusCode < 300,
        status: response.statusCode,
        body,
      }));
    });
    request.setTimeout(30000, () => request.destroy(new Error('Central authentication request timed out.')));
    request.on('error', reject);
    if (payload.body) request.write(payload.body);
    request.end();
  });
});

ipcMain.handle('backend-status', () => {
  return {
    url: backendURL,
    port: backendPort,
    running: backendReady,
    ready: backendReady,
    owned: backendOwned,
    error: backendError,
  };
});

ipcMain.handle('backend-retry', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false, error: 'Application window is unavailable.' };
  if (isPackaged) {
    try {
      await provisionBackendFromCentralSession();
      await mainWindow.loadFile(productionIndexPath);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message || 'The local backend could not be provisioned.' };
    }
  }
  const started = await startBackend(frontendOrigin);
  if (!started) return { success: false, error: backendError || 'The local backend could not start.' };
  if (isDev) {
    const devUrl = await resolveDevServerUrl();
    if (!devUrl) return { success: false, error: 'The local frontend development server is unavailable.' };
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(productionIndexPath);
  }
  return { success: true };
});

ipcMain.handle('backend-configure', async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted window cannot configure the backend.');
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: 'Choose the InboxGuaranteed backend environment file',
    filters: [{ name: 'Environment file', extensions: ['env'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };
  const sourcePath = result.filePaths[0];
  const content = await fs.promises.readFile(sourcePath, 'utf8');
  const keys = new Set();
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)\s*=?/i);
    if (match) keys.add(match[1]);
  }
  const required = ['MONGODB_URI', 'JWT_SECRET'];
  const missing = required.filter((key) => !keys.has(key));
  if (missing.length) {
    throw new Error(`The environment file is missing required settings: ${missing.join(', ')}`);
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure backend configuration storage is unavailable.');
  }
  await fs.promises.writeFile(backendConfigPath(), safeStorage.encryptString(content));
  return { cancelled: false, success: true };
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

  if (backendProcess.inProcess || backendProcess.external) {
    return { success: false, error: 'Backend restart is unavailable for this backend process' };
  }

  try {
    await new Promise((resolve) => {
      const child = backendProcess;
      const timeout = setTimeout(resolve, 5000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill('SIGTERM');
    });
    backendProcess = null;
    backendReady = false;
    backendOwned = false;
  } catch (err) {
    console.warn('[Backend] Error while stopping backend for restart:', err.message);
  }

  const restarted = await startBackend(frontendOrigin);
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
