/**
 * Cloud Billing Budget API v1 client (mutationMode: api), over gcp-core's authenticated HTTP client, and its simulated
 * twin. Endpoints, from the REST reference
 * (https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets):
 * - create: `POST https://billingbudgets.googleapis.com/v1/{parent=billingAccounts/*}/budgets`
 *   (https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets/create);
 * - patch: `PATCH https://billingbudgets.googleapis.com/v1/{budget.name=billingAccounts/*\/budgets/*}` with an optional
 *   `updateMask` (https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets/patch);
 * - get: `GET https://billingbudgets.googleapis.com/v1/{name=billingAccounts/*\/budgets/*}`.
 * The budget's `etag` "validate[s] that the object is unchanged for a read-modify-write operation"; this client always
 * sends the etag it read. The HTTP status of an etag mismatch is not stated in the Budget reference: gcp-core maps 409 to
 * `CONFLICT`, which the budget-sync job retries once; any other error fails the project's sync and is retried later.
 * Billing accounts are never unlinked from projects: this client has no such call (ADR 0003).
 */
import { GcpCoreError } from '@belayline/backstage-plugin-gcp-core-common';
import type { GcpHttpClient } from '@belayline/backstage-plugin-gcp-core-node';
import type { CloudBillingBudget } from '@belayline/backstage-plugin-gcp-spend-protection-common';

export interface BudgetsClient {
  /** The budget, or undefined when it no longer exists (deleted outside the plugin). */
  get(name: string): Promise<CloudBillingBudget | undefined>;
  create(
    billingAccountId: string,
    budget: CloudBillingBudget,
  ): Promise<CloudBillingBudget>;
  /** Patches the managed fields; `budget.name` and `budget.etag` are required. */
  patch(budget: CloudBillingBudget): Promise<CloudBillingBudget>;
}

const BASE = 'https://billingbudgets.googleapis.com/v1';
const BUDGET_NAME = /^billingAccounts\/[A-Za-z0-9-]+\/budgets\/[A-Za-z0-9_-]+$/;
const ACCOUNT_ID = /^[A-Za-z0-9-]+$/;
/** Fields this plugin manages; every other field of the budget is left as it is. */
const UPDATE_MASK =
  'displayName,budgetFilter,amount,thresholdRules,notificationsRule';

const checkName = (name: string | undefined): string => {
  if (!name || !BUDGET_NAME.test(name)) {
    throw new GcpCoreError(
      'INVALID_REQUEST',
      'not a budget resource name (billingAccounts/<id>/budgets/<id>)',
    );
  }
  return name;
};

export function createGoogleBudgetsClient(options: {
  http: GcpHttpClient;
}): BudgetsClient {
  const { http } = options;
  return {
    async get(name) {
      try {
        return await http.request<CloudBillingBudget>({
          method: 'GET',
          url: `${BASE}/${checkName(name)}`,
          target: 'billingbudgets',
          operation: 'budgets.get',
          origin: 'JOB',
        });
      } catch (e) {
        if (e instanceof GcpCoreError && e.code === 'NOT_FOUND') {
          return undefined;
        }
        throw e;
      }
    },
    async create(billingAccountId, budget) {
      if (!ACCOUNT_ID.test(billingAccountId)) {
        throw new GcpCoreError('INVALID_REQUEST', 'not a billing account id');
      }
      return http.request<CloudBillingBudget>({
        method: 'POST',
        url: `${BASE}/billingAccounts/${billingAccountId}/budgets`,
        body: budget,
        target: 'billingbudgets',
        operation: 'budgets.create',
        origin: 'JOB',
      });
    },
    async patch(budget) {
      return http.request<CloudBillingBudget>({
        method: 'PATCH',
        url: `${BASE}/${checkName(budget.name)}`,
        query: { updateMask: UPDATE_MASK },
        body: budget,
        target: 'billingbudgets',
        operation: 'budgets.patch',
        origin: 'JOB',
      });
    },
  };
}

/** In-memory twin: etags change on every write; `touch` simulates an edit by someone else, `remove` a deletion. */
export function createSimulatedBudgetsClient(): BudgetsClient & {
  budgets: Map<string, CloudBillingBudget>;
  touch(name: string): void;
  remove(name: string): void;
  calls: string[];
} {
  const budgets = new Map<string, CloudBillingBudget>();
  const calls: string[] = [];
  let seq = 0;
  let etags = 0;
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
  return {
    budgets,
    calls,
    touch(name) {
      const b = budgets.get(name);
      if (b) b.etag = `sim-etag-${++etags}`;
    },
    remove(name) {
      budgets.delete(name);
    },
    async get(name) {
      calls.push(`get ${name}`);
      const b = budgets.get(checkName(name));
      return b ? copy(b) : undefined;
    },
    async create(billingAccountId, budget) {
      calls.push(`create ${billingAccountId}`);
      const name = `billingAccounts/${billingAccountId}/budgets/sim-${++seq}`;
      const stored = { ...copy(budget), name, etag: `sim-etag-${++etags}` };
      budgets.set(name, stored);
      return copy(stored);
    },
    async patch(budget) {
      const name = checkName(budget.name);
      calls.push(`patch ${name}`);
      const current = budgets.get(name);
      if (!current) throw new GcpCoreError('NOT_FOUND', 'budget not found');
      if (budget.etag && budget.etag !== current.etag) {
        throw new GcpCoreError('CONFLICT', 'the budget changed (etag)');
      }
      const stored = { ...copy(budget), name, etag: `sim-etag-${++etags}` };
      budgets.set(name, stored);
      return copy(stored);
    },
  };
}
