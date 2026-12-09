import {
  ApiBlueprint,
  coreExtensionData,
} from '@backstage/frontend-plugin-api';
import { createExtensionTester } from '@backstage/frontend-test-utils';
import {
  gcpSpendApiExtension,
  gcpSpendPage,
  gcpSpendProtectionPlugin,
} from './plugin';
import defaultExport from './index';

describe('gcp-spend-protection frontend plugin', () => {
  it('is the default export, with the plugin id gcp-spend-protection', () => {
    expect(defaultExport).toBe(gcpSpendProtectionPlugin);
    expect(gcpSpendProtectionPlugin.pluginId).toBe('gcp-spend-protection');
  });

  it('mounts the self-service page at /gcp-spend', () => {
    const tester = createExtensionTester(gcpSpendPage);
    expect(tester.get(coreExtensionData.routePath)).toBe('/gcp-spend');
  });

  it('provides the spend API through discovery and the authenticated fetch', () => {
    const factory = createExtensionTester(gcpSpendApiExtension).get(
      ApiBlueprint.dataRefs.factory,
    );
    expect(factory.api.id).toBe('plugin.gcp-spend-protection.api');
    expect(
      Object.values(factory.deps)
        .map((d: any) => d.id)
        .sort(),
    ).toEqual(['core.discovery', 'core.fetch']);
  });
});
