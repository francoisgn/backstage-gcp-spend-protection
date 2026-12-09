/*
 * Issue #41: the budget ids a project's record replaced, so an id once replaced is never tied back from a
 * notification even when it never notified (a budget the budget-sync job created in mutationMode api, then replaced
 * by the IaC budget in gitops). Additive only; ids replaced before this migration are still known from their events.
 */

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('spend_budget_replaced', t => {
    t.string('project_id', 64).notNullable();
    t.string('budget_id', 128).notNullable();
    t.timestamp('replaced_at', { useTz: true }).notNullable();
    t.primary(['project_id', 'budget_id']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('spend_budget_replaced');
};
