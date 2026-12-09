# IAM permissions

Every permission the plugin's service account needs, why, and on which resource. Least privilege: grant only the
rows of the features you enable. Google access is ADC or workload identity federation, never a key file. Sources are
the official pages cited in ADR 0002 and ADR 0003; `templates/terraform/` holds reference bindings.

## Read path (always)

| Permission or role | Resource | Why | Source |
|---|---|---|---|
| `bigquery.jobs.create` (e.g. `roles/bigquery.jobUser`) | The project that runs the queries | Scan the billing export | [BigQuery access control](https://docs.cloud.google.com/bigquery/docs/access-control) |
| `bigquery.tables.getData` (e.g. `roles/bigquery.dataViewer`) | The billing export dataset only | Read cost rows | same |
| Whatever gcp-core's project resolver needs | See gcp-core | Scope projects to users | gcp-core `docs/iam-permissions.md` |

## Budgets (`mutationMode: api`)

| Permission or role | Resource | Why | Source |
|---|---|---|---|
| `billing.budgets.get`, `billing.budgets.list`, `billing.budgets.create`, `billing.budgets.update` (e.g. `roles/billing.costsManager`) | The billing account | Create and update one budget per project (`list` finds, before a create, a budget of the project whose name an earlier run could not record); `roles/billing.costsManager` ("Manage budgets and view and export cost information") holds these without billing administration | [Cloud Billing access control](https://docs.cloud.google.com/billing/docs/how-to/billing-access) |
| `pubsub.topics.setIamPolicy` (template: custom role `gcpSpendBudgetTopicIam` with this one permission, granted on the topic only) | The budget notification topic | Required by the Budgets API when `notificationsRule.pubsubTopic` is set: "Grant the API caller the `pubsub.topics.setIamPolicy` permission on the Pub/Sub topic. If not set, the API call fails with PERMISSION_DENIED" (`NotificationsRule.pubsubTopic`, Budget API discovery document revision 20261201, read 2026-12-06). A topic has its own IAM policy (`projects.topics.setIamPolicy`, Pub/Sub API discovery document revision 20261202), so the grant stays on that topic | [Budget REST reference](https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets) |

The template's custom role is the least-privilege way to grant `pubsub.topics.setIamPolicy`: one permission, on the
topic, instead of a Pub/Sub administrator role on the project. Not verified from this repository: whether IAM
supports this permission in custom roles (the IAM "permissions support level in custom roles" page could not be
read when the template was written). If `terraform apply` refuses the role, the template is partial for this row:
grant the permission on the topic only, with a predefined role your security team accepts, and report the refusal
upstream.

## Budgets (`mutationMode: gitops`): the adopter's IaC pipeline

None of the rows above is needed by the plugin: the adopter's IaC pipeline applies the budget files
(`templates/terraform/budgets.tf`). Its identity (workload identity federation bound to one protected branch, no key)
needs:

| Permission or role | Resource | Why | Source |
|---|---|---|---|
| `billing.budgets.get`, `billing.budgets.list`, `billing.budgets.create`, `billing.budgets.update` (e.g. `roles/billing.costsManager`) | The billing account | Create and update the `google_billing_budget` of each file | [Cloud Billing access control](https://docs.cloud.google.com/billing/docs/how-to/billing-access) |
| `pubsub.topics.setIamPolicy` (template: the same custom role, bound when `pipeline_sa_email` is set) | The budget notification topic | The files carry `pubsubTopic`, applied as the budget's `all_updates_rule.pubsub_topic`: the same Budgets API rule as above | [Budget REST reference](https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets) |
| `resourcemanager.projects.get` (e.g. `roles/browser`) | Each project whose budget file has no `projectNumber` | `data "google_project"` resolves the project number of the budget filter: "The caller must have `resourcemanager.projects.get` permission for this project" (`projects.get`, Resource Manager v3 discovery document revision 20261115, read 2026-12-06) | [projects.get](https://docs.cloud.google.com/resource-manager/reference/rest/v3/projects/get) |

The plugin itself writes no budget in gitops mode. With `pubsub.enabled` and `gcpSpendProtection.pubsub.verifyBudget`
(default `true`), it reads a budget back before it ties the budget's notifications to a project (see "Push endpoint"
below), so the backend's service account needs one read right:

| Permission or role | Resource | Why | Source |
|---|---|---|---|
| `billing.budgets.list` | The billing account | `budgets.list` of the notified billing account with `scope` set to the project ("Only project scope ... is supported in this field. When this field is set to a project's resource name, the budgets returned are tracking the costs for that project"): the budget is tied only when the project's budget of that display name has the notified id and tracks exactly the project. `roles/billing.costsManager` holds it but also writes budgets; prefer a role that only reads, which this repository has not verified (the IAM role reference could not be read) | `billingAccounts.budgets.list`, Budget API discovery document revision 20261201, read 2026-12-07; [Cloud Billing access control](https://docs.cloud.google.com/billing/docs/how-to/billing-access) |

Without that right the read fails and nothing is tied (a backend warning names the budget id): grant it, or set
`pubsub.verifyBudget: false` and accept that every publisher on the topic is trusted (next section).

## GitOps and notifications (through gcp-core)

The plugin holds no Git host or mail credential of its own. In `mutationMode: gitops` the budget-sync job opens merge
or pull requests through gcp-core's GitOps provider, and exception requests reach FinOps through gcp-core
notifications (and its ITSM hook when `notifications.itsm` is true): grant what gcp-core's `docs/iam-permissions.md`
lists for the provider you configure (a token scoped to the budgets repository only, able to push branches and open
merge requests, never to merge).

## Push endpoint

The Pub/Sub push subscription's own service account signs the OIDC token; the plugin checks its e-mail and audience.
The plugin needs no Pub/Sub permission to receive.

### The budget topic is a trust boundary

The OIDC token proves that the request comes from your push subscription, not who published the message: a message's
`data` and `attributes` are whatever its publisher wrote (`projects.topics.publish` and `PubsubMessage`, Pub/Sub API
discovery document revision 20261125, read 2026-12-07). **Whoever may publish on the budget topic is trusted by the
plugin** for budget alerts, and will be for any enforcement a later lot wires to these signals. Keep that set small:

- Put the topic in a project of its own, where no one holds a broad role (owner, editor, a Pub/Sub administrator or
  publisher role at project, folder or organization level): such roles let their holders publish on every topic of
  the project.
- Grant nothing on the topic beyond what the Budgets API needs. The identities that hold `pubsub.topics.setIamPolicy`
  on it (the backend in `mutationMode: api`, the IaC pipeline in `gitops`, rows above) can grant themselves the
  right to publish: they are trusted too. The Budgets API requires that permission, so it cannot be removed; keep
  those identities to the ones listed here.
- In `mutationMode: gitops`, keep `pubsub.verifyBudget: true` (the default): a notification then ties to a project
  only a budget the Budgets API shows as that project's, so a message with an invented budget id is stored without
  an alert and cannot displace the real budget.
- Review the topic's IAM policy (`projects.topics.getIamPolicy`) when you review the billing account's.

## Enforcement (only with a hard-cap provider, `mode: active`)

| Provider | Permission | Resource | Source |
|---|---|---|---|
| `gcp-native-spend-cap` | `billing.resourcebudgets.configureSpendCap` (+ `billing.resourcebudgets.read`, `billing.resourcebudgets.write`, `resourcemanager.projects.get`) | Each capped project | [Manage spend cap budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps) |
| `reversible-workload-stop` (Compute) | `compute.instances.list`, `compute.instances.stop`, `compute.instances.start` | Each capped project | [Compute IAM](https://docs.cloud.google.com/compute/docs/access/iam) |
| `reversible-workload-stop` (Cloud Run) | `run.services.get`, `run.services.update` | Each capped project | [Cloud Run IAM](https://docs.cloud.google.com/run/docs/reference/iam/permissions) |
| `reversible-workload-stop` (quotas) | `cloudquotas.quotas.update` | Each capped project | [QuotaPreference patch](https://docs.cloud.google.com/docs/quotas/reference/rest/v1/projects.locations.quotaPreferences/patch) |

Never granted: `billing.resourceAssociations.delete` or any role that unlinks billing (spec §5.3).

## Backstage permissions (permission framework)

Declared in `-common` (`gcpSpendPermissions`), registered with `coreServices.permissionsRegistry`, checked by the
backend on every route (never only hidden in the UI). Grant them with the adopter's permission policy.

| Permission | Action | Who | What it allows |
|---|---|---|---|
| `gcp.spend.project.read` | read | Every engineer | `GET /v1/projects` and `GET /v1/projects/:projectId`, limited to the projects gcp-core grants at `read` or higher (any other project answers 404); `GET /v1/settings` (mode, mutation mode, environment guardrails, and `canManage`: whether the caller holds `gcp.spend.admin.manage`, so the drawer offers what the backend applies) and `GET /v1/requests` (the caller's own exception requests) |
| `gcp.spend.project.configure` | update | Project owners | `PUT /v1/projects/:projectId/policy` where gcp-core grants `configure` (403 on read-only access): a change within the environment's policy is saved and audited, one above the ceiling becomes the project's pending exception request |
| `gcp.spend.admin.manage` | update | FinOps | See every project the plugin knows, save a threshold above the self-service ceiling or below its minimum directly (no exception request), choose a hard cap where the environment says `hard_admin_only`, approve exceptions, triage alerts, export CSV |
| `gcp.spend.superadmin.enforcement` | update | Platform owners | Switch live enforcement and the hard-cap safety policies (LOT-003) |

