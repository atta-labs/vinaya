import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownPatchIdAt } from '@harness/kernel/connectors/git/patch-id.js'
import {
  BODY_CHECKS_WORKFLOW_PATH,
  REVIEW_WORKFLOW_PATH
} from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'
import { REVIEW_GATE_CHECK_RUN_NAME } from '@harness/workflow/tools/review-gate-check-name.js'
import { principalRulingMarker } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { type LiveRecordEntry, withLiveRecord } from '@harness/workflow/tools/task-contract/live-record'
import {
  decideMerge,
  mergeBlockers,
  defaultMergeStepDeps,
  readBranchRequiredChecks,
  unreportedRequiredChecks,
  describeMergeOutcome,
  inspectMerge,
  fetchMergeChecks,
  fetchWorkflowRuns,
  type MergeCheckRun,
  type MergeChecks,
  type MergeCommitStatus,
  type MergeInput,
  type MergeReading,
  type MergeStepDeps,
  readChangedFiles,
  readMergeReading,
  rerunWorkflow,
  rulingFollowsPublication,
  stepMerge
} from './batch-merge'
import { createMergeWaitNotice, type MergeNoticeSeen, type MergeWaitNoticeDeps } from './merge-wait-notice'
import type { RestWorkflowRun } from '../driver/gate-reading.js'

const repo = { owner: 'acme', repo: 'widgets' }
const HEAD = 'a'.repeat(40)
const MOVED = 'b'.repeat(40)
const BRANCH = 'task/plan/5'
/** A folder in no repository, so that no case here reads this checkout's own personal file. */
const NO_PERSONAL_FILE = tmpdir()
const PRINCIPALS = ['daniboomerang']

