/*
 * Issue #71: a mail that gcp-core skips for a reason a retry can never clear (`no-recipient`, gcp-core
 * `NotificationSkipReason`) is recorded on the request (`mail_skipped_at`, `mail_skipped_reason`), so the mail is not
 * retried on every run, forever; a requester update clears it. Additive only.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.timestamp('mail_skipped_at', { useTz: true });
    t.string('mail_skipped_reason', 32);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('spend_threshold_requests', t => {
    t.dropColumn('mail_skipped_reason');
    t.dropColumn('mail_skipped_at');
  });
};
