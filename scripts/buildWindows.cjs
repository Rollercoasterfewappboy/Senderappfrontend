const path = require('path');
const { spawnSync } = require('child_process');

const frontendRoot = path.resolve(__dirname, '..');
const target = process.argv[2] || 'nsis';
const validTargets = new Set(['nsis', 'portable']);

if (!validTargets.has(target)) {
  throw new Error(`Unsupported Windows package target: ${target}`);
}

const builderCli = require.resolve('electron-builder/cli.js', {
  paths: [frontendRoot],
});
const builderConfig = path.join(frontendRoot, 'electron-builder.config.cjs');
const result = spawnSync(
  process.execPath,
  [builderCli, '--win', target, '--x64', '--publish=never', '--config', builderConfig],
  {
    cwd: frontendRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      ELECTRON_BUILDER_COMPRESSION_LEVEL: '5',
    },
  },
);

if (result.error) throw result.error;
if (result.status !== 0) {
  throw new Error(`electron-builder exited with status ${result.status}`);
}
