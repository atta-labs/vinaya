/**
 * Unit tests for `gate-reading.ts`'s own two seams (task `#595`):
 *
 *   - O3: `fetchMechanicalCheckRuns`'s dedupe reads the newest `started_at`
 *     per check-run name, not the highest `id`.
 *   - O5: `sh()`'s `gh`-only retry — a transient failure is retried, with
 *     backoff, before it counts as a real failure; a persistent one still
 *     throws after the bound.
 *
 *   - O1/O3 (`driver-lifecycle-v1` task 2, `#607`): `fetchFailingCheckRuns`
 *     carries each failing run's own id and `started_at` alongside its
 *     name — the identity a pause built from it can be audited against —
 *     and, because it reads the same already-deduped list, a failure a
 *     later same-named run has superseded with a pass never appears in it.
 *
 * Faked at the `$PATH` boundary (a real, tiny, executable `gh` stand-in) and
 * run in a genuinely FRESH `bun` subprocess with that `$PATH` baked into its
 * own spawn-time `env` — never a runtime `process.env.PATH` mutation of
 * THIS test process. `execFileSync` under Bun resolves the executable
 * against the env captured at process start, not a later in-process
 * mutation of `process.env.PATH` (found live authoring this file — a
 * runtime-mutated `PATH` silently kept resolving the real, machine-installed
 * `gh`). Same discipline `detect.test.ts`'s own `withFakeBin` already uses
 * for a different reason (a module-scope function reference race); the
 * mechanism here is a subprocess for a different reason again.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import {
  checkPremiseAtHead,
  judgeCiConclusion,
  onlyBodyChecksFail,
  pollMergeableState,
  readPublishedPullRequest,
  renderConflictPrompt,
  type MergeableState,
  parentBranchOncePerRun,
  readAdvisoryWorkflows,
  withoutAdvisoryWorkflows,
  readWorktreeHead,
  type RestCheckRun,
  type RestWorkflowRun
} from '@harness/workflow/loops/dev-review/driver/gate-reading'
import { observeGitReads, withGitReadMemo } from '@harness/workflow/loops/dev-review/v2/git-read-memo'

const GATE_READING = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'loops',
  'dev-review',
  'driver',
  'gate-reading.ts'
)

const HEAD = 'a'.repeat(40)

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFakeGh(dir: string, script: string): void {
  const file = join(dir, 'gh')
  writeFileSync(file, `#!/bin/sh\n${script}\n`)
  chmodSync(file, 0o755)
}

/**
 * Runs `snippet` (a bare expression statement using `fetchCiConclusion` /
 * `fetchFailingCheckRuns` / `fetchMergeableState`, already in scope) as a
 * fresh `bun -e` subprocess, with `binDir` prepended to that subprocess's
 * OWN spawn-time `PATH` — never this test process's `process.env.PATH`.
 *
 * This process's own `VINAYA_*` environment is stripped before `PATH`/`extraEnv`
 * are applied, and the subprocess is bounded by an explicit budget that
 * throws with its own captured stdout/stderr on expiry, rather than a bare
 * timeout.
 */
function runGateReading(
  binDir: string,
  snippet: string,
  extraEnv: Record<string, string> = {}
): { status: number; stdout: string; stderr: string } {
  const script = `
    import { fetchCiConclusion, fetchFailingCheckRuns, fetchMergeableState } from ${JSON.stringify(GATE_READING)}
    ${snippet}
  `
  return spawnSyncBudgeted(
    'bun',
    ['-e', script],
    { encoding: 'utf8', env: { ...stripVinayaEnv(), PATH: `${binDir}:${process.env.PATH ?? ''}`, ...extraEnv } },
    undefined,
    'gate-reading bun -e'
  )
}

describe('body checks: failing check runs name the workflow that owns their check suite', () => {
  const BODY_PATH = '.github/workflows/vinaya-body-checks.yml'
  const body = (extra: object = {}) => ({ name: 'pr-body', id: 1, startedAt: null, workflowPath: BODY_PATH, ...extra })

  it('a failing check run carries the workflow file of the workflow run that owns its check suite', () => {
    const dir = tempDir('vinaya-gh-body-owner-')
    writeFakeGh(
      dir,
      `
if [ "$1" = "api" ]; then
  case "$2" in
    *actions/runs/*/jobs*) exit 0 ;;
    *actions/runs*)
      printf '%s\\n' '{"id":50,"name":"body","path":"${BODY_PATH}","check_suite_id":900,"status":"completed","conclusion":"failure","created_at":"2026-12-16T10:00:00Z"}'
      printf '%s\\n' '{"id":51,"name":"ci","path":".github/workflows/ci.yml","check_suite_id":901,"status":"completed","conclusion":"success","created_at":"2026-12-16T10:00:00Z"}'
      exit 0 ;;
  esac
  printf '%s\\n' '{"id":1,"name":"pr-body","status":"completed","conclusion":"failure","started_at":"2026-12-16T10:00:00Z","check_suite_id":900}'
  printf '%s\\n' '{"id":2,"name":"app-check","status":"completed","conclusion":"failure","started_at":"2026-12-16T10:00:00Z","check_suite_id":777}'
  exit 0
fi
exit 1
`
    )
    const r = runGateReading(dir, `console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`)
    expect(r.stderr).toBe('')
    const runs = JSON.parse(r.stdout.trim()) as Array<Record<string, unknown>>
    expect(runs.find((x) => x.name === 'pr-body')?.workflowPath).toBe(BODY_PATH)
    expect(runs.find((x) => x.name === 'pr-body')?.workflowRunId).toEqual(expect.any(Number))
    expect(runs.find((x) => x.name === 'app-check')).toEqual({
      name: 'app-check',
      id: 2,
      startedAt: '2026-12-16T10:00:00Z'
    })
  })

  it('the predicate holds only for a non-empty list of body-checks jobs', () => {
    const other = { name: 'x', id: 3, startedAt: null, workflowPath: '.github/workflows/ci.yml' }
    expect(onlyBodyChecksFail([])).toBe(false)
    expect(onlyBodyChecksFail([body()])).toBe(true)
    expect(onlyBodyChecksFail([body(), body({ id: 2, name: 'other-body-job' })])).toBe(true)
    expect(onlyBodyChecksFail([body(), other])).toBe(false)
    expect(onlyBodyChecksFail([body(), { name: 'x', id: 3, startedAt: null }])).toBe(false)
    expect(onlyBodyChecksFail([body({ detail: 'workflow body run 5 ended failure' })])).toBe(false)
  })
})

