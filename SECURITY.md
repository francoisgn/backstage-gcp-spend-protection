# Security

## Supported versions

The project is **pre-alpha**: no version is released yet. Once releases exist, the latest tagged version and the
`master` branch are supported; earlier versions get no fix and the answer is to move to the latest.

## Reporting a vulnerability

**In private, never in an issue, a PR or a public discussion.**

- [Open a private report](https://github.com/gcp-backstage-plugins/backstage-gcp-spend-protection/security/advisories/new) (the
  repository's Security tab, "Report a vulnerability";
  [GitHub docs](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).
- Include: the version or the commit, the file concerned, the steps to reproduce, the effect (what an attacker
  gets), and a fix if you have one. No real secret, project id or hostname of your company in the report.

## What to expect

- Acknowledgement within **7 days**.
- Then: confirmation or a reasoned refusal, a fix in a new version and a published advisory, with your name if you
  wish. The project is maintained in spare time: no guaranteed delay for the fix.
- Please disclose nothing before the fix is published.

## Vulnerabilities in dependencies

Where they surface and how they are fixed (ADR 0004, `docs/adr/0004-dependency-and-upgrade-policy.md`):

| Dependency | Surfaces through | Fixed by |
|---|---|---|
| `@backstage/*`, `@backstage-community/*` (production dependencies) | The **weekly** Trivy scan (`harness.yml` › `security`, HIGH and CRITICAL with a fix available). Dependabot ignores these scopes, and an `ignore` rule also applies to security updates: the [options reference](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference) marks `ignore` as an option that changes security-update PRs too, so Dependabot opens none for them. | `yarn backstage-cli versions:bump`: the monthly draft PR of `backstage-bump.yml`, or a manual run (`workflow_dispatch`) at once for a high severity. A transitive dependency that only a Backstage release fixes waits for that bump, and its issue says so. |
| Other npm production packages | The same weekly Trivy scan, and Dependabot security updates. | The weekly grouped Dependabot PR (minor and patch), a major one by one, a security PR at once. |
| GitHub Actions | Dependabot (weekly, grouped); the Semgrep rules `p/github-actions`. | The Dependabot PR; actions stay pinned by SHA. |

**Known gap: development-only `@backstage/*` dependencies are scanned only by the release audit.** `@backstage/cli` and the other
`@backstage/*` build, lint and test packages are `devDependencies`. Trivy "suppresses dependencies for development and
testing" (it reads 164 of the 1820 entries of `yarn.lock`, the production closure of the workspaces' `dependencies`),
and Dependabot ignores `@backstage/*`; since 2026-12-09 the full-mode audit covers development dependencies (suite
rule G5), so a vulnerability in a development-only `@backstage/*` package surfaces at the next release check, not
weekly. These packages are not shipped to
adopters, but they run in this repository's CI and on contributors' machines. Other development dependencies (`jest`,
`jsdom` and the like) are outside this gap: Dependabot covers them, version and security updates. Closing the gap is a decision (for example Trivy `--include-dev-deps`, which would also
report build-tool advisories no PR can clear), not part of this policy yet.

- The weekly scan is the one regular CVE check.
- Before a release, `bash scripts/local-check.sh` in full mode runs `yarn npm audit` (every workspace, transitive,
  development dependencies included, LOW and above: suite rule G5 as amended on 2026-12-09) as a second opinion. If the registry cannot be reached the step ends INCOMPLETE, never OK.
- A finding is tracked in a `type: security` issue that gives the advisory id and the package only, no exploitation
  detail. An advisory is ignored only by id, in the scanner's ignore file, with the reason and a review date.
- Current exception (2026-12-07): the full-mode audit ignores, by id, the node-tar advisories fixed only in tar 8,
  which Backstage's URL reader cannot use yet (`scripts/yarn-audit.sh`, tar held on ^7.5.24 by the root
  `resolutions`), removed when Backstage moves to tar 8. Risk accepted by the operator, suite rule G5
  (`docs/DECISIONS.md` › `deps.audit`, gcp-core `deps.audit`).
- Dated G5 exceptions (2026-12-09): the advisories with no fixed version inside the range their dependents declare
  (`elliptic`, `glob`, `minimatch` 9 and 10, `uuid`, the `@octokit/*` packages of `@octokit/rest` 19, `i18next` 22),
  ignored by id in `scripts/yarn-audit.sh`, each with its reason in `docs/DECISIONS.md` › `deps.audit`, re-checked
  at each Backstage bump.

## Scope

| In scope | Examples |
|---|---|
| Backend plugin | A write that bypasses `shadowWrite()` or the shadow mode; an enforcement action on a project the caller may not configure; a forged Pub/Sub push accepted (OIDC audience or e-mail not checked); a credential logged or returned to the browser; missing authorization on a route; request forgery toward Google APIs or the enforcement webhook |
| Frontend plugin | Cross-site scripting through billing data (service or SKU descriptions), project names or alert notes; a CSV export open to formula injection |
| Templates | A template that grants more than least privilege, uses a long-lived key where federation is possible, or an unpinned action |
| Playbook | A step of `HOW_TO_INTEGRATE.md` that makes an adopter or an agent leak a secret or widen access |
| Workflows of this repository | Injection through a title, a body or a comment; a token too broad |

Out of scope: your own billing account, Backstage instance or IAM setup (report those to your security team),
Google Cloud and Backstage themselves (report them to their vendors), and reports from automatic tools without
an exploitation scenario.
