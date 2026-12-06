import { gcpSpendProtectionPlugin } from './plugin';
import defaultExport from './index';

describe('gcp-spend-protection frontend plugin', () => {
  it('is the default export, with the plugin id gcp-spend-protection', () => {
    expect(defaultExport).toBe(gcpSpendProtectionPlugin);
    expect(gcpSpendProtectionPlugin.pluginId).toBe('gcp-spend-protection');
  });
});
