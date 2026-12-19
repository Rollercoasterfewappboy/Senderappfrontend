const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const frontendRoot = path.resolve(__dirname, '..');
const backendRoot = path.resolve(frontendRoot, '..', 'senderbackend');
const target = process.argv[2] || 'nsis';
const validTargets = new Set(['nsis', 'portable']);

if (!validTargets.has(target)) {
  throw new Error(`Unsupported Windows package target: ${target}`);
}

function run(command, args, options) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status}`);
  }
}

function shouldCopyBackendSource(sourcePath) {
  const relativePath = path.relative(backendRoot, sourcePath);
  if (!relativePath) return true;

  const normalizedPath = relativePath.replace(/\\/g, '/');
  const segments = normalizedPath.split('/');
  const fileName = segments[segments.length - 1];
  const excludedDirectories = new Set([
    '.git',
    '.sixth',
    'coverage',
    'dist',
    'inboxguaranteed-backend',
    'node_modules',
    'release',
    'tests',
    'uploads',
  ]);

  if (segments.some((segment) => excludedDirectories.has(segment))) return false;
  if (['.env', '.env.example', '.gitignore', '.pkgignore'].includes(fileName)) return false;
  if (fileName.endsWith('.map') || fileName.endsWith('.ts') || fileName.endsWith('.flow')) return false;
  if (/^(readme|changelog|license)(\.|$)/i.test(fileName)) return false;
  if (fileName.endsWith('.log') || /\.(md|markdown)$/i.test(fileName)) return false;
  if (
    segments.length === 1 &&
    /^(diagnoseEncryption|load-test|test-[^/]+)\.js$/i.test(fileName)
  ) {
    return false;
  }

  return true;
}

function npmCommand() {
  if (process.env.npm_execpath) {
    return {
      command: process.execPath,
      args: [process.env.npm_execpath, 'ci', '--omit=dev', '--no-audit', '--no-fund'],
      shell: false,
    };
  }

  const isWindows = process.platform === 'win32';
  return {
    command: isWindows ? 'npm.cmd' : 'npm',
    args: ['ci', '--omit=dev', '--no-audit', '--no-fund'],
    shell: isWindows,
  };
}

const backendStage = fs.mkdtempSync(path.join(os.tmpdir(), 'inboxguaranteed-backend-'));

try {
  fs.cpSync(backendRoot, backendStage, {
    recursive: true,
    filter: shouldCopyBackendSource,
  });

  const npm = npmCommand();
  run(npm.command, npm.args, {
    cwd: backendStage,
    shell: npm.shell,
  });

  fs.rmSync(path.join(backendStage, 'package-lock.json'), { force: true });

  const builderCli = require.resolve('electron-builder/cli.js', {
    paths: [frontendRoot],
  });
  const builderConfig = path.join(frontendRoot, 'electron-builder.config.cjs');

  run(
    process.execPath,
    [builderCli, '--win', target, '--x64', '--publish=never', '--config', builderConfig],
    {
      cwd: frontendRoot,
      env: {
        ...process.env,
        ELECTRON_BUILDER_COMPRESSION_LEVEL: '5',
        INBOXGUARANTEED_BACKEND_STAGE: backendStage,
      },
    }
  );
} finally {
  fs.rmSync(backendStage, { recursive: true, force: true });
}
