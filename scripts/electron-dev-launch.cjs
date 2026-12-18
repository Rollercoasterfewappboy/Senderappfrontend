const { spawn } = require('child_process');
const { spawnSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');

const frontendRoot = path.resolve(__dirname, '..');
const backendRoot = path.resolve(frontendRoot, '..', 'senderbackend');
const frontendPort = Number(process.env.VITE_PORT || 5173);
const frontendUrl = `http://127.0.0.1:${frontendPort}`;
const backendUrl = 'http://127.0.0.1:5000';
const timeoutMs = Number(process.env.INBOXGUARANTEED_START_TIMEOUT_MS || 120000);
const children = [];

function startNpm(args, cwd, label) {
  if (process.platform === 'win32') {
    return start(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], cwd, label);
  }
  return start('npm', args, cwd, label);
}

function start(command, args, cwd, label) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, VITE_PORT: String(frontendPort), VITE_HOST: '127.0.0.1' },
    stdio: 'inherit',
    shell: false,
  });
  child.label = label;
  children.push(child);
  child.on('exit', (code, signal) => {
    if (!stopping && code !== null) {
      console.error(`[Electron launcher] ${label} exited unexpectedly (code ${code}${signal ? `, signal ${signal}` : ''}).`);
    }
  });
  return child;
}

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.killed) continue;
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    } else {
      child.kill();
    }
  }
}

function probe(url) {
  return new Promise((resolve) => {
    const request = http.get(url, (response) => {
      response.resume();
      resolve(response.statusCode > 0 && response.statusCode < 500);
    });
    request.setTimeout(2000, () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
  });
}

async function waitFor(url, label) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await probe(url)) {
      console.log(`[Electron launcher] ${label} ready: ${url}`);
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.error(`[Electron launcher] Timed out waiting for ${label}: ${url}`);
  return false;
}

async function main() {
  if (!fs.existsSync(path.join(frontendRoot, 'node_modules'))) {
    throw new Error(`Frontend dependencies are missing at ${frontendRoot}. Run npm install in senderfrontend.`);
  }
  if (!fs.existsSync(path.join(backendRoot, 'node_modules'))) {
    throw new Error(`Backend dependencies are missing at ${backendRoot}. Run npm install in senderbackend.`);
  }

  const frontendAlreadyReady = await probe(frontendUrl);
  const backendAlreadyReady = await probe(`${backendUrl}/api/health`);
  if (!frontendAlreadyReady) {
    startNpm(['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(frontendPort), '--strictPort'], frontendRoot, 'local frontend');
  } else {
    console.log(`[Electron launcher] Reusing existing local frontend: ${frontendUrl}`);
  }
  if (!backendAlreadyReady) {
    startNpm(['start'], backendRoot, 'local backend');
  } else {
    console.log(`[Electron launcher] Reusing existing local backend: ${backendUrl}`);
  }

  const frontendReady = await waitFor(frontendUrl, 'local frontend');
  const backendReady = await waitFor(`${backendUrl}/api/health`, 'local backend');
  if (!frontendReady || !backendReady) {
    stop();
    process.exitCode = 1;
    return;
  }

  const electronCli = require.resolve('electron/cli.js', { paths: [frontendRoot] });
  process.env.NODE_ENV = 'development';
  process.env.ELECTRON_IS_DEV = '1';
  process.env.INBOXGUARANTEED_SERVICES_STARTED = '1';
  const electron = start(process.execPath, [electronCli, '.', '--disable-gpu', '--disable-software-rasterizer', '--sandbox=false'], frontendRoot, 'Electron');
  electron.on('exit', () => {
    stop();
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);

main().catch((error) => {
  console.error(`[Electron launcher] ${error.message || error}`);
  stop();
  process.exitCode = 1;
});
