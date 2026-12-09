import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { gcpSpendApiRef } from './api/GcpSpendClient';
import { fakeApi } from './components/testData';
import {
  GcpSpendProtectionPage,
  gcpSpendProtectionLegacyPlugin,
} from './legacy';

describe('legacy frontend export (issue #18)', () => {
  it('is a createPlugin plugin with the same id that registers the spend API', () => {
    expect(gcpSpendProtectionLegacyPlugin.getId()).toBe('gcp-spend-protection');
    const apis = [...gcpSpendProtectionLegacyPlugin.getApis()];
    expect(apis.map(a => a.api.id)).toEqual([
      'plugin.gcp-spend-protection.api',
    ]);
  });

  it('renders the same self-service page when GcpSpendProtectionPage is routed', async () => {
    // As a legacy App.tsx routes it: the routable extension is the element of its own <Route>.
    await renderInTestApp(
      <TestApiProvider apis={[[gcpSpendApiRef, fakeApi()]]}>
        <Routes>
          <Route path="/gcp-spend" element={<GcpSpendProtectionPage />} />
        </Routes>
      </TestApiProvider>,
      { routeEntries: ['/gcp-spend'] },
    );
    expect(
      await screen.findByRole('row', { name: /Demo A/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Project spend' }),
    ).toBeInTheDocument();
  });
});
