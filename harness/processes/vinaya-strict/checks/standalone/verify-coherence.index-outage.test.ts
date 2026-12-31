import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as realForgeState from '../../tools/task-contract/forge/fetch-milestone'
import * as realListTasks from '../../tools/task-contract/forge/list-tasks'
import { describe, expect, it, mock } from 'bun:test'
import { LEGACY_TRANCHES_DIR } from '../../tools/legacy-paths'

/**
 * What the sweep reports when its enumeration authority is gone.
 *
 * The Milestone index is the ONLY authority L4 and L5 have. When its read
 * fails, `sweep.milestones` is null and the active-tranche list is empty —
 * which both checks read as "no active tranche has any drift" and report
 * clean. The pre-refactor code could not do this: L4/L5 called
 * `listActiveTrancheSlugs` synchronously and uncaught, so an index failure
 * killed the run. Catching it (the fix for round-2 finding 2) removed the
 * crash and, on the branch where a topology file keeps `files` non-empty,
 * replaced it with a vacuous green — a gate reporting pass over checks that
 * never ran, which is the one failure class this oracle exists to prevent.
 *
 * Both branches are asserted here: nothing enumerable at all (the guard that
 * already existed), and something enumerable from a topology file (the one
 * that was missing). `indexTrancheMilestonesAsync` throws the outage; every
 * other forge read is a fake that answers with nothing, and the token is a
 * fake one, so the run takes the same control flow as a real run with a
 * token while no request ever reaches GitHub.
 */

const actual = { ...realForgeState }
mock.module('../../tools/task-contract/forge/fetch-milestone', () => {
  return {
    ...actual,
    indexTrancheMilestonesAsync: async () => {
      throw new Error('simulated forge outage — HTTP 503: No server is currently available')
    }
  }
})

mock.module('@harness/kernel/adapters/code-host/github/github-token', () => ({
  resolveGithubToken: async () => 'fake-token-for-a-test'
}))
mock.module('../../tools/task-contract/forge/fetch-forge-facts', () => ({
  fetchForgeFacts: async () => ({ facts: new Map(), prRefs: new Map(), unavailable: false }),
  fetchForgeFactsByIssue: async () => ({ facts: new Map(), prRefs: new Map(), unavailable: false })
}))
mock.module('../../tools/task-contract/forge/list-tasks', () => ({
  ...realListTasks,
  fetchTrancheIssuesAsync: async () => []
}))
mock.module('../../tools/task-contract/forge/fetch-open-issues', () => ({
  fetchOpenIssuesByLabel: async () => new Map(),
  readOpenIssuesByLabel: async () => ({ ok: true, issues: new Map() })
}))
mock.module('../forge/fetch-provenance', () => ({
  fetchProvenance: async () => new Map()
}))
mock.module('../forge/fetch-task-issue-refs', () => ({
  fetchTaskIssueRefs: async () => new Map()
}))

const { runCoherenceChecks } = await import('./verify-coherence')

const SLUG = 'zzz-index-outage-fixture'
const ACTIVE_PATH = `${LEGACY_TRANCHES_DIR}/${SLUG}.md`

/** A commit on top of `origin/main` carrying one synthetic topology file. Same plumbing technique as the pr-head test. */
function commitWithTrancheFile(): string {
  const temporary = mkdtempSync(join(tmpdir(), 'coherence-index-outage-'))
  const indexFile = join(temporary, 'index')
  const env = { ...process.env, GIT_INDEX_FILE: indexFile }
  const content = [
    `# Tranche: ${SLUG} — synthetic`,
    '',
    'Lifecycle: active',
    '',
    'Goal: synthetic fixture for the Milestone-index outage test.',
    '',
    '## Tasks (topology)',
    '',
    '| # | Task | Issue | Project(s) | Depends-on | Conflicts-with |',
    '|---|------|-------|-----------|------------|----------------|',
    '| 1 | Synthetic task | #999999 | sample | — | — |',
    ''
  ].join('\n')

  execFileSync('git', ['read-tree', 'origin/main'], { env })
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { input: content, encoding: 'utf8', env })
    .toString()
    .trim()
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${ACTIVE_PATH}`], { env })
  const tree = execFileSync('git', ['write-tree'], { env, encoding: 'utf8' }).trim()
  const commit = execFileSync('git', ['commit-tree', tree, '-p', 'origin/main', '-m', 'index-outage fixture'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_INDEX_FILE: indexFile,
      GIT_AUTHOR_NAME: 'Vinaya test fixture',
      GIT_AUTHOR_EMAIL: 'vinaya-test-fixture@localhost',
      GIT_COMMITTER_NAME: 'Vinaya test fixture',
      GIT_COMMITTER_EMAIL: 'vinaya-test-fixture@localhost'
    }
  }).trim()
  rmSync(temporary, { recursive: true, force: true })
  return commit
}

describe('a lost Milestone index is reported, never passed over', () => {
  it('withholds L4 and L5 and reports the gap when a topology file keeps the sweep non-empty', async () => {
    const head = commitWithTrancheFile()
    const { results, forgeUnavailable } = await runCoherenceChecks({
      prContext: { prHeadSha: head, touchedFiles: new Set([ACTIVE_PATH]) }
    })

    // The synthetic tranche IS present — so the "nothing could be enumerated"
    // guard does not fire, and this is the branch that used to pass silently.
    expect(results.some((r) => r.check === 'L3')).toBe(true)

    // Neither check may report a verdict it had no authority to reach.
    expect(results.some((r) => r.check === 'L4')).toBe(false)
    expect(results.some((r) => r.check === 'L5')).toBe(false)

    const forgeFailure = results.find(
      (r) => r.check === 'FORGE' && r.status === 'fail' && /L4 and L5/.test(r.note ?? '')
    )
    expect(forgeFailure).toBeDefined()
    expect(forgeFailure?.note).toContain('severity:infra')
    expect(forgeUnavailable).toBe(true)
  }, 180_000)

  it('refuses the whole run when the index is lost and nothing local can stand in', async () => {
    // No PR context: this repo carries no topology file at all, so an index
    // failure leaves zero tranches — every check would pass by default.
    const { results, forgeUnavailable } = await runCoherenceChecks()

    expect(results.some((r) => r.check === 'L4')).toBe(false)
    expect(results.some((r) => r.check === 'A1')).toBe(false)
    const forgeFailure = results.find((r) => r.check === 'FORGE' && r.status === 'fail')
    expect(forgeFailure?.note).toMatch(/no tranche could be enumerated/)
    expect(forgeUnavailable).toBe(true)
  }, 120_000)
})
