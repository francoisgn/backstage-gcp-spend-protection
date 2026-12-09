# Operator decisions

The operator's **standing** decisions, read by every agent before it acts. Only rows `in force` bind. A decision
given in a comment or in chat is not one until it is recorded here: the agent that receives it adds the row in its
next commit, quotes the source (link, date), and until then says "recorded: not yet". A new decision that contradicts
one in force names it: the old row becomes `replaced by <date>` (a freeze that ends: `lifted <date>`), so a scope key
has at most one row `in force` (`.harness/scripts/decisions-check.py`, run by the docs job; delete this file to
switch the rule off).

Newest first. Scope key: short and stable (`children.max`, `merge.policy`). One sentence per decision. Status:
`in force`, `replaced by <date>` or `lifted <date>`. Not here: architecture decisions (`docs/adr/`) and one-off
answers that are not standing rules.

The suite decisions D1–D12 are defined in
[SUITE.md](https://github.com/gcp-backstage-plugins/backstage-gcp-core/blob/claude/idp-backstage-migration-vguvf7/docs/suite/SUITE.md); only those that
bind this repository are recorded here.

| Date | Scope key | Decision | Source | Status |
|---|---|---|---|---|
| 2026-12-09 | `itsm.requester-update` | When its requester updates a pending request, the next version gets a new ITSM event (action `threshold_request.update`), hence a new ticket per version, linked to the earlier one by `details.previousTicketKey`; updating the existing ticket is not planned. | Operator, 2026-12-09 (#42) | in force |
| 2026-12-07 | `deps.audit` | Suite rule G5 (backstage-gcp-core `docs/DECISIONS.md` › `deps.audit`, restated here; replaces `deps.audit-resolutions`, whose `tar` >= 8.0.2 broke the rule): transitive advisories are handled once for the suite with identical root `resolutions`, each version checked against its advisory and removed at the next Backstage bump: `ws` ^8.23.0; `websocket-driver` ^0.8.3 (version 0.8.3 was exempted from the 7-day age gate by the operator from 2026-12-07 until it cleared the gate on 2026-12-08; no pre-approval left in `.yarnrc.yml`); `tar` ^7.5.24 with a dated exception in `scripts/yarn-audit.sh` (advisories 1251785 and 1251786 added by operator decision of 2026-12-08) for the tar advisories fixed only in tar 8 (risk accepted by the operator: tar 8 breaks Backstage's URL reader), removed when Backstage moves to tar 8 (gcp-backstage-plugins/backstage-gcp-core#37). | Operator, session of 2026-12-06 (suite rule G5, gcp-backstage-plugins/backstage-gcp-core#26); alignment ordered by the orchestrator session of 2026-12-07 | in force |
| 2026-12-07 | `security.enforcement-gate` | Security issues #47 (bound the cost of the budget read-back) and #48 (notifications for a known budget id stay trusted) block the hard-cap and enforcement lot (LOT-003), not the LOT-002 merge. | Operator, orchestrator session of 2026-12-07 | in force |
| 2026-12-07 | `merge.g2-conditions` | G2: a PR merges only when (1) the adversarial verdict is APPROVED, (2) CI is green, (3) no review thread (CodeRabbit or human) is unresolved: each is fixed, or answered with a justification or a follow-up issue link, then resolved, and (4) the issues it closes (`Closes #n`) and the security issues are closed; other deferred findings stay open with a label and a link. | Operator, orchestrator session of 2026-12-07 | in force |
| 2026-12-07 | `requests.other-requester` | A pending exception request is updated only by its own requester; another requester's save above the ceiling answers 409 `REQUEST_PENDING` and changes nothing (corrects #17's "the first is updated"); ADR 0007 accepted (#40). | Operator, orchestrator session of 2026-12-07 (#40) | in force |
| 2026-12-06 | `npm.scope` | G4: the suite is not named Belayline (Belayline is only the harness): organization `gcp-backstage-plugins`, npm scope `@gcp-backstage` (`@gcp-backstage/backstage-plugin-gcp-spend-protection`, `-backend`, `-common`, `-node`); this repository switches at the gcp-core pin bump that ships the renamed gcp-core packages, outside `.harness/`. | Operator, session of 2026-12-06 (gcp-core #34, SUITE.md §2) | in force |
| 2026-12-06 | `deps.audit-resolutions` | G5: targeted root `resolutions` to the fixed versions of `tar`, `ws` (>= 8.23.0) and `websocket-driver` (>= 0.8.3), identical in every suite repository, removed at the next Backstage bump (#35, suite issue gcp-core #26). | Operator, session of 2026-12-06 | replaced by 2026-12-07 |
| 2026-12-06 | `engines.open-points` | ADR 0005 accepted: pacing in UTC calendar months, the pacing indicator mapping, the `baselineFloor` and `infoGrowthFactor` keys, a signal after RESOLVED opens a new alert, `allowedCapModes` with `hard_admin_only` (#34). | Operator, session of 2026-12-06 | in force |
| 2026-12-06 | `enforcement.cloud-run-zero` | Cloud Run is capped with manual scaling to 0 instances, not `maxScale=0` (max instances starts at 1); ADR 0003 (#33). | Operator, session of 2026-12-06 | in force |
| 2026-12-06 | `enforcement.native-cap-scope` | Option 1: each configured eligible service gets a native cap budget of the full hard-cap amount (an upper bound per service, not a project total), stated in the impact warning; ADR 0003 (#32). | Operator, session of 2026-12-06 | in force |
| 2026-12-06 | `upstream.issues` | Q8: forks and adopters report upstream first; `Upstream issues: ask` (the agent drafts, the owner approves). | Operator, session of 2026-12-06 (SUITE.md §7) | in force |
| 2026-12-06 | `adopter.kit` | D12: the repository ships `HOW_TO_INTEGRATE.md`, `templates/` (config, wiring, Terraform IAM, GitLab and GitHub CI) and `docs/iam-permissions.md` as a public contract, Jira Data Center and Cloud, GitLab and GitHub. | Operator, session of 2026-12-06 (SUITE.md §6) | in force |
| 2026-12-06 | `npm.publication` | D5: until npm publication, gcp-core packages are consumed as a Yarn git dependency pinned to a commit; a bump is a normal PR. | Operator, session of 2026-12-06 (SUITE.md §2) | in force |
| 2026-12-06 | `npm.scope` | D4: packages are published under the `@belayline` scope (`@belayline/backstage-plugin-gcp-spend-protection`, `-backend`, `-common`, `-node`). | Operator, session of 2026-12-06 (SUITE.md §2) | replaced by 2026-12-06 |
| 2026-12-06 | `core.shape` | D2: the shared foundation gcp-core is a service (`gcpCoreServiceRef`), not a plugin; this plugin uses its project resolver, BigQuery reader, GitOps provider, ITSM hook, notifications and helpers. | Operator, session of 2026-12-06 (SUITE.md §4) | in force |
| 2026-12-06 | `writes.shadow` | Every external write goes through `shadowWrite()`; shadow mode is the default (`gcpSpendProtection.mode: shadow`); billing account unlinking is never implemented. | Operator, session of 2026-12-06 (SUITE.md §5, spec §5.3) | in force |
| 2026-12-06 | `repo.genericity` | No company-specific value in the repository; everything is configuration with a neutral default or a placeholder, overridden by the adopter's YAML in GitOps. | Operator, session of 2026-12-06 (SUITE.md hard rules) | in force |

## Proposed, awaiting the operator

Deviations from the spec that an agent proposes (each with its ADR and a `status: needs-decision` issue). They do not
bind until the operator accepts them; the accepted one moves to the table above as `in force`. Kept outside the
table because `.harness/scripts/decisions-check.py` knows no `proposed` status.

- 2026-12-06 · `gitops.open-change-request` · In `mutationMode: gitops`, a save made while the project's change request is open waits (state `PENDING`, reason shown) and is proposed once that request is merged or closed; the open request is not updated, because gcp-core's GitOps provider cannot update one. Deviates from #16 ("updated, not duplicated"); ADR 0006, #38. Source: Agent proposal, 2026-12-06. Status: proposed.
