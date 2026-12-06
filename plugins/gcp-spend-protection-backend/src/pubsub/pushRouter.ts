/**
 * `POST /v1/pubsub/budget`: Cloud Billing budget notifications pushed by Pub/Sub (ADR 0002). Body format and the
 * acknowledging status codes (102, 200, 201, 202, 204) per https://docs.cloud.google.com/pubsub/docs/push; payload
 * per https://docs.cloud.google.com/billing/docs/how-to/budgets-programmatic-notifications (read 2026-12-06).
 */
import { LoggerService } from '@backstage/backend-plugin-api';
import {
  budgetNotificationToSignals,
  parseBudgetNotification,
} from '@belayline/backstage-plugin-gcp-spend-protection-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { SpendStore } from '../store/SpendStore';
import type { PushVerifier } from './oidcVerifier';

export interface PushDeps {
  logger: LoggerService;
  verify: PushVerifier;
  store: Pick<
    SpendStore,
    | 'findPolicyByBudgetId'
    | 'hasBudgetEvent'
    | 'recordBudgetEvent'
    | 'applyAlertSignal'
  >;
  now: () => Date;
}

const pushBodySchema = z.object({
  message: z
    .object({
      data: z.string().min(1),
      attributes: z.record(z.string(), z.string()).optional(),
      messageId: z.string().min(1).optional(),
      message_id: z.string().min(1).optional(),
    })
    .refine(m => m.messageId || m.message_id, {
      message: 'messageId is required',
    }),
  subscription: z.string().optional(),
});

const badRequest = (res: express.Response, message: string) =>
  res.status(400).json({ error: { code: 'INVALID_REQUEST', message } });

export function createPushRouter(deps: PushDeps): express.Router {
  const router = Router();
  router.use(express.json({ limit: '64kb' }));

  router.post('/v1/pubsub/budget', async (req, res) => {
    const verdict = await deps.verify(req.header('authorization'));
    if (!verdict.ok) {
      deps.logger.warn(`Refused a budget push request: ${verdict.reason}`);
      res
        .status(401)
        .json({
          error: { code: 'UNAUTHENTICATED', message: 'invalid push token' },
        });
      return;
    }
    const body = pushBodySchema.safeParse(req.body);
    if (!body.success) {
      badRequest(res, 'not a Pub/Sub push message');
      return;
    }
    const message = body.data.message;
    const messageId = (message.messageId ?? message.message_id)!;
    let data: unknown;
    try {
      data = JSON.parse(Buffer.from(message.data, 'base64').toString('utf8'));
    } catch {
      badRequest(res, 'message data is not base64-encoded JSON');
      return;
    }
    const parsed = parseBudgetNotification(data, message.attributes ?? {});
    if (!parsed.ok) {
      badRequest(res, 'not a budget notification');
      return;
    }
    const n = parsed.value;
    if (await deps.store.hasBudgetEvent(messageId)) {
      res.status(204).end();
      return;
    }
    const policy = await deps.store.findPolicyByBudgetId(n.budgetId);
    const now = deps.now();
    if (policy) {
      // Signals first, the event last: if a signal fails the request answers 500, Pub/Sub redelivers, and the
      // message is processed again instead of being lost as a duplicate. A concurrent redelivery can at worst
      // count one extra occurrence on the same alert (the alert itself stays unique).
      for (const signal of budgetNotificationToSignals(
        n,
        policy.projectId,
        now,
      )) {
        await deps.store.applyAlertSignal(signal);
      }
    } else {
      // Acknowledged: a budget this plugin does not manage must not be redelivered forever.
      deps.logger.info(
        `Budget notification for an unknown budget ${n.budgetId}: stored, no alert`,
      );
    }
    await deps.store.recordBudgetEvent({
      messageId,
      projectId: policy?.projectId ?? null,
      budgetId: n.budgetId,
      costAmount: n.costAmount,
      budgetAmount: n.budgetAmount,
      thresholdPct:
        n.alertThresholdExceeded === undefined
          ? null
          : Math.round(n.alertThresholdExceeded * 100),
      kind: 'ACTUAL',
      receivedAt: now,
    });
    res.status(204).end();
  });
  return router;
}