function reading(overrides: Partial<MergeReading> = {}): MergeReading {
  return {
    number: 77,
    branch: BRANCH,
    author: 'daniboomerang',
    head: HEAD,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    facts: { head: HEAD, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
    checks: { head: HEAD, runs: [checkRun('unit')], statuses: [] },
    workflowRuns: [],
    unconsumedSendBack: false,
    rulingAfterPublication: false,
    ...overrides
  }
}

function checkRun(name: string, overrides: Partial<MergeCheckRun> = {}): MergeCheckRun {
  return {
    name,
    required: true,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    stepCount: 5,
    checkSuiteId: 100,
    startedAt: '2026-01-01T00:00:00Z',
    ...overrides
  }
}

function withChecks(
  runs: MergeCheckRun[],
  statuses: MergeCommitStatus[] = [],
  extra: Partial<MergeReading> = {}
): Partial<MergeReading> {
  return { mergeState: 'UNSTABLE', checks: { head: HEAD, runs, statuses }, ...extra }
}

function workflowRun(over: Partial<RestWorkflowRun> = {}): RestWorkflowRun {
  return {
    id: 1,
    name: 'sandbox',
    path: '.github/workflows/sandbox.yml',
    workflow_id: 9,
    check_suite_id: 200,
    status: 'completed',
    conclusion: 'failure',
    created_at: '2026-01-01T00:00:00Z',
    run_started_at: '2026-01-01T00:00:00Z',
    ...over
  }
}

const required = checkRun('vinaya check evidence-fresh', { checkSuiteId: 100 })
const sandbox = (over: Partial<MergeCheckRun> = {}) =>
  checkRun('macos sandbox', { required: false, checkSuiteId: 200, ...over })
const queuedSandbox = sandbox({ status: 'QUEUED', conclusion: null, stepCount: 0 })
const neverStarted = sandbox({ conclusion: 'CANCELLED', stepCount: 0 })

function input(overrides: Partial<MergeInput> = {}, readingOverrides: Partial<MergeReading> = {}): MergeInput {
  return {
    reading: reading(readingOverrides),
    publishedHead: HEAD,
    expectedBranch: BRANCH,
    factoryMode: true,
    requiredCheck: null,
    branchChecks: { names: [] },
    isReleasePr: false,
    now: Date.parse('2026-06-01T00:00:00Z'),
    ...overrides
  }
}

function waitingReasons(decision: ReturnType<typeof decideMerge>): string[] {
  if (decision.kind !== 'waiting') throw new Error(`expected waiting, got ${decision.kind}`)
  return decision.reasons
}

describe('decideMerge', () => {
  test('a clean approved green head merges, naming the published head', () => {
    expect(decideMerge(input())).toEqual({ kind: 'merge', head: HEAD })
  })

  test('a head that moved after the run published is not merged', () => {
    const reasons = waitingReasons(decideMerge(input({}, { head: MOVED, facts: { ...reading().facts, head: MOVED } })))
    expect(reasons.join(' ')).toContain('published head')
  })

  test('an unknown mergeable state waits for the next tick', () => {
    expect(waitingReasons(decideMerge(input({}, { mergeable: 'UNKNOWN' }))).join(' ')).toContain('read again next tick')
    expect(waitingReasons(decideMerge(input({}, { mergeState: 'UNKNOWN' }))).join(' ')).toContain(
      'read again next tick'
    )
  })

  test('a conflicting, dirty or blocked state is not clean', () => {
    expect(decideMerge(input({}, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' })).kind).toBe('waiting')
    expect(decideMerge(input({}, { mergeState: 'BLOCKED' })).kind).toBe('waiting')
    expect(decideMerge(input({}, { mergeState: 'BEHIND' })).kind).toBe('waiting')
  })

  test('failed or running required checks and a gate that is not green block the merge', () => {
    const failed = checkRun('unit', { conclusion: 'FAILURE' })
    const running = checkRun('unit', { status: 'IN_PROGRESS', conclusion: null })
    expect(decideMerge(input({}, { checks: { head: HEAD, runs: [failed], statuses: [] } })).kind).toBe('waiting')
    expect(decideMerge(input({}, { checks: { head: HEAD, runs: [running], statuses: [] } })).kind).toBe('waiting')
    expect(decideMerge(input({}, { facts: { ...reading().facts, gate: null } })).kind).toBe('waiting')
  })

  test('a reading whose checks were read for another head waits', () => {
    const moved = { head: MOVED, runs: [checkRun('unit')], statuses: [] }
    expect(waitingReasons(decideMerge(input({}, { checks: moved }))).join(' ')).toContain('checks were read')
  })

  test('an unreadable workflow run list waits', () => {
    expect(waitingReasons(decideMerge(input({}, { workflowRuns: null }))).join(' ')).toContain('workflow runs')
  })

  test('a head with no check run waits', () => {
    expect(decideMerge(input({}, { checks: { head: HEAD, runs: [], statuses: [] } })).kind).toBe('waiting')
  })

  describe('optional check', () => {
    const merges = (over: Partial<MergeReading>) => decideMerge(input({}, over))

    test('a queued optional check on an unstable pull request merges', () => {
      expect(merges(withChecks([required, queuedSandbox]))).toEqual({ kind: 'merge', head: HEAD })
    })

    test('an in progress optional check merges', () => {
      expect(merges(withChecks([required, sandbox({ status: 'IN_PROGRESS', conclusion: null })])).kind).toBe('merge')
    })

    test('an optional check cancelled with zero steps whose workflow run ended failure merges', () => {
      const over = withChecks([required, neverStarted], [], { workflowRuns: [workflowRun()] })
      expect(merges(over)).toEqual({ kind: 'merge', head: HEAD })
    })

    test('an optional failure waits', () => {
      const over = withChecks([required, sandbox({ conclusion: 'FAILURE' })])
      expect(waitingReasons(merges(over)).join(' ')).toContain('macos sandbox')
    })

    test('an optional time-out or action required waits', () => {
      expect(merges(withChecks([required, sandbox({ conclusion: 'TIMED_OUT' })])).kind).toBe('waiting')
      expect(merges(withChecks([required, sandbox({ conclusion: 'ACTION_REQUIRED' })])).kind).toBe('waiting')
    })

    test('an optional cancellation after a step ran waits', () => {
      expect(merges(withChecks([required, sandbox({ conclusion: 'CANCELLED', stepCount: 2 })])).kind).toBe('waiting')
    })

    test('a failed Principal test plan wait waits like any other check', () => {
      const wait = checkRun('vinaya check principal-test-plan-wait', { required: false, conclusion: 'FAILURE' })
      expect(merges(withChecks([required, wait])).kind).toBe('waiting')
    })

    test('a required check pending or cancelled waits', () => {
      const pending = checkRun('vinaya check evidence-fresh', { status: 'QUEUED', conclusion: null, stepCount: 0 })
      expect(merges(withChecks([pending])).kind).toBe('waiting')
      const cancelled = checkRun('vinaya check evidence-fresh', { conclusion: 'CANCELLED', stepCount: 0 })
      expect(merges(withChecks([cancelled])).kind).toBe('waiting')
    })

    test('a not-required failing or errored commit status merges and is named as a warning', () => {
      const status = (state: string) => ({ context: 'ext', required: false, state })
      for (const state of ['FAILURE', 'ERROR']) {
        const decision = merges(withChecks([required], [status(state)]))
        expect(decision.kind).toBe('merge')
        const warnings = decision.kind === 'merge' ? decision.warnings : undefined
        const line = describeMergeOutcome({ kind: 'merged', head: HEAD, warnings })
        expect(line).toContain(`warning: commit status ext is ${state.toLowerCase()}`)
      }
      expect(merges(withChecks([required], [status('PENDING')])).kind).toBe('merge')
      expect(merges(withChecks([required], [status('SUCCESS')])).kind).toBe('merge')
      expect(merges(withChecks([required], [status('PENDING')]))).toEqual({ kind: 'merge', head: HEAD })
    })

    test('a warning survives a wait for another reason and a ready-to-merge decision', () => {
      const status = { context: 'ext', required: false, state: 'FAILURE' }
      const waiting = merges(withChecks([checkRun('unit', { conclusion: 'FAILURE' })], [status]))
      if (waiting.kind !== 'waiting') throw new Error('expected a wait')
      expect(describeMergeOutcome(waiting)).toContain('warning: commit status ext is failure')
      const ready = decideMerge(input({ factoryMode: false }, withChecks([required], [status])))
      if (ready.kind !== 'ready_to_merge') throw new Error('expected ready to merge')
      expect(describeMergeOutcome(ready)).toContain('warning: commit status ext is failure')
    })

    test('a required commit status that is not success waits naming it', () => {
      for (const state of ['PENDING', 'FAILURE', 'ERROR']) {
        const decision = merges(withChecks([required], [{ context: 'ext', required: true, state }]))
        expect(waitingReasons(decision).join(' ')).toContain(`required commit status ext is ${state.toLowerCase()}`)
        expect('warnings' in decision).toBe(false)
      }
    })

    test('a not-required failed check run still waits beside a not-required failing status', () => {
      const failed = checkRun('unit', { conclusion: 'FAILURE' })
      const status = { context: 'ext', required: false, state: 'FAILURE' }
      expect(merges(withChecks([required, failed], [status])).kind).toBe('waiting')
    })

    test('a failed workflow run with no check waits', () => {
      const over = withChecks([required], [], { workflowRuns: [workflowRun()] })
      expect(waitingReasons(merges(over)).join(' ')).toContain('workflow run')
    })

    test('a failed workflow run is excused only through its own check suite, never by name', () => {
      const other = workflowRun({ check_suite_id: 999 })
      expect(merges(withChecks([required, queuedSandbox], [], { workflowRuns: [other] })).kind).toBe('waiting')
    })

    test('a failed workflow run whose check failed waits', () => {
      const over = withChecks([required, sandbox({ conclusion: 'FAILURE', stepCount: 3 })], [], {
        workflowRuns: [workflowRun()]
      })
      expect(merges(over).kind).toBe('waiting')
    })

    test('the newest run of a check name decides', () => {
      const old = sandbox({ conclusion: 'FAILURE', startedAt: '2026-01-01T00:00:00Z' })
      const rerun = sandbox({ status: 'QUEUED', conclusion: null, stepCount: 0, startedAt: '2026-01-02T00:00:00Z' })
      expect(merges(withChecks([required, old, rerun])).kind).toBe('merge')
    })

    test('runs of one name with an unreadable start time never let a passing run hide a failed one', () => {
      const passing = sandbox({ startedAt: null })
      const failed = sandbox({ conclusion: 'FAILURE', startedAt: null })
      expect(merges(withChecks([required, passing, failed])).kind).toBe('waiting')
    })

    test('a blocked merge state waits even when every check is tolerated', () => {
      expect(merges(withChecks([required, queuedSandbox], [], { mergeState: 'BLOCKED' })).kind).toBe('waiting')
    })

    test('every other condition still blocks an unstable pull request', () => {
      const base = withChecks([required, queuedSandbox])
      expect(merges({ ...base, head: MOVED }).kind).toBe('waiting')
      expect(merges({ ...base, unconsumedSendBack: true }).kind).toBe('waiting')
      expect(merges({ ...base, rulingAfterPublication: true }).kind).toBe('waiting')
      expect(merges({ ...base, facts: { ...reading().facts, gate: 'red' } }).kind).toBe('waiting')
      expect(merges({ ...base, facts: { ...reading().facts, codeReview: null } }).kind).toBe('waiting')
    })
  })

  test('an approval that is not on this head is absent, so the merge waits', () => {
    // The fact reader reports null for a verdict that judged an older head.
    const stale = { ...reading().facts, codeReview: null }
    expect(waitingReasons(decideMerge(input({}, { facts: stale }))).join(' ')).toContain('code review')
    const staleSecurity = { ...reading().facts, security: null }
    expect(waitingReasons(decideMerge(input({}, { facts: staleSecurity }))).join(' ')).toContain('security review')
    expect(decideMerge(input({}, { facts: { ...reading().facts, codeReview: 'REQUEST CHANGES' } })).kind).toBe(
      'waiting'
    )
    expect(decideMerge(input({}, { facts: { ...reading().facts, security: 'FAIL' } })).kind).toBe('waiting')
  })

  test('a send-back or any newer Principal ruling blocks the merge', () => {
    expect(waitingReasons(decideMerge(input({}, { unconsumedSendBack: true }))).join(' ')).toContain('send-back')
    expect(waitingReasons(decideMerge(input({}, { rulingAfterPublication: true }))).join(' ')).toContain('ruling')
  })

  test('another branch is not the task’s pull request', () => {
    expect(decideMerge(input({}, { branch: 'task/plan/6' })).kind).toBe('waiting')
  })

  test('the release pull request is never merged, even when everything else is clean', () => {
    expect(decideMerge(input({ isReleasePr: true })).kind).toBe('never')
  })

  test('factory mode off shows a clean task as ready to merge and merges nothing', () => {
    expect(decideMerge(input({ factoryMode: false }))).toEqual({ kind: 'ready_to_merge', head: HEAD })
  })
})

describe('rulingFollowsPublication', () => {
  const approve = { body: `VERDICT: APPROVE\n\nJudged head: ${HEAD}`, author: 'daniboomerang' }
  const pass = { body: `VERDICT: PASS\n\nJudged head: ${HEAD}`, author: 'daniboomerang' }
  const ruling = (author: string | null) => ({ body: `${principalRulingMarker(77, 1, 'send-back')}\nredo it`, author })

  test('a ruling posted after both verdicts follows the publication', () => {
    expect(rulingFollowsPublication([approve, pass, ruling('daniboomerang')], PRINCIPALS)).toBe(true)
  })

  test('a ruling posted before the verdicts does not', () => {
    expect(rulingFollowsPublication([ruling('daniboomerang'), approve, pass], PRINCIPALS)).toBe(false)
  })

  test('a ruling from a non-Principal is ignored', () => {
    expect(rulingFollowsPublication([approve, pass, ruling('drive-by')], PRINCIPALS)).toBe(false)
  })

  const kindRuling = (kind: string) => ({
    body: `${principalRulingMarker(77, 1, kind as never)}\nruling`,
    author: 'daniboomerang'
  })
  const untyped = { body: `${principalRulingMarker(77, 1)}\nruling`, author: 'daniboomerang' }
  const malformed = { body: `${principalRulingMarker(77, 1, 'bogus' as never)}\nruling`, author: 'daniboomerang' }

  const cases: [string, { body: string; author: string }, boolean][] = [
    ['rerun', kindRuling('rerun'), false],
    ['continue', kindRuling('continue'), false],
    ['answer', kindRuling('answer'), false],
    ...[
      'fresh-run',
      'send-back',
      'cancel',
      'dismiss-finding',
      'plan-form-fix',
      'widen-surface',
      'change-objectives',
      'waive'
    ].map((kind): [string, { body: string; author: string }, boolean] => [kind, kindRuling(kind), true]),
    ['untyped', untyped, true],
    ['malformed', malformed, true]
  ]

  for (const [name, comment, holds] of cases) {
    test(`a ${name} ruling after an approval and a pass ${holds ? 'holds' : 'does not hold'} the merge`, () => {
      expect(rulingFollowsPublication([approve, pass, comment], PRINCIPALS)).toBe(holds)
      const decision = decideMerge(
        input({}, { rulingAfterPublication: rulingFollowsPublication([approve, pass, comment], PRINCIPALS) })
      )
      if (holds) {
        expect(waitingReasons(decision)).toContain('a Principal ruling is newer than the publication')
      } else {
        expect(decision.kind).toBe('merge')
      }
    })
  }

  test('an operational ruling does not hide a scope ruling posted before it', () => {
    expect(rulingFollowsPublication([approve, pass, kindRuling('waive'), kindRuling('rerun')], PRINCIPALS)).toBe(true)
  })

  const published = { body: '<!-- vinaya:published -->\npublished', author: 'daniboomerang' }
  const paused = { body: '<!-- vinaya:pause infrastructure -->\npaused', author: 'daniboomerang' }

  test('approval, pass, published marker, infrastructure pause and a rerun ruling read no newer ruling', () => {
    expect(rulingFollowsPublication([approve, pass, published, paused, kindRuling('rerun')], PRINCIPALS)).toBe(false)
  })

  test('the same sequence ending in a waive ruling reads one', () => {
    expect(rulingFollowsPublication([approve, pass, published, paused, kindRuling('waive')], PRINCIPALS)).toBe(true)
  })
})

describe('stepMerge', () => {
  function fakeDeps(
    overrides: Partial<MergeStepDeps> = {},
    state: { merged: { pr: number; head: string }[]; writes: { action: string; target: string }[] } = {
      merged: [],
      writes: []
    }
  ) {
    const deps: MergeStepDeps = {
      repo,
      readFactoryMode: () => true,
      readRequiredCheck: () => null,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading(),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr, head) => {
        state.merged.push({ pr, head })
      },
      recordWrite: (write) => {
        state.writes.push(write)
      },
      ...overrides
    }
    return { deps, state }
  }

  const riskyChanges = [
    { name: 'Payments', paths: ['payments/'], person: 'octocat' },
    { name: 'Rules', paths: ['rules/**/*.json'], person: 'merger' },
    { name: 'Ledger', paths: ['ledger.ts'], person: 'merger' }
  ]

  function withChangedRepo(run: (cwd: string, git: (...args: string[]) => string) => Promise<void>) {
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-risky-changes-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    return (async () => {
      try {
        git('init', '-q', '-b', 'review-base')
        git('config', 'user.email', 'test@example.com')
        git('config', 'user.name', 'Test')
        mkdirSync(join(cwd, 'payments'))
        mkdirSync(join(cwd, 'rules/nested'), { recursive: true })
        writeFileSync(join(cwd, 'payments/item.ts'), 'initial')
        git('add', '.')
        git('commit', '-qm', 'base')
        git('remote', 'add', 'origin', cwd)
        git('checkout', '-qb', 'review-head')
        await run(cwd, git)
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
    })()
  }

  function atHead(remote: string, head: string, baseOid: string, list = riskyChanges) {
    return fakeDeps({
      readReading: () =>
        reading({
          baseRef: 'review-base',
          head,
          facts: { ...reading().facts, head },
          checks: { ...reading().checks, head }
        }),
      readPublishedHead: () => head,
      readRiskyChanges: () => list,
      readChangedFiles: (base, sha) => readChangedFiles(remote, base, sha),
      readPrBase: () => ({ ref: 'review-base', oid: baseOid })
    })
  }

  test.each([
    ['folder', 'payments/item.ts', 'Payments', 'octocat'],
    ['pattern', 'rules/nested/item.json', 'Rules', 'merger'],
    ['pattern without an intermediate directory', 'rules/item.json', 'Rules', 'merger'],
    ['file', 'ledger.ts', 'Ledger', 'merger'],
    ['rename out', 'payments/item.ts', 'Payments', 'octocat'],
    ['deletion', 'payments/item.ts', 'Payments', 'octocat']
  ])('a %s change waits for a person in a batch and a lone run', (kind, file, name, person) =>
    withChangedRepo(async (cwd, git) => {
      if (kind === 'rename out') renameSync(join(cwd, file), join(cwd, 'outside.ts'))
      else if (kind === 'deletion') git('rm', file)
      else writeFileSync(join(cwd, file), 'updated')
      git('add', '-A')
      git('commit', '-qm', kind)
      const head = git('rev-parse', 'HEAD')
      const { deps, state } = atHead(cwd, head, git('rev-parse', 'review-base'))
      for (const [tranche, branch] of [
        ['plan', undefined],
        ['', BRANCH]
      ] as const) {
        const outcome = await stepMerge(deps, tranche, { id: '5' }, 77, branch)
        expect(outcome).toEqual({ kind: 'ready_to_merge', head, riskyTouches: [{ name, file, person }] })
        expect(describeMergeOutcome(outcome)).toBe(
          `ready to merge: waiting for a person to merge: ${name} (${file}) — @${person}`
        )
      }
      expect(state.merged).toEqual([])
    })
  )

  test('a later read of the same repository sees a moved, a rewritten and a new head', () =>
    withChangedRepo(async (cwd, git) => {
      git('config', 'uploadpack.allowFilter', 'true')
      git('config', 'uploadpack.allowAnySHA1InWant', 'true')
      const remote = `file://${cwd}`
      const commit = (file: string) => {
        writeFileSync(join(cwd, file), file)
        git('add', file)
        git('commit', '-qm', file)
        return git('rev-parse', 'HEAD')
      }
      const first = commit('first.ts')
      expect(readChangedFiles(remote, 'review-base', first)?.files).toEqual(['first.ts'])
      const second = commit('second.ts')
      git('checkout', '-q', 'review-base')
      const moved = commit('base.ts')
      expect(readChangedFiles(remote, 'review-base', second)).toEqual({
        baseOid: moved,
        files: ['first.ts', 'second.ts']
      })
      git('reset', '-q', '--hard', 'HEAD~1')
      const rewritten = commit('rewritten.ts')
      expect(readChangedFiles(remote, 'review-base', second)?.baseOid).toBe(rewritten)
    }))

  test('a config change waits for every entry and merges when the list is empty', () =>
    withChangedRepo(async (cwd, git) => {
      const file = 'vinaya.config.json'
      writeFileSync(join(cwd, file), '{}')
      git('add', file)
      git('commit', '-qm', 'config')
      const head = git('rev-parse', 'HEAD')
      const base = git('rev-parse', 'review-base')
      const { deps, state } = atHead(cwd, head, base)
      expect(await stepMerge(deps, 'plan', { id: '5' }, 77)).toEqual({
        kind: 'ready_to_merge',
        head,
        riskyTouches: riskyChanges.map(({ name, person }) => ({ name, person, file }))
      })
      expect(state.merged).toEqual([])
      expect(await stepMerge(atHead(cwd, head, base, []).deps, 'plan', { id: '5' }, 77)).toEqual({
        kind: 'merged',
        head
      })
    }))

  test('a failed fetch waits and a later read of an unlisted change merges', () =>
    withChangedRepo(async (cwd, git) => {
      writeFileSync(join(cwd, 'payments-extra.ts'), 'outside the listed folder')
      git('add', '.')
      git('commit', '-qm', 'outside')
      const head = git('rev-parse', 'HEAD')
      const { deps, state } = atHead(cwd, head, git('rev-parse', 'review-base'))
      git('remote', 'set-url', 'origin', join(cwd, 'missing'))
      let remote = join(cwd, 'missing')
      deps.readChangedFiles = (base, sha) => readChangedFiles(remote, base, sha)
      const waiting = await stepMerge(deps, 'plan', { id: '5' }, 77)
      expect(waiting.kind).toBe('waiting')
      expect(describeMergeOutcome(waiting)).toContain('the changed files of the published head could not be read')
      expect(state.merged).toEqual([])
      remote = cwd
      expect(await stepMerge(deps, 'plan', { id: '5' }, 77)).toEqual({ kind: 'merged', head })
      expect(state.merged).toEqual([{ pr: 77, head }])
    }))

  test('holds on a retargeted, moved or unreadable base and retries with an unchanged base', () =>
    withChangedRepo(async (cwd, git) => {
      writeFileSync(join(cwd, 'outside.ts'), 'outside the list')
      git('add', '.')
      git('commit', '-qm', 'outside')
      const head = git('rev-parse', 'HEAD')
      const oid = git('rev-parse', 'review-base')
      const { deps, state } = atHead(cwd, head, oid)
      const step = () => stepMerge(deps, 'plan', { id: '5' }, 77)
      for (const [base, reason] of [
        [{ ref: 'retargeted', oid }, 'base changed'],
        [{ ref: 'review-base', oid: head }, 'base changed'],
        [null, 'base could not be read']
      ] as const) {
        deps.readPrBase = () => base
        const outcome = await step()
        expect(outcome.kind).toBe('waiting')
        expect(describeMergeOutcome(outcome)).toContain(reason)
        expect(state.merged).toEqual([])
      }
      deps.readPrBase = () => ({ ref: 'review-base', oid })
      expect(await step()).toEqual({ kind: 'merged', head })
    }))

  test.each([
    ['holds no entry', false],
    ['holds an entry', true]
  ])('a configuration that changes during inspection, when the list %s', async (_, listed) => {
    const read = 'c'.repeat(40)
    const changed = 'd'.repeat(40)
    const base = { ref: 'main', oid: MOVED }
    const { deps, state } = fakeDeps({
      readReading: () => reading({ baseRef: 'main' }),
      readRiskyChanges: () => (listed ? riskyChanges : []),
      readChangedFiles: () => ({ baseOid: MOVED, files: ['outside.ts'] }),
      readPolicyRevision: () => read
    })
    const step = () => stepMerge(deps, 'plan', { id: '5' }, 77)
    // A configuration that now lists a part holds the merge, whatever it listed before.
    deps.readMergeBinding = () => ({ policy: changed, listed: true, base })
    expect(describeMergeOutcome(await step())).toContain('configuration changed during inspection')
    expect(state.merged).toEqual([])
    // With no part before and none now, or no last read, only a listed repository waits.
    for (const [binding, reason] of [
      [{ policy: changed, listed: false, base }, 'configuration changed during inspection'],
      [null, 'configuration revision could not be read']
    ] as const) {
      deps.readMergeBinding = () => binding
      const outcome = await step()
      if (listed) expect(describeMergeOutcome(outcome)).toContain(reason)
      else expect(outcome).toEqual({ kind: 'merged', head: HEAD })
    }
    expect(state.merged).toHaveLength(listed ? 0 : 2)
    deps.readMergeBinding = () => ({ policy: read, listed, base })
    expect(await step()).toEqual({ kind: 'merged', head: HEAD })
  })

  test('a carried verdict is read from the checkout only while no part is listed', async () => {
    for (const [factory, list, fromCheckout] of [
      [true, [], true],
      [false, riskyChanges, true],
      [true, riskyChanges, false]
    ] as const) {
      const asked: (boolean | undefined)[] = []
      const { deps } = fakeDeps({
        readFactoryMode: () => factory,
        readRiskyChanges: () => list,
        readReading: (_pr, _principals, value) => {
          asked.push(value?.())
          return reading()
        }
      })
      await stepMerge(deps, 'plan', { id: '5' }, 77)
      expect(asked).toEqual([fromCheckout])
    }
  })

  test('green checks classify only the matching published head', () => {
    const { deps } = fakeDeps({ readPublishedHead: () => MOVED })
    const stale = inspectMerge(deps, 'plan', { id: '5' }, 77, false)
    expect(stale.kind).toBe('waiting')
    expect(stale).not.toHaveProperty('checksGreen')

    const blocked = fakeDeps({ readReading: () => reading({ mergeable: 'CONFLICTING' }) })
    expect(inspectMerge(blocked.deps, 'plan', { id: '5' }, 77, false)).toMatchObject({
      kind: 'waiting',
      checksGreen: true
    })
  })

  test('checksGreen is marked for a reading blocked only by a missing approval with tolerated optional checks', () => {
    const facts = { ...reading().facts, codeReview: null }
    const tolerated = fakeDeps({ readReading: () => reading(withChecks([required, queuedSandbox], [], { facts })) })
    expect(inspectMerge(tolerated.deps, 'plan', { id: '5' }, 77, false)).toMatchObject({
      kind: 'waiting',
      checksGreen: true
    })
    const failed = sandbox({ conclusion: 'FAILURE' })
    const optionalFailed = fakeDeps({ readReading: () => reading(withChecks([required, failed], [], { facts })) })
    const decision = inspectMerge(optionalFailed.deps, 'plan', { id: '5' }, 77, false)
    expect(decision.kind).toBe('waiting')
    expect(decision).not.toHaveProperty('checksGreen')
  })

  test('merges once naming the published head and records the forge write', async () => {
    const { deps, state } = fakeDeps()
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'merged', head: HEAD })
    expect(state.merged).toEqual([{ pr: 77, head: HEAD }])
    expect(state.writes).toEqual([{ action: 'pr merge', target: 'acme/widgets#77' }])
  })

  test('a single-Issue branch merges when it is passed as the expected branch, and waits naming the branches when it is not', async () => {
    const lone = 'task/issue-7'
    const merged = fakeDeps({ readReading: () => reading({ branch: lone }) })
    expect(await stepMerge(merged.deps, '', { id: '7' }, 77, lone)).toEqual({ kind: 'merged', head: HEAD })
    expect(merged.state.merged).toEqual([{ pr: 77, head: HEAD }])

    const waiting = fakeDeps({ readReading: () => reading({ branch: lone }) })
    const outcome = await stepMerge(waiting.deps, 'plan', { id: '5' }, 77)
    expect(outcome.kind).toBe('waiting')
    expect(describeMergeOutcome(outcome)).toContain(`the pull request head branch is ${lone}, not ${BRANCH}`)
    expect(waiting.state.merged).toEqual([])
  })

  test('a single-Issue run with factory mode off reads ready to merge, and its release pull request reads never', async () => {
    const lone = 'task/issue-7'
    const off = fakeDeps({ readFactoryMode: () => false, readReading: () => reading({ branch: lone }) })
    expect(await stepMerge(off.deps, '', { id: '7' }, 77, lone)).toEqual({ kind: 'ready_to_merge', head: HEAD })
    const release = fakeDeps({
      isReleasePr: () => true,
      readReading: () => reading({ branch: 'changeset-release/main', author: 'release-bot' }),
      readPublishedHead: () => null
    })
    expect((await stepMerge(release.deps, '', { id: '7' }, 77, lone)).kind).toBe('never')
    expect(off.state.merged).toEqual([])
    expect(release.state.merged).toEqual([])
  })

  test('a head that moved on the remote after the read is never merged', async () => {
    const { deps, state } = fakeDeps({ readPublishedHead: () => MOVED })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome.kind).toBe('waiting')
    expect(state.merged).toEqual([])
    expect(state.writes).toEqual([])
  })

  test('factory mode off shows ready to merge and writes nothing', async () => {
    const { deps, state } = fakeDeps({ readFactoryMode: () => false })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'ready_to_merge', head: HEAD })
    expect(describeMergeOutcome(outcome)).toContain('ready to merge')
    expect(state.merged).toEqual([])
    expect(state.writes).toEqual([])
  })

  test('the release pull request is never merged', async () => {
    const { deps, state } = fakeDeps({
      isReleasePr: () => true,
      readReading: () => reading({ branch: 'changeset-release/main', author: 'release-bot' }),
      readPublishedHead: () => null
    })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome.kind).toBe('never')
    expect(state.merged).toEqual([])
  })

  test('an unreadable pull request or remote waits instead of merging', async () => {
    const unreadable = fakeDeps({ readReading: () => null })
    expect((await stepMerge(unreadable.deps, 'plan', { id: '5' }, 77)).kind).toBe('waiting')
    const noRemote = fakeDeps({ readPublishedHead: () => null })
    expect((await stepMerge(noRemote.deps, 'plan', { id: '5' }, 77)).kind).toBe('waiting')
    expect(unreadable.state.merged).toEqual([])
    expect(noRemote.state.merged).toEqual([])
  })

  test('a merge the code host refuses is reported and not recorded as a write', async () => {
    const { deps, state } = fakeDeps({
      merge: async () => {
        throw new Error('head branch was modified')
      }
    })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'refused', message: 'head branch was modified' })
    expect(state.writes).toEqual([])
  })
})

