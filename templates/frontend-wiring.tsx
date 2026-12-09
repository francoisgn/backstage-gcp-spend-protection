// New frontend system (packages/app/src/App.tsx): add the plugin to the features of createApp. It brings the page
// /gcp-spend (self-service spend, configuration drawer, exception requests) and its API client.
import { createApp } from '@backstage/frontend-defaults';
import gcpSpendProtectionPlugin from '@gcp-backstage/backstage-plugin-gcp-spend-protection';

export default createApp({
  features: [gcpSpendProtectionPlugin],
});

// Legacy frontend system (packages/app/src/App.tsx): register the legacy plugin's API by routing its page.
//
//   import { GcpSpendProtectionPage } from '@gcp-backstage/backstage-plugin-gcp-spend-protection';
//
//   <Route path="/gcp-spend" element={<GcpSpendProtectionPage />} />
//
// The legacy plugin (gcpSpendProtectionLegacyPlugin) provides the same API (plugin.gcp-spend-protection.api) through
// discovery and the authenticated fetch; add a sidebar link to /gcp-spend if you want one.
