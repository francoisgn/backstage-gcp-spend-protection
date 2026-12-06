import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { GCP_SPEND_PROTECTION_PLUGIN_ID } from '@belayline/backstage-plugin-gcp-spend-protection-common';
import Router from 'express-promise-router';

/**
 * Backend plugin of gcp-spend-protection (New Backend System). Routes are mounted under
 * `/api/gcp-spend-protection` and versioned `/v1` (SUITE.md §5).
 *
 * @public
 */
export const gcpSpendProtectionPlugin = createBackendPlugin({
  pluginId: GCP_SPEND_PROTECTION_PLUGIN_ID,
  register(env) {
    env.registerInit({
      deps: {
        httpRouter: coreServices.httpRouter,
      },
      async init({ httpRouter }) {
        const router = Router();
        router.get('/v1/health', (_req, res) => {
          res.json({ status: 'ok' });
        });
        httpRouter.use(router);
        httpRouter.addAuthPolicy({
          path: '/v1/health',
          allow: 'unauthenticated',
        });
      },
    });
  },
});
