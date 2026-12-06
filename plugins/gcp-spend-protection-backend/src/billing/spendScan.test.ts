import { mockServices } from '@backstage/backend-test-utils';
import { createSimulatedBigQueryReader } from '@belayline/backstage-plugin-gcp-core-node';
import {
  readSpendProtectionConfig,
  SpendProtectionConfig,
} from '@belayline/backstage-plugin-gcp-spend-protection-common';
import { Knex } from 'knex';
import { applyMigrations } from '../store/migrations';
import { createSpendStore, SpendStore } from '../store/SpendStore';
import {
  createTestDatabase,
  describeWithPostgres,
} from '../store/testDatabase';
import { runSpendScan } from './spendScan';
import { simulatedBillingExportHandlers } from './simulatedExport';

const now = new Date('2026-11-20T10:30:00Z');
const config = (() => {
  const r = readSpendProtectionConfig({
    billingExport: {
      enabled: true,
      bigqueryTable: 'billing-project.billing_ds.export_v1',
    },
  });
  if (!r.configured) throw new Error();
  return r.config as SpendProtectionConfig;
})();

const projects = [
  {
    projectId: 'demo-normal',
    scenario: 'normal' as const,
    monthlyThreshold: 3000,
  },
  {
    projectId: 'demo-pacing',
    scenario: 'pacing-violation' as const,
    monthlyThreshold: 3000,
  },
  {
    projectId: 'demo-explosion',
    scenario: 'explosion' as const,
    monthlyThreshold: 3000,
  },
];

describeWithPostgres(
  'runSpendScan on PostgreSQL 16 with the simulated billing export',
  () => {
    let knex: Knex;
    let drop: () => Promise<void>;
    let store: SpendStore;

    beforeAll(async () => {
      ({ knex, drop } = await createTestDatabase());
      await applyMigrations(knex);
      store = createSpendStore(knex);
      for (const p of projects) {
        await store.upsertPolicy({
          projectId: p.projectId,
          environment: 'env-a',
          monthlyThreshold: p.monthlyThreshold,
          currency: 'EUR',
          capMode: 'SOFT',
          hardCapMarginPct: null,
          enforcementProvider: null,
          pacingEnabled: true,
          pacingConfig: null,
          budgetResourceName: null,
          updatedBy: 'owner@example.com',
          updatedAt: now,
        });
      }
    });
    afterAll(async () => drop?.());

    const bigQuery = createSimulatedBigQueryReader(
      simulatedBillingExportHandlers({ projects, now, seed: 'test' }),
    );
    const run = (at = now) =>
      runSpendScan({
        store,
        bigQuery,
        config,
        logger: mockServices.logger.mock(),
        now: () => at,
      });

    it('caches slices, raises a PACING alert and a CRITICAL GROWTH alert, and nothing for the normal project', async () => {
      const summary = await run();
      expect(summary).toMatchObject({ status: 'succeeded', projects: 3 });
      const alerts = await store.listAlerts({ status: ['OPEN'] });
      const by = (id: string) =>
        alerts
          .filter(a => a.projectId === id)
          .map(a => `${a.signalType}:${a.severity}`);
      expect(by('demo-normal')).toEqual([]);
      // 1.6x the even share on day 20 of 30: over the budget already, so CRITICAL (ADR 0005 indicator)
      expect(by('demo-pacing')).toContain('PACING:CRITICAL');
      expect(by('demo-pacing').some(s => s.startsWith('GROWTH:CRITICAL'))).toBe(
        false,
      );
      expect(by('demo-explosion')).toContain('GROWTH:CRITICAL');
      expect(
        (await store.dailyCosts('demo-normal', '2026-10-01', '2026-11-30'))
          .length,
      ).toBeGreaterThanOrEqual(29);
      expect(await store.getState('billingExport.freshness')).toMatchObject({
        exportTime: expect.any(String),
      });
    });

    it('counts a second run as occurrences, never a second alert', async () => {
      await run(new Date(now.getTime() + 2 * 3_600_000));
      const growth = await store.listAlerts({
        projectIds: ['demo-explosion'],
        signalTypes: ['GROWTH'],
      });
      expect(growth).toHaveLength(1);
      expect(growth[0].occurrences).toBe(2);
    });

    it('records a failed run and keeps previous slices and alerts when BigQuery fails', async () => {
      const before = await store.listAlerts({ status: ['OPEN'] });
      const failing = {
        query: jest.fn(async () => {
          throw new Error('quota exceeded');
        }),
      };
      const summary = await runSpendScan({
        store,
        bigQuery: failing,
        config,
        logger: mockServices.logger.mock(),
        now: () => now,
      });
      expect(summary.status).toBe('failed');
      expect(await store.listAlerts({ status: ['OPEN'] })).toHaveLength(
        before.length,
      );
      const [last] = await knex('spend_job_runs')
        .orderBy('id', 'desc')
        .limit(1);
      expect(last.status).toBe('failed');
    });

    it('is skipped when the billing export is disabled', async () => {
      const summary = await runSpendScan({
        store,
        bigQuery,
        config: {
          ...config,
          billingExport: { ...config.billingExport, enabled: false },
        },
        logger: mockServices.logger.mock(),
        now: () => now,
      });
      expect(summary.status).toBe('skipped');
    });
  },
);
