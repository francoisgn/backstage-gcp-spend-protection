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
 *
 * An ITSM event that gcp-core refuses as invalid (`INVALID_REQUEST`, issue #50) is refused for good: the request
 * records the terminal `notify_failed` state with that reason and its audit row in one transaction, the run reports
 * it failed once, and the event is never sent again for this version of the request (a requester update clears it).
 * The mail does not wait for it and keeps its own retry. Any other failure is transient and retried.
 */
import { LoggerService } from '@backstage/backend-plugin-api';
import type {
  GcpItsmHook,
  NotificationProvider,
} from '@gcp-backstage/backstage-plugin-gcp-core-node';
import type { OutboxStore } from '../store/OutboxStore';
import type { SpendStore } from '../store/SpendStore';
import type { TransactionalWrites } from '../store/transactionalWrites';
import { errorSummary } from '../util/errorSummary';

export const SPEND_NOTIFY_JOB = 'spend-notify';
const BATCH = 50;
const ACTOR = `system:${SPEND_NOTIFY_JOB}`;
/** gcp-core error codes that a retry can never clear: the ITSM event is refused for good. */
const FINAL_ITSM_ERRORS: ReadonlySet<string> = new Set(['INVALID_REQUEST']);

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
  /** A final refusal and its audit row are written in one transaction. */
  writes: TransactionalWrites;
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
      // ok: no channel failed in a way a retry can clear; done: every configured channel delivered, or refused for
      // good (a final refusal is reported as a failure of this run, once).
      let ok = true;
      let refusal: string | undefined;
      let mayMail = true;
      let newTicket = false;
      let done =
        deps.settings.itsm || deps.settings.finopsRecipients.length > 0;
      try {
        if (
          deps.settings.itsm &&
          !itsmRecorded &&
          r.notifyFailedReason === null
        ) {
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
          const final =
            t.status === 'failed' && FINAL_ITSM_ERRORS.has(t.error ?? '');
          if (t.status === 'failed') {
            deps.logger.warn(
              `${SPEND_NOTIFY_JOB}: ITSM event of request ${r.id} failed: ${
                t.error ?? 'unknown'
              }${final ? ' (refused for good, not retried)' : ''}`,
            );
          }
          if (t.status === 'recorded') itsmRecorded = true;
          else if (final) refusal = t.error;
          else {
            done = false;
            if (t.status === 'failed') ok = false;
          }
          if (t.ticketKey) {
            ticketKey = t.ticketKey;
            ticketUrl = t.ticketUrl ?? null;
            newTicket = true;
          }
          // The mail waits for the ticket on a failure that a retry can clear; an event refused for good never gets
          // one, so the mail goes out without it.
          mayMail = t.status !== 'failed' || final;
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
      const outcome = {
        notified: complete,
        mailSent,
        itsmRecorded,
        ticketKey,
        ticketUrl,
      };
      const recorded = refusal
        ? await deps.writes(async tx => {
            const written = await tx.outbox.recordRequestNotification(
              r,
              { ...outcome, notifyFailedReason: refusal },
              deps.now(),
            );
            if (written) {
              await tx.audit.append({
                actor: ACTOR,
                action: 'threshold_request.notify_failed',
                target: r.projectId,
                reason: refusal,
                dryRun: false,
                details: { requestId: r.id, channel: 'itsm' },
              });
            }
            return written;
          })
        : await deps.outbox.recordRequestNotification(r, outcome, deps.now());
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
      } else if (refusal) failed++;
      else if (complete) notified++;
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
