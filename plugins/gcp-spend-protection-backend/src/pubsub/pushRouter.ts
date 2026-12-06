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
  store: Pick<SpendStore, 'findPolicyByBudgetId' | 'recordBudgetNotification'>;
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
      res.status(401).json({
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
    const policy = await deps.store.findPolicyByBudgetId(n.budgetId);
    const now = deps.now();
    if (!policy) {
      // Acknowledged: a budget this plugin does not manage must not be redelivered forever.
      deps.logger.info(
        `Budget notification for an unknown budget ${n.budgetId}: stored, no alert`,
      );
    }
    // The notification carries an actual threshold, a forecast one, both, or none (a status update).
    const kind =
      n.alertThresholdExceeded !== undefined
        ? 'ACTUAL'
        : n.forecastThresholdExceeded !== undefined
        ? 'FORECAST'
        : 'STATUS';
    const fraction = n.alertThresholdExceeded ?? n.forecastThresholdExceeded;
    // One transaction (store): a redelivery, even concurrent, is a duplicate and raises nothing; a failing signal
    // rolls the event back and answers 500, so Pub/Sub redelivers.
    await deps.store.recordBudgetNotification(
      {
        messageId,
        projectId: policy?.projectId ?? null,
        budgetId: n.budgetId,
        costAmount: n.costAmount,
        budgetAmount: n.budgetAmount,
        thresholdPct:
          fraction === undefined ? null : Math.round(fraction * 100),
        kind,
        receivedAt: now,
      },
      policy ? budgetNotificationToSignals(n, policy.projectId, now) : [],
    );
    res.status(204).end();
  });
  return router;
}
