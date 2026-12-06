/*
 * gcp-spend-protection initial schema (spec §6.1, ADR 0002, SUITE.md §5). PostgreSQL 16 only.
 * Released migrations are never edited: add a new file.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('spend_project_policies', t => {
    t.string('project_id', 64).primary();
    t.string('environment', 128);
    t.decimal('monthly_threshold', 18, 4).notNullable();
    t.string('currency', 3);
    t.string('cap_mode', 8).notNullable().defaultTo('SOFT');
    t.integer('hard_cap_margin_pct');
    t.string('enforcement_provider', 64);
    t.boolean('pacing_enabled').notNullable().defaultTo(true);
    t.jsonb('pacing_config_json');
    t.string('budget_resource_name', 256);
    t.string('budget_id', 128).unique();
    t.boolean('is_capped').notNullable().defaultTo(false);
    t.timestamp('capped_at', { useTz: true });
    t.string('updated_by', 320).notNullable();
    t.timestamp('updated_at', { useTz: true }).notNullable();
  });
  await knex.raw(
    "ALTER TABLE spend_project_policies ADD CONSTRAINT spend_policy_cap_mode CHECK (cap_mode IN ('SOFT','HARD'))",
  );

  await knex.schema.createTable('spend_threshold_requests', t => {
    t.bigIncrements('id');
    t.string('project_id', 64).notNullable().index();
    t.string('requester_email', 320).notNullable();
    t.decimal('requested_threshold', 18, 4).notNullable();
    t.string('requested_cap_mode', 8).notNullable();
    t.integer('requested_margin_pct');
    t.text('justification').notNullable();
    t.string('status', 16).notNullable().defaultTo('PENDING');
    t.string('decided_by', 320);
    t.text('decision_reason');
    t.timestamp('created_at', { useTz: true }).notNullable();
    t.timestamp('decided_at', { useTz: true });
  });

  await knex.schema.createTable('spend_budget_events', t => {
    t.string('message_id', 256).primary();
    t.string('project_id', 64).index();
    t.string('budget_id', 128);
    t.decimal('cost_amount', 18, 4);
    t.decimal('budget_amount', 18, 4);
    t.integer('threshold_pct');
    t.string('kind', 16);
    t.timestamp('received_at', { useTz: true }).notNullable();
  });

  await knex.schema.createTable('spend_alerts', t => {
    t.bigIncrements('id');
    t.string('dedup_key', 512).notNullable();
    t.string('project_id', 64).notNullable().index();
    t.string('signal_type', 16).notNullable();
    t.string('severity', 16).notNullable();
    t.string('period_key', 7).notNullable();
    t.integer('threshold_pct');
    t.string('basis', 16);
    t.string('status', 16).notNullable();
    t.decimal('current_cost', 18, 4).notNullable();
    t.jsonb('details_json').notNullable().defaultTo('{}');
    t.integer('occurrences').notNullable().defaultTo(1);
    t.timestamp('opened_at', { useTz: true }).notNullable();
    t.timestamp('last_signal_at', { useTz: true }).notNullable();
    t.timestamp('acked_at', { useTz: true });
    t.string('acked_by', 320);
    t.text('acked_note');
    t.timestamp('resolved_at', { useTz: true });
    t.string('resolution', 16);
  });
  // One non-resolved alert per deduplication key (spec §4.2), enforced by the database itself.
  await knex.raw(
    "CREATE UNIQUE INDEX spend_alerts_active_key ON spend_alerts (dedup_key) WHERE status <> 'RESOLVED'",
  );
  await knex.raw(
    'CREATE INDEX spend_alerts_status ON spend_alerts (status, last_signal_at)',
  );

  await knex.schema.createTable('spend_cost_daily', t => {
    t.string('project_id', 64).notNullable();
    t.date('usage_date').notNullable();
    t.decimal('net_cost', 18, 6).notNullable();
    t.primary(['project_id', 'usage_date']);
  });
  await knex.schema.createTable('spend_cost_hourly', t => {
    t.string('project_id', 64).notNullable();
    t.timestamp('hour_start', { useTz: true }).notNullable();
    t.decimal('net_cost', 18, 6).notNullable();
    t.primary(['project_id', 'hour_start']);
  });
  await knex.schema.createTable('spend_top_skus', t => {
    t.string('project_id', 64).notNullable();
    t.date('usage_date').notNullable();
    t.string('service_id', 64).notNullable();
    t.string('sku_id', 64).notNullable();
    t.string('service_description', 512);
    t.string('sku_description', 512);
    t.decimal('net_cost', 18, 6).notNullable();
    t.primary(['project_id', 'usage_date', 'service_id', 'sku_id']);
  });

  await knex.schema.createTable('spend_enforcement_log', t => {
    t.bigIncrements('id');
    t.timestamp('occurred_at', { useTz: true }).notNullable();
    t.string('project_id', 64).notNullable().index();
    t.string('provider', 64).notNullable();
    t.string('action', 16).notNullable();
    t.string('status', 16).notNullable();
    t.boolean('dry_run').notNullable();
    t.string('actor', 320).notNullable();
    t.jsonb('actions_json').notNullable().defaultTo('[]');
    t.jsonb('pre_state_json');
    t.text('error');
  });

  await knex.schema.createTable('spend_job_runs', t => {
    t.bigIncrements('id');
    t.string('job_name', 64).notNullable().index();
    t.timestamp('started_at', { useTz: true }).notNullable();
    t.timestamp('finished_at', { useTz: true });
    t.string('status', 16).notNullable();
    t.jsonb('details_json');
  });

  await knex.schema.createTable('spend_state', t => {
    t.string('key', 128).primary();
    t.jsonb('value_json').notNullable();
    t.timestamp('updated_at', { useTz: true }).notNullable();
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  for (const table of [
    'spend_state',
    'spend_job_runs',
    'spend_enforcement_log',
    'spend_top_skus',
    'spend_cost_hourly',
    'spend_cost_daily',
    'spend_alerts',
    'spend_budget_events',
    'spend_threshold_requests',
    'spend_project_policies',
  ]) {
    await knex.schema.dropTableIfExists(table);
  }
};
