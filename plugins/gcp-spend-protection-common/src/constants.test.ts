import {
  GCP_SPEND_PROTECTION_CONFIG_ROOT,
  GCP_SPEND_PROTECTION_PLUGIN_ID,
} from './constants';

describe('suite constants', () => {
  it('uses the plugin id and config root of SUITE.md §1', () => {
    expect(GCP_SPEND_PROTECTION_PLUGIN_ID).toBe('gcp-spend-protection');
    expect(GCP_SPEND_PROTECTION_CONFIG_ROOT).toBe('gcpSpendProtection');
  });
});
