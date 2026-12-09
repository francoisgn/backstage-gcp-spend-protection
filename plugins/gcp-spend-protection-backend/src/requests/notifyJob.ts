/**
 * `spend-notify` job (issue #17): tells FinOps about each pending exception request, once, through gcp-core
 * notifications, with an optional ITSM ticket (gcp-core ITSM). The request is saved before any of this: a provider
 * outage only delays the notification, which is retried with a growing delay. A ticket already created is never
 * created again on a retry (the ITSM event is recorded as delivered on its own, with or without a ticket key), and a
 * mail already sent is never sent again.
 *
 * Each version of a request gets one mail and one ITSM event (issue #42): a requester update sends both again with
 * the new amount; the new event (`threshold_request.update`) names the earlier ticket, whose key the request keeps
 * until the new event brings one, even when the update lands while the run is sending the earlier version.
 *
 * A request is notified once every configured channel is done. A `skipped` answer (gcp-core `notifications.mode: log`,
 * gcp-core or ITSM in shadow mode), or no channel configured at all (no `finopsRecipients`, `itsm: false`), leaves the
 * request pending: it is counted `skipped` (not a failure of the run) and retried, so it is sent once a real channel
 * is configured.
 */
import { LoggerService } from '@backstage/backend-plugin-api';
import type {
  GcpItsmHook,
  NotificationProvider,
} from '@gcp-backstage/backstage-plugin-gcp-core-node';
import type { OutboxStore } from '../store/OutboxStore';
import type { SpendStore } from '../store/SpendStore';
import { errorSummary } from '../util/errorSummary';

export const SPEND_NOTIFY_JOB = 'spend-notify';
const BATCH = 50;

export interface RequestNotificationDeps {
  store: Pick<SpendStore, 'startJobRun' | 'finishJobRun'>;
  outbox: Pick<
    OutboxStore,
    | 'pendingRequestNotifications'
    | 'recordRequestNotification'
    | 'keepRequestTicket'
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
  | {
      status: 'succeeded' | 'failed';
      notified: number;
      skipped: number;
      failed: number;
    }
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
    let skipped = 0;
    let failed = 0;
    for (const r of pending) {
      let ticketKey = r.ticketKey;
      let ticketUrl = r.ticketUrl;
      let mailSent = r.mailSent;
      let itsmRecorded = r.itsmRecorded;
      // ok: no channel failed; done: every configured channel delivered.
      let ok = true;
      let mayMail = true;
      let newTicket = false;
      let done =
        deps.settings.itsm || deps.settings.finopsRecipients.length > 0;
      try {
        if (deps.settings.itsm && !itsmRecorded) {
          // A ticket already on the request belongs to an earlier version (a requester update): this version gets
          // its own event, which names that ticket.
          const previous = r.ticketKey;
          const t = await deps.itsm.recordEvent({
            plugin: 'gcp-spend-protection',
            action: previous
              ? 'threshold_request.update'
              : 'threshold_request.create',
            actorEmail: r.requesterEmail,
            projectId: r.projectId,
            summary: `Budget exception request for ${r.projectId}: ${
              r.requestedThreshold
            }${previous ? ` (updated; previous ticket ${previous})` : ''}`,
            details: {
              requestId: r.id,
              requestedThreshold: r.requestedThreshold,
              requestedCapMode: r.requestedCapMode,
              ...(previous ? { previousTicketKey: previous } : {}),
            },
          });
          if (t.status === 'failed') {
            ok = false;
            deps.logger.warn(
              `${SPEND_NOTIFY_JOB}: ITSM event of request ${r.id} failed: ${
                t.error ?? 'unknown'
              }`,
            );
          }
          if (t.status === 'recorded') itsmRecorded = true;
          else done = false;
          if (t.ticketKey) {
            ticketKey = t.ticketKey;
            ticketUrl = t.ticketUrl ?? null;
            newTicket = true;
          }
          // The mail waits for the ticket on a failure that a retry can clear; an event gcp-core refuses as invalid
          // (INVALID_REQUEST) never gets one, so the mail goes out without it and only the event is retried.
          mayMail = t.status !== 'failed' || t.error === 'INVALID_REQUEST';
        }
        if (mayMail && !mailSent && deps.settings.finopsRecipients.length > 0) {
          const ticket = ticketKey ? `\nTicket: ${ticketKey}` : '';
          const sent = await deps.notifications.send({
            to: deps.settings.finopsRecipients,
            subject: `Budget exception request for ${r.projectId}`,
            text: `${r.requesterEmail} asks for a monthly threshold of ${r.requestedThreshold} (${r.requestedCapMode}) on ${r.projectId}, above the self-service ceiling.\nJustification: ${r.justification}${ticket}`,
            ...(deps.link ? { link: deps.link } : {}),
            topic: 'spend.exception',
            severity: 'normal',
          });
          if (sent.status === 'failed') {
            ok = false;
            deps.logger.warn(
              `${SPEND_NOTIFY_JOB}: mail of request ${r.id} failed: ${
                sent.error ?? 'unknown'
              }`,
            );
          }
          if (sent.status === 'sent') mailSent = true;
          else done = false;
        }
      } catch (e) {
        ok = false;
        deps.logger.warn(
          `${SPEND_NOTIFY_JOB}: request ${r.id} not notified: ${errorSummary(
            e,
          )}`,
        );
      }
      const complete = ok && done;
      const recorded = await deps.outbox.recordRequestNotification(
        r,
        { notified: complete, mailSent, itsmRecorded, ticketKey, ticketUrl },
        deps.now(),
      );
      if (!recorded) {
        // Changed by its requester (or decided) during the run: the newer version is notified on the next run. A
        // ticket created in this run is still kept on the request, so it is not orphaned and the next event names it.
        if (newTicket && ticketKey) {
          await deps.outbox.keepRequestTicket(r.id, ticketKey, ticketUrl);
        }
        deps.logger.info(
          `${SPEND_NOTIFY_JOB}: request ${r.id} changed during the run; its current version is notified next run`,
        );
        skipped++;
      } else if (complete) notified++;
      else if (ok) skipped++;
      else failed++;
    }
    const status: 'succeeded' | 'failed' = failed > 0 ? 'failed' : 'succeeded';
    const summary = { status, notified, skipped, failed };
    await deps.store.finishJobRun(runId, status, deps.now(), summary);
    return summary;
  } catch (e) {
    const error = errorSummary(e);
    deps.logger.error(`${SPEND_NOTIFY_JOB} failed: ${error}`);
    await deps.store.finishJobRun(runId, 'failed', deps.now(), { error });
    return { status: 'failed', error };
  }
}
