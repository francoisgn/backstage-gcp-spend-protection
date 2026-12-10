/*
 * Issue #42: each version of a request gets its own ITSM event. A requester update clears the delivery of the earlier
 * version (`itsm_recorded_at`) but keeps its ticket key, so the request records which version each one belongs to:
 * - `itsm_recorded_for`: the version (`created_at`) of the latest recorded ITSM event, never cleared by an update. A
 *   version whose request already has one gets the action `threshold_request.update`, with or without a ticket key.
 * - `itsm_ticket_for`: the version the stored ticket key was created for. The mail names a ticket only for its own
 *   version.
 *
 * Backfill: a row that got its ticket before `itsm_recorded_at` existed has a key and no time; it is marked recorded,
 * as it was read before, so it is not sent again. Only rows never seen by the code of #42 (`itsm_recorded_for` null)
 * are backfilled: a row whose event was recorded since, then updated, is never marked recorded again, so running this
 * migration a second time (down, then latest) cannot hide the event of a new version. For the same reason `down` keeps
 * the columns (dropping them would erase that marker); it changes nothing. Additive only.
 */

const TABLE = 'spend_threshold_requests';

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  for (const column of ['itsm_recorded_for', 'itsm_ticket_for']) {
    if (!(await knex.schema.hasColumn(TABLE, column))) {
      await knex.schema.alterTable(TABLE, t => {
        t.timestamp(column, { useTz: true });
      });
    }
  }
  await knex(TABLE)
    .whereNull('itsm_recorded_for')
    .andWhere(q =>
      q.whereNotNull('itsm_recorded_at').orWhereNotNull('itsm_ticket_key'),
    )
    .update({
      itsm_recorded_at: knex.raw(
        'COALESCE(itsm_recorded_at, notified_at, created_at)',
      ),
      itsm_recorded_for: knex.raw('created_at'),
    });
  await knex(TABLE)
    .whereNull('itsm_ticket_for')
    .whereNotNull('itsm_ticket_key')
    .update({ itsm_ticket_for: knex.raw('created_at') });
};

/** Keeps the columns and their values, so a later `up` stays safe (see above). */
exports.down = async function down() {};
