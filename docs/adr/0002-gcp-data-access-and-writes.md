# 0002 — Data access: Budgets API, BigQuery billing export, OIDC Pub/Sub push; every write behind shadowWrite()

**Status:** Accepted — 2026-12-06

## Context

Three signal sources feed the alert engine (spec §4.2): Cloud Billing budget notifications pushed by Pub/Sub, pacing
computed from the BigQuery billing export, and fast growth computed from the same export. The plugin also writes:
budgets (spec §4.1, `mutationMode: api | gitops`) and reversible caps (ADR 0003).

Facts (official documentation, read 2026-12-06):

- **Budgets API.** Resource `billingAccounts/{id}/budgets` with `displayName`, `budgetFilter` (`projects` as
  `projects/{project}`, `services` as `services/{service_id}`, `creditTypesTreatment`, `calendarPeriod` `MONTH`),
  `amount.specifiedAmount` (Money), `thresholdRules[]` (`thresholdPercent`, `spendBasis` `CURRENT_SPEND` or
  `FORECASTED_SPEND`), `notificationsRule` (`pubsubTopic`, `schemaVersion` only `"1.0"`,
  `disableDefaultIamRecipients`, `enableProjectLevelRecipients`), `etag`, `ownershipScope`, `spendCap`; methods
  create, get, list, patch, delete
  ([REST reference](https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets)).
- **Budget notifications.** Sent "multiple times per day with the current status of your budget"; data (base64 JSON)
  `budgetDisplayName`, `costAmount`, `costIntervalStart`, `budgetAmount`, `budgetAmountType`,
  `alertThresholdExceeded` (absent when no threshold is exceeded), `forecastThresholdExceeded`, `currencyCode`;
  attributes `billingAccountId`, `budgetId`, `schemaVersion`. The payload carries **no project id**: the plugin maps
  `budgetId` to the project through the budget it created (`spend_project_policies.budget_resource_name`)
  ([Programmatic notifications](https://docs.cloud.google.com/billing/docs/how-to/budgets-programmatic-notifications)).
  The notification is an input, never an authority over writes: in `mutationMode: api` only the budget-sync job
  records a budget (one it created, or found by its own `budgets.list` with the project's `scope`), and it updates a
  recorded or found budget only when the budget is on the resolved billing account and its `budgetFilter.projects`
  is exactly the project (`budgetIsOwnedBy`, `-common`); in `mutationMode: gitops` a notification ties an unknown
  budget id by display name only when its `billingAccountId` attribute is the project's billing account (configured,
  or from gcp-core), never back to an id the project already replaced, and by compare-and-set (LOT-002 review).
- **Push authentication.** The push request carries `Authorization: Bearer <OIDC JWT>`; the receiver validates the
  signature, then that `aud` matches the configured audience and `email` the push service account, with
  `email_verified` true; `iss` is `accounts.google.com` or `https://accounts.google.com`; tokens may be up to one hour
  old ([Authenticate push subscriptions](https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions)).
  Verification uses `OAuth2Client.verifyIdToken` of `google-auth-library`, as the official sample does.
- **Standard usage cost export.** Columns used: `cost` (FLOAT), `credits` (REPEATED RECORD: `amount`, `type`),
  `usage_start_time` / `usage_end_time` (TIMESTAMP, hourly windows), `project.id`, `service.id`,
  `service.description`, `sku.id`, `sku.description`, `export_time`, `invoice.month`, `cost_type`, `currency`. Data is
  "typically available within a day" and can take more than 24 hours; `export_time` tells the freshness
  ([Standard usage cost data](https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-tables/standard-usage)).

## Decision

- **Net cost** = `cost + SUM(credits.amount)` (credits are negative), grouped per project and hour; daily and hourly
  slices are cached in `spend_cost_daily` (90 days) and `spend_cost_hourly` (72 hours), top SKUs in `spend_top_skus`.
  Queries go through gcp-core's `BigQueryReader` (`BigQueryQuery.maximumBytesBilled`, available from gcp-core commit
  `1323c07`) with `maximumBytesBilled` from `billingExport.maxBytesBilled` (a query above it fails without charge,
  [jobs.query](https://docs.cloud.google.com/bigquery/docs/reference/rest/v2/jobs/query)) and a filter on
  `usage_start_time`; the table name comes from configuration only. A query result is capped at 100 000 rows: the
  scan asks for one row more and fails the run at the limit, never truncating silently (paging when an estate needs
  more). Whether the filter prunes partitions depends on how the export table is partitioned: unverified (#36).
- **Freshness**: the latest `export_time` seen is stored and shown as the "billing export freshness" KPI; the growth
  detector excludes the latest partial day (spec §5.2).
- **Pub/Sub push** `POST /v1/pubsub/budget`: the route is excluded from Backstage user auth and protected by the OIDC
  check above; a message is stored once by `message_id` (primary key), so a redelivery is acknowledged (2xx) without a
  second alert. An invalid token gets 401, an unknown budget is acknowledged and logged (no retry storm).
- **Writes**: every budget create/patch and every enforcement call goes through gcp-core `shadowWrite()`;
  `gcpSpendProtection.mode: shadow` is the default and a skipped write is audited as `shadow_skip`. With
  `mutationMode: gitops` a budget change becomes a merge/pull request through gcp-core's GitOps provider instead of an
  API call.
- No credential in configuration for Google: ADC / Workload Identity Federation only (SUITE.md §5).

## Consequences

- The Pub/Sub topic, the push subscription with OIDC, the billing export and the IAM bindings are the adopter's IaC;
  `templates/terraform/` ships reference snippets (spec §2, "Enterprise internal").
- Budget notifications are only as fresh as Cloud Billing; the BigQuery scan (every 2 hours by default) is the fast
  path for growth and pacing.