describe('fetchMechanicalCheckRuns dedupe — O3 (#595): newest started_at wins, not the highest id', () => {
  it('an older-id, newer-started_at success wins over an older-started_at failure', () => {
    const dir = tempDir('vinaya-gh-dedupe-')
    writeFakeGh(
      dir,
      `
if [ "$1" = "api" ]; then
  case "$2" in *actions/runs*) exit 0 ;; esac
  printf '%s\\n' '{"id":1,"name":"evidence-fresh","status":"completed","conclusion":"failure","started_at":"2026-09-14T10:00:00Z"}'
  printf '%s\\n' '{"id":2,"name":"evidence-fresh","status":"completed","conclusion":"success","started_at":"2026-09-14T10:05:00Z"}'
  exit 0
fi
exit 1
`
    )
    const r = runGateReading(
      dir,
      `console.log(fetchCiConclusion(${JSON.stringify(HEAD)})); console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`
    )
    expect(r.stderr).toBe('')
    const [conclusion, runs] = r.stdout.trim().split('\n')
    expect(conclusion).toBe('green')
    expect(JSON.parse(runs as string)).toEqual([])
  })

  it('the reverse order (the NEWER started_at is the failure, but carries the LOWER id) reads red', () => {
    const dir = tempDir('vinaya-gh-dedupe-reverse-')
    writeFakeGh(
      dir,
      `
if [ "$1" = "api" ]; then
  case "$2" in *actions/runs*) exit 0 ;; esac
  printf '%s\\n' '{"id":5,"name":"evidence-fresh","status":"completed","conclusion":"success","started_at":"2026-09-14T10:00:00Z"}'
  printf '%s\\n' '{"id":1,"name":"evidence-fresh","status":"completed","conclusion":"failure","started_at":"2026-09-14T10:05:00Z"}'
  exit 0
fi
exit 1
`
    )
    const r = runGateReading(
      dir,
      `console.log(fetchCiConclusion(${JSON.stringify(HEAD)})); console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`
    )
    expect(r.stderr).toBe('')
    const [conclusion, runs] = r.stdout.trim().split('\n')
    expect(conclusion).toBe('red')
    // O3 (`#607`): the surviving run is named by id and started_at, not just
    // by check name — the audit trail a pause detail is later built from.
    expect(JSON.parse(runs as string)).toEqual([{ name: 'evidence-fresh', id: 1, startedAt: '2026-09-14T10:05:00Z' }])
  })
})

describe("principal-test-plan-wait exclusion (O3): its own red is the Principal's wait, not a failure to fix", () => {
  it('the ONLY red check-run being principal-test-plan-wait reads as green CI, with nothing failing — no developer round would be dispatched', () => {
    const dir = tempDir('vinaya-gh-principal-wait-only-')
    writeFakeGh(
      dir,
      `
if [ "$1" = "api" ]; then
  case "$2" in *actions/runs*) exit 0 ;; esac
  printf '%s\\n' '{"id":1,"name":"vinaya check principal-test-plan-wait","status":"completed","conclusion":"failure","started_at":"2026-09-21T10:00:00Z"}'
  printf '%s\\n' '{"id":2,"name":"evidence-fresh","status":"completed","conclusion":"success","started_at":"2026-09-21T10:00:00Z"}'
  exit 0
fi
exit 1
`
    )
    const r = runGateReading(
      dir,
      `console.log(fetchCiConclusion(${JSON.stringify(HEAD)})); console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`
    )
    expect(r.stderr).toBe('')
    const [conclusion, runs] = r.stdout.trim().split('\n')
    expect(conclusion).toBe('green')
    expect(JSON.parse(runs as string)).toEqual([])
  })

  it('every OTHER red check-run still reads red and still names its failure — the exclusion is scoped to this one name', () => {
    const dir = tempDir('vinaya-gh-other-red-')
    writeFakeGh(
      dir,
      `
if [ "$1" = "api" ]; then
  case "$2" in *actions/runs*) exit 0 ;; esac
  printf '%s\\n' '{"id":1,"name":"vinaya check principal-test-plan-wait","status":"completed","conclusion":"failure","started_at":"2026-09-21T10:00:00Z"}'
  printf '%s\\n' '{"id":2,"name":"evidence-fresh","status":"completed","conclusion":"failure","started_at":"2026-09-21T10:00:00Z"}'
  exit 0
fi
exit 1
`
    )
    const r = runGateReading(
      dir,
      `console.log(fetchCiConclusion(${JSON.stringify(HEAD)})); console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`
    )
    expect(r.stderr).toBe('')
    const [conclusion, runs] = r.stdout.trim().split('\n')
    expect(conclusion).toBe('red')
    expect(JSON.parse(runs as string)).toEqual([{ name: 'evidence-fresh', id: 2, startedAt: '2026-09-21T10:00:00Z' }])
  })
})

