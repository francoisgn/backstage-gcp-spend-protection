import { mockServices } from '@backstage/backend-test-utils';
import {
  createSimulatedItsmHook,
  createSimulatedNotificationProvider,
} from '@belayline/backstage-plugin-gcp-core-node';
import { Knex } from 'knex';
import { applyMigrations } from '../store/migrations';
import { createOutboxStore, OutboxStore } from '../store/OutboxStore';
import { createSpendStore, SpendStore } from '../store/SpendStore';
import {
  createTestDatabase,
  describeWithPostgres,
} from '../store/testDatabase';
import { runRequestNotifications, SPEND_NOTIFY_JOB } from './notifyJob';

const T0 = new Date('2026-11-10T10:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

describeWithPostgres(`${SPEND_NOTIFY_JOB} job on PostgreSQL 16`, () => {
  let knex: Knex;
  let drop: () => Promise<void>;
  let store: SpendStore;
  let outbox: OutboxStore;
  beforeAll(async () => {
    ({ knex, drop } = await createTestDatabase());
    await applyMigrations(knex);
    store = createSpendStore(knex);
    outbox = createOutboxStore(knex);
  });
  afterAll(async () => drop?.());
  beforeEach(async () => {
    await knex('spend_threshold_requests').del();
  });

  const request = () =>
    store.createThresholdRequest({
      projectId: 'demo-project-001',
      requesterEmail: 'owner@example.com',
      requestedThreshold: 9000,
      requestedCapMode: 'SOFT',
      requestedMarginPct: null,
      justification: 'launch month',
      createdAt: T0,
    });

  function deps(
    over: Partial<Parameters<typeof runRequestNotifications>[0]> = {},
  ) {
    const notifications = createSimulatedNotificationProvider();
    const itsm = createSimulatedItsmHook();
    return {
      notifications,
      itsm,
      base: {
        store,
        outbox,
        notifications,
        itsm,
        settings: { finopsRecipients: ['finops@example.com'], itsm: true },
        link: 'https://backstage.example.com/gcp-spend',
        logger: mockServices.logger.mock(),
        now: () => at(1),
        ...over,
      },
    };
  }

  it('tells FinOps once, with an ITSM ticket when enabled, and records both', async () => {
    const { id } = await request();
    const { base, notifications, itsm } = deps();
    expect(await runRequestNotifications(base)).toMatchObject({
      status: 'succeeded',
      notified: 1,
      failed: 0,
    });
    expect(itsm.events).toEqual([
      expect.objectContaining({
        plugin: 'gcp-spend-protection',
        action: 'threshold_request.create',
        actorEmail: 'owner@example.com',
        projectId: 'demo-project-001',
      }),
    ]);
    expect(notifications.outbox).toEqual([
      expect.objectContaining({
        to: ['finops@example.com'],
        topic: 'spend.exception',
        link: 'https://backstage.example.com/gcp-spend',
      }),
    ]);
    expect(notifications.outbox[0].text).toContain('SIM-1');
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row).toMatchObject({ itsm_ticket_key: 'SIM-1' });
    expect(row.notified_at).not.toBeNull();
    await runRequestNotifications({ ...base, now: () => at(60) });
    expect(notifications.outbox).toHaveLength(1);
    expect(itsm.events).toHaveLength(1);
  });

  it('keeps the request and retries the notification when the provider fails, without a second ticket', async () => {
    await request();
    const { base, notifications, itsm } = deps();
    const send = notifications.send.bind(notifications);
    let down = true;
    notifications.send = async m =>
      down
        ? { status: 'failed', provider: 'simulated', error: 'smtp down' }
        : send(m);
    expect(await runRequestNotifications(base)).toMatchObject({ failed: 1 });
    expect(await knex('spend_threshold_requests').count({ n: '*' })).toEqual([
      { n: '1' },
    ]);
    down = false;
    await runRequestNotifications({ ...base, now: () => at(30) });
    expect(notifications.outbox).toHaveLength(1);
    expect(itsm.events).toHaveLength(1);
  });

  it('has nothing to send without a recipient or ITSM: done, nothing sent', async () => {
    await request();
    const { base, notifications } = deps({
      settings: { finopsRecipients: [], itsm: false },
    });
    expect(await runRequestNotifications(base)).toMatchObject({ notified: 1 });
    expect(notifications.outbox).toEqual([]);
  });
});
