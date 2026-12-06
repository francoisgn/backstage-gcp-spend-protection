import { startTestBackend } from '@backstage/backend-test-utils';
import request from 'supertest';
import { gcpSpendProtectionPlugin } from './plugin';

describe('gcpSpendProtectionPlugin', () => {
  it('registers under the id gcp-spend-protection and answers GET /v1/health without credentials', async () => {
    const { server } = await startTestBackend({
      features: [gcpSpendProtectionPlugin],
    });

    const res = await request(server).get(
      '/api/gcp-spend-protection/v1/health',
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
