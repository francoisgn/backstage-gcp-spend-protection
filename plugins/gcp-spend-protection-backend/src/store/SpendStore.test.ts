import { Knex } from 'knex';
import { AlertSignal } from '@belayline/backstage-plugin-gcp-spend-protection-common';
import { applyMigrations } from './migrations';
import { createSpendStore, SpendStore } from './SpendStore';
import { createTestDatabase, describeWithPostgres } from './testDatabase';

const t0 = new Date('2026-11-10T08:00:00Z');
const at = (h: number) => new Date(t0.getTime() + h * 3_600_000);

const growth: AlertSignal = {
  projectId: 'demo-project-001',
  signalType: 'GROWTH',
  severity: 'WARNING',
  periodKey: '2026-11',
  currentCost: 400,
  observedAt: t0,
};

describeWithPostgres('SpendStore on PostgreSQL 16', () => {
  let knex: Knex;
  let drop: () => Promise<void>;
  let store: SpendStore;

  beforeAll(async () => {
    ({ knex, drop } = await createTestDatabase());
    await applyMigrations(knex);
    store = createSpendStore(knex);
  });
  afterAll(async () => drop?.());

  it('creates every table of spec §6.1 and is idempotent', async () => {
    await applyMigrations(knex);
    for (const table of [
      'spend_project_policies',
      'spend_threshold_requests',
      'spend_budget_events',
      'spend_alerts',
      'spend_cost_daily',
      'spend_cost_hourly',
      'spend_top_skus',
      'spend_enforcement_log',
      'spend_audit_log',
      'spend_job_runs',
      'spend_state',
    ]) {
      expect(await knex.schema.hasTable(table)).toBe(true);
    }
  });

  it('upserts and reads a project policy, and finds it by budget id', async () => {
    await store.upsertPolicy({
      projectId: 'demo-project-001',
      environment: 'env-a',
      monthlyThreshold: 1000,
      currency: 'EUR',
      capMode: 'SOFT',
      hardCapMarginPct: null,
      enforcementProvider: 'dry-run',
      pacingEnabled: true,
      pacingConfig: null,
      budgetResourceName: 'billingAccounts/<billing-account-id>/budgets/b-123',
      updatedBy: 'owner@example.com',
      updatedAt: t0,
    });
    await store.upsertPolicy({
      ...(await store.getPolicy('demo-project-001'))!,
      monthlyThreshold: 1200,
      updatedAt: at(1),
    });
    const p = await store.getPolicy('demo-project-001');
    expect(p).toMatchObject({
      monthlyThreshold: 1200,
      capMode: 'SOFT',
      isCapped: false,
    });
    expect((await store.findPolicyByBudgetId('b-123'))?.projectId).toBe(
      'demo-project-001',
    );
    expect(await store.findPolicyByBudgetId('b-12')).toBeUndefined();
    expect(await store.getPolicy('nope')).toBeUndefined();
  });

  it('stores a Pub/Sub message once by message_id', async () => {
    const event = {
      messageId: 'm-1',
      projectId: 'demo-project-001',
      budgetId: 'b-123',
      costAmount: 910,
      budgetAmount: 1000,
      thresholdPct: 90,
      kind: 'ACTUAL',
      receivedAt: t0,
    };
    expect(await store.hasBudgetEvent('m-1')).toBe(false);
    expect(await store.recordBudgetEvent(event)).toBe('inserted');
    expect(await store.hasBudgetEvent('m-1')).toBe(true);
    expect(await store.recordBudgetEvent(event)).toBe('duplicate');
    expect(await knex('spend_budget_events').count({ n: '*' })).toEqual([
      { n: '1' },
    ]);
  });

  it('applies signals through the state machine: one alert per key, occurrences counted', async () => {
    const first = await store.applyAlertSignal(growth);
    const second = await store.applyAlertSignal({
      ...growth,
      observedAt: at(1),
      currentCost: 450,
    });
    expect(first.action).toBe('create');
    expect(second.action).toBe('update');
    const open = await store.listAlerts({ status: ['OPEN'] });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      occurrences: 2,
      currentCost: 450,
      status: 'OPEN',
    });
  });

  it('rejects a second open alert for the same key at the database level', async () => {
    const [row] = await knex('spend_alerts')
      .where({ status: 'OPEN' })
      .select('*');
    const { id: _id, ...copy } = row;
    await expect(knex('spend_alerts').insert(copy)).rejects.toThrow(/unique/i);
  });

  it('applies concurrent identical signals without creating duplicates', async () => {
    const s: AlertSignal = { ...growth, projectId: 'demo-project-002' };
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.applyAlertSignal({ ...s, observedAt: at(i) }),
      ),
    );
    const rows = await store.listAlerts({ projectIds: ['demo-project-002'] });
    expect(rows).toHaveLength(1);
    expect(rows[0].occurrences).toBe(8);
  });

  it('acknowledges with a note, and a repeated signal never reopens it', async () => {
    const [a] = await store.listAlerts({
      projectIds: ['demo-project-001'],
      status: ['OPEN'],
    });
    const acked = await store.acknowledgeAlert(
      a.id,
      'finops@example.com',
      'investigating',
      at(2),
    );
    expect(acked).toMatchObject({ ok: true });
    expect(
      await store.acknowledgeAlert(a.id, 'finops@example.com', 'again', at(3)),
    ).toEqual({ ok: false, error: 'invalid_transition' });
    expect(
      await store.acknowledgeAlert(a.id, 'finops@example.com', ' ', at(3)),
    ).toEqual({ ok: false, error: 'note_required' });
    expect(
      await store.acknowledgeAlert(999999, 'finops@example.com', 'x', at(3)),
    ).toEqual({ ok: false, error: 'not_found' });
    await store.applyAlertSignal({
      ...growth,
      severity: 'CRITICAL',
      observedAt: at(4),
    });
    const after = await store.getAlert(a.id);
    expect(after).toMatchObject({
      status: 'ACKNOWLEDGED',
      occurrences: 3,
      ackedBy: 'finops@example.com',
    });
    expect(after?.details.escalatedAfterAck).toBe('CRITICAL');
  });

  it('resolves stale alerts and then opens a new one for the same key', async () => {
    const resolved = await store.resolveStaleAlerts(at(100), '2026-11', 48);
    expect(resolved).toBeGreaterThanOrEqual(2);
    const again = await store.applyAlertSignal({
      ...growth,
      observedAt: at(101),
    });
    expect(again.action).toBe('create');
    const all = await store.listAlerts({ projectIds: ['demo-project-001'] });
    expect(all.map(x => x.status).sort()).toEqual(['OPEN', 'RESOLVED']);
  });

  it('upserts cost slices, sums month to date, and purges by retention', async () => {
    await store.upsertDailyCosts([
      { projectId: 'p-cost', usageDate: '2026-08-01', netCost: 5 },
      { projectId: 'p-cost', usageDate: '2026-11-01', netCost: 10 },
      { projectId: 'p-cost', usageDate: '2026-11-02', netCost: 20 },
    ]);
    await store.upsertDailyCosts([
      { projectId: 'p-cost', usageDate: '2026-11-02', netCost: 25 },
    ]);
    await store.upsertHourlyCosts([
      {
        projectId: 'p-cost',
        hourStart: new Date('2026-11-05T00:00:00Z'),
        netCost: 1.5,
      },
      {
        projectId: 'p-cost',
        hourStart: new Date('2026-11-01T00:00:00Z'),
        netCost: 2,
      },
    ]);
    expect(
      await store.dailyCosts('p-cost', '2026-11-01', '2026-11-30'),
    ).toEqual([
      { usageDate: '2026-11-01', netCost: 10 },
      { usageDate: '2026-11-02', netCost: 25 },
    ]);
    const purged = await store.purgeRetention(new Date('2026-11-05T12:00:00Z'));
    expect(purged).toEqual({ daily: 1, hourly: 1, topSkus: 0 });
  });

  it('keeps job runs and state', async () => {
    const id = await store.startJobRun('spend-scan', t0);
    await store.finishJobRun(id, 'succeeded', at(1), { projects: 3 });
    const [run] = await knex('spend_job_runs').select('*');
    expect(run).toMatchObject({ job_name: 'spend-scan', status: 'succeeded' });
    await store.setState(
      'billingExport.freshness',
      { exportTime: '2026-11-10T07:00:00Z' },
      t0,
    );
    expect(await store.getState('billingExport.freshness')).toEqual({
      exportTime: '2026-11-10T07:00:00Z',
    });
    expect(await store.getState('missing')).toBeUndefined();
  });

  it('lists every project it knows, from policies and cached costs, once each', async () => {
    await store.upsertDailyCosts([
      { projectId: 'demo-project-002', usageDate: '2026-11-01', netCost: 1 },
      { projectId: 'demo-project-001', usageDate: '2026-11-01', netCost: 1 },
    ]);
    const ids = await store.knownProjectIds();
    expect(ids).toEqual([...new Set(ids)].sort());
    expect(ids).toEqual(
      expect.arrayContaining(['demo-project-001', 'demo-project-002']),
    );
  });

  it('keeps one pending threshold request per project: a second one updates the first', async () => {
    const base = {
      projectId: 'demo-project-003',
      requesterEmail: 'owner@example.com',
      requestedThreshold: 9000,
      requestedCapMode: 'SOFT' as const,
      requestedMarginPct: null,
      justification: 'launch month',
      createdAt: at(1),
    };
    const first = await store.createThresholdRequest(base);
    expect(first.updated).toBe(false);
    const second = await store.createThresholdRequest({
      ...base,
      requestedThreshold: 12000,
      justification: 'launch month, two regions',
      createdAt: at(2),
    });
    expect(second).toEqual({ id: first.id, updated: true });
    const pending = await store.listThresholdRequests({
      projectIds: ['demo-project-003'],
      status: ['PENDING'],
    });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      id: first.id,
      requestedThreshold: 12000,
      justification: 'launch month, two regions',
      status: 'PENDING',
    });
  });

  it('serialises concurrent requests for one project into a single pending row', async () => {
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        store.createThresholdRequest({
          projectId: 'demo-project-404',
          requesterEmail: 'owner@example.com',
          requestedThreshold: 5000 + i,
          requestedCapMode: 'SOFT',
          requestedMarginPct: null,
          justification: `try ${i}`,
          createdAt: at(i),
        }),
      ),
    );
    expect(
      await store.listThresholdRequests({ projectIds: ['demo-project-404'] }),
    ).toHaveLength(1);
  });
});
