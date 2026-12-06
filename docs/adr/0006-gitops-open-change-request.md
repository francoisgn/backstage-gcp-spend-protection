# 0006 — GitOps mode: a newer amount waits for the project's open change request

**Status:** Proposed — 2026-12-06 (docs/DECISIONS.md `gitops.open-change-request`, #38, labelled
`status: needs-decision`)

## Context

Issue #16 asks that, in `mutationMode: gitops`, a save made while the project's merge/pull request is still open
**updates** that request instead of opening a second one. The plugin writes through gcp-core's `GcpGitOpsProvider`
(SUITE.md §4, gcp-core pin `883d292`), whose contract offers `readFile`, `openChangeRequest`,
`getChangeRequestState` (`open | merged | closed`) and `getPipelineStatus`, and nothing that pushes a new commit to an
existing change request (`plugins/gcp-core-node/src/gitops/types.ts` at that commit). Calling the GitLab or GitHub API
directly from this plugin would bypass `shadowWrite()`, the provider's credentials and its simulator (SUITE.md §5).

## Decision (proposed)

The `budget-sync` job keeps at most **one** open change request per project and never duplicates it:

- The first save opens a change request with the budget file; the state is `AWAITING_MERGE` and its link is shown.
- A newer save while that request is open stays `PENDING`, with the reason "waiting for the open change request … to
  be merged or closed"; nothing new is opened.
- Once the request is merged or closed, the job proposes the latest saved amount in a new change request (or records
  `SYNCED` when the merged file already holds it).
- When the request of the **latest** save is closed without merge, the state is `REFUSED` (terminal, the run reports
  the project failed, nothing is reopened); the next save proposes again. Which save a request belongs to is recorded
  with it (`spend_budget_sync.change_request_for`), not read from the state: a provider error while the request is
  polled (state `FAILED`) never turns a closed request of the latest save into a new proposal (LOT-002 review). Each attempt opens its own branch, so an
  attempt whose request could not be recorded never blocks the next one on an existing branch (LOT-002 review).

So the request is **not updated**: the newer amount waits. This deviates from issue #16's error behaviour.

## Alternatives

1. **This proposal**: wait, one open request per project, no gcp-core change.
2. **Update the open request**: add `updateChangeRequest(ref, mutations)` to gcp-core's provider contract (a
   `suite-contract` change in gcp-core, then a pin bump here). Matches #16, at the cost of a suite change.
3. **Close and replace**: close the open request and open a new one. Needs a `closeChangeRequest` in gcp-core too, and
   loses the reviewers' discussion.

## Consequences

With 1, a reviewer who merges an old amount sees the newer one proposed right after; the page shows the waiting reason.
Moving to 2 later changes only `budgetSyncJob.ts` (`syncGitOps`), not the stored states.
