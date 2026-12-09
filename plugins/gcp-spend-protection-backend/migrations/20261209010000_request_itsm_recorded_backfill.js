/*
 * Issue #42: a requester update clears the ITSM delivery of the earlier version (`itsm_recorded_at`) but keeps its
 * ticket key, so "recorded" is read from `itsm_recorded_at` alone. A row that got its ticket before that column
 * existed has a key and no time: it is marked recorded here, so it is not sent again. Data only, additive.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex('spend_threshold_requests')
    .whereNotNull('itsm_ticket_key')
    .whereNull('itsm_recorded_at')
    .update({
      itsm_recorded_at: knex.raw('COALESCE(notified_at, created_at)'),
    });
};

/** Nothing to undo: the rows keep a time they could have had from the start. */
exports.down = async function down() {};
