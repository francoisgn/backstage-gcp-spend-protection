// Import boundary (ADR 0001): `-common` is isomorphic. It imports no Backstage backend or frontend package, none of
// the other packages of this plugin, and nothing Node-only (express). It shares contracts and pure engines.
const boundary = require('../../scripts/eslint-import-boundary.cjs');

module.exports = boundary(__dirname, [
  '@gcp-backstage/backstage-plugin-gcp-spend-protection',
  '@gcp-backstage/backstage-plugin-gcp-spend-protection/**',
  '@gcp-backstage/backstage-plugin-gcp-spend-protection-backend',
  '@gcp-backstage/backstage-plugin-gcp-spend-protection-backend/**',
  '@gcp-backstage/backstage-plugin-gcp-spend-protection-node',
  '@gcp-backstage/backstage-plugin-gcp-spend-protection-node/**',
  '@backstage/backend-*',
  '@backstage/backend-*/**',
  '@backstage/plugin-*',
  '@backstage/plugin-*/**',
  '!@backstage/plugin-*-common',
  '!@backstage/plugin-*-common/**',
  '@backstage/core-*',
  '@backstage/core-*/**',
  '@backstage/frontend-*',
  '@backstage/frontend-*/**',
  'express',
  'express/**',
]);
