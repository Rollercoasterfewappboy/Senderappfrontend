const path = require('path');
const packageJson = require('./package.json');
const backendStage = process.env.INBOXGUARANTEED_BACKEND_STAGE;

if (!backendStage) {
  throw new Error('INBOXGUARANTEED_BACKEND_STAGE must point to a prepared production backend.');
}

module.exports = {
  ...packageJson.build,
  artifactName: '${productName}-${version}-${arch}.${ext}',
  directories: {
    ...packageJson.build.directories,
    output: 'release-optimized',
  },
  extraFiles: [
    {
      from: path.resolve(backendStage),
      to: 'backend',
      filter: [
        '!package-lock.json',
        '!*.log',
        '!.env',
        '!.env.example',
        '!uploads/**',
        '!node_modules/.bin/**',
        '!node_modules/.package-lock.json',
        '!node_modules/**/.bin/**',
        '!node_modules/**/test/**',
        '!node_modules/**/tests/**',
        '!node_modules/**/examples/**',
        '!node_modules/**/docs/**',
        '!node_modules/**/*.md',
        '!node_modules/**/*.markdown',
        '!**/*.map',
        '!**/*.ts',
        '!**/*.flow',
        '!**/__snapshots__/**',
        '!**/CHANGELOG*',
        '!**/README*',
      ],
    },
  ],
};
