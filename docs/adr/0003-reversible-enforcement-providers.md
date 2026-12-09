# 0003 — Reversible enforcement providers: native spend caps, workload stop, quota override; never unlink billing

**Status:** Accepted — 2026-12-06 (operator, session of 2026-12-06: both open questions decided, see "Open questions"; #32, #33)

## Context

Spec §5.3 defines `GcpSpendEnforcementProvider` and four built-in providers. The brief asked to verify, before
relying on them, that a native spend cap exists, how Cloud Run can be capped at zero, and how a quota can be set to 0.

Facts (official documentation, read 2026-12-06):

- **Native spend caps exist** and are set through the Cloud Billing Budgets API: a budget with `spendCap.inputState:
  CONFIGURED`, scoped to **one project and one eligible service**, monthly, gross cost (credits excluded), exactly
  three threshold rules 0.5 / 0.8 / 1.0 on current spend, `notificationsRule.enableProjectLevelRecipients: true`.
  Lift: `PATCH ...?updateMask=spendCap.inputState` with `AWAITING_NEXT_PERIOD`; state in `spendCap.outputState`
  (`CONFIGURED`, `ENFORCED`, `AWAITING_NEXT_PERIOD`); an enforced budget cannot be edited or deleted
  ([Budget API for spend caps](https://docs.cloud.google.com/billing/docs/how-to/budget-api-spend-cap)).
  Eligible services: Gemini API, Gemini Enterprise Agent Platform (formerly Vertex AI), Cloud Run, Cloud Run
  functions; persistent resources keep running and accruing charges; first-party billing accounts only (not
  resellers); permission `billing.resourcebudgets.configureSpendCap` at project level or
  `billing.budgets.configureSpendCap` on the billing account
  ([Manage spend cap budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps)).
- **Cloud Run cannot be capped with `maxScale=0`**: max instances takes "any integer value from 1"
  ([Maximum instances](https://docs.cloud.google.com/run/docs/configuring/max-instances)). Manual scaling with
  `scaling.manualInstanceCount: 0` "disable[s] the service"; in-flight requests complete, new ones fail
  ([Manual scaling](https://docs.cloud.google.com/run/docs/configuring/services/manual-scaling); fields `scalingMode`
  `AUTOMATIC` / `MANUAL` and `manualInstanceCount` of `ServiceScaling` in the
  [Admin API v2 reference](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services)).
- **Quota override to 0**: Cloud Quotas `QuotaPreference.quotaConfig.preferredValue` "must be greater than or equal
  to -1"; `patch` accepts `allowMissing`, `validateOnly` and `ignoreSafetyChecks[]` with `QUOTA_DECREASE_BELOW_USAGE`
  and `QUOTA_DECREASE_PERCENTAGE_TOO_HIGH`; permission `cloudquotas.quotas.update`
  ([QuotaPreference](https://docs.cloud.google.com/docs/quotas/reference/rest/v1/projects.locations.quotaPreferences),
  [patch](https://docs.cloud.google.com/docs/quotas/reference/rest/v1/projects.locations.quotaPreferences/patch),
  [QuotaSafetyCheck](https://docs.cloud.google.com/docs/quotas/reference/rest/v1/QuotaSafetyCheck)). The
  documentation shows a decrease to 10, not to 0: a decrease to 0 is accepted by the schema but not demonstrated.

## Decision

- Providers implement `GcpSpendEnforcementProvider` (spec §5.3) in `-node`; adopters add theirs through an extension
  point. Every provider call goes through `shadowWrite()`; in `mode: shadow` the result is `dry_run`.
- `gcp-native-spend-cap`: one spend-cap budget per (project, configured eligible service), amount
  `threshold × (1 + marginPct / 100)`; lift = `AWAITING_NEXT_PERIOD`. Kept as the spec's default provider since the
  API is confirmed; the default `mode: shadow` means nothing is enforced until a super admin switches to `active`.
- `reversible-workload-stop`: Compute Engine `instances.stop` / `start`, Cloud Run `scaling.scalingMode: MANUAL` with
  `manualInstanceCount: 0` (instead of the spec's `maxScale=0`), quota preferences to `0`; the pre-cap state (instance
  list, previous scaling block, previous quota preference) is stored in PostgreSQL so `liftCap()` restores it.
- `webhook`: HTTPS POST to a configured endpoint (bearer from an environment variable, `visibility: secret`).
- `dry-run`: logs and notifies only.
- **Billing account unlinking is never implemented** (spec §5.3, explicit safety rule).

## Open questions (decided by the operator on 2026-12-06)

1. **Per-service native caps vs a project-total threshold.** A native cap covers one service, the spec's threshold
   covers the whole project. Proposed: each configured eligible service gets a cap budget of the full hard-cap amount
   (an upper bound per service, not a project total), with the gap stated in the impact warning. Alternatives: split
   the amount across services by recent share, or reserve the native provider for single-service projects.
   **Decided (#32): option 1**, the full amount per eligible service, with the impact warning.
2. **Cloud Run "scale to 0"** is a deviation from the spec text (`maxScale=0` is not accepted): manual scaling with 0
   instances, which disables the service, is proposed. **Decided (#33): manual scaling to 0.**

## Consequences

- Native caps compare gross cost, the plugin's thresholds net cost (ADR 0002): the impact warning says so.
- Persistent resources keep accruing under a native cap; the workload-stop provider covers Compute Engine.