describe('factory mode source', () => {
  const b64 = (config: unknown) => Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')

  test('is read from the default branch configuration only', () => {
    expect(defaultMergeStepDeps(repo, () => b64({ factoryMode: true }), NO_PERSONAL_FILE).readFactoryMode()).toBe(true)
  })

  test('a key set only in the working tree reads off: the default branch decides', () => {
    // The working tree's configuration is never read by the step; the trust anchor says nothing.
    expect(defaultMergeStepDeps(repo, () => b64({ principals: PRINCIPALS }), NO_PERSONAL_FILE).readFactoryMode()).toBe(
      false
    )
  })

  test('an unreadable default branch configuration reads off', () => {
    expect(
      defaultMergeStepDeps(
        repo,
        () => {
          throw new Error('forge down')
        },
        NO_PERSONAL_FILE
      ).readFactoryMode()
    ).toBe(false)
  })

  test('the default policy, published branch and last base read address the merge repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-policy-gh-'))
    const savedPath = process.env.PATH
    const revision = 'c'.repeat(40)
    const content = b64({ factoryMode: true, principals: PRINCIPALS })
    // The live tip of the base branch, which the pull request's own `base.sha` can lag.
    const binding = JSON.stringify({
      data: {
        repository: {
          object: { oid: revision, text: '{"factoryMode":true}' },
          pullRequest: { baseRefName: 'main', baseRef: { target: { oid: MOVED } } }
        }
      }
    })
    try {
      const gh = join(dir, 'gh')
      writeFileSync(
        gh,
        `#!/bin/sh\ncase "$4" in\n` +
          `repos/acme/widgets/contents/vinaya.config.json) if [ "$6" = .content ]; then printf '%s' '${content}'; ` +
          `else printf '%s\\t%s' '${revision}' '${content}'; fi ;;\n` +
          `repos/acme/widgets/git/ref/heads/task/plan/5) printf '%s' '${HEAD}' ;;\n` +
          `graphql) case "$*" in *owner=acme*repo=widgets*pr=77*) printf '%s' '${binding}' ;; *) exit 1 ;; esac ;;\n` +
          '*) exit 1 ;;\nesac\n'
      )
      chmodSync(gh, 0o755)
      process.env.PATH = `${dir}:${savedPath}`
      const deps = defaultMergeStepDeps(repo, undefined, NO_PERSONAL_FILE)
      expect(deps.readFactoryMode()).toBe(true)
      expect(deps.readPolicyRevision?.()).toBe(revision)
      expect(deps.readPrincipals()).toEqual(PRINCIPALS)
      expect(deps.readPublishedHead(BRANCH)).toBe(HEAD)
      expect(deps.readPrBase?.(77)).toEqual({ ref: 'main', oid: MOVED })
      expect(deps.readMergeBinding?.(77)).toEqual({
        policy: revision,
        listed: false,
        base: { ref: 'main', oid: MOVED }
      })
    } finally {
      process.env.PATH = savedPath
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the guarded CI probe supplies the configuration, with no call to the code host', () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-probe-'))
    const cwd = process.cwd()
    const names = ['GITHUB_ACTIONS', 'GH_TOKEN', 'GITHUB_TOKEN', 'VINAYA_CI_CONFIG_PROBE_REF'] as const
    const saved = names.map((name) => [name, process.env[name]] as const)
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
      git('init', '-q')
      writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ factoryMode: true }))
      git('add', '.')
      git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'candidate')
      process.chdir(dir)
      Object.assign(process.env, {
        GITHUB_ACTIONS: 'true',
        GH_TOKEN: '',
        GITHUB_TOKEN: '',
        VINAYA_CI_CONFIG_PROBE_REF: 'HEAD'
      })
      expect(defaultMergeStepDeps(repo, undefined, NO_PERSONAL_FILE).readFactoryMode()).toBe(true)
    } finally {
      process.chdir(cwd)
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('stepMerge record failure', () => {
  test('a merge that landed stays merged when recording the forge write throws', async () => {
    const merged: number[] = []
    const deps: MergeStepDeps = {
      repo,
      readFactoryMode: () => true,
      readRequiredCheck: () => null,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading(),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr) => {
        merged.push(pr)
      },
      recordWrite: () => {
        throw new Error('log unavailable')
      }
    }
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'merged', head: HEAD, recordError: 'log unavailable' })
    expect(merged).toEqual([77])
    expect(describeMergeOutcome(outcome)).toContain('not recorded')
  })
})

describe('a red Principal Test plan wait names what the pull request waits for', () => {
  const WAIT = 'vinaya check principal-test-plan-wait'
  const RED = `required check ${WAIT} is completed failure`
  const body = (principal: string, record: LiveRecordEntry[] = []) =>
    withLiveRecord(`Closes #1\n\n## Test Plan\n\n${principal}\n`, record)
  const OPEN_BODY = body(
    '- [ ] **[principal]** open the page\n- [ ] **[principal]** After merge: watch the release\n- [x] **[principal]** read it',
    [
      { command: 'bun test failed.test.ts', head: HEAD, outcome: 'failed', detail: 'exit 1' },
      { command: 'bun test older.test.ts', head: MOVED, outcome: 'passed', passCount: 3 }
    ]
  )
  const waiting = (name: string, text: string) =>
    decideMerge(
      input({}, withChecks([required, checkRun(name, { conclusion: 'FAILURE' })], [], { body: text })) as MergeInput
    )
  const line = (name: string, text: string) => waitingReasons(waiting(name, text)).find((r) => r.includes(name))

  test('an unticked principal item, an unticked live line and a live line of another head are each named', () => {
    const reason = line(WAIT, OPEN_BODY) as string
    expect(reason.startsWith(RED)).toBe(true)
    expect(reason).toContain('unticked [principal] open the page')
    expect(reason).toContain('unticked [live] `bun test failed.test.ts`')
    expect(reason).toContain(
      `[live] \`bun test older.test.ts\` was recorded at head ${MOVED}, not the current head ${HEAD}`
    )
    expect(reason).not.toContain('After merge')
    expect(reason).not.toContain('read it')
  })

  test('a body with no open item and any other red check keep the text', () => {
    expect(line(WAIT, body('- [ ] **[principal]** After merge: watch the release'))).toBe(RED)
    expect(line(WAIT, '')).toBe(RED)
    expect(line('unit', OPEN_BODY)).toBe('required check unit is completed failure')
  })

  test('the pull request is read with one request, and the work left for a run is unchanged', () => {
    let requests = 0
    const read = readMergeReading(
      repo,
      77,
      PRINCIPALS,
      () => {
        requests += 1
        return JSON.stringify({ number: 77, headRefName: BRANCH, headRefOid: HEAD, comments: [], body: OPEN_BODY })
      },
      () => [],
      () => ({ head: HEAD, runs: [], statuses: [] })
    )
    expect(requests).toBe(1)
    expect(read?.body).toBe(OPEN_BODY)
    const work = (text: string) => {
      const decision = waiting(WAIT, text)
      return decision.kind === 'waiting' ? decision.work : undefined
    }
    expect(work(OPEN_BODY)).toEqual(work(''))
  })
})

describe('readMergeReading from a pull request payload', () => {
  const check = (name: string) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    startedAt: '2026-01-01T00:00:00Z'
  })
  const comment = (body: string, login = 'daniboomerang') => ({ body, author: { login } })
  const payload = (over: Record<string, unknown> = {}, comments: unknown[] = []) =>
    JSON.stringify({
      number: 77,
      headRefName: BRANCH,
      headRefOid: HEAD,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      author: { login: 'daniboomerang' },
      statusCheckRollup: [check('unit')],
      comments,
      ...over
    })
  const verdicts = [
    comment(`VERDICT: APPROVE\n\nJudged head: ${HEAD}`),
    comment(`VERDICT: PASS\n\nJudged head: ${HEAD}`)
  ]
  const read = (raw: string, checks: MergeReading['checks'] | null = { head: HEAD, runs: [], statuses: [] }) =>
    readMergeReading(
      repo,
      77,
      PRINCIPALS,
      () => raw,
      () => [],
      () => checks
    )

  test('an unreadable rollup leaves the reading null', () => {
    expect(read(payload({}, verdicts), null)).toBeNull()
  })

  test('keeps the workflow runs the head read returned', () => {
    const runs = [workflowRun()]
    const result = readMergeReading(
      repo,
      77,
      PRINCIPALS,
      () => payload({}, verdicts),
      () => runs,
      () => ({ head: HEAD, runs: [], statuses: [] })
    )
    expect(result?.workflowRuns).toEqual(runs)
  })

  test('maps head, branch, author, mergeable state and verdicts from the payload', () => {
    const result = read(payload({}, verdicts))
    expect(result).toMatchObject({
      number: 77,
      branch: BRANCH,
      author: 'daniboomerang',
      head: HEAD,
      mergeable: 'MERGEABLE',
      mergeState: 'CLEAN',
      unconsumedSendBack: false,
      rulingAfterPublication: false
    })
    expect(result?.facts).toMatchObject({ codeReview: 'APPROVE', security: 'PASS' })
  })

  test('a verdict on an older head is not an approval of this head', () => {
    const stale = [
      comment(`VERDICT: APPROVE\n\nJudged head: ${MOVED}`),
      comment(`VERDICT: PASS\n\nJudged head: ${MOVED}`)
    ]
    expect(read(payload({}, stale))?.facts).toMatchObject({ codeReview: null, security: null })
  })

  test('a send-back ruling after the verdicts is unconsumed and follows the publication', () => {
    const sendBack = comment(`${principalRulingMarker(77, 1, 'send-back')}\nredo it`)
    const result = read(payload({}, [...verdicts, sendBack]))
    expect(result?.unconsumedSendBack).toBe(true)
    expect(result?.rulingAfterPublication).toBe(true)
  })

  test('an absent mergeable word reads unknown and an unparseable payload reads null', () => {
    const result = read(payload({ mergeable: undefined, mergeStateStatus: undefined }, verdicts))
    expect(result).toMatchObject({ mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' })
    expect(read('not json')).toBeNull()
  })
})

