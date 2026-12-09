/*
 * LOT-002 (issues #15, #16, #17): the budget-sync queue (one row per project, the latest save wins) and the
 * notification state of exception requests (FinOps told once, retried while the provider fails). Additive only.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('spend_budget_sync', t => {
    t.string('project_id', 64).primary();
    // PENDING: to sync; SYNCED; FAILED: retried later; SHADOW: shadow mode, nothing written;
    // AWAITING_MERGE: gitops change request open, polled until merged or closed.
    t.string('status', 16).notNullable();
    t.timestamp('requested_at', { useTz: true }).notNullable();
    t.integer('attempts').notNullable().defaultTo(0);
    t.timestamp('next_attempt_at', { useTz: true }).notNullable();
    t.text('last_error');
    t.jsonb('change_request_json');
    t.timestamp('synced_at', { useTz: true });
    t.timestamp('updated_at', { useTz: true }).notNullable();
  });
  await knex.raw(
    "ALTER TABLE spend_budget_sync ADD CONSTRAINT spend_budget_sync_status CHECK (status IN ('PENDING','SYNCED','FAILED','SHADOW','AWAITING_MERGE'))",
  );
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.timestamp('notified_at', { useTz: true });
    t.integer('notification_attempts').notNullable().defaultTo(0);
    t.timestamp('notification_next_at', { useTz: true });
    t.string('itsm_ticket_key', 128);
    t.string('itsm_ticket_url', 1024);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.dropColumns(
      'notified_at',
      'notification_attempts',
      'notification_next_at',
      'itsm_ticket_key',
      'itsm_ticket_url',
    );
  });
  await knex.schema.dropTableIfExists('spend_budget_sync');
};
