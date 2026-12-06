import { GcpCoreError } from '@belayline/backstage-plugin-gcp-core-common';
import type { GcpHttpClient } from '@belayline/backstage-plugin-gcp-core-node';
import { buildBudget } from '@belayline/backstage-plugin-gcp-spend-protection-common';
import {
  createGoogleBudgetsClient,
  createSimulatedBudgetsClient,
} from './budgetsClient';

const BASE = 'https://billingbudgets.googleapis.com/v1';
const ACCOUNT = '000000-000000-000000';
const desired = buildBudget({
  projectId: 'demo-project-001',
  amount: 500,
  currency: 'EUR',
  topic: 'projects/demo-project-001/topics/spend-budgets',
});

function recordingHttp(respond: (req: any) => unknown) {
  const calls: any[] = [];
  const http: GcpHttpClient = {
    request: async <T>(req: any) => {
      calls.push(req);
      return respond(req) as T;
    },
  };
  return { http, calls };
}

describe('createGoogleBudgetsClient (shapes from the Budget API v1 REST reference)', () => {
  it('creates under billingAccounts/<id> with the budget as body', async () => {
    const { http, calls } = recordingHttp(req => ({
      ...req.body,
      name: `billingAccounts/${ACCOUNT}/budgets/b1`,
      etag: 'e1',
    }));
    const created = await createGoogleBudgetsClient({ http }).create(
      ACCOUNT,
      desired,
    );
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: `${BASE}/billingAccounts/${ACCOUNT}/budgets`,
      body: desired,
      target: 'billingbudgets',
      operation: 'budgets.create',
      origin: 'JOB',
    });
    expect(created.name).toBe(`billingAccounts/${ACCOUNT}/budgets/b1`);
  });

  it('patches by name with the etag and an update mask of the managed fields', async () => {
    const { http, calls } = recordingHttp(req => req.body);
    const name = `billingAccounts/${ACCOUNT}/budgets/b1`;
    await createGoogleBudgetsClient({ http }).patch({
      ...desired,
      name,
      etag: 'e1',
    });
    expect(calls[0]).toMatchObject({
      method: 'PATCH',
      url: `${BASE}/${name}`,
      query: {
        updateMask:
          'displayName,budgetFilter,amount,thresholdRules,notificationsRule',
      },
      operation: 'budgets.patch',
    });
    expect(calls[0].body.etag).toBe('e1');
  });

  it('reads a budget, and answers undefined when it was deleted (404 → NOT_FOUND)', async () => {
    const name = `billingAccounts/${ACCOUNT}/budgets/b1`;
    const { http } = recordingHttp(() => {
      throw new GcpCoreError('NOT_FOUND', 'not found');
    });
    expect(await createGoogleBudgetsClient({ http }).get(name)).toBeUndefined();
  });

  it('refuses a resource name that is not billingAccounts/<id>/budgets/<id>', async () => {
    const { http, calls } = recordingHttp(() => ({}));
    await expect(
      createGoogleBudgetsClient({ http }).get('billingAccounts/x/../y'),
    ).rejects.toThrow('budget resource name');
    expect(calls).toHaveLength(0);
  });
});

describe('createSimulatedBudgetsClient', () => {
  it('creates, reads, patches with etag checks, and can lose a budget or change it behind our back', async () => {
    const sim = createSimulatedBudgetsClient();
    const created = await sim.create(ACCOUNT, desired);
    expect(created.name).toMatch(/^billingAccounts\/.+\/budgets\/sim-1$/);
    const read = (await sim.get(created.name!))!;
    sim.touch(created.name!);
    await expect(
      sim.patch({ ...read, displayName: 'x' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    sim.remove(created.name!);
    expect(await sim.get(created.name!)).toBeUndefined();
  });
});
