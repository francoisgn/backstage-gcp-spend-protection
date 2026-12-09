/*
 * LOT-002 review (issue #16): REFUSED, the terminal state of a GitOps change request closed without merge. It is not
 * retried; a new save of the project queues it again. Additive: the CHECK constraint gains one value.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(
    'ALTER TABLE spend_budget_sync DROP CONSTRAINT spend_budget_sync_status',
  );
  await knex.raw(
    "ALTER TABLE spend_budget_sync ADD CONSTRAINT spend_budget_sync_status CHECK (status IN ('PENDING','SYNCED','FAILED','SHADOW','AWAITING_MERGE','REFUSED'))",
  );
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  // A refused row becomes FAILED (retried by the older code) so the narrower constraint holds.
  await knex('spend_budget_sync')
    .where({ status: 'REFUSED' })
    .update({ status: 'FAILED' });
  await knex.raw(
    'ALTER TABLE spend_budget_sync DROP CONSTRAINT spend_budget_sync_status',
  );
  await knex.raw(
    "ALTER TABLE spend_budget_sync ADD CONSTRAINT spend_budget_sync_status CHECK (status IN ('PENDING','SYNCED','FAILED','SHADOW','AWAITING_MERGE'))",
  );
};
