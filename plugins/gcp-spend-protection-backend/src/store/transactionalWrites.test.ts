import { Knex } from 'knex';
import { applyMigrations } from './migrations';
import { createSpendStore } from './SpendStore';
import { createTestDatabase, describeWithPostgres } from './testDatabase';
import { createTransactionalWrites } from './transactionalWrites';

describeWithPostgres('createTransactionalWrites on PostgreSQL 16', () => {
  let knex: Knex;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ knex, drop } = await createTestDatabase());
    await applyMigrations(knex);
  });
  afterAll(async () => drop?.());

  const policy = {
    projectId: 'demo-project-001',
    environment: 'env-a',
    monthlyThreshold: 800,
    currency: 'EUR',
    capMode: 'SOFT' as const,
    hardCapMarginPct: null,
    enforcementProvider: null,
    pacingEnabled: true,
    pacingConfig: null,
    budgetResourceName: null,
    updatedBy: 'owner@example.com',
    updatedAt: new Date('2026-11-10T10:00:00Z'),
  };

  it('commits the state change, the budget sync and the audit row together', async () => {
    const writes = createTransactionalWrites(knex);
    await writes(async tx => {
      await tx.store.upsertPolicy(policy);
      await tx.outbox.queueBudgetSync('demo-project-001', policy.updatedAt);
      await tx.audit.append({
        actor: 'owner@example.com',
        action: 'policy.update',
        target: 'demo-project-001',
        dryRun: false,
      });
    });
    expect(
      await createSpendStore(knex).getPolicy('demo-project-001'),
    ).toBeTruthy();
    expect(await knex('spend_audit_log').count({ n: '*' })).toEqual([
      { n: '1' },
    ]);
  });

  it('rolls everything back when the audit row fails', async () => {
    const writes = createTransactionalWrites(knex);
    await expect(
      writes(async tx => {
        await tx.store.upsertPolicy({
          ...policy,
          projectId: 'demo-project-002',
        });
        await tx.outbox.queueBudgetSync('demo-project-002', policy.updatedAt);
        await tx.audit.append({
          actor: 'owner@example.com',
          action: 'x'.repeat(10_000),
          target: 'demo-project-002',
          dryRun: false,
        });
      }),
    ).rejects.toThrow();
    expect(
      await createSpendStore(knex).getPolicy('demo-project-002'),
    ).toBeUndefined();
    expect(
      await knex('spend_budget_sync').where({ project_id: 'demo-project-002' }),
    ).toEqual([]);
  });

  it('the audit row is in the same transaction: a failure after it rolls the audit row back too', async () => {
    const writes = createTransactionalWrites(knex);
    const before = await knex('spend_audit_log').count({ n: '*' });
    await expect(
      writes(async tx => {
        await tx.audit.append({
          actor: 'owner@example.com',
          action: 'policy.update',
          target: 'demo-project-003',
          dryRun: false,
        });
        await tx.store.upsertPolicy({
          ...policy,
          projectId: 'demo-project-003',
        });
        throw new Error('the request failed after the audit row');
      }),
    ).rejects.toThrow('after the audit row');
    expect(await knex('spend_audit_log').count({ n: '*' })).toEqual(before);
    expect(
      await createSpendStore(knex).getPolicy('demo-project-003'),
    ).toBeUndefined();
  });
});
