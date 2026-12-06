// New frontend system (packages/app/src/App.tsx): add the plugin to the features of createApp.
import { createApp } from '@backstage/frontend-defaults';
import gcpSpendProtectionPlugin from '@belayline/backstage-plugin-gcp-spend-protection';

export default createApp({
  features: [gcpSpendProtectionPlugin],
});

// Legacy frontend system: a createPlugin export and its pages arrive with LOT-002 (planned); the route will be
// <Route path="/gcp-spend" element={<GcpSpendProtectionPage />} />.
