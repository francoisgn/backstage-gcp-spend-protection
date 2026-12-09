/*
 * LOT-002 review round 2 (issue #17): the ITSM event of an exception request is recorded as delivered on its own, so
 * a hook that answers `recorded` without a ticket key is not called again while the mail is retried. Additive only.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.timestamp('itsm_recorded_at', { useTz: true });
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.dropColumn('itsm_recorded_at');
  });
};
