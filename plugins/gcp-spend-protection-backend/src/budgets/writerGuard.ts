/**
 * Start-up guard (suite review class 4): a plugin that would really write budgets (`mode: active` and gcp-core out of
 * shadow mode) must not write them to a simulator, where the adopter would believe budgets exist. The backend refuses
 * to start and names the gcp-core key to set.
 */
import type { GcpCoreSettings } from '@gcp-backstage/backstage-plugin-gcp-core-node';
import type { SpendProtectionConfig } from '@gcp-backstage/backstage-plugin-gcp-spend-protection-common';

export function assertBudgetWritersAreReal(
  config: Pick<SpendProtectionConfig, 'mode' | 'mutationMode'>,
  settings: Pick<
    GcpCoreSettings,
    'shadowMode' | 'clientsMode' | 'gitopsProvider'
  >,
): void {
  if (config.mode !== 'active' || settings.shadowMode) return;
  if (config.mutationMode === 'api' && settings.clientsMode === 'simulated') {
    throw new Error(
      'gcpSpendProtection.mode is active and gcpCore.shadowMode is false, but gcpCore.clients.mode is simulated: budgets would be written to a simulator. Set gcpCore.clients.mode to google, or keep shadow mode.',
    );
  }
  if (
    config.mutationMode === 'gitops' &&
    settings.gitopsProvider === 'simulated'
  ) {
    throw new Error(
      'gcpSpendProtection.mode is active and gcpCore.shadowMode is false, but gcpCore.gitops.provider is simulated: budget changes would go to a simulator. Set gcpCore.gitops.provider, or keep shadow mode.',
    );
  }
}