/**
 * A fake `gh` answering the three reads the CI reader makes: the check-runs
 * list, the workflow-runs list, and a failed run's jobs.
 */
function fakeGhReading(opts: {
  checkRuns: object[]
  workflowRuns: object[] | 'fail'
  jobs?: string[]
  config?: object
}): string {
  const configLine = opts.config
    ? `printf '%s' '${Buffer.from(JSON.stringify(opts.config)).toString('base64')}'\n  exit 0`
    : 'exit 1'
  const lines = (items: object[]): string => items.map((i) => `printf '%s\\n' '${JSON.stringify(i)}'`).join('\n  ')
  return `
case "$2" in
  *contents/vinaya.config.json*)
  ${configLine} ;;
  *actions/runs/*/jobs*)
  ${(opts.jobs ?? []).map((c) => `printf '%s\\n' '${c}'`).join('\n  ')}
  exit 0 ;;
  *actions/runs*)
  ${opts.workflowRuns === 'fail' ? 'echo boom >&2; exit 1' : `${lines(opts.workflowRuns)}\n  exit 0`} ;;
  *check-runs*)
  ${lines(opts.checkRuns)}
  exit 0 ;;
esac
exit 1
`
}

const PASSING_JOBS = [
  { id: 11, name: 'lint', status: 'completed', conclusion: 'success', started_at: '2026-10-08T10:00:00Z' },
  { id: 12, name: 'typecheck', status: 'completed', conclusion: 'success', started_at: '2026-10-08T10:00:00Z' },
  { id: 13, name: 'build', status: 'completed', conclusion: 'success', started_at: '2026-10-08T10:00:00Z' }
]

function ciRun(over: Record<string, unknown>): object {
  return {
    id: 123,
    name: 'CI',
    workflow_id: 7,
    status: 'completed',
    conclusion: 'failure',
    created_at: '2026-10-08T10:00:00Z',
    run_started_at: '2026-10-08T10:00:00Z',
    ...over
  }
}

function readCi(dir: string): { conclusion: string; runs: unknown } {
  const r = runGateReading(
    dir,
    `console.log(fetchCiConclusion(${JSON.stringify(HEAD)})); console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`
  )
  expect(r.stderr).toBe('')
  const [conclusion, runs] = r.stdout.trim().split('\n')
  return { conclusion: conclusion as string, runs: JSON.parse(runs as string) }
}

describe('workflow-run conclusion — a failed run reads red even when every job that exists passed', () => {
  it('the outage case: a CI run ended failure, only its passing jobs were created, so the head reads red and names the run', () => {
    const dir = tempDir('vinaya-gh-wf-outage-')
    writeFakeGh(dir, fakeGhReading({ checkRuns: PASSING_JOBS, workflowRuns: [ciRun({})], jobs: ['success'] }))
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('red')
    expect(runs).toEqual([
      {
        name: 'CI',
        id: 123,
        startedAt: '2026-10-08T10:00:00Z',
        detail: 'workflow CI run 123 ended failure with no failing job — its jobs were not all created'
      }
    ])
  })

  it('a run that failed through a failing job names the workflow, run and conclusion without the no-job note', () => {
    const dir = tempDir('vinaya-gh-wf-failing-job-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: PASSING_JOBS,
        workflowRuns: [ciRun({ conclusion: 'timed_out' })],
        jobs: ['timed_out']
      })
    )
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('red')
    expect(runs).toMatchObject([{ detail: 'workflow CI run 123 ended timed_out' }])
  })

  it('startup_failure with no check-run at all reads red, not pending', () => {
    const dir = tempDir('vinaya-gh-wf-startup-')
    writeFakeGh(
      dir,
      fakeGhReading({ checkRuns: [], workflowRuns: [ciRun({ conclusion: 'startup_failure' })], jobs: [] })
    )
    expect(readCi(dir).conclusion).toBe('red')
  })

  it('a re-run of the same workflow that succeeded reads green', () => {
    const dir = tempDir('vinaya-gh-wf-rerun-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: PASSING_JOBS,
        workflowRuns: [
          ciRun({}),
          ciRun({
            id: 124,
            conclusion: 'success',
            created_at: '2026-10-08T10:30:00Z',
            run_started_at: '2026-10-08T10:30:00Z'
          })
        ]
      })
    )
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('green')
    expect(runs).toEqual([])
  })

  it('a workflow run still in progress reads pending, never green', () => {
    const dir = tempDir('vinaya-gh-wf-pending-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: PASSING_JOBS,
        workflowRuns: [ciRun({ status: 'in_progress', conclusion: null })]
      })
    )
    expect(readCi(dir).conclusion).toBe('pending')
  })

  it('a failed read of the workflow runs reads pending, never green or red', () => {
    const dir = tempDir('vinaya-gh-wf-readfail-')
    writeFakeGh(dir, fakeGhReading({ checkRuns: PASSING_JOBS, workflowRuns: 'fail' }))
    const r = runGateReading(dir, `console.log(fetchCiConclusion(${JSON.stringify(HEAD)}))`, {
      VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS: '0'
    })
    expect(r.stdout.trim()).toBe('pending')
  })

  it("the review gate's, on-verdict and body-checks workflow runs are not CI: their failure does not make the head red", () => {
    const dir = tempDir('vinaya-gh-wf-excluded-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: PASSING_JOBS,
        workflowRuns: [
          ciRun({ id: 1, name: 'Vinaya Review Gate', workflow_id: 1 }),
          ciRun({ id: 2, name: 'Vinaya Review Gate (on verdict)', workflow_id: 2 }),
          ciRun({ id: 3, name: 'Vinaya Body Checks', workflow_id: 3, status: 'in_progress', conclusion: null }),
          ciRun({ id: 4, conclusion: 'success' })
        ]
      })
    )
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('green')
    expect(runs).toEqual([])
  })

  it('managed workflows are told apart by their workflow file, because GitHub reports their per-pull-request run name as `name`', () => {
    const dir = tempDir('vinaya-gh-wf-run-name-')
    const sha = '568abd8d4e882c8e3151e8bf4fd6e001bacb7ea7'
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: PASSING_JOBS,
        workflowRuns: [
          ciRun({
            id: 1,
            name: `Vinaya Review Gate PR #1189 @ ${sha}`,
            path: '.github/workflows/vinaya-review.yml',
            workflow_id: 1
          }),
          ciRun({
            id: 2,
            name: `Vinaya Body Checks PR #1189 @ ${sha}`,
            path: '.github/workflows/vinaya-body-checks.yml',
            workflow_id: 2
          }),
          ciRun({
            id: 3,
            name: 'Vinaya Review Gate (on verdict)',
            path: '.github/workflows/vinaya-review-verdict.yml',
            workflow_id: 3
          }),
          ciRun({ id: 4, conclusion: 'success', path: '.github/workflows/ci.yml' })
        ]
      })
    )
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('green')
    expect(runs).toEqual([])
  })

  it('a failed CI run still reads red beside excluded managed workflows that carry a per-pull-request run name', () => {
    const dir = tempDir('vinaya-gh-wf-run-name-ci-red-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: PASSING_JOBS,
        workflowRuns: [
          ciRun({
            id: 1,
            name: 'Vinaya Review Gate PR #1176 @ 7f9aacd5',
            path: '.github/workflows/vinaya-review.yml',
            workflow_id: 1
          }),
          ciRun({ path: '.github/workflows/ci.yml' })
        ],
        jobs: ['success']
      })
    )
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('red')
    expect(runs).toMatchObject([{ name: 'CI', id: 123 }])
  })
})

