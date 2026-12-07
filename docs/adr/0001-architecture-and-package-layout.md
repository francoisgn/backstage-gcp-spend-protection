# 0001 — Architecture and package layout: four packages on gcp-core, New Backend System only

**Status:** Accepted — 2026-12-06 (operator, suite decisions D2, D4, D5 of SUITE.md)

## Context

The plugin gives project owners self-service FinOps budgets, pacing and growth alerts, and reversible spend caps
across Google Cloud projects (spec §1). It is one of the plugins of a suite that share a foundation, `gcp-core`
([SUITE.md §4](https://github.com/gcp-backstage-plugins/backstage-gcp-core/blob/claude/idp-backstage-migration-vguvf7/docs/suite/SUITE.md)): the project
access resolver (`GcpCoreService.projects`), the `BigQueryReader`, the GitOps provider (`mutationMode: gitops`), the
ITSM hook, `shadowWrite()`, the advisory lock, CSV export, notifications and the shared React kit. Plugin-specific
clients (Cloud Billing Budgets, enforcement APIs) stay in this plugin (SUITE.md §4, last paragraph).

Facts (read 2026-12-06):

- Backend plugins and modules are created with `createBackendPlugin` / `createBackendModule`; a plugin's extension
  points are only reachable from modules of that same plugin
  ([Extension points](https://backstage.io/docs/backend-system/architecture/extension-points)).
- Package roles `frontend-plugin`, `backend-plugin`, `common-library`, `node-library`
  ([Build system](https://backstage.io/docs/tooling/cli/build-system)); names `<prefix>-plugin-<pluginId>`,
  `-backend`, `-common`, `-node` ([Package metadata](https://backstage.io/docs/tooling/package-metadata)).
- SUITE.md §2–§3: scope `@gcp-backstage` (decision G4, which replaced `@belayline`), Backstage 1.57.4, New Backend
  System only, new frontend system plus a legacy `createPlugin` export, PostgreSQL 16, Zod on every payload, gcp-core
  consumed as a Yarn git dependency pinned to a commit until npm publication.

## Options

1. **Three packages (frontend, backend, `-common`).** The enforcement and notification extension points (spec §2,
   §5.3) would live in the backend package, so an adopter's custom provider module would depend on the whole backend.
   Rejected.
2. **Four packages: frontend, backend, `-common`, `-node`** (chosen). `-common` holds the contracts and the pure
   engines (pacing, growth, alert state machine, guardrails, cost simulator), also used by the frontend for previews;
   `-node` holds the `GcpSpendEnforcementProvider` and notification contracts and their extension points.
3. **Own GCP auth, project resolver and BigQuery client.** Duplicates gcp-core and its simulators. Rejected.

## Decision

- Packages: `@gcp-backstage/backstage-plugin-gcp-spend-protection` (frontend), `-backend`, `-common`, `-node`; plugin id
  `gcp-spend-protection`, configuration root `gcpSpendProtection`, permissions `gcp.spend.*` (spec §3.1).
- Import boundaries are enforced by ESLint (`scripts/eslint-import-boundary.cjs`, each package's `.eslintrc.js`): the
  frontend never imports the backend or `-node`; `-common` imports no Backstage backend or frontend package.
- All testable logic lives in pure engines of `-common` (no I/O, the clock passed in), unit-tested at ≥ 80 % coverage.
- The backend uses `coreServices.database` (PostgreSQL 16, Knex migrations run on start), `coreServices.scheduler`
  with an advisory lock, `coreServices.permissionsRegistry`, and gcp-core for everything SUITE.md §4 lists.
- REST under `/api/gcp-spend-protection/v1`, errors `{ error: { code, message, details? } }`, `GET /v1/health` public.
- Environment names (`dev`, `staging`, `prod` in the spec) are adopter configuration keys, never compared to literals
  in code (genericity guard, rule `env-literal`).

## Consequences

- Until gcp-core publishes its M1 contracts, the backend codes against a local port interface that mirrors the gcp-core
  API and is backed by simulators; the switch to the gcp-core service ref is one wiring change per port.
- A custom enforcement provider (an adopter's IAM lockdown, a SOAR bridge) is a backend module that depends on `-node`.
