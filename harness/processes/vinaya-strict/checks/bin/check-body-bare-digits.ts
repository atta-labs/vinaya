#!/usr/bin/env bun

/**
 * Core check: body-bare-digits. Refuses a PR body that carries a bare digit
 * in narrative prose outside a fenced/indented/inline code span — see
 * `body-bare-digits-logic.ts`'s module doc for the full masking pipeline and
 * the exemption list it applies before counting a hit as a real violation.
 *
 * scope: diff, requiresOpenPr: true, PR_BODY optional (absence-tolerant) —
 * the same body-only shape as `closes-n`/`test-plan`/`evidence-fresh`
 * (`registry.ts`): this check reads only the PR body, never the diff or the
 * repo tree, and is meaningless before a PR (hence its body) exists.
 *
 * `ownWorkflow: true` (registry.ts): this bin runs ONLY from
 * `vinaya-body-checks.yml`'s `pull_request_target` job in CI — never from
 * `vinaya-checks.yml`'s `pull_request` job, and `vinaya check --all` omits
 * it for the same reason `review-gate` is omitted. This is load-bearing,
 * not incidental: the Changesets-release exemption below live-fetches the
 * PR's real author, keyed on `PR_NUMBER`. On a `pull_request` trigger the
 * PR's own workflow YAML controls that env value, so an attacker's PR could
 * redirect it to any already-approved PR by the configured release actor —
 * found live in a security review, reproduced, and verified
 * that no env-var or git-state signal inside that trigger type closes it.
 * `pull_request_target` closes it: the workflow text assigning `PR_NUMBER`
 * comes from the DEFAULT BRANCH, which a pull request cannot edit — see
 * `isChangesetsReleasePr`'s own doc comment (`@attalabs/process-vinaya`) for the
 * full reasoning, and `vinaya-body-checks.yml`'s header for the workflow
 * side of the same boundary `vinaya-review.yml` already established.
 *
 * `harness/processes/vinaya-strict/tools/pull-request/bin/open-pr.ts` is a second, non-CI caller of this same
 * bin — a local/agent CLI invocation before the write, not a GitHub Actions
 * trigger, so the `pull_request` vs `pull_request_target` boundary above
 * does not apply to it. It carries its own narrower obligation instead:
 * `PR_NUMBER` must be set explicitly on every call, never left to inherit
 * from the calling shell's environment, because this check's exemption never
 * verifies that the PR it fetches by that number is the PR whose body it was
 * handed via `PR_BODY` — an unscrubbed ambient `PR_NUMBER` would exempt
 * today's body on a stranger's identity. See the call site's own comment for
 * how it satisfies that.
 *
 * In CI the pull request is read once per run into the forge snapshot
 * (`lib/forge-snapshot.ts`) by the workflow's own default-branch read job,
 * and this check reads the branch and author from there — still the forge's
 * own answer, read live when the run started, never an env var. Outside CI
 * the fetch below goes to the forge as before.
 */

import { execFileSync } from 'node:child_process'
import { CHANGESET_RELEASE_BRANCH, isChangesetsReleasePr } from '../../tools/review-gate'
import { readDefaultBranch } from '../../integration/config/read-settings'
import {
  exitOnIncompleteForgeSnapshot,
  snapshotPullRequest
} from '@harness/kernel/adapters/code-host/github/forge-snapshot'
import { CHECK_SCHEMA_VERSION, emitCheckError } from '@harness/kernel/gates/checks/contract'
import { checkBareDigits } from '../../tools/body-bare-digits-logic'

const CHECK_NAME = 'body-bare-digits'

type PrView = { number: number; headRefName: string; author?: { login?: string } | null }

/** Live-fetched branch/author only — the forge or the run's forge snapshot, never an env var. See module doc for why. */
function fetchPr(prNumber: number): PrView | null {
  const fromSnapshot = snapshotPullRequest(prNumber)
  if (fromSnapshot !== null) return fromSnapshot
  try {
    const out = execFileSync('gh', ['pr', 'view', String(prNumber), '--json', 'number,headRefName,author'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return JSON.parse(out) as PrView
  } catch {
    return null
  }
}

function isExemptChangesetsReleasePr(prNumberStr: string | undefined): boolean {
  if (!prNumberStr) return false
  const prNumber = Number(prNumberStr)
  if (!Number.isFinite(prNumber)) return false
  const pr = fetchPr(prNumber)
  if (!pr || pr.headRefName !== CHANGESET_RELEASE_BRANCH) return false
  // Only reached once the branch already matches — reading `releaseActor`
  // triggers a SECOND network round-trip (the trust-anchor `vinaya.config.json`
  // fetch), which must not run on every ordinary PR just because it is one
  // of `isChangesetsReleasePr`'s three arguments. Found live in code review:
  // JS evaluates function arguments eagerly, so inlining it there
  // paid that fetch unconditionally, regardless of branch.
  const releaseActor = readDefaultBranch().settings.get('releaseActor') as string
  return isChangesetsReleasePr(pr.headRefName, pr.author?.login ?? null, releaseActor)
}

function main(): void {
  exitOnIncompleteForgeSnapshot(CHECK_NAME)
  if (isExemptChangesetsReleasePr(process.env.PR_NUMBER)) {
    // Machine-rendered changelog, not agent-narrated prose — see module doc.
    process.exit(0)
  }

  const body = process.env.PR_BODY ?? ''
  if (!body) {
    // No PR body — ring 0, or a check run with nothing to evaluate. Same
    // dormancy discipline as every other body-only check in this registry.
    process.exit(0)
  }

  const result = checkBareDigits(body)
  if (result.violations.length === 0) {
    process.exit(0)
  }

  // The scan reports each number; one finding per line is enough to repair it.
  const lines = new Map(result.violations.map((v) => [v.line, v]))
  for (const v of lines.values()) {
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'error',
      // The readable report prints only this text, so the repair is in it.
      message: `body-bare-digits: bare digit outside a fenced block, line ${v.line}: a number in the description must stand between backticks or in a code block, because a number in running text cannot be checked by a machine. For example, write version \`1.2.3\` with the backticks around it. This applies to a web address with digits too. The line: ${v.text}`,
      agent_recovery_prompt:
        'Put each number of this line between backticks or in a fenced code block, then re-run `vinaya-check body-bare-digits`.',
      line: v.line
    })
  }
  process.exit(1)
}

main()