describe('sh (gh reads) — O5 (#595): every gh read retries three times, with backoff, before counting as a failure', () => {
  it('a fake gh failing twice then succeeding produces no error at all', () => {
    const dir = tempDir('vinaya-gh-retry-')
    const counterPath = join(dir, 'attempts')
    writeFileSync(counterPath, '0')
    writeFakeGh(
      dir,
      `
N=$(cat "${counterPath}")
N=$((N + 1))
echo "$N" > "${counterPath}"
if [ "$N" -lt 3 ]; then
  echo "transient failure" >&2
  exit 1
fi
echo '{"mergeable":"MERGEABLE"}'
exit 0
`
    )
    const r = runGateReading(dir, 'console.log(fetchMergeableState(123))', {
      VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS: '1'
    })
    expect(r.stderr).toBe('')
    expect(r.stdout.trim()).toBe('MERGEABLE')
  })

  it('a fake gh failing every time still throws once all three attempts are exhausted', () => {
    const dir = tempDir('vinaya-gh-retry-always-')
    writeFakeGh(dir, `echo "always fails" >&2\nexit 1\n`)
    const r = runGateReading(dir, 'fetchMergeableState(123)', {
      VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS: '1'
    })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('fetchMergeableState')
  })
})

describe('sh (gh reads) — every gh attempt ends in bounded time', () => {
  it('a fake gh sleeping past the bound is stopped and the read throws an error naming the bound', () => {
    const dir = tempDir('vinaya-gh-bound-')
    writeFakeGh(dir, `sleep 30\necho '{"mergeable":"MERGEABLE"}'\n`)
    const started = Date.now()
    const r = runGateReading(dir, 'fetchMergeableState(123)', {
      VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS: '1',
      VINAYA_DEV_REVIEW_LOOP_GH_RETRY_ATTEMPTS: '2',
      VINAYA_DEV_REVIEW_LOOP_GH_ATTEMPT_TIMEOUT_MS: '300'
    })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('within 300 ms')
    expect(Date.now() - started).toBeLessThan(15_000)
  })

  it('a fake gh that answers at once returns its output as before', () => {
    const dir = tempDir('vinaya-gh-bound-ok-')
    writeFakeGh(dir, `echo '{"mergeable":"MERGEABLE"}'\n`)
    const r = runGateReading(dir, 'console.log(fetchMergeableState(123))', {
      VINAYA_DEV_REVIEW_LOOP_GH_ATTEMPT_TIMEOUT_MS: '300'
    })
    expect(r.stdout.trim()).toBe('MERGEABLE')
  })
})

