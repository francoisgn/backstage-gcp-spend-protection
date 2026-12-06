/*
 * LOT-002 review round 2 (issue #16): the save a GitOps change request was opened for is recorded with it, so the job
 * decides whether the request belongs to the latest save from that, not from the row's status (a provider error while
 * polling sets FAILED and must not turn a closed request of the latest save into a new proposal). Additive only;
 * rows without it fall back to the status.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable('spend_budget_sync', t => {
    t.timestamp('change_request_for', { useTz: true });
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('spend_budget_sync', t => {
    t.dropColumn('change_request_for');
  });
};
