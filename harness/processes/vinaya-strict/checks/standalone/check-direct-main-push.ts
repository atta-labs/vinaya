#!/usr/bin/env bun

/**
 * check-direct-main-push — ring-2 detection backstop for direct pushes to
 * `main`.
 * Prevention lives in `.husky/pre-push` (ring 0) and the repository
 * ruleset's `non_fast_forward`/`pull_request` rules (ring 1) — this job
 * runs on every push to `main` and answers, after the fact, "was this
 * commit introduced by a merged PR?" via the commits→pulls association API
 * (`gh api repos/{owner}/{repo}/commits/{sha}/pulls`, which GitHub documents
 * as returning "the merged Pull Request that introduced the commit to the
 * repository" for a commit on the default branch).
 *
 * Detection only, never mutation: on a violation this opens an incident Issue once for each SHA and exits
 * non-zero — it never reverts, force-pushes, or otherwise touches the
 * offending commit (Principal decision, brief §11).
 *
 * Usage: GITHUB_SHA=<sha> bun harness/processes/vinaya-strict/checks/standalone/check-direct-main-push.ts
 * Exit code: 0 (legitimate) or 1 (direct push detected / incident opened).
 */

import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { checkDirectMainPush, reportDirectPushIncident } from '@harness/kernel/gates/ring2-audits/direct-main-push'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import { hasRepositoryWriteAccess } from '@harness/kernel/adapters/code-host/github/forge-read'
import { label } from '../../tools/task-contract/forge/labels'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'

const REPO_ROOT = join(import.meta.dirname, '../../../../..')
process.chdir(REPO_ROOT)

const LABEL = label('direct-main-push')

function sh(args: string[]): string {
  return execFileSync(args[0] as string, args.slice(1), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim()
}

type AssociatedPr = { number: number; merged_at: string | null }

function fetchAssociatedMergedPrs(sha: string, owner: string, repo: string): number[] {
  const out = sh(['gh', 'api', `repos/${owner}/${repo}/commits/${sha}/pulls`])
  const prs: AssociatedPr[] = JSON.parse(out)
  return prs.filter((pr) => pr.merged_at !== null).map((pr) => pr.number)
}

async function main(): Promise<void> {
  const sha = process.env.GITHUB_SHA
  if (!sha) {
    console.error('[check-direct-main-push] GITHUB_SHA env var not set.')
    process.exit(1)
  }

  const repo = await resolveRepo()
  if (!repo) {
    console.error('[check-direct-main-push] could not resolve a GitHub repo (set VINAYA_REPO or check `git remote`).')
    process.exit(1)
  }

  const associatedMergedPrNumbers = fetchAssociatedMergedPrs(sha, repo.owner, repo.repo)
  const result = checkDirectMainPush({ sha, associatedMergedPrNumbers })

  if (result.verdict === 'legitimate') {
    console.log(`[check-direct-main-push] ${sha} is legitimate — introduced by merged PR #${result.mergedPrNumber}.`)
    process.exit(0)
  }

  console.error(`[check-direct-main-push] VIOLATION: ${sha} has no associated merged PR.`)
  try {
    const opened = await reportDirectPushIncident(
      resolveTracker(`${repo.owner}/${repo.repo}`),
      sha,
      LABEL,
      (login) => hasRepositoryWriteAccess(`${repo.owner}/${repo.repo}`, login),
      (error) => console.error(`[check-direct-main-push] incident reporting warning: ${String(error)}`),
      ' Vinaya routes every repo-file change through a worktree branch + PR + green merge; investigate how this commit reached `main` directly (a bypassed hook, a manual admin push, or an unusual merge shape the association API cannot explain).'
    )
    if (!opened) console.error(`[check-direct-main-push] incident already reported for ${sha} — not duplicating.`)
  } catch (error) {
    console.error(`[check-direct-main-push] incident reporting failed for ${sha}: ${String(error)}`)
  }
  process.exit(1)
}

if (import.meta.main) {
  await main()
}
