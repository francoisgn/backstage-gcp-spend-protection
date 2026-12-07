import {
  ApiBlueprint,
  createFrontendPlugin,
  createRouteRef,
  discoveryApiRef,
  fetchApiRef,
  PageBlueprint,
} from '@backstage/frontend-plugin-api';
import { GCP_SPEND_PROTECTION_PLUGIN_ID } from '@gcp-backstage/backstage-plugin-gcp-spend-protection-common';
import { GcpSpendClient, gcpSpendApiRef } from './api/GcpSpendClient';

/** Route of the self-service page `/gcp-spend` (issue #13). @public */
export const gcpSpendRouteRef = createRouteRef();

/** REST client of the backend, through discovery and the authenticated fetch. @public */
export const gcpSpendApiExtension = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: gcpSpendApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: ({ discoveryApi, fetchApi }) =>
        new GcpSpendClient({ discoveryApi, fetchApi }),
    }),
});

/** Self-service page: the caller's projects, spend, pacing, caps and requests (issues #13, #14, #17). @public */
export const gcpSpendPage = PageBlueprint.make({
  params: {
    path: '/gcp-spend',
    title: 'GCP spend',
    routeRef: gcpSpendRouteRef,
    loader: () =>
      import('./components/ProjectSpendPage').then(m => <m.ProjectSpendPage />),
  },
});

/**
 * Frontend plugin of gcp-spend-protection (new frontend system). LOT-002 adds the self-service page; LOT-003 (admin)
 * and LOT-004 (BI) add theirs.
 *
 * @public
 */
export const gcpSpendProtectionPlugin = createFrontendPlugin({
  pluginId: GCP_SPEND_PROTECTION_PLUGIN_ID,
  info: { packageJson: () => import('../package.json') },
  routes: { root: gcpSpendRouteRef },
  extensions: [gcpSpendApiExtension, gcpSpendPage],
});
