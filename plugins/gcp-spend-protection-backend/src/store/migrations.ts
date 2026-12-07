import { resolvePackagePath } from '@backstage/backend-plugin-api';
import { ensureAuditLogTable } from '@gcp-backstage/backstage-plugin-gcp-core-node';
import { Knex } from 'knex';

/** Append-only audit table (SUITE.md §5), created by the gcp-core helper. */
export const AUDIT_TABLE = 'spend_audit_log';

/** Runs the Knex migrations of this package, then the gcp-core managed tables. Idempotent. */
export async function applyMigrations(knex: Knex): Promise<void> {
  const directory = resolvePackagePath(
    '@gcp-backstage/backstage-plugin-gcp-spend-protection-backend',
    'migrations',
  );
  await knex.migrate.latest({ directory, tableName: 'spend_knex_migrations' });
  await ensureAuditLogTable(knex, AUDIT_TABLE);
}