describe('the gate reads both runners share, each value passed explicitly', () => {
  const poll = (answers: MergeableState[], maxAttempts = 5) => {
    const sleeps: number[] = []
    const reads: number[] = []
    return {
      sleeps,
      reads,
      deps: {
        gatePollMaxAttempts: maxAttempts,
        gatePollIntervalMs: 7,
        sleep: async (ms: number) => void sleeps.push(ms),
        fetchMergeableState: (pr: number) => {
          reads.push(pr)
          return answers.length > 1 ? answers.shift()! : answers[0]!
        }
      }
    }
  }

  it('pollMergeableState polls off UNKNOWN within the budget, sleeping the interval between reads', async () => {
    const run = poll(['UNKNOWN', 'UNKNOWN', 'MERGEABLE'])
    expect(await pollMergeableState(12, run.deps)).toBe('MERGEABLE')
    expect(run.reads).toEqual([12, 12, 12])
    expect(run.sleeps).toEqual([7, 7])
    expect(await pollMergeableState(12, poll(['CONFLICTING']).deps)).toBe('CONFLICTING')
  })

  it('pollMergeableState reads a spent budget as CONFLICTING, never as clean', async () => {
    const run = poll(['UNKNOWN'], 3)
    expect(await pollMergeableState(12, run.deps)).toBe('CONFLICTING')
    expect(run.reads).toHaveLength(3)
  })

  it('checkPremiseAtHead is dormant on an unreadable body or one with no Premise block, and fails a stale pin', () => {
    expect(
      checkPremiseAtHead(5, () => {
        throw new Error('forge down')
      })
    ).toBeNull()
    expect(checkPremiseAtHead(5, () => 'Closes #5')).toBeNull()
    const stale = checkPremiseAtHead(
      5,
      () => '**Premise:**\n- definitely-absent-pinned-file.ts contains: OLD\n\nCloses #5'
    )
    expect(stale?.pass).toBe(false)
    expect(stale?.errors.map((error) => error.message).join('\n')).toContain('definitely-absent-pinned-file.ts')
  })

  it('renderConflictPrompt names each conflicting file and ends with the publishing clause it is given', () => {
    const prompt = renderConflictPrompt(['a.ts', 'b.ts'], 'publish only through the tools.')
    expect(prompt).toBe(
      [
        'This branch is behind the base in a way that conflicts — it cannot merge as-is.',
        'Start a merge without committing it: run `git merge --no-commit origin/main` from this worktree, resolve the conflicting file(s) below, then publish only through the tools. The publish_changes tool makes the merge commit, so do not run git commit or rebase yourself. Conflicting file(s):',
        '- a.ts\n- b.ts'
      ].join('\n\n')
    )
    expect(renderConflictPrompt([], 'x')).toEndWith('(no specific file could be determined)')
  })
})

describe("the default branch's name, once per run", () => {
  it('a counting parent-branch reader is called once across several rounds of one run, and a failure is not kept', () => {
    let reads = 0
    const parentBranch = parentBranchOncePerRun(() => {
      reads += 1
      if (reads === 1) throw new Error('origin did not answer')
      return 'trunk'
    })
    expect(() => parentBranch()).toThrow('origin did not answer')
    for (let round = 1; round <= 3; round++) {
      expect(parentBranch()).toBe('trunk')
      expect(parentBranch()).toBe('trunk')
    }
    expect(reads).toBe(2)
    // Each run resolves the name afresh.
    expect(parentBranchOncePerRun(() => 'main')()).toBe('main')
  })
})

