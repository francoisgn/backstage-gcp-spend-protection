/**
 * `spend-notify` job (issue #17): tells FinOps about each pending exception request, once, through gcp-core
 * notifications, with an optional ITSM ticket (gcp-core ITSM). The request is saved before any of this: a provider
 * outage only delays the notification, which is retried with a growing delay. A ticket already created is never
 * created again on a retry.
 */
import { LoggerService } from '@backstage/backend-plugin-api';
import type {
  GcpItsmHook,
  NotificationProvider,
} from '@belayline/backstage-plugin-gcp-core-node';
import type { OutboxStore } from '../store/OutboxStore';
import type { SpendStore } from '../store/SpendStore';
import { errorSummary } from '../util/errorSummary';

export const SPEND_NOTIFY_JOB = 'spend-notify';
const BATCH = 50;

export interface RequestNotificationDeps {
  store: Pick<SpendStore, 'startJobRun' | 'finishJobRun'>;
  outbox: Pick<
    OutboxStore,
    'pendingRequestNotifications' | 'recordRequestNotification'
  >;
  notifications: NotificationProvider;
  itsm: GcpItsmHook;
  /** `gcpSpendProtection.notifications`. */
  settings: { finopsRecipients: string[]; itsm: boolean };
  /** HTTPS link to the plugin page, from `app.baseUrl`; omitted when unknown. */
  link?: string;
  logger: LoggerService;
  now: () => Date;
}

export type RequestNotificationSummary =
  | { status: 'succeeded' | 'failed'; notified: number; failed: number }
  | { status: 'failed'; error: string };

export async function runRequestNotifications(
  deps: RequestNotificationDeps,
): Promise<RequestNotificationSummary> {
  const runId = await deps.store.startJobRun(SPEND_NOTIFY_JOB, deps.now());
  try {
    const pending = await deps.outbox.pendingRequestNotifications(
      deps.now(),
      BATCH,
    );
    let notified = 0;
    let failed = 0;
    for (const r of pending) {
      let ticketKey = r.ticketKey;
      let ticketUrl = r.ticketUrl;
      let ok = true;
      try {
        if (deps.settings.itsm && !ticketKey) {
          const t = await deps.itsm.recordEvent({
            plugin: 'gcp-spend-protection',
            action: 'threshold_request.create',
            actorEmail: r.requesterEmail,
            projectId: r.projectId,
            summary: `Budget exception request for ${r.projectId}: ${r.requestedThreshold}`,
            details: {
              requestId: r.id,
              requestedThreshold: r.requestedThreshold,
              requestedCapMode: r.requestedCapMode,
            },
          });
          if (t.status === 'failed') ok = false;
          ticketKey = t.ticketKey ?? null;
          ticketUrl = t.ticketUrl ?? null;
        }
        if (ok && deps.settings.finopsRecipients.length > 0) {
          const ticket = ticketKey ? `\nTicket: ${ticketKey}` : '';
          const sent = await deps.notifications.send({
            to: deps.settings.finopsRecipients,
            subject: `Budget exception request for ${r.projectId}`,
            text: `${r.requesterEmail} asks for a monthly threshold of ${r.requestedThreshold} (${r.requestedCapMode}) on ${r.projectId}, above the self-service ceiling.\nJustification: ${r.justification}${ticket}`,
            ...(deps.link ? { link: deps.link } : {}),
            topic: 'spend.exception',
            severity: 'normal',
          });
          if (sent.status === 'failed') ok = false;
        }
      } catch (e) {
        ok = false;
        deps.logger.warn(
          `${SPEND_NOTIFY_JOB}: request ${r.id} not notified: ${errorSummary(
            e,
          )}`,
        );
      }
      await deps.outbox.recordRequestNotification(
        r.id,
        { notified: ok, ticketKey, ticketUrl },
        deps.now(),
      );
      if (ok) notified++;
      else failed++;
    }
    const status: 'succeeded' | 'failed' = failed > 0 ? 'failed' : 'succeeded';
    const summary = { status, notified, failed };
    await deps.store.finishJobRun(runId, status, deps.now(), summary);
    return summary;
  } catch (e) {
    const error = errorSummary(e);
    deps.logger.error(`${SPEND_NOTIFY_JOB} failed: ${error}`);
    await deps.store.finishJobRun(runId, 'failed', deps.now(), { error });
    return { status: 'failed', error };
  }
}
