/**
 * `alert-resolve` job (spec §4.2 state machine, ADR 0005): resolves alerts of a past period or without a signal for
 * `alerts.quietHoursToResolve` hours. Scheduled on its own, so BUDGET alerts from Pub/Sub also resolve when the
 * billing export scan is off (review of LOT-001, finding 2). The caller holds the advisory lock.
 */
import { errorSummary } from '../util/errorSummary';
import { LoggerService } from '@backstage/backend-plugin-api';
import { monthProgress } from '@gcp-backstage/backstage-plugin-gcp-spend-protection-common';
import type { SpendStore } from '../store/SpendStore';

export const ALERT_RESOLVE_JOB = 'alert-resolve';

export type AlertResolutionSummary =
  | { status: 'succeeded'; resolved: number }
  | { status: 'failed'; error: string };

export async function runAlertResolution(deps: {
  store: Pick<
    SpendStore,
    'resolveStaleAlerts' | 'startJobRun' | 'finishJobRun'
  >;
  quietHours: number;
  logger: LoggerService;
  now: () => Date;
}): Promise<AlertResolutionSummary> {
  const now = deps.now();
  const runId = await deps.store.startJobRun(ALERT_RESOLVE_JOB, now);
  try {
    const resolved = await deps.store.resolveStaleAlerts(
      now,
      monthProgress(now).periodKey,
      deps.quietHours,
    );
    const summary = { status: 'succeeded' as const, resolved };
    await deps.store.finishJobRun(runId, 'succeeded', deps.now(), summary);
    return summary;
  } catch (e) {
    const error = errorSummary(e);
    deps.logger.error(`${ALERT_RESOLVE_JOB} failed: ${error}`);
    await deps.store.finishJobRun(runId, 'failed', deps.now(), { error });
    return { status: 'failed', error };
  }
}
