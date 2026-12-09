# CI templates

Jobs for the repository that holds the budget files gcp-spend-protection proposes in `mutationMode: gitops`
(`gcpSpendProtection.gitops.repository`, one `gcp-spend-budgets/{projectId}.json` per project by default). They
validate each file against [`schemas/budget-file.schema.json`](../../schemas/budget-file.schema.json) and check that
it is named after its `projectId`.

| File | Platform |
|---|---|
| [`github/validate-budget-files.yml`](github/validate-budget-files.yml) | GitHub Actions: copy to `.github/workflows/` |
| [`gitlab/validate-budget-files.gitlab-ci.yml`](gitlab/validate-budget-files.gitlab-ci.yml) | GitLab CI: `include:` it |

Rules (SUITE.md §6): actions pinned by full SHA (the GitLab image by digest in your copy), least-privilege tokens
(`contents: read`, no persisted credentials), no secret and no cloud access in these jobs. Applying the budgets is
your IaC pipeline's job, with workload identity federation bound to one protected branch and no long-lived key;
[`../terraform/budgets.tf`](../terraform/budgets.tf) is a reference for it.
