/**
 * `POST /v1/pubsub/budget`: Cloud Billing budget notifications pushed by Pub/Sub (ADR 0002). Body format and the
 * acknowledging status codes (102, 200, 201, 202, 204) per https://docs.cloud.google.com/pubsub/docs/push; payload
 * per https://docs.cloud.google.com/billing/docs/how-to/budgets-programmatic-notifications (read 2026-12-06): the data
 * carries `budgetDisplayName`, the attributes `billingAccountId` and `budgetId`.
 *
 * A notification is tied to a project by its budget id. A budget the plugin did not create itself (`mutationMode:
 * gitops`: the adopter's IaC applies the budget file) is tied by its display name, `gcp-spend-protection <project-id>`,
 * on its first notification, and its id is recorded (issue #16).
 */
import { LoggerService } from '@backstage/backend-plugin-api';
import {
  BudgetNotification,
  budgetNotificationToSignals,
  parseBudgetNotification,
  projectIdFromBudgetDisplayName,
} from '@belayline/backstage-plugin-gcp-spend-protection-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { ProjectPolicy, SpendStore } from '../store/SpendStore';
import type { PushVerifier } from './oidcVerifier';

export interface PushDeps {
  logger: LoggerService;
  verify: PushVerifier;
  store: Pick<
    SpendStore,
    | 'findPolicyByBudgetId'
    | 'getPolicy'
    | 'setBudgetResource'
    | 'recordBudgetNotification'
  >;
  /** `gcpSpendProtection.mutationMode`: in gitops the IaC owns the budget, so a newer id replaces the recorded one. */
  mutationMode: 'api' | 'gitops';
  /** `gcpSpendProtection.billingAccountId`: when set, a budget of another billing account is never tied to a project. */
  billingAccountId?: string;
  now: () => Date;
}

const RESOURCE_ID = /^[A-Za-z0-9_-]+$/;

/** Ties a budget the plugin does not know by id to its project through its display name, and records its id. */
async function learnBudget(
  deps: PushDeps,
  n: BudgetNotification,
): Promise<ProjectPolicy | undefined> {
  const projectId = projectIdFromBudgetDisplayName(n.budgetDisplayName);
  const account = n.billingAccountId ?? deps.billingAccountId;
  if (!projectId || !account) return undefined;
  if (deps.billingAccountId && account !== deps.billingAccountId) {
    return undefined;
  }
  if (!RESOURCE_ID.test(account) || !RESOURCE_ID.test(n.budgetId)) {
    return undefined;
  }
  const policy = await deps.store.getPolicy(projectId);
  if (!policy) return undefined;
  // In api mode the plugin manages the budget it recorded: another budget with the same name never replaces it.
  if (policy.budgetResourceName && deps.mutationMode !== 'gitops') {
    return undefined;
  }
  const name = `billingAccounts/${account}/budgets/${n.budgetId}`;
  await deps.store.setBudgetResource(projectId, name);
  deps.logger.info(
    `Budget ${n.budgetId} tied to ${projectId} by its display name`,
  );
  return { ...policy, budgetResourceName: name };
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
    const policy =
      (await deps.store.findPolicyByBudgetId(n.budgetId)) ??
      (await learnBudget(deps, n));
    const now = deps.now();
    if (!policy) {
      // Acknowledged: a budget this plugin does not manage must not be redelivered forever.
      deps.logger.info(
        `Budget notification for an unknown budget ${n.budgetId}: stored, no alert`,
      );
    }
    // The notification carries an actual threshold, a forecast one, both, or none (a status update).
    let kind = 'STATUS';
    if (n.alertThresholdExceeded !== undefined) kind = 'ACTUAL';
    else if (n.forecastThresholdExceeded !== undefined) kind = 'FORECAST';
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
