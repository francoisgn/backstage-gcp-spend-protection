/**
 * Legacy frontend system export (issue #18): the same self-service page for apps not yet on the new frontend system.
 * Route it in `App.tsx`: `<Route path="/gcp-spend" element={<GcpSpendProtectionPage />} />`.
 */
import {
  createApiFactory,
  createPlugin,
  createRoutableExtension,
  createRouteRef,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/core-plugin-api';
import { GCP_SPEND_PROTECTION_PLUGIN_ID } from '@gcp-backstage/backstage-plugin-gcp-spend-protection-common';
import { GcpSpendClient, gcpSpendApiRef } from './api/GcpSpendClient';

/** @public */
export const legacyRootRouteRef = createRouteRef({
  id: GCP_SPEND_PROTECTION_PLUGIN_ID,
});

/** @public */
export const gcpSpendProtectionLegacyPlugin = createPlugin({
  id: GCP_SPEND_PROTECTION_PLUGIN_ID,
  apis: [
    createApiFactory({
      api: gcpSpendApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: ({ discoveryApi, fetchApi }) =>
        new GcpSpendClient({ discoveryApi, fetchApi }),
    }),
  ],
  routes: { root: legacyRootRouteRef },
});

/** The self-service page `/gcp-spend` for a legacy app. @public */
export const GcpSpendProtectionPage = gcpSpendProtectionLegacyPlugin.provide(
  createRoutableExtension({
    name: 'GcpSpendProtectionPage',
    component: () =>
      import('./components/ProjectSpendPage').then(m => m.ProjectSpendPage),
    mountPoint: legacyRootRouteRef,
  }),
);
