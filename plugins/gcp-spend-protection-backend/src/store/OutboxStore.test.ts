import { resolvePackagePath } from '@backstage/backend-plugin-api';
import { Knex } from 'knex';
import { applyMigrations } from './migrations';
import { createOutboxStore, OutboxStore } from './OutboxStore';
import { createSpendStore } from './SpendStore';
import { createTestDatabase, describeWithPostgres } from './testDatabase';

const T0 = new Date('2026-11-10T10:00:00Z');
const later = (min: number) => new Date(T0.getTime() + min * 60_000);

describeWithPostgres('OutboxStore on PostgreSQL 16', () => {
  let knex: Knex;
  let drop: () => Promise<void>;
  let outbox: OutboxStore;
  beforeAll(async () => {
    ({ knex, drop } = await createTestDatabase());
    await applyMigrations(knex);
    outbox = createOutboxStore(knex);
  });
  afterAll(async () => drop?.());

  describe('budget sync queue', () => {
    it('queues a project once; a new save requeues it, and a result for an older save never marks it synced', async () => {
      await outbox.queueBudgetSync('demo-project-001', T0);
      const [due] = await outbox.dueBudgetSyncs(later(1), 10);
      expect(due).toMatchObject({
        projectId: 'demo-project-001',
        status: 'PENDING',
        attempts: 0,
      });
      // The user saves again while the job works on the first save.
      await outbox.queueBudgetSync('demo-project-001', later(2));
      expect(
        await outbox.finishBudgetSync(due, { status: 'SYNCED' }, later(3)),
      ).toBe(false);
      const [state] = await outbox.budgetSyncStates(['demo-project-001']);
      expect(state.status).toBe('PENDING');

      const [again] = await outbox.dueBudgetSyncs(later(4), 10);
      expect(
        await outbox.finishBudgetSync(again, { status: 'SYNCED' }, later(5)),
      ).toBe(true);
      expect(await outbox.dueBudgetSyncs(later(6), 10)).toEqual([]);
      expect(
        (await outbox.budgetSyncStates(['demo-project-001']))[0],
      ).toMatchObject({
        status: 'SYNCED',
        lastError: null,
        syncedAt: later(5),
      });
    });

    it('retries a failure with a growing delay, keeping the error summary and the attempt count', async () => {
      await outbox.queueBudgetSync('demo-project-002', T0);
      const due = (await outbox.dueBudgetSyncs(T0, 10)).find(
        d => d.projectId === 'demo-project-002',
      )!;
      await outbox.finishBudgetSync(
        due,
        { status: 'FAILED', error: 'CONFLICT: the budget changed (etag)' },
        T0,
      );
      expect(await outbox.dueBudgetSyncs(later(1), 10)).toEqual([]);
      const [retry] = await outbox.dueBudgetSyncs(later(20), 10);
      expect(retry).toMatchObject({
        status: 'FAILED',
        attempts: 1,
        lastError: 'CONFLICT: the budget changed (etag)',
      });
    });

    it('claims an attempt before its external write: the row backs off even when its result is never recorded', async () => {
      await outbox.queueBudgetSync('demo-project-claim', T0);
      const due = (await outbox.dueBudgetSyncs(T0, 50)).find(
        d => d.projectId === 'demo-project-claim',
      )!;
      expect(await outbox.claimBudgetSync(due, T0)).toBe(true);
      const mine = <T extends { projectId: string }>(ds: T[]) =>
        ds.filter(d => d.projectId === 'demo-project-claim');
      // No finishBudgetSync (the store failed): not due again before the retry delay, status unchanged.
      expect(mine(await outbox.dueBudgetSyncs(later(4), 50))).toEqual([]);
      const [again] = mine(await outbox.dueBudgetSyncs(later(5), 50));
      expect(again).toMatchObject({ status: 'PENDING', attempts: 1 });
      expect(await outbox.claimBudgetSync(again, later(5))).toBe(true);
      // The delay grows with each unrecorded attempt (5 min, then 10).
      expect(mine(await outbox.dueBudgetSyncs(later(14), 50))).toEqual([]);
      expect(mine(await outbox.dueBudgetSyncs(later(15), 50))).toHaveLength(1);
      // A claim for an older save changes nothing.
      await outbox.queueBudgetSync('demo-project-claim', later(20));
      expect(await outbox.claimBudgetSync(again, later(21))).toBe(false);
      expect(
        (await outbox.budgetSyncStates(['demo-project-claim']))[0],
      ).toMatchObject({ attempts: 0, status: 'PENDING' });
    });

    it('REFUSED is terminal (never due again, even with shadow rows) until a new save queues the project', async () => {
      await outbox.queueBudgetSync('demo-project-004', T0);
      const due = (await outbox.dueBudgetSyncs(T0, 10)).find(
        d => d.projectId === 'demo-project-004',
      )!;
      await outbox.finishBudgetSync(
        due,
        { status: 'REFUSED', error: 'closed without merge' },
        T0,
      );
      const dueIds = async (min: number) =>
        (
          await outbox.dueBudgetSyncs(later(min), 100, { includeShadow: true })
        ).map(d => d.projectId);
      expect(await dueIds(100_000)).not.toContain('demo-project-004');
      expect(
        (await outbox.budgetSyncStates(['demo-project-004']))[0],
      ).toMatchObject({
        status: 'REFUSED',
        attempts: 1,
        lastError: 'closed without merge',
      });
      await outbox.queueBudgetSync('demo-project-004', later(5));
      expect(await dueIds(5)).toContain('demo-project-004');
    });

    it('keeps the change request of a gitops sync and polls it while it waits for the merge', async () => {
      await outbox.queueBudgetSync('demo-project-003', T0);
      const due = (await outbox.dueBudgetSyncs(T0, 10)).find(
        d => d.projectId === 'demo-project-003',
      )!;
      const changeRequest = {
        repository: 'platform/budgets',
        id: '1',
        url: 'https://git.example.com/platform/budgets/-/merge_requests/1',
        branch: 'gcp-spend/demo-project-003-1',
      };
      await outbox.finishBudgetSync(
        due,
        { status: 'AWAITING_MERGE', changeRequest },
        T0,
      );
      const waiting = (await outbox.dueBudgetSyncs(later(11), 10)).find(
        d => d.projectId === 'demo-project-003',
      );
      expect(waiting).toMatchObject({
        status: 'AWAITING_MERGE',
        changeRequest,
      });
    });
  });

  describe('exception request notifications', () => {
    it('lists the requests whose notification is not sent yet, and records the outcome and the ticket', async () => {
      const spend = createSpendStore(knex);
      const { id } = await spend.createThresholdRequest({
        projectId: 'demo-project-001',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 900,
        requestedCapMode: 'SOFT',
        requestedMarginPct: null,
        justification: 'quarter-end load test',
        createdAt: T0,
      });
      const [pending] = await outbox.pendingRequestNotifications(T0, 10);
      expect(pending).toMatchObject({
        id,
        projectId: 'demo-project-001',
        notificationAttempts: 0,
      });
      expect(
        await outbox.recordRequestNotification(
          pending,
          { notified: false, ticketKey: 'SIM-1', ticketUrl: null },
          T0,
        ),
      ).toBe(true);
      expect(await outbox.pendingRequestNotifications(later(1), 10)).toEqual(
        [],
      );
      const [retry] = await outbox.pendingRequestNotifications(later(30), 10);
      expect(retry).toMatchObject({
        notificationAttempts: 1,
        ticketKey: 'SIM-1',
      });
      await outbox.recordRequestNotification(
        retry,
        { notified: true },
        later(30),
      );
      expect(await outbox.pendingRequestNotifications(later(600), 10)).toEqual(
        [],
      );

      // The requester changes the pending request: FinOps hears about the new amount.
      await spend.createThresholdRequest({
        projectId: 'demo-project-001',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 1200,
        requestedCapMode: 'SOFT',
        requestedMarginPct: null,
        justification: 'bigger load test',
        createdAt: later(700),
      });
      const [renotify] = await outbox.pendingRequestNotifications(
        later(700),
        10,
      );
      expect(renotify).toMatchObject({
        id,
        requestedThreshold: 1200,
        notificationAttempts: 0,
        mailSent: false,
      });
    });

    it('records a mail sent apart from the whole notification, and a changed request is mailed again', async () => {
      const spend = createSpendStore(knex);
      const input = {
        projectId: 'demo-project-005',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 900,
        requestedCapMode: 'SOFT' as const,
        requestedMarginPct: null,
        justification: 'quarter-end load test',
        createdAt: T0,
      };
      const { id } = await spend.createThresholdRequest(input);
      const mine = async (at: Date) =>
        (await outbox.pendingRequestNotifications(at, 100)).find(
          r => r.id === id,
        );
      await outbox.recordRequestNotification(
        (await mine(T0))!,
        { notified: false, mailSent: true },
        T0,
      );
      expect(await mine(later(30))).toMatchObject({ mailSent: true });
      await spend.createThresholdRequest({
        ...input,
        requestedThreshold: 1500,
        createdAt: later(40),
      });
      expect(await mine(later(40))).toMatchObject({ mailSent: false });
    });

    it('records nothing for a request its requester changed during the run (the result is for the older version)', async () => {
      const spend = createSpendStore(knex);
      const input = {
        projectId: 'demo-project-006',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 9000,
        requestedCapMode: 'SOFT' as const,
        requestedMarginPct: null,
        justification: 'launch month',
        createdAt: T0,
      };
      const { id } = await spend.createThresholdRequest(input);
      const mine = async (at: Date) =>
        (await outbox.pendingRequestNotifications(at, 100)).find(
          r => r.id === id,
        );
      const read = (await mine(T0))!;
      await spend.createThresholdRequest({
        ...input,
        requestedThreshold: 20000,
        createdAt: later(1),
      });
      for (const outcome of [
        { notified: true, mailSent: true, itsmRecorded: true },
        { notified: false, mailSent: true },
      ]) {
        expect(
          await outbox.recordRequestNotification(read, outcome, later(2)),
        ).toBe(false);
      }
      expect(await mine(later(2))).toMatchObject({
        requestedThreshold: 20000,
        mailSent: false,
        itsmRecorded: false,
        notificationAttempts: 0,
      });
    });

    it('a requester update clears the ITSM delivery of the earlier version but keeps its ticket (#42)', async () => {
      const spend = createSpendStore(knex);
      const input = {
        projectId: 'demo-project-002',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 9000,
        requestedCapMode: 'SOFT' as const,
        requestedMarginPct: null,
        justification: 'launch month',
        createdAt: T0,
      };
      const { id } = await spend.createThresholdRequest(input);
      const mine = async (at: Date) =>
        (await outbox.pendingRequestNotifications(at, 100)).find(
          r => r.id === id,
        );
      await outbox.recordRequestNotification(
        (await mine(T0))!,
        {
          notified: true,
          mailSent: true,
          itsmRecorded: true,
          ticketKey: 'SIM-1',
          ticketUrl: 'https://tracker.example.com/SIM-1',
        },
        T0,
      );
      await spend.createThresholdRequest({
        ...input,
        requestedThreshold: 20000,
        createdAt: later(5),
      });
      expect(await mine(later(5))).toMatchObject({
        requestedThreshold: 20000,
        itsmRecorded: false,
        mailSent: false,
        ticketKey: 'SIM-1',
        ticketUrl: 'https://tracker.example.com/SIM-1',
      });
    });

    it('keeps the ticket of an event sent for a version that changed meanwhile, whatever the version (#42)', async () => {
      const spend = createSpendStore(knex);
      const input = {
        projectId: 'demo-project-003',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 9000,
        requestedCapMode: 'SOFT' as const,
        requestedMarginPct: null,
        justification: 'launch month',
        createdAt: T0,
      };
      const { id } = await spend.createThresholdRequest(input);
      await spend.createThresholdRequest({
        ...input,
        requestedThreshold: 20000,
        createdAt: later(1),
      });
      await outbox.keepRequestEvent(id, T0, { key: 'SIM-9', url: null });
      const [row] = await knex('spend_threshold_requests').where({ id });
      expect(row).toMatchObject({
        itsm_ticket_key: 'SIM-9',
        itsm_ticket_url: null,
        itsm_recorded_at: null,
      });
      expect(
        (await outbox.pendingRequestNotifications(later(2), 100)).find(
          r => r.id === id,
        ),
      ).toMatchObject({
        itsmRecorded: false,
        earlierEventRecorded: true,
        ticketKey: 'SIM-9',
        ticketIsCurrent: false,
      });
    });

    /**
     * Rolls migrations back one at a time until `request_itsm_versions` is the one undone, whatever later migrations
     * exist (a later one would otherwise be the one `migrate.down()` undoes).
     */
    const downThroughItsmVersions = async (config: {
      directory: string;
      tableName: string;
    }) => {
      for (;;) {
        const [, undone] = await knex.migrate.down(config);
        if (undone.length === 0) {
          throw new Error('request_itsm_versions was never applied');
        }
        if (undone.some((m: string) => m.includes('request_itsm_versions'))) {
          return;
        }
      }
    };

    it('a row that got its ticket before itsm_recorded_at existed still reads as recorded after the migration (#42)', async () => {
      const directory = resolvePackagePath(
        '@gcp-backstage/backstage-plugin-gcp-spend-protection-backend',
        'migrations',
      );
      const config = { directory, tableName: 'spend_knex_migrations' };
      await downThroughItsmVersions(config);
      const [{ id }] = await knex('spend_threshold_requests')
        .insert({
          project_id: 'demo-project-004',
          requester_email: 'owner@example.com',
          requested_threshold: 9000,
          requested_cap_mode: 'SOFT',
          justification: 'launch month',
          status: 'PENDING',
          created_at: T0,
          itsm_ticket_key: 'SIM-3',
        })
        .returning('id');
      await knex.migrate.latest(config);
      const legacy = (
        await outbox.pendingRequestNotifications(later(1), 100)
      ).find(r => r.id === Number(id));
      expect(legacy).toMatchObject({ itsmRecorded: true, ticketKey: 'SIM-3' });
    });

    it('running the migration again (down, then latest) never marks a new, unsent version recorded (#42)', async () => {
      const directory = resolvePackagePath(
        '@gcp-backstage/backstage-plugin-gcp-spend-protection-backend',
        'migrations',
      );
      const config = { directory, tableName: 'spend_knex_migrations' };
      const spend = createSpendStore(knex);
      const input = {
        projectId: 'demo-project-005',
        requesterEmail: 'owner@example.com',
        requestedThreshold: 9000,
        requestedCapMode: 'SOFT' as const,
        requestedMarginPct: null,
        justification: 'launch month',
        createdAt: T0,
      };
      const { id } = await spend.createThresholdRequest(input);
      const mine = async (at: Date) =>
        (await outbox.pendingRequestNotifications(at, 100)).find(
          r => r.id === id,
        );
      await outbox.recordRequestNotification(
        (await mine(T0))!,
        {
          notified: true,
          mailSent: true,
          itsmRecorded: true,
          ticketKey: 'SIM-5',
          ticketUrl: null,
        },
        T0,
      );
      // A requester update: the new version keeps the earlier ticket key and is not recorded yet.
      await spend.createThresholdRequest({
        ...input,
        requestedThreshold: 20000,
        createdAt: later(5),
      });
      await downThroughItsmVersions(config);
      await knex.migrate.latest(config);
      expect(await mine(later(6))).toMatchObject({
        requestedThreshold: 20000,
        itsmRecorded: false,
        ticketKey: 'SIM-5',
      });
    });
  });
});
