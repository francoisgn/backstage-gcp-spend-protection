/**
 * A scheduled task body that runs under a PostgreSQL advisory lock (gcp-core `withAdvisoryLock`, SUITE.md §5): with
 * several backend instances, one run at a time; an instance that finds the lock taken skips its run.
 */
import { LoggerService } from '@backstage/backend-plugin-api';
import { withAdvisoryLock } from '@gcp-backstage/backstage-plugin-gcp-core-node';
import { Knex } from 'knex';

export function createLockedTask<T>(options: {
  knex: Knex;
  /** e.g. `gcp-spend-protection:spend-scan`. */
  lockKey: string;
  logger: LoggerService;
  run: () => Promise<T>;
  /** One log line for a finished run. */
  describe?: (result: T) => string;
}): () => Promise<void> {
  return async () => {
    const outcome = await withAdvisoryLock(
      options.knex,
      options.lockKey,
      options.run,
    );
    if (!outcome.acquired) {
      options.logger.info(
        `${options.lockKey} skipped: another instance holds the lock`,
      );
      return;
    }
    if (options.describe) {
      options.logger.info(
        `${options.lockKey}: ${options.describe(outcome.result)}`,
      );
    }
  };
}