describe('readMergeReading binds verdicts by own patch', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  const commitFile = (cwd: string, file: string, content: string, message: string): string => {
    writeFileSync(join(cwd, file), content)
    git(cwd, 'add', file)
    git(cwd, 'commit', '-q', '-m', message)
    return git(cwd, 'rev-parse', 'HEAD')
  }

  /** A scratch repository: a judged task head, a merge of the default branch on top of it, and a task commit on top of that. */
  function scratch(): { cwd: string; judged: string; merged: string; changed: string } {
    const cwd = mkdtempSync(join(tmpdir(), 'batch-merge-patch-'))
    git(cwd, 'init', '-q', '-b', 'main')
    commitFile(cwd, 'base.txt', 'one\ntwo\nthree\n', 'base')
    git(cwd, 'checkout', '-q', '-b', 'task')
    const judged = commitFile(cwd, 'task.txt', 'task line\n', 'task change')
    git(cwd, 'checkout', '-q', 'main')
    commitFile(cwd, 'other.txt', 'main line\n', 'main moves')
    git(cwd, 'checkout', '-q', 'task')
    git(cwd, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    const merged = git(cwd, 'rev-parse', 'HEAD')
    const changed = commitFile(cwd, 'task.txt', 'task line\nsecond task line\n', 'more task change')
    return { cwd, judged, merged, changed }
  }

  const check = {
    __typename: 'CheckRun',
    name: 'unit',
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    startedAt: '2026-01-01T00:00:00Z'
  }
  const verdictsOn = (sha: string) => [
    { body: `VERDICT: APPROVE\n\nJudged head: ${sha}`, author: { login: 'daniboomerang' } },
    { body: `VERDICT: PASS\n\nJudged head: ${sha}`, author: { login: 'daniboomerang' } }
  ]
  const readOn = (
    head: string,
    judged: string,
    ownPatchId: (baseRef: string, sha: string) => string | null,
    over: Record<string, unknown> = {}
  ) =>
    readMergeReading(
      repo,
      77,
      PRINCIPALS,
      () =>
        JSON.stringify({
          number: 77,
          headRefName: BRANCH,
          baseRefName: 'main',
          headRefOid: head,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          author: { login: 'daniboomerang' },
          statusCheckRollup: [check],
          comments: verdictsOn(judged),
          ...over
        }),
      () => [],
      () => ({ head, runs: [], statuses: [] }),
      ownPatchId
    )

  test('a head that only merges the default branch keeps the verdicts of the judged head (O1)', () => {
    const { cwd, judged, merged } = scratch()
    try {
      const ids: string[] = []
      const result = readOn(merged, judged, (baseRef, sha) => {
        ids.push(baseRef)
        return ownPatchIdAt(baseRef, sha, { cwd })
      })
      expect(result?.facts).toMatchObject({ codeReview: 'APPROVE', security: 'PASS' })
      expect(ids.every((id) => id === 'main')).toBe(true)
      const input = {
        reading: { ...(result as MergeReading), facts: { ...(result as MergeReading).facts, gate: 'green' as const } },
        publishedHead: merged,
        expectedBranch: BRANCH,
        factoryMode: true,
        requiredCheck: null,
        branchChecks: { names: [] },
        isReleasePr: false,
        now: Date.now()
      }
      expect(mergeBlockers(input).filter((reason) => /code review|security review/.test(reason))).toEqual([])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  test('a head that adds a task commit on top of the judged head waits on both verdicts (O2)', () => {
    const { cwd, judged, changed } = scratch()
    try {
      const result = readOn(changed, judged, (baseRef, sha) => ownPatchIdAt(baseRef, sha, { cwd }))
      expect(result?.facts).toMatchObject({ codeReview: null, security: null })
      const reasons = mergeBlockers({
        reading: result as MergeReading,
        publishedHead: changed,
        expectedBranch: BRANCH,
        factoryMode: true,
        requiredCheck: null,
        branchChecks: { names: [] },
        isReleasePr: false,
        now: Date.now()
      })
      expect(reasons).toContain('no code review approval on the head (none)')
      expect(reasons).toContain('no security review pass on the head (none)')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  test('a patch identity that cannot be read for either head counts no verdict (O3)', () => {
    const { cwd, judged, merged } = scratch()
    try {
      const real = (baseRef: string, sha: string) => ownPatchIdAt(baseRef, sha, { cwd })
      const noJudged = readOn(merged, judged, (baseRef, sha) => (sha === judged ? null : real(baseRef, sha)))
      const noHead = readOn(merged, judged, (baseRef, sha) => (sha === merged ? null : real(baseRef, sha)))
      const noBase = readOn(merged, judged, real, { baseRefName: undefined })
      for (const result of [noJudged, noHead, noBase]) {
        expect(result?.facts).toMatchObject({ codeReview: null, security: null })
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  test('an exact judged head never reads a patch identity', () => {
    const { cwd, merged } = scratch()
    try {
      let reads = 0
      const result = readOn(merged, merged, () => {
        reads++
        return null
      })
      expect(result?.facts).toMatchObject({ codeReview: 'APPROVE', security: 'PASS' })
      expect(reads).toBe(0)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})

describe('fetchMergeChecks', () => {
  const page = (nodes: unknown[], next: string | null) =>
    JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            commits: {
              nodes: [
                {
                  commit: {
                    oid: HEAD,
                    statusCheckRollup: {
                      contexts: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes }
                    }
                  }
                }
              ]
            }
          }
        }
      }
    })
  const node = (name: string, over: Record<string, unknown> = {}) => ({
    __typename: 'CheckRun',
    name,
    status: 'completed',
    conclusion: 'success',
    startedAt: '2026-01-01T00:00:00Z',
    isRequired: false,
    steps: { totalCount: 3 },
    checkSuite: { databaseId: 7 },
    ...over
  })

  test('reads every page with the required flag, step count and check suite', () => {
    const argsSeen: string[][] = []
    const pages = [
      page(
        [
          node('a', { isRequired: true }),
          { __typename: 'StatusContext', context: 'ext', state: 'pending', isRequired: false }
        ],
        'c1'
      ),
      page([node('b', { conclusion: 'cancelled', steps: { totalCount: 0 } })], null)
    ]
    const result = fetchMergeChecks(repo, 77, (args) => {
      argsSeen.push(args)
      return pages[argsSeen.length - 1] ?? ''
    })
    expect(result?.head).toBe(HEAD)
    expect(
      result?.runs.map((run) => [run.name, run.required, run.stepCount, run.checkSuiteId, run.conclusion])
    ).toEqual([
      ['a', true, 3, 7, 'SUCCESS'],
      ['b', false, 0, 7, 'CANCELLED']
    ])
    expect(result?.statuses).toEqual([{ context: 'ext', required: false, state: 'PENDING' }])
    expect(argsSeen[1]).toContain('after=c1')
    expect(argsSeen[0]?.join(' ')).toContain('isRequired(pullRequestNumber: $pr)')
  })

  test('a failed, unparseable or incomplete read is null', () => {
    expect(
      fetchMergeChecks(repo, 77, () => {
        throw new Error('gh down')
      })
    ).toBeNull()
    expect(fetchMergeChecks(repo, 77, () => 'not json')).toBeNull()
    expect(fetchMergeChecks(repo, 77, () => page([node('a', { isRequired: null })], null))).toBeNull()
    expect(fetchMergeChecks(repo, 77, () => page([node('a', { steps: null })], null))).toBeNull()
    expect(fetchMergeChecks(repo, 77, () => page([{ __typename: 'Other' }], null))).toBeNull()
    expect(fetchMergeChecks(repo, 77, () => page([node('a')], 'again'))).toBeNull()
    expect(fetchMergeChecks(repo, 0, () => page([], null))).toBeNull()
  })
})

describe('default release pull request check', () => {
  const b64 = (config: unknown) => Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')
  const deps = defaultMergeStepDeps(repo, () => b64({ releaseActor: 'release-owner' }), NO_PERSONAL_FILE)

  test('needs the release branch and the configured release actor', () => {
    expect(deps.isReleasePr('changeset-release/main', 'release-owner')).toBe(true)
    expect(deps.isReleasePr('changeset-release/main', 'someone-else')).toBe(false)
    expect(deps.isReleasePr(BRANCH, 'release-owner')).toBe(false)
  })
})

describe('the work a run has left on a pull request that waits', () => {
  const approvedFacts = reading().facts
  const work = (over: Partial<MergeReading> = {}, factoryMode = true) => {
    const decision = decideMerge(input({ factoryMode }, over))
    if (decision.kind !== 'waiting') throw new Error(`expected waiting, got ${decision.kind}`)
    return decision.work
  }
  const unreviewed = { facts: { ...approvedFacts, codeReview: null } }
  const unsettled = { mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' }
  const conflicting = { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }
  const red = withChecks([checkRun('unit', { conclusion: 'FAILURE' })])
  const running = withChecks([checkRun('unit', { status: 'IN_PROGRESS', conclusion: null })])
  const sentBack = { unconsumedSendBack: true }

  test('an unfinished review, an unanswered send-back, a conflict and red checks each name their work', () => {
    expect(work(unreviewed)).toMatchObject({ kind: 'left', reason: expect.stringContaining('review') })
    expect(work({ facts: { ...approvedFacts, security: 'FAIL' } })).toMatchObject({ kind: 'left' })
    expect(work({ facts: { ...approvedFacts, gate: null } })).toMatchObject({ kind: 'left' })
    expect(work(sentBack)).toMatchObject({ kind: 'left', reason: expect.stringContaining('send-back') })
    expect(work(conflicting)).toMatchObject({ kind: 'left', reason: expect.stringContaining('conflicts') })
    expect(work(red)).toMatchObject({ kind: 'left', reason: expect.stringContaining('red') })
  })

  test('an unfinished review is work also while checks run', () => {
    expect(work({ ...unreviewed, ...running })).toMatchObject({
      kind: 'left',
      reason: expect.stringContaining('review')
    })
  })

  test('running checks on an approved head leave nothing, and so do a pending required status and a running workflow', () => {
    expect(work(running)).toEqual({ kind: 'none' })
    expect(work(withChecks([checkRun('unit')], [{ context: 'ext', required: true, state: 'PENDING' }]))).toEqual({
      kind: 'none'
    })
    const pendingWorkflow = workflowRun({ status: 'in_progress', conclusion: null })
    expect(
      work(withChecks([checkRun('unit', { conclusion: 'FAILURE' })], [], { workflowRuns: [pendingWorkflow] }))
    ).toEqual({ kind: 'none' })
  })

  test('a head red only on its body checks leaves nothing, and a check the merge tolerates is not red', () => {
    const body = checkRun('principal test plan', { conclusion: 'FAILURE', checkSuiteId: 300 })
    const bodyRun = workflowRun({
      id: 3,
      name: 'Vinaya Body Checks',
      path: BODY_CHECKS_WORKFLOW_PATH,
      workflow_id: 33,
      check_suite_id: 300
    })
    expect(work(withChecks([checkRun('unit'), body], [], { workflowRuns: [bodyRun] }))).toEqual({ kind: 'none' })
    expect(work(withChecks([required, neverStarted], [], { mergeState: 'BLOCKED' }))).toEqual({ kind: 'none' })
    // A failure of any other check is red, beside a body check that failed.
    expect(
      work(withChecks([checkRun('unit', { conclusion: 'FAILURE' }), body], [], { workflowRuns: [bodyRun] }))
    ).toMatchObject({ kind: 'left' })
  })

  test('a failed required commit status and a failed workflow run are red', () => {
    const status = { context: 'ext', required: true, state: 'FAILURE' }
    expect(work(withChecks([checkRun('unit')], [status]))).toMatchObject({ kind: 'left' })
    expect(work(withChecks([required], [], { workflowRuns: [workflowRun()] }))).toMatchObject({ kind: 'left' })
  })

  test('a head the code host has not settled, or a reading that does not match the published head, cannot tell', () => {
    expect(work(unsettled)).toEqual({ kind: 'unknown' })
    expect(work({ workflowRuns: null })).toEqual({ kind: 'unknown' })
    expect(work({ head: MOVED })).toEqual({ kind: 'unknown' })
    expect(work({ facts: { ...approvedFacts, head: MOVED, codeReview: null } })).toEqual({ kind: 'unknown' })
    expect(work({ checks: { head: MOVED, runs: [checkRun('unit')], statuses: [] } })).toEqual({ kind: 'unknown' })
    expect(work({ branch: 'task/plan/6' })).toEqual({ kind: 'unknown' })
    expect(work({ rulingAfterPublication: true })).toEqual({ kind: 'unknown' })
  })

  test('with two cases at once the earlier in the order wins, either way round', () => {
    const order: [Partial<MergeReading>, Partial<MergeReading>, string][] = [
      [unreviewed, sentBack, 'review'],
      [unreviewed, conflicting, 'review'],
      [unreviewed, red, 'review'],
      [unreviewed, unsettled, 'review'],
      [sentBack, conflicting, 'send-back'],
      [sentBack, red, 'send-back'],
      [conflicting, red, 'conflicts'],
      [red, unsettled, 'red']
    ]
    for (const [first, second, reason] of order) {
      for (const merged of [
        { ...first, ...second },
        { ...second, ...first }
      ]) {
        expect(work(merged)).toMatchObject({ kind: 'left', reason: expect.stringContaining(reason) })
      }
    }
    // A reading that cannot be tied to the published head says nothing about review or checks.
    expect(work({ ...unreviewed, head: MOVED })).toEqual({ kind: 'unknown' })
    expect(work({ ...running, ...unsettled })).toEqual({ kind: 'unknown' })
  })

  test('the answer is the same whether factory mode is on or off, and a merge or a ready decision carries none', () => {
    expect(work(red, false)).toMatchObject({ kind: 'left' })
    expect(decideMerge(input())).not.toHaveProperty('work')
    expect(decideMerge(input({ factoryMode: false }))).toEqual({ kind: 'ready_to_merge', head: HEAD })
    expect(decideMerge(input({ isReleasePr: true }))).not.toHaveProperty('work')
  })

  test('an unreadable pull request or remote cannot tell', async () => {
    const base: MergeStepDeps = {
      repo,
      readFactoryMode: () => true,
      readRequiredCheck: () => null,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading(),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async () => {},
      recordWrite: () => {}
    }
    expect(await stepMerge({ ...base, readReading: () => null }, 'plan', { id: '5' }, 77)).toMatchObject({
      kind: 'waiting',
      work: { kind: 'unknown' }
    })
    expect(await stepMerge({ ...base, readPublishedHead: () => null }, 'plan', { id: '5' }, 77)).toMatchObject({
      kind: 'waiting',
      work: { kind: 'unknown' }
    })
  })
})

describe('a blocked pull request names what blocks it, as far as the checks show', () => {
  const MERGE_STATE = 'the code host reports MERGEABLE and BLOCKED, not MERGEABLE and CLEAN or UNSTABLE'
  const NOTHING = "no check explains the block; a person has to look at the repository's rules"
  const restarted = checkRun('unit', { checkSuiteId: 100, startedAt: '2026-01-03T00:00:00Z' })
  const cancelled = checkRun('unit', {
    conclusion: 'CANCELLED',
    checkSuiteId: 200,
    startedAt: '2026-01-02T00:00:00Z'
  })
  const workflowRuns = [workflowRun({ id: 4242, check_suite_id: 200, conclusion: 'success' })]
  const blocked = (runs: MergeCheckRun[], over: Partial<MergeReading> = {}) =>
    withChecks(runs, [], { mergeState: 'BLOCKED', workflowRuns, ...over })
  const decide = (over: Partial<MergeReading>) => {
    const decision = decideMerge(input({}, over))
    if (decision.kind !== 'waiting') throw new Error(`expected waiting, got ${decision.kind}`)
    return decision
  }
  const named = (state: string) => `required check unit is ${state} in newest workflow run 4242`
  const waiting = (...reasons: string[]) => ({
    kind: 'waiting' as const,
    reasons,
    work: { kind: 'none' as const },
    notice: { head: HEAD, unfinished: false }
  })

  test('a cancelled run beside a run that was started again and passed is named with its workflow run', () => {
    expect(decide(blocked([restarted, cancelled]))).toEqual(waiting(MERGE_STATE, named('cancelled')))
  })

  test('a run still going is named as well', () => {
    const going = { ...cancelled, status: 'IN_PROGRESS', conclusion: null }
    expect(decide(blocked([restarted, going]))).toEqual({
      ...waiting(MERGE_STATE, named('in_progress')),
      notice: { head: HEAD, unfinished: true }
    })
  })

  test('a suite with no workflow run in the list names the check and its state alone', () => {
    expect(decide(blocked([restarted, cancelled], { workflowRuns: [] }))).toEqual(
      waiting(MERGE_STATE, 'required check unit also has a run in another check suite that is cancelled')
    )
  })

  test('a check that is not required is not named', () => {
    const runs = [
      { ...restarted, required: false },
      { ...cancelled, required: false }
    ]
    expect(decide(blocked(runs))).toEqual(waiting(MERGE_STATE, NOTHING))
  })

  test('blocked with nothing to name says that no check explains it', () => {
    const passedElsewhere = { ...cancelled, conclusion: 'SUCCESS' }
    expect(decide(blocked([restarted, passedElsewhere]))).toEqual(waiting(MERGE_STATE, NOTHING))
  })

  test('with another blocker the newest run is still named while the host reports mergeable and blocked', () => {
    const sentBack = decide(blocked([restarted, cancelled], { unconsumedSendBack: true }))
    expect(sentBack.reasons).toEqual([MERGE_STATE, 'a send-back ruling is not consumed yet', named('cancelled')])
    expect(sentBack.work).toEqual({ kind: 'left', reason: 'a send-back ruling has no answer' })
    expect(decide(blocked([restarted, cancelled], { mergeable: 'CONFLICTING' })).reasons).toEqual([
      'the code host reports CONFLICTING and BLOCKED, not MERGEABLE and CLEAN or UNSTABLE'
    ])
  })

  test('a clean pull request carries no words and merges', () => {
    const over = blocked([restarted, cancelled], { mergeState: 'CLEAN' })
    expect(decideMerge(input({}, over))).toEqual({ kind: 'merge', head: HEAD })
  })
})

// The one pair the configuration schema accepts.
const NAMED = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
const namedRun = (over: Partial<RestWorkflowRun> = {}) =>
  workflowRun({
    id: 5,
    name: 'CI',
    path: NAMED.workflow,
    workflow_id: 5,
    check_suite_id: 500,
    conclusion: 'success',
    ...over
  })
const namedCheck = (over: Partial<MergeCheckRun> = {}) =>
  checkRun(NAMED.check, { required: false, checkSuiteId: 500, ...over })
const namedReading = (
  checks: MergeCheckRun[] = [namedCheck()],
  workflowRuns: RestWorkflowRun[] | null = [namedRun()]
) => reading(withChecks([checkRun('unit'), ...checks], [], { workflowRuns }))

describe('named required check', () => {
  const decide = (of: MergeReading, requiredCheck: MergeInput['requiredCheck'] = NAMED) =>
    decideMerge(input({ requiredCheck }, of))
  const waitsAs = (of: MergeReading, state: string) =>
    expect(waitingReasons(decide(of))).toContain(`the required check ${NAMED.check} of ${NAMED.workflow} is ${state}`)

  test('merges when it succeeded', () => {
    expect(decide(namedReading())).toEqual({ kind: 'merge', head: HEAD })
  })

  test('waits when it is missing', () => waitsAs(namedReading([]), 'missing'))

  const notPassing: [string, Partial<MergeCheckRun>, string][] = [
    ['queued', { status: 'QUEUED', conclusion: null, stepCount: 0 }, 'queued'],
    ['running', { status: 'IN_PROGRESS', conclusion: null }, 'running'],
    ['skipped', { conclusion: 'SKIPPED', stepCount: 0 }, 'skipped'],
    ['neutral', { conclusion: 'NEUTRAL' }, 'neutral'],
    ['cancelled before a step', { conclusion: 'CANCELLED', stepCount: 0 }, 'cancelled'],
    ['failed', { conclusion: 'FAILURE' }, 'failed']
  ]
  for (const [name, over, state] of notPassing) {
    test(`waits when it is ${name}`, () => waitsAs(namedReading([namedCheck(over)]), state))
  }

  test('a success read for another head does not count', () => {
    const of = namedReading()
    waitsAs({ ...of, checks: { ...of.checks, head: MOVED } }, 'missing')
  })

  test('a success of another workflow under the same name does not count', () => {
    const other = namedCheck({ checkSuiteId: 200 })
    waitsAs(namedReading([other], [namedRun(), workflowRun({ conclusion: 'success' })]), 'missing')
  })

  test('a success of an older run of the workflow does not count', () => {
    const newer = namedRun({ id: 6, check_suite_id: 600, run_started_at: '2026-01-02T00:00:00Z' })
    waitsAs(namedReading([namedCheck()], [namedRun(), newer]), 'missing')
  })

  test('a success while its run is running again does not count', () => {
    waitsAs(namedReading([namedCheck()], [namedRun({ status: 'in_progress', conclusion: null })]), 'running')
  })

  test('waits when the configuration cannot be read', () => {
    expect(waitingReasons(decide(namedReading(), { unreadable: 'forge down' })).join(' ')).toContain('forge down')
  })

  test('merges as before when no check is named', () => {
    expect(decide(namedReading([]), null)).toEqual({ kind: 'merge', head: HEAD })
  })
})

describe('default merge step asks for the check', () => {
  const step = (config: Record<string, unknown>, of: MergeReading) => {
    const reads = { config: 0 }
    const merged: number[] = []
    const deps: MergeStepDeps = {
      ...defaultMergeStepDeps(
        repo,
        () => {
          reads.config += 1
          return Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')
        },
        NO_PERSONAL_FILE
      ),
      readPrincipals: () => PRINCIPALS,
      readReading: () => of,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr) => {
        merged.push(pr)
      },
      recordWrite: () => {}
    }
    return { deps, reads, merged }
  }
  const running = namedReading([namedCheck({ status: 'IN_PROGRESS', conclusion: null })])

  test('does not merge while it runs, reading the configuration once', async () => {
    const { deps, reads, merged } = step({ factoryMode: true, prePush: { requiredCi: NAMED } }, running)
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(describeMergeOutcome(outcome)).toContain('Vinaya CI of .github/workflows/ci.yml is running')
    expect(outcome).not.toHaveProperty('checksGreen')
    expect(merged).toEqual([])
    expect(reads.config).toBe(1)
  })

  test('with factory mode off it does not say ready to merge', async () => {
    const { deps } = step({ prePush: { requiredCi: NAMED } }, running)
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome.kind).toBe('waiting')
    expect(describeMergeOutcome(outcome)).not.toContain('ready to merge')
  })

  test('a missing check leaves the run no work', async () => {
    const { deps } = step({ factoryMode: true, prePush: { requiredCi: NAMED } }, namedReading([]))
    expect(await stepMerge(deps, 'plan', { id: '5' }, 77)).toMatchObject({ kind: 'waiting', work: { kind: 'none' } })
  })

  test('a status read asks for the check too', () => {
    const { deps } = step({ prePush: { requiredCi: NAMED } }, running)
    expect(inspectMerge(deps, 'plan', { id: '5' }, 77, false).kind).toBe('waiting')
  })

  const unusable: [string, string][] = [
    ['does not satisfy the schema', JSON.stringify({ prePush: { requiredCi: { ...NAMED, check: 'Other CI' } } })],
    ['is not JSON', '{ not json']
  ]
  for (const [name, content] of unusable) {
    test(`a configuration that ${name} never reads ready to merge`, async () => {
      const { deps } = step({}, running)
      const real = defaultMergeStepDeps(repo, () => Buffer.from(content, 'utf-8').toString('base64'), NO_PERSONAL_FILE)
      const outcome = await stepMerge(
        { ...deps, readFactoryMode: real.readFactoryMode, readRequiredCheck: real.readRequiredCheck },
        'plan',
        { id: '5' },
        77
      )
      expect(outcome.kind).toBe('waiting')
      expect(describeMergeOutcome(outcome)).toContain('cannot be used')
    })
  }

  test('a default branch with no configuration file names no check', () => {
    const absent = defaultMergeStepDeps(
      repo,
      () => {
        throw new Error('HTTP 404: Not Found')
      },
      NO_PERSONAL_FILE
    )
    expect(absent.readRequiredCheck()).toBeNull()
  })
})

describe('merge after a draft', () => {
  const READY_AT = '2026-01-02T00:00:00Z'
  const skipped = (over: Partial<MergeCheckRun> = {}) =>
    checkRun('conformance', { required: false, conclusion: 'SKIPPED', stepCount: 0, checkSuiteId: 300, ...over })
  const afterDraft = (
    runs: MergeCheckRun[],
    readyForReview: MergeChecks['readyForReview'] = { at: READY_AT }
  ): Partial<MergeReading> => ({
    checks: { head: HEAD, runs: [checkRun('unit'), ...runs], statuses: [], readyForReview }
  })
  const reasons = (over: Partial<MergeReading>) => waitingReasons(decideMerge(input({}, over))).join(' ')
  const newRun = (conclusion: string) =>
    skipped({ conclusion, stepCount: 3, checkSuiteId: 301, startedAt: '2026-01-02T00:01:00Z' })

  test('merge after a draft: a check skipped before ready makes the step wait and name it, required or not', () => {
    for (const required of [false, true]) {
      const said = reasons(afterDraft([skipped({ required })]))
      expect(said).toContain('check conformance was skipped while the pull request was a draft')
    }
  })

  test('merge after a draft: waiting for the new run is not work that needs the run to go on', () => {
    const decision = decideMerge(input({}, afterDraft([skipped()])))
    expect(decision).toMatchObject({ kind: 'waiting', work: { kind: 'none' } })
  })

  test('merge after a draft: a green new run merges and a red one does not', () => {
    expect(decideMerge(input({}, afterDraft([skipped(), newRun('SUCCESS')])))).toMatchObject({ kind: 'merge' })
    expect(reasons(afterDraft([skipped(), newRun('FAILURE')]))).toContain('check conformance is completed failure')
  })

  test('merge after a draft: a moment that cannot be read waits', () => {
    expect(reasons(afterDraft([skipped()], 'unreadable'))).toContain('could not be read; read again next tick')
  })

  test('merge after a draft: with no change to ready, a skipped check reads as before', () => {
    const never = input({}, { checks: { head: HEAD, runs: [checkRun('unit'), skipped()], statuses: [] } })
    expect(decideMerge(never).kind).toBe('merge')
    expect(mergeBlockers(never)).toEqual([])
  })

  test('merge after a draft: the one checks query asks for the change to ready and keeps its moment', () => {
    const seen: string[][] = []
    const answer = (timeline: unknown) =>
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              ...(timeline === undefined ? {} : { timelineItems: timeline }),
              commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: null } }] }
            }
          }
        }
      })
    const read = (timeline: unknown) =>
      fetchMergeChecks(repo, 77, (args) => {
        seen.push(args)
        return answer(timeline)
      })?.readyForReview
    expect(read({ nodes: [{ createdAt: READY_AT }] })).toEqual({ at: READY_AT })
    expect(read({ nodes: [] })).toBeUndefined()
    expect(read(undefined)).toBe('unreadable')
    expect(seen).toHaveLength(3)
    expect(seen[0]?.join(' ')).toContain('READY_FOR_REVIEW_EVENT')
  })

  test('merge after a draft: a draft with every check green is not merged', () => {
    expect(reasons({ isDraft: true })).toContain('is a draft, which is never merged')
  })

  test('merge after a draft: a job of a run created before ready waits, however late the job is stamped', () => {
    const late = skipped({ startedAt: '2026-01-02T00:00:05Z', runCreatedAt: '2026-01-01T23:59:58Z' })
    expect(reasons(afterDraft([late]))).toContain('was skipped while the pull request was a draft')
  })

  test('merge after a draft: a check of a workflow that does not start on ready has no new run to wait for', () => {
    expect(decideMerge(input({}, afterDraft([skipped({ noNewRun: true })])))).toMatchObject({ kind: 'merge' })
  })
})

