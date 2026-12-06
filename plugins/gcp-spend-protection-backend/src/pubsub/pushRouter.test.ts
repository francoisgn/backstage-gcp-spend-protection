import { mockServices } from '@backstage/backend-test-utils';
import express from 'express';
import request from 'supertest';
import { createPushRouter, PushDeps } from './pushRouter';

const now = new Date('2026-11-10T08:00:00Z');

const notification = {
  budgetDisplayName: 'spend-protection demo-project-001',
  costAmount: 910,
  costIntervalStart: '2026-11-01T00:00:00Z',
  budgetAmount: 1000,
  budgetAmountType: 'SPECIFIED_AMOUNT',
  alertThresholdExceeded: 0.9,
  currencyCode: 'EUR',
};
const push = (
  data: unknown,
  attributes: Record<string, string> = {
    budgetId: 'b-123',
    schemaVersion: '1.0',
  },
  messageId = 'm-1',
) => ({
  message: {
    data: Buffer.from(
      typeof data === 'string' ? data : JSON.stringify(data),
    ).toString('base64'),
    attributes,
    messageId,
    publishTime: '2026-11-10T07:59:00Z',
  },
  subscription:
    'projects/<gcp-project-id>/subscriptions/spend-protection-budget-push',
});

function setup(verifyOk = true) {
  const events = new Map<string, unknown>();
  const signals: unknown[] = [];
  let apply = async (_s: unknown): Promise<void> => {};
  const deps: PushDeps = {
    logger: mockServices.logger.mock(),
    now: () => now,
    verify: jest.fn(async () =>
      verifyOk
        ? { ok: true as const }
        : { ok: false as const, reason: 'wrong_audience' as const },
    ),
    store: {
      async findPolicyByBudgetId(id: string) {
        return id === 'b-123'
          ? ({ projectId: 'demo-project-001' } as any)
          : undefined;
      },
      // Mirrors the store's transaction: duplicate → nothing; a failing signal → nothing stored.
      async recordBudgetNotification(e: any, raised: any[]) {
        if (events.has(e.messageId)) return 'duplicate' as const;
        const applied: unknown[] = [];
        for (const s of raised) {
          await apply(s);
          applied.push(s);
        }
        signals.push(...applied);
        events.set(e.messageId, e);
        return 'inserted' as const;
      },
    },
  };

  const app = express();
  app.use(createPushRouter(deps));
  const failSignals = () => {
    apply = async () => {
      throw new Error('database down');
    };
  };
  return { app, deps, events, signals, failSignals };
}

describe('POST /v1/pubsub/budget', () => {
  it('stores a verified notification once and raises a BUDGET signal (204 = ack)', async () => {
    const { app, events, signals } = setup();
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(notification));
    expect(res.status).toBe(204);
    expect(events.get('m-1')).toMatchObject({
      projectId: 'demo-project-001',
      budgetId: 'b-123',
      thresholdPct: 90,
      kind: 'ACTUAL',
    });
    expect(signals).toEqual([
      expect.objectContaining({
        signalType: 'BUDGET',
        thresholdPct: 90,
        severity: 'WARNING',
        projectId: 'demo-project-001',
      }),
    ]);
  });

  it('acknowledges a redelivered message without a second signal', async () => {
    const { app, signals } = setup();
    await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(notification));
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(notification));
    expect(res.status).toBe(204);
    expect(signals).toHaveLength(1);
  });

  it('answers 401 and stores nothing when the token is refused', async () => {
    const { app, events, deps } = setup(false);
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(notification));
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: { code: 'UNAUTHENTICATED', message: 'invalid push token' },
    });
    expect(events.size).toBe(0);
    expect(deps.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('wrong_audience'),
    );
  });

  it('acknowledges an unknown budget (no retry storm), logs it, raises nothing', async () => {
    const { app, signals, deps } = setup();
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(notification, { budgetId: 'b-unknown' }));
    expect(res.status).toBe(204);
    expect(signals).toHaveLength(0);
    expect(deps.logger.info).toHaveBeenCalledWith(
      expect.stringContaining('b-unknown'),
    );
  });

  it('answers 500 and stores no event when raising the signal fails, so Pub/Sub redelivers', async () => {
    const { app, events, failSignals } = setup();
    failSignals();
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(notification));
    expect(res.status).toBe(500);
    expect(events.size).toBe(0);
  });

  it('stores a forecast-only notification as FORECAST with its threshold', async () => {
    const { app, events, signals } = setup();
    const { alertThresholdExceeded: _a, ...rest } = notification;
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push({ ...rest, forecastThresholdExceeded: 1.0 }));
    expect(res.status).toBe(204);
    expect(events.get('m-1')).toMatchObject({
      kind: 'FORECAST',
      thresholdPct: 100,
    });
    expect(signals).toEqual([expect.objectContaining({ basis: 'FORECAST' })]);
  });

  it('acknowledges a notification without a crossed threshold without a signal', async () => {
    const { app, signals, events } = setup();
    const { alertThresholdExceeded: _a, ...quiet } = notification;
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(push(quiet));
    expect(res.status).toBe(204);
    expect(events.size).toBe(1);
    expect(events.get('m-1')).toMatchObject({
      kind: 'STATUS',
      thresholdPct: null,
    });
    expect(signals).toHaveLength(0);
  });

  it.each([
    ['no message', {}],
    ['data that is not base64 JSON', push('not json')],
    [
      'a payload without costAmount',
      push({ ...notification, costAmount: undefined }),
    ],
    [
      'no messageId',
      {
        message: {
          data: push(notification).message.data,
          attributes: { budgetId: 'b-123' },
        },
      },
    ],
  ])('answers 400 on %s', async (_name, body) => {
    const { app, signals } = setup();
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_REQUEST');
    expect(signals).toHaveLength(0);
  });

  it('accepts the snake_case message_id form', async () => {
    const { app, events } = setup();
    const body = push(notification);
    const { messageId, ...rest } = body.message;
    const res = await request(app)
      .post('/v1/pubsub/budget')
      .set('authorization', 'Bearer t')
      .send({ ...body, message: { ...rest, message_id: messageId } });
    expect(res.status).toBe(204);
    expect(events.has('m-1')).toBe(true);
  });
});
