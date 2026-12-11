import { mockServices } from '@backstage/backend-test-utils';
import {
  createSimulatedItsmHook,
  createSimulatedNotificationProvider,
} from '@gcp-backstage/backstage-plugin-gcp-core-node';
import { Knex } from 'knex';
import { applyMigrations } from '../store/migrations';
import { createOutboxStore, OutboxStore } from '../store/OutboxStore';
import { createSpendStore, SpendStore } from '../store/SpendStore';
import { createTransactionalWrites } from '../store/transactionalWrites';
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
    await knex('spend_audit_log').del();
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
        writes: createTransactionalWrites(knex),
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

  it('a failed ITSM event fails the request in the run: no mail without its ticket, retried later', async () => {
    const { id } = await request();
    const { base, notifications, itsm } = deps();
    const record = itsm.recordEvent.bind(itsm);
    let down = true;
    itsm.recordEvent = async e =>
      down ? { status: 'failed', error: 'jira down' } : record(e);
    expect(await runRequestNotifications(base)).toMatchObject({
      status: 'failed',
      notified: 0,
      skipped: 0,
      failed: 1,
    });
    expect(notifications.outbox).toEqual([]);
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.notified_at).toBeNull();
    expect(row.notification_attempts).toBe(1);
    expect(row.notify_failed_at).toBeNull(); // transient: not a final refusal
    down = false;
    await runRequestNotifications({ ...base, now: () => at(30) });
    expect(notifications.outbox).toHaveLength(1);
    expect(notifications.outbox[0].text).toContain('SIM-1');
  });

  const refusingItsm = (itsm: ReturnType<typeof createSimulatedItsmHook>) => {
    const record = itsm.recordEvent.bind(itsm);
    const state = { refuse: true, calls: 0 };
    itsm.recordEvent = async e => {
      state.calls++;
      return state.refuse
        ? { status: 'failed', error: 'INVALID_REQUEST' }
        : record(e);
    };
    return state;
  };

  it('an ITSM event refused as invalid (INVALID_REQUEST) is final: the mail goes out once without a ticket, the refusal is recorded and audited once, and the event is never retried', async () => {
    const { id } = await request();
    const logger = mockServices.logger.mock();
    const { base, notifications, itsm } = deps({ logger });
    const hook = refusingItsm(itsm);
    expect(await runRequestNotifications(base)).toMatchObject({
      status: 'failed',
      notified: 0,
      failed: 1,
    });
    expect(notifications.outbox).toHaveLength(1);
    expect(notifications.outbox[0].text).not.toContain('Ticket:');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`ITSM event of request ${id} failed: INVALID_REQUEST`),
      ),
    );
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row).toMatchObject({ notify_failed_reason: 'INVALID_REQUEST' });
    expect(row.notify_failed_at).not.toBeNull();
    expect(row.itsm_recorded_at).toBeNull();
    // Even a hook that would now accept it is not called again: the refusal is permanent.
    hook.refuse = false;
    for (const min of [30, 400, 2000]) {
      expect(
        await runRequestNotifications({ ...base, now: () => at(min) }),
      ).toMatchObject({ status: 'succeeded', notified: 0, failed: 0 });
    }
    expect(hook.calls).toBe(1);
    expect(itsm.events).toEqual([]);
    expect(notifications.outbox).toHaveLength(1);
    const audit = await knex('spend_audit_log').where({
      action: 'threshold_request.notify_failed',
    });
    expect(audit).toEqual([
      expect.objectContaining({
        actor: `system:${SPEND_NOTIFY_JOB}`,
        target: 'demo-project-001',
        reason: 'INVALID_REQUEST',
      }),
    ]);
  });

  describe('a failed audit write of a refusal fails only its own row (issue #67)', () => {
    const request2 = () =>
      store.createThresholdRequest({
        projectId: 'demo-project-002',
        requesterEmail: 'second@example.com',
        requestedThreshold: 7000,
        requestedCapMode: 'SOFT',
        requestedMarginPct: null,
        justification: 'second project',
        createdAt: at(0),
      });
    /** `writes` whose audit insert throws while `state.fail` is set. */
    const failingAudit = (state: { fail: boolean }) => {
      const real = createTransactionalWrites(knex);
      const writes: typeof real = fn =>
        real(tx =>
          fn({
            ...tx,
            audit: {
              append: async entry => {
                if (state.fail) throw new Error('audit insert failed');
                return tx.audit.append(entry);
              },
            },
          }),
        );
      return writes;
    };
    /** The ITSM hook refuses the first project as invalid, records the second one. */
    const refusingFirstProject = (
      itsm: ReturnType<typeof createSimulatedItsmHook>,
    ) => {
      const record = itsm.recordEvent.bind(itsm);
      const calls: Record<string, number> = {};
      itsm.recordEvent = async e => {
        calls[e.projectId] = (calls[e.projectId] ?? 0) + 1;
        return e.projectId === 'demo-project-001'
          ? { status: 'failed', error: 'INVALID_REQUEST' }
          : record(e);
      };
      return calls;
    };

    it('the other rows of the run are still processed, the refusal rolls back with its audit row, and no mail is sent twice', async () => {
      const first = await request();
      const second = await request2();
      const state = { fail: true };
      const logger = mockServices.logger.mock();
      const { base, notifications, itsm } = deps({
        writes: failingAudit(state),
        logger,
      });
      const calls = refusingFirstProject(itsm);
      expect(await runRequestNotifications(base)).toMatchObject({
        status: 'failed',
        notified: 1,
        failed: 1,
      });
      // The second request, after the failing one in the run, is notified.
      const [row2] = await knex('spend_threshold_requests').where({
        id: second.id,
      });
      expect(row2.notified_at).not.toBeNull();
      // The refusal and its audit row are one transaction: neither is kept.
      const [row1] = await knex('spend_threshold_requests').where({
        id: first.id,
      });
      expect(row1.notify_failed_reason).toBeNull();
      expect(row1.notify_failed_at).toBeNull();
      expect(row1.notified_at).toBeNull();
      expect(
        await knex('spend_audit_log').where({
          action: 'threshold_request.notify_failed',
        }),
      ).toEqual([]);
      // The mail already sent for it is recorded (and its retry delay), so the next run does not send it again.
      expect(row1.mail_sent_at).not.toBeNull();
      expect(row1.notification_attempts).toBe(1);
      expect(notifications.outbox).toHaveLength(2);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`request ${first.id}`),
      );
      // The next run, audit healthy again: the refusal is recorded and audited once, nothing is mailed again.
      state.fail = false;
      expect(
        await runRequestNotifications({ ...base, now: () => at(30) }),
      ).toMatchObject({ status: 'failed', notified: 0, failed: 1 });
      const [again] = await knex('spend_threshold_requests').where({
        id: first.id,
      });
      expect(again).toMatchObject({ notify_failed_reason: 'INVALID_REQUEST' });
      expect(
        await knex('spend_audit_log').where({
          action: 'threshold_request.notify_failed',
        }),
      ).toHaveLength(1);
      expect(notifications.outbox).toHaveLength(2);
      expect(calls).toEqual({ 'demo-project-001': 2, 'demo-project-002': 1 });
    });

    it('a failed audit write of a final skip fails only its own row: the skip is audited once on the next run, and the other rows proceed', async () => {
      const first = await request();
      const second = await request2();
      const state = { fail: true };
      const calls: Record<string, number> = {};
      const notifications = createSimulatedNotificationProvider();
      const send = notifications.send.bind(notifications);
      notifications.send = async m => {
        calls[m.subject] = (calls[m.subject] ?? 0) + 1;
        return m.subject.endsWith('demo-project-001')
          ? { status: 'skipped', provider: 'simulated', reason: 'no-recipient' }
          : send(m);
      };
      const { base } = deps({
        notifications,
        writes: failingAudit(state),
        settings: { finopsRecipients: ['finops@example.com'], itsm: false },
      });
      const skipAudit = () =>
        knex('spend_audit_log').where({
          action: 'threshold_request.notify_skipped',
        });
      expect(await runRequestNotifications(base)).toMatchObject({
        status: 'failed',
        notified: 1,
        failed: 1,
      });
      const [row2] = await knex('spend_threshold_requests').where({
        id: second.id,
      });
      expect(row2.notified_at).not.toBeNull();
      // The skip and its audit row are one transaction, and the fallback does not keep the skip without its audit row.
      const [row1] = await knex('spend_threshold_requests').where({
        id: first.id,
      });
      expect(row1.mail_skipped_reason).toBeNull();
      expect(row1.mail_skipped_at).toBeNull();
      expect(row1.notified_at).toBeNull();
      expect(row1.notification_attempts).toBe(1);
      expect(await skipAudit()).toEqual([]);
      state.fail = false;
      await runRequestNotifications({ ...base, now: () => at(30) });
      expect(await skipAudit()).toEqual([
        expect.objectContaining({
          target: 'demo-project-001',
          reason: 'no-recipient',
        }),
      ]);
      await runRequestNotifications({ ...base, now: () => at(400) });
      expect(await skipAudit()).toHaveLength(1);
      expect(calls['Budget exception request for demo-project-001']).toBe(2);
      expect(calls['Budget exception request for demo-project-002']).toBe(1);
    });
  });

  it('after an ITSM refusal, a mail that failed is still retried (only the refused event stops)', async () => {
    const { id } = await request();
    const { base, notifications, itsm } = deps();
    const hook = refusingItsm(itsm);
    const send = notifications.send.bind(notifications);
    let down = true;
    notifications.send = async m =>
      down
        ? { status: 'failed', provider: 'simulated', error: 'UNAVAILABLE' }
        : send(m);
    expect(await runRequestNotifications(base)).toMatchObject({ failed: 1 });
    expect(notifications.outbox).toEqual([]);
    down = false;
    expect(
      await runRequestNotifications({ ...base, now: () => at(30) }),
    ).toMatchObject({ status: 'succeeded', notified: 1, failed: 0 });
    expect(notifications.outbox).toHaveLength(1);
    expect(hook.calls).toBe(1);
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.notified_at).not.toBeNull();
    expect(row.notify_failed_reason).toBe('INVALID_REQUEST');
    expect(
      await knex('spend_audit_log')
        .where({ action: 'threshold_request.notify_failed' })
        .count({ n: '*' }),
    ).toEqual([{ n: '1' }]);
  });

  it('a requester update clears the refusal: the new version gets its own ITSM attempt', async () => {
    const { id } = await request();
    const { base, itsm } = deps();
    const hook = refusingItsm(itsm);
    await runRequestNotifications(base);
    await store.createThresholdRequest({
      projectId: 'demo-project-001',
      requesterEmail: 'owner@example.com',
      requestedThreshold: 20000,
      requestedCapMode: 'SOFT',
      requestedMarginPct: null,
      justification: 'launch month, revised',
      createdAt: at(10),
    });
    const [updated] = await knex('spend_threshold_requests').where({ id });
    expect(updated.notify_failed_at).toBeNull();
    expect(updated.notify_failed_reason).toBeNull();
    hook.refuse = false;
    await runRequestNotifications({ ...base, now: () => at(11) });
    expect(hook.calls).toBe(2);
  });

  it('a failed mail is logged with its code, never its text', async () => {
    await request();
    const logger = mockServices.logger.mock();
    const { base, notifications } = deps({
      logger,
      settings: { finopsRecipients: ['finops@example.com'], itsm: false },
    });
    notifications.send = async () => ({
      status: 'failed',
      provider: 'smtp',
      error: 'UNAVAILABLE',
    });
    expect(await runRequestNotifications(base)).toMatchObject({ failed: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('mail of request'),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed: UNAVAILABLE'),
    );
  });

  const skippingNotifications = () => {
    const n = createSimulatedNotificationProvider();
    const send = n.send.bind(n);
    const state = { skip: true };
    n.send = async m =>
      state.skip ? { status: 'skipped', provider: 'log' } : send(m);
    return Object.assign(n, { state });
  };

  it('a skipped send (gcp-core notifications mode log, or shadow) keeps the request pending: it is sent after go-live', async () => {
    const { id } = await request();
    const notifications = skippingNotifications();
    const { base } = deps({
      notifications,
      settings: { finopsRecipients: ['finops@example.com'], itsm: false },
    });
    expect(await runRequestNotifications(base)).toMatchObject({
      status: 'succeeded',
      notified: 0,
      skipped: 1,
      failed: 0,
    });
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.notified_at).toBeNull();
    notifications.state.skip = false; // go-live
    expect(
      await runRequestNotifications({ ...base, now: () => at(30) }),
    ).toMatchObject({ notified: 1, skipped: 0 });
    expect(notifications.outbox).toHaveLength(1);
  });

  it('a skipped ITSM event (ITSM in shadow) is retried, and the mail already sent is never sent twice', async () => {
    const { id } = await request();
    const { base, notifications, itsm } = deps();
    const record = itsm.recordEvent.bind(itsm);
    let skip = true;
    itsm.recordEvent = async e => (skip ? { status: 'skipped' } : record(e));
    expect(await runRequestNotifications(base)).toMatchObject({
      notified: 0,
      skipped: 1,
    });
    expect(notifications.outbox).toHaveLength(1);
    skip = false;
    expect(
      await runRequestNotifications({ ...base, now: () => at(30) }),
    ).toMatchObject({ notified: 1 });
    expect(itsm.events).toHaveLength(1);
    expect(notifications.outbox).toHaveLength(1);
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.notified_at).not.toBeNull();
    expect(row.itsm_ticket_key).toBe('SIM-1');
  });

  it.each([
    [
      'skipped (gcp-core notifications mode log)',
      { status: 'skipped', provider: 'log' },
    ],
    ['failed', { status: 'failed', provider: 'simulated', error: 'smtp down' }],
  ] as const)(
    'an ITSM event recorded without a ticket key is recorded once, while the mail is %s and retried',
    async (_c, mailAnswer) => {
      const { id } = await request();
      const { base, notifications, itsm } = deps();
      const record = itsm.recordEvent.bind(itsm);
      // A webhook or Jira hook that answers `recorded` without a key.
      itsm.recordEvent = async e => {
        await record(e);
        return { status: 'recorded' };
      };
      const send = notifications.send.bind(notifications);
      let answer: any = mailAnswer;
      notifications.send = async m => answer ?? send(m);
      for (const min of [1, 30, 90, 240, 600]) {
        await runRequestNotifications({ ...base, now: () => at(min) });
      }
      expect(itsm.events).toHaveLength(1);
      const [pending] = await knex('spend_threshold_requests').where({ id });
      expect(pending.notified_at).toBeNull();
      expect(pending.itsm_recorded_at).not.toBeNull();
      answer = undefined; // the mail goes out
      expect(
        await runRequestNotifications({ ...base, now: () => at(2000) }),
      ).toMatchObject({ notified: 1 });
      expect(itsm.events).toHaveLength(1);
      expect(notifications.outbox).toHaveLength(1);
    },
  );

  it('a request its requester changes during the run is not marked notified with the old amount; the new one is sent next run', async () => {
    const { id } = await request();
    const { base, notifications } = deps({
      settings: { finopsRecipients: ['finops@example.com'], itsm: false },
    });
    const send = notifications.send.bind(notifications);
    let changeOnce = true;
    notifications.send = async m => {
      if (changeOnce) {
        changeOnce = false;
        await store.createThresholdRequest({
          projectId: 'demo-project-001',
          requesterEmail: 'owner@example.com',
          requestedThreshold: 20000,
          requestedCapMode: 'SOFT',
          requestedMarginPct: null,
          justification: 'launch month, revised',
          createdAt: at(0.5),
        });
      }
      return send(m);
    };
    expect(await runRequestNotifications(base)).toMatchObject({
      notified: 0,
      failed: 0,
    });
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.notified_at).toBeNull();
    expect(Number(row.requested_threshold)).toBe(20000);
    expect(
      await runRequestNotifications({ ...base, now: () => at(2) }),
    ).toMatchObject({ notified: 1 });
    expect(notifications.outbox.map(m => m.text)).toEqual([
      expect.stringContaining('9000'),
      expect.stringContaining('20000'),
    ]);
  });

  const update = (threshold: number, min: number) =>
    store.createThresholdRequest({
      projectId: 'demo-project-001',
      requesterEmail: 'owner@example.com',
      requestedThreshold: threshold,
      requestedCapMode: 'SOFT',
      requestedMarginPct: null,
      justification: 'launch month, revised',
      createdAt: at(min),
    });

  it('C: a requester update after the ITSM event sends a new event with the new amount, naming the earlier ticket', async () => {
    const { id } = await request();
    const { base, notifications, itsm } = deps();
    expect(await runRequestNotifications(base)).toMatchObject({ notified: 1 });
    await update(20000, 10);
    expect(
      await runRequestNotifications({ ...base, now: () => at(11) }),
    ).toMatchObject({ notified: 1, failed: 0 });
    expect(itsm.events).toEqual([
      expect.objectContaining({
        action: 'threshold_request.create',
        details: expect.objectContaining({ requestedThreshold: 9000 }),
      }),
      expect.objectContaining({
        action: 'threshold_request.update',
        summary: expect.stringContaining('20000'),
        details: expect.objectContaining({
          requestId: id,
          requestedThreshold: 20000,
          previousTicketKey: 'SIM-1',
        }),
      }),
    ]);
    // The mail and the ITSM event announce the same amount, and the mail names the ticket of that version.
    expect(notifications.outbox.map(m => m.text)).toEqual([
      expect.stringContaining('9000'),
      expect.stringMatching(/20000[\s\S]*Ticket: SIM-2/),
    ]);
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.itsm_ticket_key).toBe('SIM-2');
    // One event per version: nothing more on later runs.
    await runRequestNotifications({ ...base, now: () => at(600) });
    expect(itsm.events).toHaveLength(2);
    expect(notifications.outbox).toHaveLength(2);
  });

  it('C: when the new event brings no ticket key, the earlier one is kept on the request', async () => {
    const { id } = await request();
    const { base, itsm } = deps();
    await runRequestNotifications(base);
    await update(20000, 10);
    const record = itsm.recordEvent.bind(itsm);
    itsm.recordEvent = async e => {
      await record(e);
      return { status: 'recorded' }; // a webhook hook without a key
    };
    await runRequestNotifications({ ...base, now: () => at(11) });
    expect(itsm.events).toHaveLength(2);
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.itsm_ticket_key).toBe('SIM-1');
    expect(row.notified_at).not.toBeNull();
  });

  it('D: an update during the run keeps the ticket key of the first event, and the next version gets one event that names it', async () => {
    const { id } = await request();
    const { base, notifications, itsm } = deps();
    const record = itsm.recordEvent.bind(itsm);
    let changeOnce = true;
    itsm.recordEvent = async e => {
      const t = await record(e);
      if (changeOnce) {
        changeOnce = false;
        await update(20000, 0.5);
      }
      return t;
    };
    expect(await runRequestNotifications(base)).toMatchObject({
      notified: 0,
      failed: 0,
    });
    const [during] = await knex('spend_threshold_requests').where({ id });
    expect(during.itsm_ticket_key).toBe('SIM-1');
    expect(during.notified_at).toBeNull();
    expect(
      await runRequestNotifications({ ...base, now: () => at(2) }),
    ).toMatchObject({ notified: 1 });
    expect(itsm.events).toEqual([
      expect.objectContaining({
        details: expect.objectContaining({ requestedThreshold: 9000 }),
      }),
      expect.objectContaining({
        action: 'threshold_request.update',
        details: expect.objectContaining({
          requestedThreshold: 20000,
          previousTicketKey: 'SIM-1',
        }),
      }),
    ]);
    expect(notifications.outbox.at(-1)!.text).toMatch(
      /20000[\s\S]*Ticket: SIM-2/,
    );
    await runRequestNotifications({ ...base, now: () => at(600) });
    expect(itsm.events).toHaveLength(2);
  });

  /** A webhook-style hook (gcp-core webhook ITSM): records the event and answers without a ticket key. */
  const keyless = (itsm: ReturnType<typeof createSimulatedItsmHook>) => {
    const record = itsm.recordEvent.bind(itsm);
    itsm.recordEvent = async e => {
      await record(e);
      return { status: 'recorded' };
    };
  };

  it('C: with a hook that records without a ticket key, a requester update still sends threshold_request.update (one create, then one update)', async () => {
    const { id } = await request();
    const { base, itsm } = deps();
    keyless(itsm);
    expect(await runRequestNotifications(base)).toMatchObject({ notified: 1 });
    await update(20000, 10);
    expect(
      await runRequestNotifications({ ...base, now: () => at(11) }),
    ).toMatchObject({ notified: 1, failed: 0 });
    await runRequestNotifications({ ...base, now: () => at(600) });
    expect(itsm.events.map(e => e.action)).toEqual([
      'threshold_request.create',
      'threshold_request.update',
    ]);
    expect(itsm.events[1]).toMatchObject({
      summary: expect.stringContaining('20000 (updated)'),
      details: expect.objectContaining({
        requestId: id,
        requestedThreshold: 20000,
      }),
    });
    expect(itsm.events[1].details).not.toHaveProperty('previousTicketKey');
  });

  it('D: with a hook that records without a ticket key, an update during the run still makes the next event an update', async () => {
    await request();
    const { base, itsm } = deps();
    keyless(itsm);
    const record = itsm.recordEvent.bind(itsm);
    let changeOnce = true;
    itsm.recordEvent = async e => {
      const t = await record(e);
      if (changeOnce) {
        changeOnce = false;
        await update(20000, 0.5);
      }
      return t;
    };
    await runRequestNotifications(base);
    await runRequestNotifications({ ...base, now: () => at(2) });
    await runRequestNotifications({ ...base, now: () => at(600) });
    expect(itsm.events.map(e => e.action)).toEqual([
      'threshold_request.create',
      'threshold_request.update',
    ]);
  });

  it.each([
    [
      'refused as invalid (INVALID_REQUEST)',
      { status: 'failed', error: 'INVALID_REQUEST' },
    ],
    ['skipped (ITSM in shadow)', { status: 'skipped' }],
  ] as const)(
    "C: when the update event is %s, the mail of the new amount does not name the earlier version's ticket",
    async (_c, answer) => {
      await request();
      const { base, notifications, itsm } = deps();
      await runRequestNotifications(base);
      await update(20000, 10);
      itsm.recordEvent = async () => answer;
      await runRequestNotifications({ ...base, now: () => at(11) });
      expect(notifications.outbox).toHaveLength(2);
      expect(notifications.outbox[1].text).toContain('20000');
      expect(notifications.outbox[1].text).not.toContain('SIM-1');
    },
  );

  it('C: a mail retried in a later run names the ticket of its own version only', async () => {
    await request();
    const { base, notifications, itsm } = deps();
    await runRequestNotifications(base); // SIM-1 for 9000
    await update(20000, 10);
    const send = notifications.send.bind(notifications);
    let down = true;
    notifications.send = async m =>
      down
        ? { status: 'failed', provider: 'simulated', error: 'UNAVAILABLE' }
        : send(m);
    await runRequestNotifications({ ...base, now: () => at(11) }); // SIM-2 for 20000, mail fails
    down = false;
    await runRequestNotifications({ ...base, now: () => at(600) });
    expect(notifications.outbox.at(-1)!.text).toMatch(
      /20000[\s\S]*Ticket: SIM-2/,
    );

    // Same with a keyless hook: the version's event has no ticket, so the retried mail names none.
    await update(30000, 700);
    keyless(itsm);
    down = true;
    await runRequestNotifications({ ...base, now: () => at(701) });
    down = false;
    await runRequestNotifications({ ...base, now: () => at(1400) });
    const last = notifications.outbox.at(-1)!.text;
    expect(last).toContain('30000');
    expect(last).not.toContain('Ticket:');
  });

  describe('a skipped mail with a reason (gcp-core NotificationSkipReason, issue #71)', () => {
    /** A provider that skips every send with `reason`, counting the calls. */
    const skippingWith = (reason?: 'shadow' | 'no-recipient' | 'log-only') => {
      const n = createSimulatedNotificationProvider();
      const state = { calls: 0, reason };
      n.send = async () => {
        state.calls++;
        return {
          status: 'skipped',
          provider: 'simulated',
          ...(state.reason ? { reason: state.reason } : {}),
        };
      };
      return Object.assign(n, { state });
    };
    const mailOnly = { finopsRecipients: ['finops@example.com'], itsm: false };
    const skipAudit = () =>
      knex('spend_audit_log').where({
        action: 'threshold_request.notify_skipped',
      });

    it('no-recipient is final: the request leaves the queue, the mail is never retried, and the skip is audited once', async () => {
      const { id } = await request();
      const notifications = skippingWith('no-recipient');
      const { base } = deps({ notifications, settings: mailOnly });
      expect(await runRequestNotifications(base)).toMatchObject({
        status: 'succeeded',
        notified: 0,
        skipped: 1,
        failed: 0,
      });
      const [row] = await knex('spend_threshold_requests').where({ id });
      expect(row.notified_at).not.toBeNull();
      expect(row.mail_sent_at).toBeNull();
      expect(row).toMatchObject({ mail_skipped_reason: 'no-recipient' });
      expect(row.mail_skipped_at).not.toBeNull();
      for (const min of [30, 400, 2000]) {
        expect(
          await runRequestNotifications({ ...base, now: () => at(min) }),
        ).toMatchObject({ status: 'succeeded', notified: 0, skipped: 0 });
      }
      expect(notifications.state.calls).toBe(1);
      expect(await skipAudit()).toEqual([
        expect.objectContaining({
          actor: `system:${SPEND_NOTIFY_JOB}`,
          target: 'demo-project-001',
          reason: 'no-recipient',
        }),
      ]);
    });

    it('while the ITSM event is still retried, the mail already skipped for good is not sent again and the audit stays at one row', async () => {
      await request();
      const notifications = skippingWith('no-recipient');
      const { base, itsm } = deps({ notifications });
      const record = itsm.recordEvent.bind(itsm);
      let skip = true;
      itsm.recordEvent = async e => (skip ? { status: 'skipped' } : record(e));
      expect(await runRequestNotifications(base)).toMatchObject({
        notified: 0,
        skipped: 1,
      });
      expect(
        await runRequestNotifications({ ...base, now: () => at(30) }),
      ).toMatchObject({ notified: 0, skipped: 1 });
      skip = false;
      expect(
        await runRequestNotifications({ ...base, now: () => at(90) }),
      ).toMatchObject({ notified: 1, skipped: 0 });
      expect(notifications.state.calls).toBe(1);
      expect(itsm.events).toHaveLength(1);
      expect(await skipAudit()).toHaveLength(1);
    });

    it.each(['shadow', 'log-only', undefined] as const)(
      "a transient skip (%s) keeps today's retry: nothing recorded, nothing audited, sent after go-live",
      async reason => {
        const { id } = await request();
        const notifications = skippingWith(reason);
        const { base } = deps({ notifications, settings: mailOnly });
        for (const min of [1, 30, 90]) {
          expect(
            await runRequestNotifications({ ...base, now: () => at(min) }),
          ).toMatchObject({ status: 'succeeded', notified: 0, skipped: 1 });
        }
        expect(notifications.state.calls).toBe(3);
        const [row] = await knex('spend_threshold_requests').where({ id });
        expect(row.notified_at).toBeNull();
        expect(row.mail_skipped_reason).toBeNull();
        expect(await skipAudit()).toEqual([]);
        const live = createSimulatedNotificationProvider();
        expect(
          await runRequestNotifications({
            ...base,
            notifications: live,
            now: () => at(400),
          }),
        ).toMatchObject({ notified: 1, skipped: 0 });
        expect(live.outbox).toHaveLength(1);
      },
    );

    it('a requester update clears the final skip: the new version gets its own mail attempt', async () => {
      const { id } = await request();
      const notifications = skippingWith('no-recipient');
      const { base } = deps({ notifications, settings: mailOnly });
      await runRequestNotifications(base);
      await store.createThresholdRequest({
        projectId: 'demo-project-001',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 12000,
        requestedCapMode: 'SOFT',
        requestedMarginPct: null,
        justification: 'launch month, larger',
        createdAt: at(5),
      });
      const [row] = await knex('spend_threshold_requests').where({ id });
      expect(row.mail_skipped_at).toBeNull();
      expect(row.mail_skipped_reason).toBeNull();
      notifications.state.reason = undefined;
      await runRequestNotifications({ ...base, now: () => at(10) });
      expect(notifications.state.calls).toBe(2);
    });
  });

  it('without a recipient nor ITSM nothing can be sent: skipped, kept pending for when one is configured', async () => {
    const { id } = await request();
    const { base, notifications } = deps({
      settings: { finopsRecipients: [], itsm: false },
    });
    expect(await runRequestNotifications(base)).toMatchObject({
      status: 'succeeded',
      notified: 0,
      skipped: 1,
    });
    expect(notifications.outbox).toEqual([]);
    const [row] = await knex('spend_threshold_requests').where({ id });
    expect(row.notified_at).toBeNull();
    await runRequestNotifications({
      ...base,
      settings: { finopsRecipients: ['finops@example.com'], itsm: false },
      now: () => at(30),
    });
    expect(notifications.outbox).toHaveLength(1);
  });
});