describe("the worktree head through the round's git read memo", () => {
  const repoAt = (dir: string): string => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'a.txt'), `${dir}\n`)
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    return git('rev-parse', 'HEAD')
  }
  const headSpawns = (run: () => Promise<void> | void) => async (): Promise<string[]> => {
    const keys: string[] = []
    const stop = observeGitReads((event) => {
      if (event.kind === 'spawn') keys.push(event.key)
    })
    try {
      await run()
    } finally {
      stop()
    }
    return keys
  }

  it('starts git once per worktree within a driver step, keyed on the worktree, and every time outside one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gate-reading-memo-'))
    try {
      const one = join(root, 'one')
      const two = join(root, 'two')
      mkdirSync(one)
      mkdirSync(two)
      const oneHead = repoAt(one)
      const twoHead = repoAt(two)
      const inStep = await headSpawns(() =>
        withGitReadMemo(async () => {
          expect(readWorktreeHead(one)).toBe(oneHead)
          expect(readWorktreeHead(one)).toBe(oneHead)
          expect(readWorktreeHead(two)).toBe(twoHead)
          expect(readWorktreeHead(two)).toBe(twoHead)
        })
      )()
      expect(inStep).toHaveLength(2)
      const outside = await headSpawns(() => {
        readWorktreeHead(one)
        readWorktreeHead(one)
      })()
      expect(outside).toHaveLength(2)
      expect(readWorktreeHead(join(root, 'missing'))).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('early red: a completed failure outside the edited-event workflows reads red before every run completes', () => {
  // Check suites: 70 is a CI run (`ci.yml`), 80 the review workflow (`evidence-fresh` is one of its jobs), 90 the
  // checks workflow — the last two run on a pull-request `edited` event.
  const CI_SUITE = 70
  const REVIEW_SUITE = 80
  const CHECKS_SUITE = 90
  const check = (over: Partial<RestCheckRun>): RestCheckRun => ({
    id: 1,
    name: 'lint',
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-08T10:00:00Z',
    check_suite_id: CI_SUITE,
    ...over
  })
  const workflow = (over: Partial<RestWorkflowRun>): RestWorkflowRun => ({
    id: 100,
    name: 'CI',
    path: '.github/workflows/ci.yml',
    workflow_id: 7,
    check_suite_id: CI_SUITE,
    status: 'in_progress',
    conclusion: null,
    created_at: '2026-10-08T10:00:00Z',
    run_started_at: '2026-10-08T10:00:00Z',
    ...over
  })
  const ciInProgress = workflow({})
  const reviewRun = workflow({
    id: 200,
    name: 'Vinaya Review Gate PR #1 @ abc',
    path: '.github/workflows/vinaya-review.yml',
    workflow_id: 8,
    check_suite_id: REVIEW_SUITE,
    status: 'completed',
    conclusion: 'failure'
  })
  const checksRun = workflow({
    id: 300,
    name: 'Vinaya Checks',
    path: '.github/workflows/vinaya-checks.yml',
    workflow_id: 9,
    check_suite_id: CHECKS_SUITE,
    status: 'completed',
    conclusion: 'failure'
  })
  const early = (checks: RestCheckRun[], workflows: RestWorkflowRun[]) =>
    judgeCiConclusion(checks, workflows, { earlyRed: true })
  const settled = (checks: RestCheckRun[], workflows: RestWorkflowRun[]) =>
    judgeCiConclusion(checks, workflows, { earlyRed: false })

  it('a completed failing CI job reads red while another job is still queued and its workflow run is in progress', () => {
    const checks = [
      check({ id: 1, name: 'test-cli (1)', conclusion: 'failure' }),
      check({ id: 2, name: 'test-cli (2)', status: 'queued', conclusion: null })
    ]
    expect(early(checks, [ciInProgress])).toBe('red')
    // The every-run-completed rule still waits for the queued job.
    expect(settled(checks, [ciInProgress])).toBe('pending')
  })

  it('completed runs that all passed beside one still in progress stay pending', () => {
    const checks = [check({ id: 1 }), check({ id: 2, name: 'typecheck', status: 'in_progress', conclusion: null })]
    expect(early(checks, [ciInProgress])).toBe('pending')
  })

  it('a still-queued run is never read as failed', () => {
    expect(early([check({ status: 'queued', conclusion: null })], [ciInProgress])).toBe('pending')
  })

  it('a completed red `evidence-fresh` beside an in-progress CI run reads pending', () => {
    const checks = [
      check({ id: 1, name: 'evidence-fresh', conclusion: 'failure', check_suite_id: REVIEW_SUITE }),
      check({ id: 2, name: 'test-cli (1)', status: 'in_progress', conclusion: null })
    ]
    expect(early(checks, [ciInProgress, reviewRun])).toBe('pending')
  })

  it("a failing job of the checks workflow reads red only once every run completed, under today's rule", () => {
    const failing = check({
      id: 1,
      name: 'vinaya check --all --diff-only',
      conclusion: 'failure',
      check_suite_id: CHECKS_SUITE
    })
    const running = check({ id: 2, name: 'test-cli (1)', status: 'in_progress', conclusion: null })
    expect(early([failing, running], [ciInProgress, checksRun])).toBe('pending')
    const done = [failing, check({ id: 2, name: 'test-cli (1)' })]
    const ciDone = workflow({ status: 'completed', conclusion: 'success' })
    expect(early(done, [ciDone, checksRun])).toBe('red')
    expect(settled(done, [ciDone, checksRun])).toBe('red')
  })

  it('a cancelled job is left to the every-run-completed rule', () => {
    const checks = [
      check({ id: 1, conclusion: 'cancelled' }),
      check({ id: 2, name: 'build', status: 'in_progress', conclusion: null })
    ]
    expect(early(checks, [ciInProgress])).toBe('pending')
  })

  it('fetchCiConclusion reads the early red through the forge listings, and never from a superseded failure', () => {
    const run = (over: Record<string, unknown>) => ({
      status: 'completed',
      conclusion: 'failure',
      started_at: '2026-10-08T10:00:00Z',
      check_suite_id: CI_SUITE,
      ...over
    })
    const dir = tempDir('vinaya-gh-early-red-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: [
          run({ id: 1, name: 'test-cli (1)' }),
          run({ id: 2, name: 'test-cli (2)', status: 'queued', conclusion: null }),
          run({ id: 3, name: 'evidence-fresh', check_suite_id: REVIEW_SUITE })
        ],
        workflowRuns: [ciInProgress, reviewRun]
      })
    )
    const { conclusion, runs } = readCi(dir)
    expect(conclusion).toBe('red')
    expect(runs).toMatchObject([
      { name: 'test-cli (1)', id: 1 },
      { name: 'evidence-fresh', id: 3 }
    ])

    // A re-run of the same check that passed supersedes the failure: the newest run per name decides.
    const superseded = tempDir('vinaya-gh-early-red-superseded-')
    writeFakeGh(
      superseded,
      fakeGhReading({
        checkRuns: [
          run({ id: 1, name: 'test-cli (1)' }),
          run({ id: 4, name: 'test-cli (1)', conclusion: 'success', started_at: '2026-10-08T10:05:00Z' }),
          run({ id: 2, name: 'test-cli (2)', status: 'queued', conclusion: null })
        ],
        workflowRuns: [ciInProgress]
      })
    )
    expect(readCi(superseded).conclusion).toBe('pending')
  })
})

