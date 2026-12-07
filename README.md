# backstage-gcp-spend-protection

![Spend Protection, open-source plug-in for Backstage: catch a runaway project in hours, not at month end. Pacing alerts, growth detector, reversible caps; a project card shows 78 % of budget at 41 % of the month with a pacing warning](docs/assets/banner.png)

[![CI](https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection/actions/workflows/ci.yml/badge.svg)](https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection/actions/workflows/ci.yml)
![Backstage](https://img.shields.io/badge/Backstage-1.57.4-9BF0E1?logo=backstage&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![Google Cloud](https://img.shields.io/badge/Google_Cloud-Billing_%C2%B7_BigQuery_%C2%B7_Pub%2FSub-4285F4?logo=googlecloud&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Status](https://img.shields.io/badge/status-pre--alpha-orange)
![AGENTS.md](https://img.shields.io/badge/AGENTS.md-any_agent-111111)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Contributions welcome](https://img.shields.io/badge/contributions-welcome-brightgreen)](CONTRIBUTING.md)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-francoisgn-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/francoisgn)

> **A Backstage plugin that lets project owners govern their own Google Cloud spend, and catches runaway costs in
> hours, not at month end.** Self-service budgets within FinOps guardrails, pacing and fast-growth alerts from the
> billing export, and reversible spend caps that never unlink billing.

**TL;DR**: Cloud Billing budgets alert once a monthly threshold is crossed; a leaked key or a runaway AI workload can
burn thousands before that. This plugin compares month-to-date spend with the elapsed month (**pacing**), scores the
last 6 and 24 hours against a 28-day robust baseline (**growth**: median/MAD, doubling time), deduplicates every
signal into one alert queue, and, where FinOps allows it, applies a **reversible hard cap** (native spend caps,
workload stop, quota override) with a safety margin. Shadow mode by default. Status: **pre-alpha** (see
[Progress](#progress)).

## What it changes, concretely

| Today | With the plugin |
|---|---|
| A budget email after the money is spent | A pacing alert when spend runs ahead of the month, a growth alert within hours of an explosion |
| A ticket to FinOps to change a project budget | Self-service within per-environment ceilings; above them, an exception request with justification |
| Pub/Sub budget messages several times a day, each one an email | One alert per project, signal and period; repeated ticks counted, an acknowledged alert never reopened |
| "Hard caps" that unlink billing and can destroy resources | Reversible caps only, opt-in per environment, with margin, audit and a lift action |

![The /gcp-spend page in shadow mode, synthetic data: three projects with month-to-date spend, threshold or environment default, % of threshold, pacing (one WARNING with an open alert), cap mode, 30-day sparkline, top 3 services and budget sync state (a change request awaiting merge, a newer amount waiting for it with its reason, a shadow sync), then the user's pending exception request](docs/assets/gcp-spend-page.png)

## Architecture

![Architecture: frontend and backend plugins on gcp-core, pure engines in -common, PostgreSQL, BigQuery billing export, Budgets API, OIDC Pub/Sub push, opt-in reversible caps](docs/diagrams/architecture.svg)

Source: [docs/diagrams/architecture.json](docs/diagrams/architecture.json) (Excalidraw,
[.excalidraw](docs/diagrams/architecture.excalidraw)). Decisions: [docs/adr/](docs/adr/README.md). Four packages:
`@gcp-backstage/backstage-plugin-gcp-spend-protection` (frontend), `-backend`, `-common` (contracts and pure engines),
`-node` (enforcement and notification extension points).

## Progress

<!-- harness:begin progress -->
| Lot | Scope | State | Issue / PR |
|---|---|---|---|
| LOT-001 | M1 Backend core: engines, schema, billing signals | 🟢 ready | #1 |
| LOT-002 | M2 Self-service UI: spend list, configurator, exception requests, budget sync | 🟢 ready | #12 |
| LOT-003 | M3 Admin operations: alert triage, approvals, policies, reversible hard caps | 🟢 ready | #19 |
| LOT-004 | M4 BI, CSV exports, OpenAPI, end-to-end tests and release docs | 🟢 ready | #27 |
<!-- harness:end progress -->

Open decisions: [#38](https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection/issues/38) (GitOps mode: a newer
amount waits for the open change request, ADR 0006) and
[#40](https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection/issues/40) (a second requester gets 409 while
another exception request is pending, ADR 0007).

## Quick start

Requirements: Node `^24.15.0 || ^26.13.0`, a PostgreSQL 16 for the database tests. Yarn is committed in
`.yarn/releases`.

```bash
git clone git@github.com:gcp-backstage-plugins/backstage-gcp-spend-protection.git && cd backstage-gcp-spend-protection
# or over HTTPS: git clone https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection.git
yarn install --immutable
yarn tsc && yarn lint && yarn test && yarn build
bash scripts/local-check.sh   # everything CI runs, with a summary
```

To install the plugin in your Backstage, follow [HOW_TO_INTEGRATE.md](HOW_TO_INTEGRATE.md) (packages not published
yet).

## Configuration

Every key is annotated in [templates/app-config.example.yaml](templates/app-config.example.yaml) (root
`gcpSpendProtection`): `mode` (`shadow` by default), `mutationMode` (`api` or `gitops`), the billing export table, the
Pub/Sub push audience and service account, per-environment policies, pacing and growth thresholds, the enforcement
provider. IAM: [docs/iam-permissions.md](docs/iam-permissions.md).

## Part of the suite

One family of Backstage plugins on a shared foundation, `gcp-core`
([suite contract](https://github.com/gcp-backstage-plugins/backstage-gcp-core/blob/claude/idp-backstage-migration-vguvf7/docs/suite/SUITE.md)):

| Plugin | Repository | Role |
|---|---|---|
| gcp-core | [backstage-gcp-core](https://github.com/gcp-backstage-plugins/backstage-gcp-core) | Shared foundation: auth, project scoping, ITSM, GitOps, helpers, UI kit |
| gca-license-manager | [backstage-gca-license-manager](https://github.com/gcp-backstage-plugins/backstage-gca-license-manager) | Gemini Code Assist named-user licenses |
| looker-core-admin | [backstage-looker-core-admin](https://github.com/gcp-backstage-plugins/backstage-looker-core-admin) | Looker (Google Cloud core) access, seats, FinOps |
| **gcp-spend-protection** | this repository | Budgets, pacing and growth alerts, reversible caps |
| gcp-api-allowlist | [backstage-gcp-api-allowlist](https://github.com/gcp-backstage-plugins/backstage-gcp-api-allowlist) | GitOps self-service of GCP APIs |
| apigee-explorer | [backstage-apigeeX-explorer](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer) | Apigee X explorer |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): **an issue first**, a branch, test first, `bash scripts/local-check.sh`, a
draft PR and a review by a model or person other than the author. **Upstream first**: if you integrate the plugin and
hit a problem, a missing hook or a hard-coded value, open an issue here before patching locally
([AGENTS.md](AGENTS.md)). Coding agents: [AGENTS.md](AGENTS.md). Security flaws: [SECURITY.md](SECURITY.md), never a
public issue. Participation: [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE); see [NOTICE](NOTICE). The vendored harness in `.harness/` keeps its own MIT licence.
