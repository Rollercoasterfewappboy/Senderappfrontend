const packageJson = require('./package.json');
const path = require('path');

module.exports = {
  ...packageJson.build,
  artifactName: '${productName}-${version}-${arch}.${ext}',
  directories: {
    ...packageJson.build.directories,
    output: 'release-optimized',
  },
  extraFiles: [
    {
      from: path.resolve(__dirname, '..', 'senderbackend'),
      to: 'backend',
      filter: [
        '**/*',
        '!package-lock.json',
        '!*.log',
        '!.env',
        '!.env.example',
        '!uploads/**',
        '!tests/**',
        '!coverage/**',
        '!node_modules/.bin/**',
        '!node_modules/**/test/**',
        '!node_modules/**/tests/**',
        '!node_modules/**/examples/**',
        '!node_modules/**/docs/**',
        '!node_modules/**/*.md',
        '!node_modules/**/*.markdown',
      ],
    },
  ],
};
