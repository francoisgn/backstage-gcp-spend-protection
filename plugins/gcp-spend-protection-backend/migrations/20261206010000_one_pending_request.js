/*
 * One PENDING threshold request per project (issues #14, #17): a second request updates the first. A partial unique
 * index keeps the rule under concurrent requests (INSERT ... ON CONFLICT on the same predicate). PostgreSQL 16 only.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(
    `CREATE UNIQUE INDEX spend_threshold_requests_one_pending ON spend_threshold_requests (project_id) WHERE status = 'PENDING'`,
  );
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS spend_threshold_requests_one_pending');
};
