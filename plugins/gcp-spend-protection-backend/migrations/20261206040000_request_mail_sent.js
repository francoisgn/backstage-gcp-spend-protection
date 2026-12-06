/*
 * LOT-002 review (issue #17): the FinOps mail of an exception request is recorded apart from the whole notification,
 * so a request whose ITSM event was skipped or failed is retried without mailing FinOps twice. Additive only.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.timestamp('mail_sent_at', { useTz: true });
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.dropColumn('mail_sent_at');
  });
};