describe('the published pull request watch tick', () => {
  const deps = (over: {
    state?: 'OPEN' | 'MERGED' | 'CLOSED'
    mergeable?: MergeableState
    ci?: 'green' | 'red' | 'pending'
  }) => ({
    fetchPrState: () => over.state ?? 'OPEN',
    fetchMergeableState: () => over.mergeable ?? 'MERGEABLE',
    ...(over.ci !== undefined ? { fetchHeadCiConclusion: () => over.ci as 'green' | 'red' | 'pending' } : {})
  })

  it('reads red only for a watcher that reads CI, after merged, closed and conflicting', () => {
    expect(readPublishedPullRequest(1, deps({ ci: 'red' }))).toBe('red')
    expect(readPublishedPullRequest(1, deps({ ci: 'pending' }))).toBe('watching')
    expect(readPublishedPullRequest(1, deps({}))).toBe('watching')
    expect(readPublishedPullRequest(1, deps({ ci: 'red', mergeable: 'CONFLICTING' }))).toBe('conflicting')
    expect(readPublishedPullRequest(1, deps({ ci: 'red', state: 'MERGED' }))).toBe('merged')
  })
})

describe('advisory workflows: the readers apply the default branch list', () => {
  const ADVISORY = '.github/workflows/sandbox-conformance-macos.yml'
  const macCheck = {
    id: 21,
    name: 'mac job',
    status: 'completed',
    conclusion: 'failure',
    started_at: '2026-12-01T10:00:00Z',
    check_suite_id: 900
  }
  const macRun = ciRun({ id: 901, name: 'macOS', workflow_id: 9, path: ADVISORY, check_suite_id: 900 })
  const ciOk = ciRun({
    id: 902,
    name: 'CI',
    workflow_id: 7,
    path: '.github/workflows/ci.yml',
    check_suite_id: 1,
    conclusion: 'success'
  })
  const readWith = (dir: string) => {
    const r = runGateReading(
      dir,
      `console.log(fetchCiConclusion(${JSON.stringify(HEAD)})); console.log(JSON.stringify(fetchFailingCheckRuns(${JSON.stringify(HEAD)})))`,
      { GITHUB_REPOSITORY: 'owner/repo' }
    )
    const [conclusion, runs] = r.stdout.trim().split('\n')
    return { conclusion, runs: JSON.parse(runs as string) }
  }
  const passing = [{ ...PASSING_JOBS[0], check_suite_id: 1 }]

  it('a failed advisory workflow reads green and names nothing when the default branch lists it', () => {
    const dir = tempDir('vinaya-gh-advisory-')
    writeFakeGh(
      dir,
      fakeGhReading({
        checkRuns: [...passing, macCheck],
        workflowRuns: [ciOk, macRun],
        config: { prePush: { advisoryWorkflows: [ADVISORY] } }
      })
    )
    expect(readWith(dir)).toEqual({ conclusion: 'green', runs: [] })
  })

  it('the same failure reads red when the default branch lists no advisory workflow', () => {
    const dir = tempDir('vinaya-gh-advisory-absent-')
    writeFakeGh(dir, fakeGhReading({ checkRuns: [...passing, macCheck], workflowRuns: [ciOk, macRun], config: {} }))
    expect(readWith(dir).conclusion).toBe('red')
  })
})

describe('advisory workflows: their runs never count toward the CI conclusion', () => {
  const ADVISORY = '.github/workflows/sandbox-conformance-macos.yml'
  const CI = '.github/workflows/ci.yml'
  const check = (name: string, suite: number, conclusion: string | null, status = 'completed'): RestCheckRun => ({
    id: suite,
    name,
    status,
    conclusion,
    started_at: '2026-12-01T10:00:00Z',
    check_suite_id: suite
  })
  const run = (
    id: number,
    path: string,
    suite: number,
    conclusion: string | null,
    status = 'completed'
  ): RestWorkflowRun => ({
    id,
    name: path,
    path,
    workflow_id: id,
    check_suite_id: suite,
    status,
    conclusion,
    created_at: '2026-12-01T10:00:00Z',
    run_started_at: '2026-12-01T10:00:00Z'
  })
  const read = (checks: RestCheckRun[], runs: RestWorkflowRun[], advisory: readonly string[]) => {
    const kept = withoutAdvisoryWorkflows(checks, runs, advisory)
    return judgeCiConclusion(kept.checkRuns, kept.workflowRuns, { earlyRed: true })
  }

  for (const conclusion of ['failure', 'cancelled', 'startup_failure'])
    it(`an advisory run that ended ${conclusion} reads green, and the same run of another workflow reads red`, () => {
      const checks = [check('test', 1, 'success'), check('mac job', 2, conclusion)]
      const runs = [run(10, CI, 1, 'success'), run(11, ADVISORY, 2, conclusion)]
      expect(read(checks, runs, [ADVISORY])).toBe('green')
      expect(read(checks, runs, [])).toBe('red')
      const other = [run(10, CI, 1, 'success'), run(11, '.github/workflows/other.yml', 2, conclusion)]
      expect(read(checks, other, [ADVISORY])).toBe('red')
    })

  it('an advisory run that never got a runner holds nothing', () => {
    const checks = [check('test', 1, 'success'), check('mac job', 2, null, 'queued')]
    const runs = [run(10, CI, 1, 'success'), run(11, ADVISORY, 2, null, 'queued')]
    expect(read(checks, runs, [])).toBe('pending')
    expect(read(checks, runs, [ADVISORY])).toBe('green')
  })

  it('a check run no listed workflow run owns stays counted', () => {
    const checks = [check('app check', 99, 'failure')]
    expect(read(checks, [run(10, ADVISORY, 2, 'failure')], [ADVISORY])).toBe('red')
  })

  it('readAdvisoryWorkflows reads the list, reads absent as empty, and reads a failed load as empty', () => {
    expect(readAdvisoryWorkflows(() => ({ prePush: { advisoryWorkflows: [ADVISORY] } }))).toEqual([ADVISORY])
    expect(readAdvisoryWorkflows(() => ({ prePush: {} }))).toEqual([])
    expect(readAdvisoryWorkflows(() => null)).toEqual([])
    expect(
      readAdvisoryWorkflows(() => {
        throw new Error('forge unreadable')
      })
    ).toEqual([])
  })
})

