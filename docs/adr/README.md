# Architecture decisions (ADR)

One file per decision: `NNNN-short-title.md`, format of the harness template
([`.harness/docs/adr/TEMPLATE.md`](../../.harness/docs/adr/TEMPLATE.md)): Context → Options → Decision →
Consequences. Status: Proposed · Accepted · Superseded by NNNN. An accepted ADR is never rewritten: it is superseded,
or amended with a dated note at the end of the file.

Every external fact cites an official source read on the date given in the ADR; what could not be verified is listed
under "Open questions". The suite contract
([SUITE.md](https://github.com/gcp-backstage-plugins/backstage-gcp-core/blob/claude/idp-backstage-migration-vguvf7/docs/suite/SUITE.md)) wins over these
ADRs; a deviation from the spec ([docs/spec/](../spec/gcp-spend-protection-spec.md)) is an ADR plus a `proposed` entry
in [docs/DECISIONS.md](../DECISIONS.md).

| ADR | Title | Status |
|---|---|---|
| [0001](0001-architecture-and-package-layout.md) | Architecture and package layout: four packages on gcp-core | Accepted |
| [0002](0002-gcp-data-access-and-writes.md) | Data access: Budgets API, BigQuery export, OIDC Pub/Sub push; writes behind `shadowWrite()` | Accepted |
| [0003](0003-reversible-enforcement-providers.md) | Reversible enforcement providers; never unlink billing | Accepted |
| [0004](0004-dependency-and-upgrade-policy.md) | Dependency and upgrade policy | Accepted |
| [0005](0005-detection-engines.md) | Detection engines: pure functions, and the points the spec leaves open | Accepted |
| [0006](0006-gitops-open-change-request.md) | GitOps mode: a newer amount waits for the project's open change request | Proposed |
| [0007](0007-pending-request-of-another-requester.md) | A pending exception request is updated only by its own requester (409 for another) | Accepted |

The lot plan that implements these decisions is [`docs/LOTS.md`](../LOTS.md).
