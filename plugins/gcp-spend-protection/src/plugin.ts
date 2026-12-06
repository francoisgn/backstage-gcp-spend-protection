import { createFrontendPlugin } from '@backstage/frontend-plugin-api';
import { GCP_SPEND_PROTECTION_PLUGIN_ID } from '@belayline/backstage-plugin-gcp-spend-protection-common';

/**
 * Frontend plugin of gcp-spend-protection (new frontend system). Pages arrive with LOT-002 (self-service),
 * LOT-003 (admin) and LOT-004 (BI).
 *
 * @public
 */
export const gcpSpendProtectionPlugin = createFrontendPlugin({
  pluginId: GCP_SPEND_PROTECTION_PLUGIN_ID,
  info: { packageJson: () => import('../package.json') },
  extensions: [],
});
