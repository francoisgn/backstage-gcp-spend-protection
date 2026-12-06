import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { Knex } from 'knex';
import request from 'supertest';
import { gcpSpendProtectionPlugin } from './plugin';
import { createTestDatabase, describeWithPostgres } from './store/testDatabase';

const user = (email?: string) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'User',
  metadata: { name: 'mock', namespace: 'default' },
  spec: { profile: email ? { email } : {}, memberOf: [] },
});

describeWithPostgres('gcpSpendProtectionPlugin on PostgreSQL 16', () => {
  let knex: Knex;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ knex, drop } = await createTestDatabase());
  });
  afterAll(async () => drop?.());

  const start = (opts: { email?: string; config?: object } = {}) =>
    startTestBackend({
      features: [
        gcpSpendProtectionPlugin,
        mockServices.database.factory({ knex }),
        mockServices.rootConfig.factory({ data: opts.config ?? {} }),
        catalogServiceMock.factory({ entities: [user(opts.email)] }),
      ],
    });

  it('answers GET /v1/health without credentials and runs its migrations', async () => {
    const { server } = await start();
    const res = await request(server).get(
      '/api/gcp-spend-protection/v1/health',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(await knex.schema.hasTable('spend_alerts')).toBe(true);
  });

  it('lists the projects the simulated gcp-core resolver grants to the signed-in user', async () => {
    const { server } = await start({ email: 'dev@example.com' });
    const res = await request(server)
      .get('/api/gcp-spend-protection/v1/projects')
      .set('authorization', 'Bearer mock-user-token');
    expect(res.status).toBe(200);
    expect(res.body.projects.length).toBeGreaterThan(0);
  });

  it('refuses an anonymous caller and a user without a catalog e-mail with 401', async () => {
    const { server } = await start();
    expect(
      (await request(server).get('/api/gcp-spend-protection/v1/projects'))
        .status,
    ).toBe(401);
    const res = await request(server)
      .get('/api/gcp-spend-protection/v1/projects')
      .set('authorization', 'Bearer mock-user-token');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('does not expose the Pub/Sub endpoint unless it is enabled', async () => {
    const { server } = await start();
    const res = await request(server)
      .post('/api/gcp-spend-protection/v1/pubsub/budget')
      .send({});
    expect(res.status).toBe(404);
  });

  it('opens the Pub/Sub endpoint when enabled, and refuses a request without a Google OIDC token', async () => {
    const { server } = await start({
      config: {
        gcpSpendProtection: {
          pubsub: {
            enabled: true,
            expectedAudience:
              'https://backstage.example.com/api/gcp-spend-protection/v1/pubsub/budget',
            expectedServiceAccount: 'push-sa@example.com',
          },
        },
      },
    });
    const res = await request(server)
      .post('/api/gcp-spend-protection/v1/pubsub/budget')
      .send({});
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('mounts PUT /v1/projects/:projectId/policy, which refuses any change while no environment is configured', async () => {
    const { server } = await start({ email: 'dev@example.com' });
    const list = await request(server)
      .get('/api/gcp-spend-protection/v1/projects')
      .set('authorization', 'Bearer mock-user-token');
    const readOnly = list.body.projects.find(
      (p: { accessLevel: string }) => p.accessLevel === 'read',
    );
    const res = await request(server)
      .put(`/api/gcp-spend-protection/v1/projects/${readOnly.projectId}/policy`)
      .set('authorization', 'Bearer mock-user-token')
      .send({ monthlyThreshold: 800, capMode: 'SOFT' });
    // The mock permission policy allows everything (admin); the guardrails still refuse an unknown environment.
    expect(res.status).toBe(422);
    expect(res.body.error.details.reason).toBe('unknown_environment');
    expect(await knex('spend_project_policies').count('* as n')).toEqual([
      { n: '0' },
    ]);
  });
});