describe('the merge step on a paused computer', () => {
  function world() {
    const merged: number[] = []
    let pause: ReturnType<NonNullable<MergeStepDeps['hostPause']>> = null
    const deps: MergeStepDeps = {
      repo,
      hostPause: () => pause,
      readFactoryMode: () => true,
      readRequiredCheck: () => null,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading(),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr) => {
        merged.push(pr)
      },
      recordWrite: () => {}
    }
    const set = (next: typeof pause) => {
      pause = next
    }
    return { deps, merged, set }
  }
  const paused = {
    kind: 'paused' as const,
    pausedBy: 'ada',
    pausedAt: '2026-12-20T10:00:00.000Z',
    reason: 'disk is full'
  }

  test('a paused computer merges nothing, with a batch and without one, and merges after the lift', async () => {
    for (const [tranche, branch] of [
      ['plan', undefined],
      ['', BRANCH]
    ] as const) {
      const { deps, merged, set } = world()
      set(paused)
      const held = await stepMerge(deps, tranche, { id: '5' }, 77, branch)
      expect(held).toMatchObject({ kind: 'waiting', work: { kind: 'none' } })
      expect(describeMergeOutcome(held)).toContain('this computer is paused by ada')
      expect(merged).toEqual([])
      set(null)
      expect(await stepMerge(deps, tranche, { id: '5' }, 77, branch)).toEqual({ kind: 'merged', head: HEAD })
      expect(merged).toEqual([77])
    }
  })

  test('a paused computer whose pause appears after the reading still merges nothing', async () => {
    const { deps, merged, set } = world()
    const read = deps.readReading
    const outcome = await stepMerge(
      {
        ...deps,
        readReading: (...args) => {
          set(paused)
          return read(...args)
        }
      },
      'plan',
      { id: '5' },
      77
    )
    expect(outcome.kind).toBe('waiting')
    expect(merged).toEqual([])
  })
})

const MINUTE = 60_000

/** The merge step on whole readings with the real notice: only the clock, the comment and the question stand in. */
function noticeWorld(overrides: Partial<MergeStepDeps> = {}, failing: Partial<MergeWaitNoticeDeps> = {}) {
  const said = { now: 0, comments: [] as string[], asked: [] as string[], answered: [] as string[] }
  const deps: MergeStepDeps = {
    repo,
    readFactoryMode: () => true,
    readRequiredCheck: () => null,
    readBranchRequiredChecks: () => ({ names: [] }),
    readPrincipals: () => PRINCIPALS,
    readReading: () => reading(),
    readPublishedHead: () => HEAD,
    isReleasePr: () => false,
    merge: async () => {},
    recordWrite: () => {},
    notice: createMergeWaitNotice({
      now: () => said.now,
      findComment: () => 'absent',
      postComment: (_pr, marker, body) => {
        said.comments.push(`${marker}\n${body}`)
      },
      askPerson: (record) => {
        said.asked.push(record.spanId ?? '')
      },
      answerPerson: (record) => {
        said.answered.push(record.spanId)
      },
      log: () => {},
      ...failing
    }),
    ...overrides
  }
  /** One step now and one each minute, for `minutes` minutes. */
  const run = async (minutes: number, step: MergeStepDeps = deps) => {
    let outcome = await stepMerge(step, 'plan', { id: '5' }, 77)
    for (let minute = 0; minute < minutes; minute++) {
      said.now += MINUTE
      outcome = await stepMerge(step, 'plan', { id: '5' }, 77)
    }
    return outcome
  }
  return { deps, said, run }
}

// The wait check belongs to the body-checks workflow, whose failure is never red for the run.
const bodyRun = workflowRun({ name: 'Vinaya Body Checks', path: BODY_CHECKS_WORKFLOW_PATH, check_suite_id: 300 })
const openItem = (body = 'Closes #1\n\n## Test Plan\n\n- [ ] **[principal]** open the page\n') =>
  reading(
    withChecks(
      [required, checkRun('vinaya check principal-test-plan-wait', { conclusion: 'FAILURE', checkSuiteId: 300 })],
      [],
      { workflowRuns: [bodyRun], body }
    )
  )
const paused = () => ({ kind: 'paused' as const, pausedBy: 'ada', pausedAt: '2026-12-20T10:00:00.000Z' })

const oldRun = workflowRun({
  id: 9,
  check_suite_id: 900,
  run_started_at: '2026-01-03T00:00:00Z',
  conclusion: 'success'
})
const cancelledRun = workflowRun({ id: 10, check_suite_id: 1000, conclusion: 'cancelled', run_attempt: 1 })
const oldCheck = checkRun('unit', { checkSuiteId: 900, startedAt: oldRun.run_started_at })
const cancelledCheck = checkRun('unit', { checkSuiteId: 1000, conclusion: 'CANCELLED' })

function cancelledReading(over: Partial<MergeReading> = {}): MergeReading {
  return reading(
    withChecks([oldCheck, cancelledCheck], [], {
      workflowRuns: [oldRun, cancelledRun],
      mergeState: 'BLOCKED',
      ...over
    })
  )
}

function rerunWorld(current = cancelledReading(), overrides: Partial<MergeStepDeps> = {}) {
  const reruns: number[] = []
  const merges: string[] = []
  const readReading = overrides.readReading ?? (() => current)
  let listed: RestWorkflowRun[] | null = null
  const deps: MergeStepDeps = {
    ...noticeWorld().deps,
    readWorkflowRuns: () => listed,
    rerun: async (id: number) => {
      reruns.push(id)
    },
    merge: async (_pr: number, head: string) => {
      merges.push(head)
    },
    ...overrides,
    readReading: (pr, principals) => {
      const result = readReading(pr, principals)
      listed = result?.workflowRuns ?? null
      return result
    }
  }
  return { deps, reruns, merges, step: () => stepMerge(deps, 'plan', { id: '5' }, 77) }
}

test('a cancelled newest run is started again when an older attempt passed later', async () => {
  const failedRun = workflowRun({ id: 8, check_suite_id: 800 })
  const current = cancelledReading()
  current.workflowRuns?.push(failedRun)
  current.checks.runs.push(checkRun('unit', { checkSuiteId: 800, conclusion: 'FAILURE' }))
  const world = rerunWorld(current)
  const outcome = await world.step()
  expect(world.reruns).toEqual([10])
  expect(world.merges).toEqual([])
  expect(outcome.kind).toBe('waiting')
})

const judgedCancellation = (over: Partial<MergeReading> = {}) =>
  cancelledReading({
    ...withChecks([cancelledCheck], [], { mergeState: 'BLOCKED' }),
    workflowRuns: [cancelledRun],
    ...over
  })

const cancelledGate = () => {
  const gate = { ...cancelledCheck, name: REVIEW_GATE_CHECK_RUN_NAME }
  const run = { ...cancelledRun, path: REVIEW_WORKFLOW_PATH }
  return judgedCancellation({
    facts: { ...reading().facts, gate: 'red' },
    workflowRuns: [run],
    checks: { head: HEAD, statuses: [], runs: [gate] }
  })
}

test('a cancelled newest run is started again when its check and workflow are the ones judged', async () => {
  const world = rerunWorld(judgedCancellation())
  const outcome = await world.step()
  expect(world.reruns).toEqual([10])
  expect(world.merges).toEqual([])
  expect(outcome).toMatchObject({ kind: 'waiting', work: { kind: 'left' } })
})

test('a cancelled newest run is started again when the review gate itself was cancelled', async () => {
  const world = rerunWorld(cancelledGate())
  expect(await world.step()).toMatchObject({ kind: 'waiting' })
  expect(world.reruns).toEqual([10])
  expect(world.merges).toEqual([])
})

