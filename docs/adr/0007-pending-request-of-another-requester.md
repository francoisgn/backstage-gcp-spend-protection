# 0007 — A pending exception request is updated only by its own requester

**Status:** Accepted — 2026-12-07 (operator decision on #40; docs/DECISIONS.md `requests.other-requester`, in force).
Proposed on 2026-12-06.

## Context

Issue #17's error behaviour reads: "A second pending request for the same project → the first is updated (one pending
per project)." A project has at most one `PENDING` row in `spend_threshold_requests` (partial unique index of migration
`20261206010000_one_pending_request.js`). The request carries its requester's e-mail, amount and justification, and
FinOps decides on what that requester wrote. When a **second** person saves above the ceiling, updating the row would
replace the first requester's amount, justification and name without either of them being told.

## Options

1. **Update only by the same requester; 409 for another one** (shipped in LOT-002): the same requester's new save
   updates the pending request (FinOps is notified again); another requester gets `409 REQUEST_PENDING` with the
   pending request's id, and nothing changes.
2. **Update whoever saves** (the letter of #17): the latest requester's save replaces the pending request.
3. **Several pending requests per project**: drop the unique pending index; FinOps decides each one.

## Decision

Option 1. `SpendStore.createThresholdRequest` updates the pending row only when `requester_email` matches
(`ON CONFLICT … DO UPDATE … WHERE`); otherwise it reports the conflict and `PUT /v1/projects/:projectId/policy`
answers 409 `REQUEST_PENDING`. The drawer explains the 409; the page shows "Exception request pending".

This deviates from #17's error behaviour for a second requester.

## Consequences

No request is changed behind its requester's back, at the cost of a second requester waiting for FinOps' decision
(LOT-003 #21 makes that decision visible). Moving to option 2 changes the `WHERE` of the upsert and the router's 409
branch; option 3 needs an additive migration and touches the approval flow of LOT-003.
