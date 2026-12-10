/*
 * Issue #50: an ITSM event that gcp-core refuses as invalid (`INVALID_REQUEST`) is a permanent refusal. The request
 * records it (`notify_failed_at`, `notify_failed_reason`) so the event is never sent again for this version of the
 * request; a requester update clears it. Additive only.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.timestamp('notify_failed_at', { useTz: true });
    t.text('notify_failed_reason');
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.dropColumn('notify_failed_reason');
    t.dropColumn('notify_failed_at');
  });
};