test('a cancelled newest run is started again when it owns the configured required check', async () => {
  const world = rerunWorld(
    judgedCancellation({
      workflowRuns: [{ ...cancelledRun, path: NAMED.workflow, run_attempt: 2 }],
      checks: { head: HEAD, statuses: [], runs: [{ ...cancelledCheck, name: NAMED.check }] }
    }),
    { readRequiredCheck: () => NAMED }
  )
  expect(await world.step()).toMatchObject({ kind: 'waiting' })
  expect(world.reruns).toEqual([10])
})

test('a cancelled newest run is started again and later readings wait for it and then merge', async () => {
  let current = judgedCancellation()
  const world = rerunWorld(current, { readReading: () => current })
  expect(await world.step()).toMatchObject({ kind: 'waiting' })
  current = judgedCancellation({
    workflowRuns: [{ ...cancelledRun, status: 'in_progress', conclusion: null, run_attempt: 2 }],
    checks: { head: HEAD, statuses: [], runs: [{ ...cancelledCheck, status: 'IN_PROGRESS', conclusion: null }] }
  })
  expect(await world.step()).toMatchObject({ kind: 'waiting' })
  expect(world.reruns).toEqual([10])
  expect(world.merges).toEqual([])
  current = reading({
    workflowRuns: [{ ...cancelledRun, conclusion: 'success', run_attempt: 2 }],
    checks: { head: HEAD, statuses: [], runs: [{ ...cancelledCheck, conclusion: 'SUCCESS' }] }
  })
  expect(await world.step()).toEqual({ kind: 'merged', head: HEAD })
  expect(world.reruns).toEqual([10])
  expect(world.merges).toEqual([HEAD])
})

function twoCancelledWorkflows(): MergeReading {
  const current = cancelledReading()
  const second = {
    ...cancelledRun,
    id: 11,
    path: '.github/workflows/second.yml',
    workflow_id: 11,
    check_suite_id: 1100
  }
  const secondOld = { ...oldRun, id: 7, path: second.path, workflow_id: 11, check_suite_id: 700 }
  current.workflowRuns?.push(second, secondOld)
  current.checks.runs.push(
    { ...oldCheck, name: 'second', checkSuiteId: 700 },
    { ...cancelledCheck, name: 'second', checkSuiteId: 1100 }
  )
  return current
}

test('a cancelled newest run is started again one workflow per step', async () => {
  const current = twoCancelledWorkflows()
  const world = rerunWorld(current)
  await world.step()
  expect(world.reruns).toEqual([11])
  current.workflowRuns =
    current.workflowRuns?.map((run) => (run.id === 11 ? { ...run, conclusion: 'success', run_attempt: 2 } : run)) ??
    null
  current.checks.runs = current.checks.runs.map((check) =>
    check.checkSuiteId === 1100 ? { ...check, conclusion: 'SUCCESS' } : check
  )
  await world.step()
  expect(world.reruns).toEqual([11, 10])
  expect(world.merges).toEqual([])
})

test('a cancelled newest run is started again by asking for the whole run at the step repository', async () => {
  await rerunWorkflow(repo, 10, async (args, options) => {
    expect(args).toEqual(['run', 'rerun', '10', '--repo', 'acme/widgets'])
    expect(options).toEqual({ timeout: 20_000 })
  })
})

test('a cancelled newest run is started again using the attempt number from the list of runs', () => {
  const runs = fetchWorkflowRuns(repo, HEAD, (args) => {
    expect(args).toContain(`repos/acme/widgets/actions/runs?head_sha=${HEAD}&per_page=100`)
    expect(args).toContain('--paginate')
    expect(args.at(-1)).toContain('run_attempt')
    return JSON.stringify({ ...cancelledRun, run_attempt: 2 })
  })
  expect(runs?.[0]?.run_attempt).toBe(2)
  expect(decideMerge(input({}, cancelledReading({ workflowRuns: runs })))).toMatchObject({ rerunId: 10 })
})

test('a cancelled newest run is started again by the default merge dependencies', () => {
  const deps = defaultMergeStepDeps(repo, undefined, NO_PERSONAL_FILE)
  expect(typeof deps.rerun).toBe('function')
  expect(typeof deps.readWorkflowRuns).toBe('function')
})

test('a cancelled newest run is started again when its cancellation prevented another job from being created', async () => {
  const current = twoCancelledWorkflows()
  current.checks.runs.push({ ...oldCheck, name: 'missing job' })
  const world = rerunWorld(current)
  const reason = describeMergeOutcome(await world.step())
  expect(world.reruns).toEqual([10])
  expect(reason).toContain('required check unit is cancelled in newest workflow run 10')
  expect(reason).not.toContain('missing job')
})

test('a cancelled newest run is started again when its cancellation kept the configured check from being created', async () => {
  for (const current of [judgedCancellation(), cancelledReading()]) {
    current.workflowRuns = current.workflowRuns?.map((run) => ({ ...run, path: NAMED.workflow })) ?? null
    const world = rerunWorld(current, { readRequiredCheck: () => NAMED })
    const reason = describeMergeOutcome(await world.step())
    expect(world.reruns).toEqual([10])
    expect(reason).toContain('required check unit is cancelled in newest workflow run 10')
  }
})

test('a cancelled newest run is started again when its cancelled check has no start time', async () => {
  const current = cancelledReading()
  current.checks.runs = [oldCheck, { ...cancelledCheck, startedAt: null }]
  const world = rerunWorld(current)
  const reason = describeMergeOutcome(await world.step())
  expect(world.reruns).toEqual([10])
  expect(reason).toContain('required check unit is cancelled in newest workflow run 10')
})

test('a cancelled newest run is started again when runs without a start time give the same answer', async () => {
  const current = cancelledReading()
  current.checks.runs.push({ ...cancelledCheck, startedAt: null })
  const world = rerunWorld(current)
  await world.step()
  expect(world.reruns).toEqual([10])
})

test('a cancelled newest run is started again when only a replaced run has an unknown result', async () => {
  // The same replaced suite, with the check in each place a judgement reads it.
  const places: [string, string, Partial<MergeStepDeps>][] = [
    ['unit', cancelledRun.path ?? '', {}],
    [NAMED.check, NAMED.workflow, { readRequiredCheck: () => NAMED }],
    [REVIEW_GATE_CHECK_RUN_NAME, REVIEW_WORKFLOW_PATH, {}]
  ]
  for (const [name, path, overrides] of places) {
    const current = cancelledReading(
      name === REVIEW_GATE_CHECK_RUN_NAME ? { facts: { ...reading().facts, gate: 'red' } } : {}
    )
    current.workflowRuns = [oldRun, cancelledRun].map((run) => ({ ...run, path }))
    current.checks.runs = [oldCheck, cancelledCheck, { ...oldCheck, conclusion: 'CANCELLED', startedAt: null }].map(
      (check) => ({ ...check, name })
    )
    const world = rerunWorld(current, overrides)
    const reason = describeMergeOutcome(await world.step())
    expect(world.reruns).toEqual([10])
    expect(reason).toContain(`required check ${name} is cancelled in newest workflow run 10`)
    expect(reason).not.toContain('workflow run 9')
  }
})

describe('the merge step starts no run', () => {
  const later = '2026-01-04T00:00:00Z'
  const passedLater = { ...cancelledCheck, conclusion: 'SUCCESS', startedAt: later }
  const unknown: [string, MergeCheckRun[]][] = [
    ['the later pass has no start time', [cancelledCheck, { ...passedLater, startedAt: null }]],
    ['the cancellation has no start time', [{ ...cancelledCheck, startedAt: null }, passedLater]],
    [
      'the queued attempt has no start time',
      [cancelledCheck, { ...cancelledCheck, status: 'QUEUED', conclusion: null, startedAt: null }]
    ]
  ]
  for (const [name, runs] of unknown) {
    test(`and names no check as the cause when ${name}`, async () => {
      const current = cancelledReading()
      current.checks.runs = [oldCheck, ...runs]
      const world = rerunWorld(current)
      const reason = describeMergeOutcome(await world.step())
      expect(world.reruns).toEqual([])
      expect(world.merges).toEqual([])
      expect(reason).toContain('the current result of a check could not be determined')
      expect(reason).not.toContain('required check unit')
      expect(reason).not.toContain('check unit is')
    })
  }

  test('and names no cancellation that a later pass superseded beside a pass without a start time', async () => {
    const current = cancelledReading()
    current.checks.runs = [oldCheck, { ...passedLater, startedAt: null }, passedLater, cancelledCheck]
    const world = rerunWorld(current)
    const reason = describeMergeOutcome(await world.step())
    expect(world.reruns).toEqual([])
    expect(reason).not.toContain('check unit')
    expect(reason).not.toContain('could not be determined')
  })

  test('when one of two required workflows has an unknown result, naming only the other', async () => {
    const current = twoCancelledWorkflows()
    current.checks.runs.push({ ...cancelledCheck, conclusion: 'SUCCESS', startedAt: null })
    const world = rerunWorld(current)
    const reason = describeMergeOutcome(await world.step())
    expect(world.reruns).toEqual([])
    expect(reason).toContain('required check second is cancelled in newest workflow run 11')
    expect(reason).not.toContain('check unit')
  })

  test('when each of two cancelled workflows lacks a job the other holds against it', async () => {
    const current = twoCancelledWorkflows()
    current.checks.runs.push(
      { ...oldCheck, name: 'missing job' },
      { ...oldCheck, name: 'other missing job', checkSuiteId: 700 }
    )
    const world = rerunWorld(current)
    const reason = describeMergeOutcome(await world.step())
    expect(world.reruns).toEqual([])
    expect(reason).toContain('required check unit is cancelled in newest workflow run 10')
    expect(reason).toContain('required check second is cancelled in newest workflow run 11')
    expect(reason).not.toContain('missing job')
  })

  test('when the configured check was never created by another workflow that failed', async () => {
    const current = twoCancelledWorkflows()
    current.workflowRuns =
      current.workflowRuns?.map((run) => (run.id === 11 ? { ...run, conclusion: 'startup_failure' } : run)) ?? null
    current.checks.runs = current.checks.runs.filter((check) => check.name !== 'second')
    const world = rerunWorld(current, {
      readRequiredCheck: () => ({ workflow: '.github/workflows/second.yml', check: 'second' })
    })
    const reason = describeMergeOutcome(await world.step())
    expect(world.reruns).toEqual([])
    expect(reason).toContain('the required check second of .github/workflows/second.yml is missing')
    expect(reason).toContain('required check unit is cancelled in newest workflow run 10')
  })

  test('when a newest workflow fails before creating its required job', async () => {
    const current = twoCancelledWorkflows()
    current.workflowRuns =
      current.workflowRuns?.map((run) => (run.id === 11 ? { ...run, conclusion: 'startup_failure' } : run)) ?? null
    current.checks.runs = current.checks.runs.filter((check) => check.checkSuiteId !== 1100)
    const world = rerunWorld(current)
    await world.step()
    expect(world.reruns).toEqual([])
  })

  test('when a later-started old pass hides a failure in another newest workflow run', async () => {
    const current = twoCancelledWorkflows()
    current.workflowRuns =
      current.workflowRuns?.map((run) => (run.id === 11 ? { ...run, conclusion: 'failure' } : run)) ?? null
    current.checks.runs = current.checks.runs.map((check) =>
      check.checkSuiteId === 1100 ? { ...check, conclusion: 'FAILURE' } : check
    )
    const world = rerunWorld(current)
    await world.step()
    expect(world.reruns).toEqual([])
  })

  const cases: [string, MergeReading][] = [
    ['at the third attempt', cancelledReading({ workflowRuns: [{ ...cancelledRun, run_attempt: 3 }] })],
    [
      'while another run of the workflow is going',
      cancelledReading({
        workflowRuns: [{ ...oldRun, status: 'in_progress', conclusion: null }, cancelledRun]
      })
    ],
    [
      'when the newest workflow run failed',
      cancelledReading({
        workflowRuns: [oldRun, { ...cancelledRun, conclusion: 'failure' }]
      })
    ],
    [
      'when only an older run was cancelled',
      cancelledReading({
        workflowRuns: [oldRun, cancelledRun, { ...oldRun, id: 11, check_suite_id: 1100 }]
      })
    ],
    [
      'when a newer queued run has the same workflow ID and no workflow path',
      cancelledReading({
        workflowRuns: [
          oldRun,
          cancelledRun,
          { ...cancelledRun, id: 11, path: null, status: 'queued', conclusion: null }
        ]
      })
    ],
    [
      'when the check is optional',
      cancelledReading({
        checks: { head: HEAD, statuses: [], runs: [oldCheck, { ...cancelledCheck, required: false }] }
      })
    ],
    [
      'when a verdict is missing on an otherwise green head',
      cancelledReading({
        facts: { ...reading().facts, codeReview: null }
      })
    ],
    [
      'when a verdict is missing and the gate was cancelled',
      {
        ...cancelledGate(),
        facts: { ...cancelledGate().facts, security: null }
      }
    ],
    [
      'when another required check failed',
      judgedCancellation({
        checks: { head: HEAD, statuses: [], runs: [cancelledCheck, checkRun('lint', { conclusion: 'FAILURE' })] }
      })
    ],
    [
      'when a check failed within the cancelled suite',
      judgedCancellation({
        checks: {
          head: HEAD,
          statuses: [],
          runs: [cancelledCheck, { ...cancelledCheck, name: 'lint', conclusion: 'FAILURE' }]
        }
      })
    ],
    [
      'when a different workflow has a check named like the review gate',
      judgedCancellation({
        facts: { ...reading().facts, gate: 'red' },
        checks: { head: HEAD, statuses: [], runs: [{ ...cancelledCheck, name: REVIEW_GATE_CHECK_RUN_NAME }] }
      })
    ],
    [
      'when the gate judged on this head failed in another suite',
      {
        ...cancelledGate(),
        workflowRuns: [
          { ...oldRun, path: REVIEW_WORKFLOW_PATH, conclusion: 'failure' },
          { ...cancelledRun, path: REVIEW_WORKFLOW_PATH }
        ],
        checks: {
          head: HEAD,
          statuses: [],
          runs: [
            { ...oldCheck, name: REVIEW_GATE_CHECK_RUN_NAME, conclusion: 'FAILURE' },
            { ...cancelledCheck, name: REVIEW_GATE_CHECK_RUN_NAME }
          ]
        }
      }
    ],
    [
      'when a required commit status is pending',
      cancelledReading({
        checks: {
          head: HEAD,
          runs: [oldCheck, cancelledCheck],
          statuses: [{ context: 'external', required: true, state: 'PENDING' }]
        }
      })
    ],
    ['when the list could not be read', cancelledReading({ workflowRuns: null })],
    ['when the attempts are missing', cancelledReading({ workflowRuns: [{ ...cancelledRun, run_attempt: null }] })],
    ['when the path is missing', cancelledReading({ workflowRuns: [{ ...cancelledRun, path: null }] })],
    ['when the check has no matching suite', cancelledReading({ workflowRuns: [oldRun] })],
    ['when approval facts describe another head', cancelledReading({ facts: { ...reading().facts, head: MOVED } })]
  ]
  for (const [name, current] of cases) {
    test(name, async () => {
      const world = rerunWorld(current)
      expect(await world.step()).toMatchObject({ kind: 'waiting' })
      expect(world.reruns).toEqual([])
      expect(world.merges).toEqual([])
    })
  }

  test('without factory mode', async () => {
    const world = rerunWorld(cancelledReading(), { readFactoryMode: () => false })
    await world.step()
    expect(world.reruns).toEqual([])
  })

  test('when factory mode turns off during the refresh', async () => {
    let reads = 0
    let factoryMode = true
    const world = rerunWorld(cancelledReading(), {
      readFactoryMode: () => factoryMode,
      readReading: () => {
        if (++reads === 2) factoryMode = false
        return cancelledReading()
      }
    })
    expect(await world.step()).toMatchObject({ kind: 'waiting' })
    expect(reads).toBe(2)
    expect(world.reruns).toEqual([])
  })

  test('when a newer workflow run appears on the refresh', async () => {
    let reads = 0
    const world = rerunWorld(cancelledReading(), {
      readReading: () =>
        ++reads === 1
          ? cancelledReading()
          : cancelledReading({
              workflowRuns: [oldRun, cancelledRun, { ...cancelledRun, id: 11, status: 'queued', conclusion: null }]
            })
    })
    expect(await world.step()).toMatchObject({ kind: 'waiting' })
    expect(reads).toBe(2)
    expect(world.reruns).toEqual([])
  })

  test('when a newer workflow run appears after the refreshed pull request and head were read', async () => {
    const current = cancelledReading()
    const calls: string[] = []
    const world = rerunWorld(current, {
      readPublishedHead: () => {
        calls.push('head')
        return HEAD
      },
      readRequiredCheck: () => {
        calls.push('config')
        return null
      },
      readWorkflowRuns: (head) => {
        calls.push(head)
        return [oldRun, cancelledRun, { ...cancelledRun, id: 11, status: 'queued', conclusion: null }]
      }
    })
    expect(await world.step()).toMatchObject({ kind: 'waiting' })
    expect(calls).toEqual(['head', 'config', 'head', 'config', HEAD])
    expect(world.reruns).toEqual([])
  })

  test('when the final workflow list cannot be read', async () => {
    const world = rerunWorld(cancelledReading(), { readWorkflowRuns: () => null })
    const outcome = await world.step()
    expect(describeMergeOutcome(outcome)).toContain('the workflow runs on the head could not be read')
    expect(world.reruns).toEqual([])
  })

  test('when a cancellation in the suite was superseded by a passing check', async () => {
    const current = cancelledReading()
    current.checks.runs.push({ ...cancelledCheck, conclusion: 'SUCCESS', startedAt: '2026-01-04T00:00:00Z' })
    const world = rerunWorld(current)
    await world.step()
    expect(world.reruns).toEqual([])
  })

  test('when the pull request cannot be read again', async () => {
    let reads = 0
    const world = rerunWorld(cancelledReading(), {
      readReading: () => (++reads === 1 ? cancelledReading() : null)
    })
    expect(await world.step()).toMatchObject({
      kind: 'waiting',
      reasons: ['the pull request could not be read; read again next tick']
    })
    expect(world.reruns).toEqual([])
  })

  test('when the computer pauses during the read', async () => {
    let reads = 0
    const world = rerunWorld(cancelledReading(), {
      readReading: () => {
        reads++
        return cancelledReading()
      },
      hostPause: () => (reads === 2 ? paused() : null)
    })
    await world.step()
    expect(reads).toBe(2)
    expect(world.reruns).toEqual([])
  })

  test('when the rerun dependency is absent', async () => {
    const world = rerunWorld()
    delete world.deps.rerun
    expect(await world.step()).not.toHaveProperty('rerunId')
    expect(world.merges).toEqual([])
  })

  test('during a status read', () => {
    const world = rerunWorld()
    expect(inspectMerge(world.deps, 'plan', { id: '5' }, 77, false)).toMatchObject({ kind: 'waiting' })
    expect(world.reruns).toEqual([])
  })
})

