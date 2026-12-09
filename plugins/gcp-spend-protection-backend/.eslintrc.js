// Import boundary (ADR 0001): the backend never imports the frontend or browser-side Backstage packages.
const boundary = require('../../scripts/eslint-import-boundary.cjs');

module.exports = boundary(__dirname, [
  '@gcp-backstage/backstage-plugin-gcp-spend-protection',
  '@gcp-backstage/backstage-plugin-gcp-spend-protection/**',
  '@backstage/core-*',
  '@backstage/core-*/**',
  '@backstage/frontend-*',
  '@backstage/frontend-*/**',
  '@backstage/plugin-*-react',
  '@backstage/plugin-*-react/**',
]);