describe('a check skipped for a draft', () => {
  const READY_AT = '2026-10-01T10:00:00Z'
  const WORKFLOW = '.github/workflows/sandbox.yml'
  const STARTS_ON_READY = 'on:\n  pull_request:\n    types: [opened, ready_for_review]\njobs: {}\n'
  const NEVER_ON_READY = 'on:\n  pull_request:\n    types: [opened, synchronize]\njobs: {}\n'
  const skippedAt = (startedAt: string | null, id = 1) => ({
    id,
    name: 'conformance',
    status: 'completed',
    conclusion: 'skipped',
    started_at: startedAt,
    check_suite_id: 900
  })

  /** What the settled read answers from the code host alone, in a fresh process. `ready` null: the timeline fails. */
  function conclusion(checks: object[], ready: string[] | null, workflow = STARTS_ON_READY): string {
    const dir = tempDir('vinaya-gh-draft-skip-')
    const run = {
      id: 50,
      name: 'sandbox',
      path: WORKFLOW,
      check_suite_id: 900,
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-10-01T09:00:00Z'
    }
    const timeline = {
      data: {
        repository: {
          object: {
            associatedPullRequests: {
              nodes: [
                {
                  isCrossRepository: false,
                  timelineItems: { nodes: (ready ?? []).map((createdAt) => ({ createdAt })) }
                }
              ]
            }
          }
        }
      }
    }
    writeFakeGh(
      dir,
      `
case "$2" in
  graphql) ${ready === null ? 'exit 1' : `printf '%s\\n' '${JSON.stringify(timeline)}'; exit 0`} ;;
  *contents/*) printf '%s\\n' '${Buffer.from(workflow).toString('base64')}'; exit 0 ;;
  *actions/runs/*/jobs*) exit 0 ;;
  *actions/runs*) printf '%s\\n' '${JSON.stringify(run)}'; exit 0 ;;
  *check-runs) ${checks.map((check) => `printf '%s\\n' '${JSON.stringify(check)}'`).join('; ')}; exit 0 ;;
esac
exit 1
`
    )
    const r = runGateReading(dir, `console.log(fetchCiConclusion(${JSON.stringify(HEAD)}))`, {
      VINAYA_DEV_REVIEW_LOOP_GH_RETRY_ATTEMPTS: '1'
    })
    expect(r.stderr).toBe('')
    return r.stdout.trim()
  }

  it('check skipped for a draft: one skipped before the change to ready reads pending', () => {
    expect(conclusion([skippedAt('2026-10-01T09:59:00Z')], [READY_AT])).toBe('pending')
  })

  it('check skipped for a draft: one skipped at that very moment reads pending', () => {
    expect(conclusion([skippedAt(READY_AT)], [READY_AT])).toBe('pending')
  })

  it('check skipped for a draft: one with no start time reads pending', () => {
    expect(conclusion([skippedAt(null)], [READY_AT])).toBe('pending')
  })

  it('check skipped for a draft: its new green run reads green', () => {
    const rerun = { ...skippedAt('2026-10-01T10:01:00Z', 2), conclusion: 'success' }
    expect(conclusion([skippedAt('2026-10-01T09:59:00Z'), rerun], [READY_AT])).toBe('green')
  })

  it('check skipped for a draft: on a pull request never a draft it reads as today', () => {
    expect(conclusion([skippedAt('2026-10-01T09:59:00Z')], [])).toBe('green')
  })

  it('check skipped for a draft: a timeline that cannot be read is not green', () => {
    expect(conclusion([skippedAt('2026-10-01T09:59:00Z')], null)).toBe('pending')
  })

  it('check skipped for a draft: a driver with no run record gets the same answers from the code host alone', () => {
    const checks = [skippedAt('2026-10-01T09:59:00Z')]
    expect([conclusion(checks, [READY_AT]), conclusion(checks, [READY_AT])]).toEqual(['pending', 'pending'])
  })

  it('check skipped for a draft: a workflow reading the draft flag keeps it unpassed without a new run', () => {
    const gated = `${NEVER_ON_READY}# if: github.event.pull_request.draft == false\n`
    expect(conclusion([skippedAt('2026-10-01T09:59:00Z')], [READY_AT], gated)).toBe('pending')
  })

  it('check skipped for a draft: an indexed draft flag or a reusable workflow keeps it unpassed too', () => {
    const indexed = `${NEVER_ON_READY}# if: github.event.pull_request['draft'] == false\n`
    const reusable = NEVER_ON_READY.replace('jobs: {}', 'jobs: { c: { uses: ./.github/workflows/c.yml } }')
    for (const text of [indexed, reusable])
      expect(conclusion([skippedAt('2026-10-01T09:59:00Z')], [READY_AT], text)).toBe('pending')
  })

  it('check skipped for a draft: a workflow the change to ready does not start has no new run to wait for', () => {
    expect(conclusion([skippedAt('2026-10-01T09:59:00Z')], [READY_AT], NEVER_ON_READY)).toBe('green')
  })
})