describe('a blocked reason names the newest run', () => {
  test('using its current check result before falling back to an older run', async () => {
    const passedAgain = { ...cancelledCheck, conclusion: 'SUCCESS', startedAt: '2026-01-04T00:00:00Z' }
    const current = cancelledReading({
      workflowRuns: [
        { ...oldRun, conclusion: 'failure' },
        { ...cancelledRun, conclusion: 'success' }
      ],
      checks: {
        head: HEAD,
        statuses: [],
        runs: [cancelledCheck, passedAgain, { ...oldCheck, conclusion: 'FAILURE' }]
      }
    })
    const reason = describeMergeOutcome(await rerunWorld(current).step())
    expect(reason).toContain('failure, workflow run 9')
    expect(reason).not.toContain('cancelled in newest workflow run 10')
  })

  test('by workflow ID if the newest run has no path', async () => {
    const current = cancelledReading({
      workflowRuns: [
        oldRun,
        cancelledRun,
        { ...cancelledRun, id: 11, path: null, check_suite_id: 1100, status: 'queued', conclusion: null }
      ],
      checks: {
        head: HEAD,
        statuses: [],
        runs: [oldCheck, cancelledCheck, { ...cancelledCheck, checkSuiteId: 1100, status: 'QUEUED', conclusion: null }]
      }
    })
    const world = rerunWorld(current)
    const reason = describeMergeOutcome(await world.step())
    expect(reason).toContain('queued in newest workflow run 11')
    expect(reason).not.toContain('workflow run 10')
    expect(world.reruns).toEqual([])
  })

  test('alongside a pending required commit status', async () => {
    const current = judgedCancellation()
    current.checks.statuses.push({ context: 'external', required: true, state: 'PENDING' })
    const world = rerunWorld(current)
    const reason = describeMergeOutcome(await world.step())
    expect(reason).toContain('cancelled in newest workflow run 10')
    expect(reason).toContain('required commit status external is pending')
    expect(world.reruns).toEqual([])
  })

  test('for each workflow when two required checks failed', async () => {
    const current = twoCancelledWorkflows()
    current.workflowRuns =
      current.workflowRuns?.filter((run) => run.id >= 10).map((run) => ({ ...run, conclusion: 'failure' })) ?? null
    current.checks.runs = current.checks.runs
      .filter((check) => check.conclusion === 'CANCELLED')
      .map((check) => ({ ...check, conclusion: 'FAILURE' }))
    const world = rerunWorld(current)
    const reason = describeMergeOutcome(await world.step())
    expect(reason).toContain('required check unit is failure in newest workflow run 10')
    expect(reason).toContain('required check second is failure in newest workflow run 11')
    expect(world.reruns).toEqual([])
  })

  test('and leaves out an older failure even when both checks are on the head', async () => {
    const current = cancelledReading()
    current.workflowRuns?.push(workflowRun({ id: 8, check_suite_id: 800 }))
    current.checks.runs.push(checkRun('unit', { checkSuiteId: 800, conclusion: 'FAILURE' }))
    const outcome = await rerunWorld(current).step()
    expect(describeMergeOutcome(outcome)).toContain('cancelled in newest workflow run 10')
    expect(describeMergeOutcome(outcome)).not.toContain('workflow run 8')
  })

  test('or falls back to an older run when no newest run explains the block', async () => {
    const current = cancelledReading({
      workflowRuns: [oldRun, { ...cancelledRun, id: 8, conclusion: 'failure' }],
      checks: { head: HEAD, statuses: [], runs: [oldCheck, { ...cancelledCheck, conclusion: 'FAILURE' }] }
    })
    expect(describeMergeOutcome(await rerunWorld(current).step())).toContain('failure, workflow run 8')
  })

  test('and says it was started again or refused, using a stable reason on refusal', async () => {
    expect(describeMergeOutcome(await rerunWorld().step())).toContain('started workflow run 10 again')
    let calls = 0
    const world = rerunWorld(cancelledReading(), {
      rerun: async () => {
        throw new Error(`transient message ${++calls}`)
      }
    })
    const first = await world.step()
    const second = await world.step()
    expect(first.kind).toBe('waiting')
    expect(first).toEqual(second)
    expect(describeMergeOutcome(first)).toContain('the code host refused to start workflow run 10 again')
    expect(describeMergeOutcome(first)).not.toContain('transient message')
    expect(calls).toBe(2)
  })

  test('when its third attempt is exhausted and a person is told after five minutes', async () => {
    const current = cancelledGate()
    current.workflowRuns = current.workflowRuns?.map((run) => ({ ...run, run_attempt: 3 })) ?? null
    const reruns: number[] = []
    const { said, run } = noticeWorld({
      readReading: () => current,
      rerun: async (id) => {
        reruns.push(id)
      }
    })
    await run(4)
    expect(said.comments).toEqual([])
    said.now += MINUTE
    await run(0)
    expect(said.comments).toHaveLength(1)
    expect(said.comments[0]).toContain('cancelled in newest workflow run 10')
    expect(said.asked).toHaveLength(1)
    expect(reruns).toEqual([])
  })
})

