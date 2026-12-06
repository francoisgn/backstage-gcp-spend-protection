import { mockServices } from '@backstage/backend-test-utils';
import { Knex } from 'knex';
import {
  createTestDatabase,
  describeWithPostgres,
} from '../store/testDatabase';
import { createLockedTask } from './lockedTask';

describeWithPostgres('createLockedTask on PostgreSQL 16', () => {
  let knex: Knex;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ knex, drop } = await createTestDatabase());
  });
  afterAll(async () => drop?.());

  it('runs one invocation at a time across instances: the second is skipped while the first holds the lock', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => {
      release = r;
    });
    let started = 0;
    const logger = mockServices.logger.mock();
    const task = createLockedTask({
      knex,
      lockKey: 'gcp-spend-protection:test-job',
      logger,
      run: async () => {
        started++;
        await gate;
        return 'done';
      },
    });
    const first = task();
    while (started === 0) await new Promise(r => setTimeout(r, 10));
    await task(); // another instance, same lock key
    expect(started).toBe(1);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('another instance holds the lock'),
    );
    release();
    await first;
    await task(); // the lock is free again
    expect(started).toBe(2);
  });
});