describe('the merge notice stays silent', () => {
  const silent: [string, Partial<MergeStepDeps>][] = [
    ['with factory mode off', { readFactoryMode: () => false, readReading: () => openItem() }],
    [
      'while an approval is missing',
      { readReading: () => reading({ facts: { ...reading().facts, codeReview: null } }) }
    ],
    ['on a conflict', { readReading: () => reading({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' }) }],
    ['on red checks', { readReading: () => reading(withChecks([checkRun('unit', { conclusion: 'FAILURE' })])) }],
    ['when the pull request cannot be read', { readReading: () => null }],
    ['on a paused computer with nothing else in the way', { hostPause: paused }],
    ['on a paused computer with an open item', { hostPause: paused, readReading: () => openItem() }]
  ]
  for (const [name, over] of silent) {
    test(`${name}, however long it lasts`, async () => {
      const { said, run } = noticeWorld(over)
      await run(180)
      expect(said.comments).toEqual([])
      expect(said.asked).toEqual([])
      expect(said.answered).toEqual([])
    })
  }
})

describe('a blocked approved change reaches a person', () => {
  test('a failed notice path read is returned with the original wait and retried', async () => {
    let files: string[] | null = null
    const { said, run } = noticeWorld({
      readReading: () => ({ ...openItem(), baseRef: 'main' }),
      readRiskyChanges: () => [{ name: 'Payments', paths: ['payments'], person: 'octocat' }],
      readChangedFiles: () => (files === null ? null : { baseOid: MOVED, files })
    })
    const waiting = describeMergeOutcome(await run(5))
    expect(waiting).toContain('unticked [principal] open the page')
    expect(waiting).toContain('the changed files of the published head could not be read')
    expect(said.comments).toEqual([])
    files = ['payments/charge.ts']
    expect(describeMergeOutcome(await run(0))).not.toContain('could not be read')
    expect(said.comments[0]).toContain('@octocat, please merge')
    expect(said.asked).toEqual([])
  })

  test('posts no promise of an automatic merge for a base that changed after the path read', async () => {
    let base = { ref: 'retargeted', oid: MOVED }
    const { said, run } = noticeWorld({
      readReading: () => ({ ...openItem(), baseRef: 'main' }),
      readRiskyChanges: () => [{ name: 'Payments', paths: ['payments'], person: 'octocat' }],
      readChangedFiles: () => ({ baseOid: MOVED, files: ['outside.ts'] }),
      readPrBase: () => base
    })
    expect(describeMergeOutcome(await run(6))).toContain('the pull request base changed')
    expect(said.comments).toEqual([])
    expect(said.asked).toEqual([])
    base = { ref: 'main', oid: MOVED }
    await run(0)
    expect(said.comments).toHaveLength(1)
    expect(said.comments[0]).toContain('merges by itself')
  })

  test('a rerun recheck discovering a listed ready change hands the refreshed outcome to the notice', async () => {
    let reread = false
    const final = { ...reading(), baseRef: 'main' }
    const { said, deps } = noticeWorld()
    const world = rerunWorld(cancelledReading(), {
      notice: deps.notice,
      readReading: () => (reread ? final : cancelledReading()),
      readRiskyChanges: () => (reread ? [{ name: 'Payments', paths: ['payments'], person: 'octocat' }] : []),
      readChangedFiles: () => ({ baseOid: MOVED, files: ['payments/charge.ts'] }),
      hostPause: () => {
        reread = true
        return null
      }
    })
    expect(await world.step()).toMatchObject({ kind: 'ready_to_merge', riskyTouches: [{ person: 'octocat' }] })
    expect(world.reruns).toEqual([])
    expect(world.merges).toEqual([])
    expect(said.comments[0]).toContain('@octocat, please merge')
    expect(said.asked).toEqual([])
  })

  const atFive: [string, Partial<MergeStepDeps>, string][] = [
    ['an open item in the pull request text', { readReading: () => openItem() }, 'unticked [principal] open the page'],
    [
      'a ruling newer than the approvals',
      { readReading: () => reading({ rulingAfterPublication: true }) },
      'a Principal ruling is newer than the publication'
    ],
    [
      'a merge call the code host refuses',
      {
        merge: async () => {
          throw new Error('repository rule violations')
        }
      },
      'merge refused: repository rule violations'
    ]
  ]
  for (const [name, over, reason] of atFive) {
    test(`${name} gives one comment after five minutes`, async () => {
      const { said, run } = noticeWorld(over)
      await run(4)
      expect(said.comments).toEqual([])
      said.now += MINUTE
      await run(30)
      expect(said.comments).toHaveLength(1)
      expect(said.comments[0]).toContain(reason)
      expect(said.asked).toHaveLength(1)
    })
  }

  const atSixty: [string, Partial<MergeStepDeps>][] = [
    [
      'an unfinished check',
      { readReading: () => reading(withChecks([checkRun('unit', { status: 'IN_PROGRESS', conclusion: null })])) }
    ],
    ['a required check that has not reported', { readRequiredCheck: () => NAMED, readReading: () => namedReading([]) }]
  ]
  for (const [name, over] of atSixty) {
    test(`${name} gives none after five minutes and one after sixty`, async () => {
      const { said, run } = noticeWorld(over)
      await run(59)
      expect(said.comments).toEqual([])
      said.now += MINUTE
      await run(0)
      expect(said.comments).toHaveLength(1)
    })
  }

  test('a mergeability unsettled for one reading leaves the question open', async () => {
    const { deps, said, run } = noticeWorld({ readReading: () => openItem() })
    await run(5)
    await run(0, { ...deps, readReading: () => ({ ...openItem(), mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' }) })
    said.now += MINUTE
    await run(10)
    expect(said.asked).toHaveLength(1)
    expect(said.answered).toEqual([])
    expect(said.comments).toHaveLength(1)
  })

  test('the answer is recorded once the change merges', async () => {
    const { deps, said, run } = noticeWorld({ readReading: () => openItem() })
    await run(5)
    await run(0, { ...deps, readReading: () => reading() })
    expect(said.answered).toEqual(said.asked)
    expect(said.answered).toHaveLength(1)
  })
})

describe('the default merge step gives the notice', () => {
  const step = () => {
    const seen: MergeNoticeSeen[] = []
    const b64 = Buffer.from(JSON.stringify({ factoryMode: true }), 'utf-8').toString('base64')
    const real = defaultMergeStepDeps(repo, () => b64, NO_PERSONAL_FILE)
    const deps: MergeStepDeps = {
      ...real,
      hostPause: () => null,
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading({ rulingAfterPublication: true }),
      readBranchRequiredChecks: () => ({ names: [] }),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async () => {},
      recordWrite: () => {},
      notice: (one) => {
        seen.push(one)
      }
    }
    return { real, deps, seen }
  }

  test('the default dependencies hold it, and the step hands it a waiting and a merged outcome', async () => {
    const { real, deps, seen } = step()
    expect(typeof real.notice).toBe('function')
    await stepMerge(deps, 'plan', { id: '5' }, 77)
    await stepMerge({ ...deps, readReading: () => reading() }, 'plan', { id: '5' }, 77)
    expect(seen.map((one) => one.outcome.kind)).toEqual(['waiting', 'merged'])
    expect(seen[0]?.outcome).toMatchObject({ notice: { head: HEAD, unfinished: false } })
  })

  test('a status read alone never calls it', () => {
    const { deps, seen } = step()
    inspectMerge(deps, 'plan', { id: '5' }, 77, true)
    expect(seen).toEqual([])
  })
})

describe('no required check', () => {
  const CREATED = '2026-01-01T00:00:00Z'
  const optional = (name: string, over: Partial<MergeCheckRun> = {}) => checkRun(name, { required: false, ...over })
  const green = optional('unit')
  const ciRun = workflowRun({ name: 'CI', conclusion: 'success' })
  const head = (
    runs: MergeCheckRun[] = [green],
    statuses: MergeCommitStatus[] = [],
    workflowRuns: RestWorkflowRun[] = [ciRun]
  ) => reading(withChecks(runs, statuses, { workflowRuns }))
  const decide = (of: MergeReading, over: Partial<MergeInput> = {}) => decideMerge(input(over, of))

  const holding: [string, MergeReading, string][] = [
    [
      'a queued check',
      head([green, optional('slow', { status: 'QUEUED', conclusion: null, stepCount: 0 })]),
      'check slow is queued'
    ],
    [
      'a running check',
      head([green, optional('slow', { status: 'IN_PROGRESS', conclusion: null })]),
      'check slow is in_progress'
    ],
    [
      'a check cancelled before any step',
      head([green, optional('slow', { conclusion: 'CANCELLED', stepCount: 0 })]),
      'check slow is completed cancelled'
    ],
    [
      'a pending status',
      head([green], [{ context: 'ext', required: false, state: 'PENDING' }]),
      'commit status ext is pending'
    ],
    [
      'a failing status',
      head([green], [{ context: 'ext', required: false, state: 'FAILURE' }]),
      'commit status ext is failure'
    ],
    [
      'a workflow run in progress with no check run',
      head([green], [], [ciRun, workflowRun({ id: 2, workflow_id: 2, status: 'in_progress', conclusion: null })]),
      'workflow run sandbox is in_progress'
    ],
    [
      'a cancelled workflow run whose checks passed',
      head([optional('unit', { checkSuiteId: 200 })], [], [workflowRun({ conclusion: 'cancelled' })]),
      'workflow run sandbox ended cancelled'
    ]
  ]
  for (const [name, of, reason] of holding) {
    test(`${name} holds the merge and is named`, () => {
      const decision = decide(of)
      expect(waitingReasons(decision)).toEqual([reason])
      expect(decision).toMatchObject({ work: { kind: 'none' } })
      // A status that holds the merge is not also named as let through.
      expect(decision).not.toHaveProperty('warnings')
    })
  }

  test('everything passed merges', () => {
    const passedStatus = { context: 'ext', required: false, state: 'SUCCESS' }
    const skipped = optional('docs', { conclusion: 'SKIPPED', stepCount: 0 })
    expect(decide(head([green, skipped], [passedStatus]))).toEqual({ kind: 'merge', head: HEAD })
  })

  test('the newest run of a check name is judged, never a replaced one', () => {
    const replaced = optional('unit', { conclusion: 'CANCELLED', stepCount: 0 })
    const newer = optional('unit', { startedAt: '2026-01-01T00:01:00Z' })
    expect(decide(head([replaced, newer])).kind).toBe('merge')
  })

  test('waits until two minutes have passed since the newest workflow run was created', () => {
    const own = [
      workflowRun({ path: REVIEW_WORKFLOW_PATH, conclusion: 'success' }),
      workflowRun({
        id: 2,
        workflow_id: 2,
        path: BODY_CHECKS_WORKFLOW_PATH,
        conclusion: 'success',
        created_at: '2026-01-01T00:05:00Z'
      })
    ]
    for (const [runs, created] of [
      [[ciRun], CREATED],
      [own, '2026-01-01T00:05:00Z']
    ] as const) {
      const at = (minutes: number) =>
        decide(head([green], [], [...runs]), { now: Date.parse(created) + minutes * MINUTE })
      expect(waitingReasons(at(1)).join(' ')).toContain('less than two minutes ago')
      expect(at(1)).toMatchObject({ work: { kind: 'none' } })
      expect(at(2)).toEqual({ kind: 'merge', head: HEAD })
    }
  })

  test('a creation time that cannot be read is a wait', () => {
    for (const created_at of [null, 'not a time']) {
      const reasons = waitingReasons(decide(head([green], [], [{ ...ciRun, created_at }])))
      expect(reasons.join(' ')).toContain('creation time')
    }
  })

  const facts = (of: MergeReading) => {
    const decision = decide(of)
    return decision.kind === 'waiting' ? decision.notice : undefined
  }

  test('the notice reads a pending status as unfinished and a cancelled check as finished', () => {
    expect(facts(head([green], [{ context: 'ext', required: false, state: 'PENDING' }]))).toMatchObject({
      unfinished: true
    })
    expect(facts(head([optional('slow', { conclusion: 'CANCELLED', stepCount: 0 })]))).toMatchObject({
      unfinished: false
    })
  })

  const deps = (of: MergeReading, config: Record<string, unknown> = {}): MergeStepDeps => ({
    ...defaultMergeStepDeps(
      repo,
      () => Buffer.from(JSON.stringify({ factoryMode: true, ...config }), 'utf-8').toString('base64'),
      NO_PERSONAL_FILE
    ),
    hostPause: () => null,
    readPrincipals: () => PRINCIPALS,
    readReading: () => of,
    readBranchRequiredChecks: () => ({ names: [] }),
    readPublishedHead: () => HEAD,
    isReleasePr: () => false,
    merge: async () => {},
    recordWrite: () => {},
    notice: () => {}
  })

  test('the wait does not read as green checks, also when it is only the two minutes', () => {
    const queued = head([green, optional('slow', { status: 'QUEUED', conclusion: null, stepCount: 0 })])
    const recent = head([green], [], [{ ...ciRun, created_at: '2026-01-01T00:00:00Z' }])
    expect(inspectMerge(deps(queued), 'plan', { id: '5' }, 77, false)).not.toHaveProperty('checksGreen')
    const at = { ...deps(recent), now: () => Date.parse(CREATED) + MINUTE }
    expect(inspectMerge(at, 'plan', { id: '5' }, 77, false)).not.toHaveProperty('checksGreen')
    expect(inspectMerge(deps(recent), 'plan', { id: '5' }, 77, false).kind).toBe('ready_to_merge')
  })

  const ADVISORY = '.github/workflows/sandbox.yml'
  const listed = { prePush: { advisoryWorkflows: [ADVISORY] } }
  const advisoryRunning = head(
    [green, optional('macos', { status: 'IN_PROGRESS', conclusion: null, checkSuiteId: 200 })],
    [],
    [workflowRun({ status: 'in_progress', conclusion: null })]
  )

  test('an unfinished run of an advisory workflow does not hold the merge', async () => {
    expect(await stepMerge(deps(advisoryRunning, listed), 'plan', { id: '5' }, 77)).toEqual({
      kind: 'merged',
      head: HEAD
    })
    expect((await stepMerge(deps(advisoryRunning), 'plan', { id: '5' }, 77)).kind).toBe('waiting')
  })

  test('an unfinished advisory run does not make the notice wait as for unfinished work', async () => {
    const cancelled = optional('slow', { conclusion: 'CANCELLED', stepCount: 0 })
    const of = { ...advisoryRunning, checks: { ...advisoryRunning.checks } }
    of.checks.runs = [...of.checks.runs, cancelled]
    expect(await stepMerge(deps(of, listed), 'plan', { id: '5' }, 77)).toMatchObject({
      kind: 'waiting',
      reasons: ['check slow is completed cancelled'],
      notice: { unfinished: false }
    })
  })

  test('the same heads with one required passing check still merge at once', () => {
    const passing = checkRun('required', { checkSuiteId: 900 })
    for (const [, of] of holding) {
      const with_ = { ...of, checks: { ...of.checks, runs: [...of.checks.runs, passing] } }
      expect(decide(with_, { now: Date.parse(CREATED) }).kind).toBe('merge')
    }
  })
})

describe('a failed notice changes nothing', () => {
  const fail = () => {
    throw new Error('cannot be written')
  }
  const blocked = { readReading: () => reading({ rulingAfterPublication: true }) }
  const cases: [string, Partial<MergeWaitNoticeDeps>][] = [
    ['comment', { postComment: fail }],
    ['question', { askPerson: fail }],
    ['answer', { answerPerson: fail }]
  ]
  for (const [name, failing] of cases) {
    test(`a ${name} that throws leaves the outcome as it was`, async () => {
      const plain = await stepMerge(noticeWorld(blocked).deps, 'plan', { id: '5' }, 77)
      const { deps, run } = noticeWorld(blocked, failing)
      expect(await run(6)).toEqual(plain)
      expect(await run(0, { ...deps, readReading: () => reading() })).toEqual({ kind: 'merged', head: HEAD })
    })
  }

  test('a notice that throws outright leaves the outcome as it was', async () => {
    const { run } = noticeWorld({ notice: fail })
    expect(await run(0)).toEqual({ kind: 'merged', head: HEAD })
  })
})

describe('a personal file that holds the merge', () => {
  const b64 = (config: unknown) => Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')

  for (const [who, tranche, branch] of [
    ["a batch's task", 'plan', undefined],
    ['a lone run', '', BRANCH]
  ] as const) {
    test(`${who}: a personal false gives no merge call and names the file`, async () => {
      const folder = mkdtempSync(join(tmpdir(), 'merge-personal-'))
      try {
        execFileSync('git', ['init', '-q'], { cwd: folder })
        const merged: number[] = []
        const deps: MergeStepDeps = {
          ...defaultMergeStepDeps(repo, () => b64({ factoryMode: true }), folder),
          hostPause: () => null,
          readPrincipals: () => PRINCIPALS,
          readReading: () => reading(),
          readBranchRequiredChecks: () => ({ names: [] }),
          readPublishedHead: () => HEAD,
          isReleasePr: () => false,
          merge: async (pr) => {
            merged.push(pr)
          },
          recordWrite: () => {},
          notice: undefined
        }
        const step = () => stepMerge(deps, tranche, { id: '5' }, 77, branch)
        writeFileSync(join(folder, 'vinaya.config.local.json'), '{"factoryMode":false}')
        const held = await step()
        expect(held.kind).toBe('ready_to_merge')
        expect(merged).toEqual([])
        const line = describeMergeOutcome(held)
        expect(line).toStartWith('ready to merge: the personal file ')
        expect(line).toContain('vinaya.config.local.json holds it: it sets factoryMode to false')
        expect(line).not.toContain('factory mode is off')
        rmSync(join(folder, 'vinaya.config.local.json'))
        expect((await step()).kind).toBe('merged')
        expect(merged).toEqual([77])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    })
  }
})

describe('the checks the base branch requires, read by the default merge dependencies', () => {
  const rules = 'repos/acme/widgets/rules/branches/main*'
  const branch = 'repos/acme/widgets/branches/main'
  const open = `echo '{"protected":false}'`
  const classic = `echo '{"protected":true,"protection":{"required_status_checks":{"contexts":["classic"],"checks":[{"context":"classic"}]}}}'`
  const ruleset = `printf '"from ruleset"\\n'`
  const refuse = 'echo "gh: Server Error (HTTP 500)" >&2; exit 1'
  const planRequired =
    'echo "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)" >&2; exit 1'

  async function withGh<T>(onRules: string, onBranch: string, run: () => Promise<T>): Promise<T> {
    const dir = mkdtempSync(join(tmpdir(), 'merge-rules-gh-'))
    const savedPath = process.env.PATH
    try {
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/sh\ncase "$4" in\n${rules}) ${onRules} ;;\n${branch}) ${onBranch} ;;\n*) exit 1 ;;\nesac\n`,
        { mode: 0o755 }
      )
      process.env.PATH = `${dir}:${savedPath}`
      return await run()
    } finally {
      process.env.PATH = savedPath
      rmSync(dir, { recursive: true, force: true })
    }
  }

  async function step(over: Partial<MergeReading> = {}) {
    const merged: number[] = []
    const deps: MergeStepDeps = {
      ...defaultMergeStepDeps(repo, () => Buffer.from('{"factoryMode":true}').toString('base64'), NO_PERSONAL_FILE),
      hostPause: () => null,
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading({ baseRef: 'main', mergeState: 'CLEAN', ...over }),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr) => {
        merged.push(pr)
      },
      recordWrite: () => {},
      notice: undefined
    }
    return { outcome: await stepMerge(deps, 'plan', { id: '5' }, 77), merged }
  }

  test.each([
    ['a ruleset', ruleset, open, 'the base branch requires from ruleset, which has not reported on the head'],
    ['classic protection', ':', classic, 'the base branch requires classic, which has not reported on the head'],
    ['a refused rules read', refuse, open, 'list of required checks could not be read (gh: Server Error (HTTP 500))'],
    ['a refused branch read', ':', refuse, 'list of required checks could not be read (gh: Server Error (HTTP 500))'],
    ['an answer that is no branch record', ':', "echo '{}'", "the branch's record could not be understood"]
  ])('%s leaves a clean pull request unmerged', async (_name, onRules, onBranch, reason) => {
    const { outcome, merged } = await withGh(onRules, onBranch, () => step())
    expect(merged).toEqual([])
    expect(outcome).toMatchObject({ kind: 'waiting', work: { kind: 'none' } })
    expect(describeMergeOutcome(outcome)).toContain(reason)
    expect(outcome).not.toHaveProperty('checksGreen')
  })

  test('a base that cannot be told is an unreadable list', async () => {
    const { outcome, merged } = await withGh(':', open, () => step({ baseRef: undefined }))
    expect(merged).toEqual([])
    expect(describeMergeOutcome(outcome)).toContain("the pull request's base branch could not be told")
  })

  test.each([
    ['an empty list', ':', open],
    ['a plan that cannot require checks', planRequired, planRequired]
  ])('%s merges as before', async (_name, onRules, onBranch) => {
    const { outcome, merged } = await withGh(onRules, onBranch, () => step())
    expect(outcome.kind).toBe('merged')
    expect(merged).toEqual([77])
  })

  test('a missing name is unfinished to the notice, and a run set aside counts as reported', () => {
    const missing = decideMerge(input({ branchChecks: { names: ['e2e'] } }))
    expect(missing).toMatchObject({ kind: 'waiting', notice: { unfinished: true } })
    const base = reading().checks
    const setAside = { ...base, untold: [checkRun('e2e')] }
    expect(unreportedRequiredChecks(['e2e'], setAside)).toEqual([])
  })

  test('a cancelled run is still rerun while the list names a check it would create', async () => {
    const reruns = await withGh(ruleset, open, async () => {
      const world = rerunWorld(cancelledReading({ baseRef: 'main' }), {
        readBranchRequiredChecks: (base) => readBranchRequiredChecks(repo, base)
      })
      const outcome = await world.step()
      expect(describeMergeOutcome(outcome)).toContain('from ruleset, which has not reported')
      return world.reruns
    })
    expect(reruns).toEqual([10])
  })
})

describe('the merge decision over a body that opens with a summary', () => {
  const WAIT = 'vinaya check principal-test-plan-wait'
  const report = withLiveRecord('Closes #1\n\n## Test Plan\n\n- [ ] **[principal]** open the page\n', [
    { command: 'bun test older.test.ts', head: MOVED, outcome: 'passed', passCount: 3 }
  ])
  const opened = `This change covers the page.\n\n# Details for the agents\n\n${report}`
  const decide = (body: string) =>
    decideMerge(
      input({}, withChecks([required, checkRun(WAIT, { conclusion: 'FAILURE' })], [], { body })) as MergeInput
    )

  test('an unticked Test Plan item and a stale live record block it as they block the earlier layout', () => {
    const decision = decide(opened)
    const reason = waitingReasons(decision).join(' ')
    expect(reason).toContain('unticked [principal] open the page')
    expect(reason).toContain(`was recorded at head ${MOVED}, not the current head ${HEAD}`)
    expect(decision).toEqual(decide(report))
  })

  test('the step waits and merges nothing', async () => {
    for (const body of [report, opened]) {
      const { said, run } = noticeWorld({ readReading: () => openItem(body) })
      const outcome = describeMergeOutcome(await run(5))
      expect(outcome).toContain('unticked [principal] open the page')
      expect(said.comments[0]).toContain('unticked [principal] open the page')
    }
  })
})
