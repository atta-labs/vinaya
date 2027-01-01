import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assembleDeveloperDoctrine,
  checkTaskDispatchReadiness,
  CodeHostBudgetsSpentError,
  fetchTaskComments,
  fetchIssueRulings,
  fetchPrBody,
  findOpenDefaultBranchPrForBranch,
  findOpenPrForBranch,
  findOpenPrForBranchStrict,
  readPrComments,
  readTimedComments,
  rulingOrdinalsAround,
  readRulingCommentRows,
  readThroughEitherBudget,
  CONFIG_LOCK_STALE_MS,
  type ConfigLockEnv,
  createTaskWorktree,
  createTaskWorktreeFromRemote,
  DEVELOPER_CHECKLIST_HEADINGS,
  developerBranchFor,
  extractDeveloperSection,
  freshDispatchLogLine,
  launchEnded,
  reconcileLaunch,
  type ReconcileLaunchDeps,
  renderDeveloperDoctrineBlock,
  TaskWorktreeDivergedError,
  retryOnConfigLock,
  rulingsAfterNewestBrief,
  type MarkerComment,
  branchLookupsAfterStart,
  developerBranchAndTitleFor,
  readIssueStartWithLabels,
  ownRepoPrForBranch,
  withDeveloperModelsLine
} from '@harness/workflow/loops/dev-review/driver/developer-dispatch'
import { briefCliInvocation } from '@harness/workflow/tools/own-version'
import { resolveParentBranch } from '@harness/workflow/loops/dev-review/driver/gate-reading'
import { defaultReadPrView } from '@harness/workflow/loops/dev-review/driver/developer-defaults'
import { ownChangesRangeBase } from '@harness/workflow/loops/dev-review/driver/git-defaults'
import type { LaunchRecord, ParsedLaunch } from '@harness/workflow/loops/dev-review/dispatch/dispatch'
import { type LeftBehind, leftBehindPrograms } from '../left-behind-programs-fixture'

// task-run-v1 task 15, O1: `developerBranchFor` derives `task/issue-<n>` for
// a backlog Issue (no `[<tranche>] <n> — …` title, no `vinaya/tranche:*`
// label) instead of throwing — the same function, extended to a second
// branch shape, never a synthetic tranche.
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import {
  fetchDeveloperStop,
  fetchDismissedRegions,
  fetchFrozenBrief,
  fetchIssueRulingsAfterBrief,
  fetchSourceRevision,
  fetchTaskRulingOrdinal,
  readTask,
  resolveIssueObjectives
} from '../../loops/dev-review/driver/developer-dispatch'
import { readTaskSurface } from '../../loops/dev-review/driver/git-defaults'

describe('developerBranchFor', () => {
  it('derives task/<tranche>/<n> from a tranche-shaped title', async () => {
    const branch = await developerBranchFor(
      521,
      () => '[task-run-v1] 15 — A backlog Issue runs like a task',
      () => ['vinaya/tranche:task-run-v1']
    )
    expect(branch).toBe('task/task-run-v1/15')
  })

  it('derives task/issue-<n> for a backlog Issue with no tranche-shaped title or label', async () => {
    const branch = await developerBranchFor(
      600,
      () => 'Fix the flaky retry loop',
      () => []
    )
    expect(branch).toBe('task/issue-600')
  })

  it('throws when the title fails to parse but the Issue still carries a tranche label — a real defect, not a backlog Issue', async () => {
    await expect(
      developerBranchFor(
        601,
        () => 'not a tranche-shaped title',
        () => ['vinaya/tranche:some-tranche']
      )
    ).rejects.toThrow(/does not match the `\[<tranche>\] <n> — …` shape, but it carries a vinaya\/tranche:\* label/)
  })

  // `#548` v3, O3: the label decides, never the title. An unlabeled backlog
  // Issue whose title happens to look tranche-shaped (copy-paste, or a
  // coincidence) must still poll `task/issue-<n>` — the OLD code checked the
  // title first and would have derived `task/some-slug/1` here instead.
  it('derives task/issue-<n> for an unlabeled Issue even when its title is tranche-shaped', async () => {
    const branch = await developerBranchFor(
      602,
      () => '[some-slug] 1 — looks like a tranche task but carries no tranche label',
      () => []
    )
    expect(branch).toBe('task/issue-602')
  })
})

// Principal ruling: the driver runs this task's dispatch-readiness gate
// from its own unsandboxed process, before every Developer turn — never
// inside the Developer's own sandbox, where either script's own `gh` call
// (spawned by `bun`, never typed directly) hits the denied forge-token
// file. `checkTaskDispatchReadiness` is the pure composition this gets
// built from — `runGate` injected so these tests never shell out to a real
// `bun`/forge.
const ACTIVE_LOCAL_GATE = () => ({ control: 'local-gate', active: true, detail: '', remedy: '' })

describe('checkTaskDispatchReadiness', () => {
  it('runs both scripts with <tranche> <n> derived from a task/<tranche>/<n> branch, and is ready when both exit clean', () => {
    const calls: { script: string; args: readonly string[] }[] = []
    const result = checkTaskDispatchReadiness(
      'task/agent-confinement-v1/7',
      (script, args) => {
        calls.push({ script, args })
        return `${script} ok`
      },
      ACTIVE_LOCAL_GATE
    )
    expect(result.ready).toBe(true)
    expect(calls.map((c) => c.args)).toEqual([
      ['agent-confinement-v1', '7'],
      ['agent-confinement-v1', '7', '--existing-work']
    ])
    expect(calls[0]?.script.endsWith('check-dispatch-readiness.ts')).toBe(true)
    expect(calls[1]?.script.endsWith('verify-dispatch.ts')).toBe(true)
    expect(result.output).toContain('check-dispatch-readiness.ts ok')
    expect(result.output).toContain('verify-dispatch.ts ok')
  })

  it('runs both scripts with --issue <n> derived from a task/issue-<n> branch', () => {
    const calls: { script: string; args: readonly string[] }[] = []
    checkTaskDispatchReadiness(
      'task/issue-600',
      (script, args) => {
        calls.push({ script, args })
        return 'ok'
      },
      ACTIVE_LOCAL_GATE
    )
    expect(calls.map((c) => c.args)).toEqual([
      ['--issue', '600'],
      ['--issue', '600', '--existing-work']
    ])
  })

  it('is NOT ready, and stages the thrown stdout/stderr, when either script exits non-zero', () => {
    const result = checkTaskDispatchReadiness(
      'task/agent-confinement-v1/7',
      (script) => {
        if (script.includes('check-dispatch-readiness')) return 'READY TO DISPATCH'
        const err = new Error('Command failed') as Error & { stdout: string; stderr: string }
        err.stdout = ''
        err.stderr = 'dispatch-gate depends-on-not-merged: task 6 is not merged yet.'
        throw err
      },
      ACTIVE_LOCAL_GATE
    )
    expect(result.ready).toBe(false)
    expect(result.output).toContain('READY TO DISPATCH')
    expect(result.output).toContain('dispatch-gate depends-on-not-merged')
  })

  it('is NOT ready, with no script ever run, when the branch matches neither task shape', () => {
    const calls: unknown[] = []
    const result = checkTaskDispatchReadiness(
      'main',
      (script, args) => {
        calls.push({ script, args })
        return 'unreachable'
      },
      ACTIVE_LOCAL_GATE
    )
    expect(result.ready).toBe(false)
    expect(calls).toEqual([])
    expect(result.output).toContain("branch 'main' matches neither")
  })
})

// A Developer launch that ended without ever binding a vendor session has no
// session AND no turn state to lose, so recovery dispatches a fresh developer
// session instead of pausing the task forever; a launch whose process is still
// alive is never raced, and a bound session still resumes exactly.

const RECOVERY_HOST = 'recovery-test-host'

/** A launch record whose defaults describe a cleanly finished, session-bound launch; each case overrides only the lifecycle facts it exercises. */
function launchRecord(overrides: Partial<LaunchRecord> = {}): LaunchRecord {
  return {
    runId: 'run-1',
    role: 'developer',
    agent: 'claude',
    repo: { owner: 'acme', repo: 'widgets' },
    task: 734,
    pr: null,
    round: 1,
    attempt: 2,
    effectId: 'eff-1',
    dispatcherPid: 1000,
    childPid: 2000,
    childStartedAt: null,
    childCommand: null,
    host: RECOVERY_HOST,
    startedAt: '2026-09-26T00:00:00.000Z',
    status: 'completed',
    resumeId: 'sess-1',
    boundAt: '2026-09-26T00:00:01.000Z',
    finishedAt: '2026-09-26T00:00:02.000Z',
    failureReason: null,
    ...overrides
  }
}

/** Deps that find no process at all — the prior launch's child and dispatcher are both gone. */
const noProcess: ReconcileLaunchDeps = {
  isPidAlive: () => false,
  hostname: () => RECOVERY_HOST,
  getProcessSnapshot: () => null,
  terminateChild: () => {},
  selfPid: () => 4242
}

/** Deps under which `record`'s child still answers at its pid, parented to `ppid`, with only the pids in `alive` alive. */
function processAt(record: LaunchRecord, ppid: number, alive: number[]): ReconcileLaunchDeps {
  return {
    isPidAlive: (pid) => alive.includes(pid),
    hostname: () => RECOVERY_HOST,
    getProcessSnapshot: (pid) =>
      pid === record.childPid ? { ppid, startedAt: record.childStartedAt, command: record.childCommand } : null,
    terminateChild: () => {},
    selfPid: () => 4242
  }
}

/** The pre-spawn refusal shape `dispatchRole` writes: a terminal record, a reason, and no child pid ever stamped. */
function preSpawnRefusal(failureReason: LaunchRecord['failureReason']): { status: 'ok'; record: LaunchRecord } {
  return {
    status: 'ok',
    record: launchRecord({
      status: 'interrupted',
      failureReason,
      childPid: null,
      childStartedAt: null,
      childCommand: null,
      resumeId: null,
      boundAt: null,
      finishedAt: '2026-09-26T00:00:02.000Z'
    })
  }
}

/** A launch that spawned its child and ended with no session bound. */
function endedUnbound(overrides: Partial<LaunchRecord>): ParsedLaunch {
  return { status: 'ok', record: launchRecord({ resumeId: null, boundAt: null, ...overrides }) }
}

describe('reconcileLaunch — a launch that ended before binding a session dispatches fresh (O1)', () => {
  it.each([
    ['authentication-failed'],
    ['startup-failed'],
    ['hook-setup-failed'],
    ['refused'],
    ['connection-failed']
  ] as const)('a pre-spawn %s refusal dispatches fresh — never the continuity pause', (failureReason) => {
    const out = reconcileLaunch(preSpawnRefusal(failureReason), { requireContinuity: true }, noProcess)
    expect(out.kind).toBe('fresh')
  })

  it('a launch stopped by a signal before its session bound (process gone, no session) dispatches fresh', () => {
    const out = reconcileLaunch(
      endedUnbound({ status: 'interrupted', failureReason: 'signal' }),
      { requireContinuity: true },
      noProcess
    )
    expect(out.kind).toBe('fresh')
    if (out.kind === 'fresh') expect(out.outcome.status).toBe('cancelled')
  })

  it('a launch whose agent exited on a sign-in failure before binding dispatches fresh', () => {
    const out = reconcileLaunch(
      endedUnbound({ status: 'interrupted', failureReason: 'authentication-failed' }),
      { requireContinuity: true },
      noProcess
    )
    expect(out.kind).toBe('fresh')
  })

  it.each([['crash'], ['unbound'], ['timeout'], [null]] as const)(
    'a spawned launch that ended %s with no session bound dispatches fresh',
    (failureReason) => {
      const status = failureReason === null ? 'completed' : 'interrupted'
      const out = reconcileLaunch(endedUnbound({ status, failureReason }), { requireContinuity: true }, noProcess)
      expect(out.kind).toBe('fresh')
    }
  )

  it('a runner launch left `launched` with no child pid dispatches fresh once its dispatcher is gone', () => {
    // The Engine runner records no child pid; a run stopped before its session
    // bound leaves the record non-terminal, and the dispatcher is the probe.
    const parsed = endedUnbound({ status: 'launched', childPid: null, finishedAt: null })
    expect(reconcileLaunch(parsed, { requireContinuity: true }, noProcess).kind).toBe('fresh')
  })

  it('a launch left `launched` on another host, which can never be probed here, dispatches fresh', () => {
    const parsed = endedUnbound({ status: 'launched', childPid: null, finishedAt: null, host: 'elsewhere' })
    const deps = { ...noProcess, isPidAlive: () => true }
    expect(reconcileLaunch(parsed, { requireContinuity: true }, deps).kind).toBe('fresh')
  })

  it("carries the prior attempt's outcome and failure reason into the run-log line (O4)", () => {
    const out = reconcileLaunch(
      endedUnbound({ attempt: 7, status: 'interrupted', failureReason: 'signal' }),
      { requireContinuity: true },
      noProcess
    )
    if (out.kind !== 'fresh') throw new Error(`expected fresh, got ${out.kind}`)
    const line = freshDispatchLogLine(out)
    expect(line).toContain('launch_ended_unbound')
    expect(line).toContain('attempt=7')
    expect(line).toContain('outcome=cancelled')
    expect(line).toContain('reason=signal')
    expect(line).toContain('dispatching a fresh developer session')
  })
})

describe('reconcileLaunch — a launch whose process may still run is never raced (O2)', () => {
  it('a live prior launch, with no session bound, is reported live', () => {
    const record = launchRecord({ status: 'launched', resumeId: null, boundAt: null, finishedAt: null })
    const out = reconcileLaunch({ status: 'ok', record }, { requireContinuity: true }, processAt(record, 1000, [1000]))
    expect(out.kind).toBe('live')
  })

  it('an orphaned child not yet reaped pauses — never a fresh session beside it', () => {
    const record = launchRecord({ status: 'launched', resumeId: null, boundAt: null, finishedAt: null })
    // Alive, but reparented to init: still running until it is reaped.
    expect(launchEnded(record, processAt(record, 1, []))).toBe(false)
    const out = reconcileLaunch({ status: 'ok', record }, { requireContinuity: true }, processAt(record, 1, []))
    expect(out.kind).toBe('pause')
    if (out.kind === 'pause') expect(out.detail).toContain('may still be running')
  })

  it('a launch left `launched` with no child pid pauses while its dispatcher is still alive', () => {
    const parsed = endedUnbound({ status: 'launched', childPid: null, finishedAt: null })
    const deps = { ...noProcess, isPidAlive: (pid: number) => pid === 1000 }
    expect(reconcileLaunch(parsed, { requireContinuity: true }, deps).kind).toBe('pause')
  })
})

describe('reconcileLaunch — a bound session still resumes exactly (O3)', () => {
  it('a finished launch resumes its exact session', () => {
    const out = reconcileLaunch({ status: 'ok', record: launchRecord() }, { requireContinuity: true }, noProcess)
    expect(out).toMatchObject({ kind: 'resume', resumeId: 'sess-1' })
  })

  it('an attempt interrupted after binding resumes that exact session, never a fresh one', () => {
    const parsed: ParsedLaunch = {
      status: 'ok',
      record: launchRecord({ status: 'interrupted', failureReason: 'authentication-failed', resumeId: 'sess-live' })
    }
    expect(reconcileLaunch(parsed, { requireContinuity: true }, noProcess)).toMatchObject({
      kind: 'resume',
      resumeId: 'sess-live'
    })
  })
})

// --- the developer doctrine prepended to a fresh dispatch (role-reach-v1/2) ---

// A short version followed by the two checklist sections and an unrelated
// third — the reference-document shape `resolveDeveloperDoctrineText` reads for
// the core role. The trailing `---` rule closes the short version exactly as
// the real developer role file does.
const DEV_SHORT = 'THE SHORT VERSION.\n\nYou execute one brief on one branch.\n\n---'
const REFERENCE_BODY = [
  '## Stop conditions',
  '',
  'STOP when a pre-flight check fails.',
  '- a `depends-on` PR is not merged',
  '',
  '## What the Developer does NOT do',
  '',
  'Author own briefs.',
  '',
  '## Verification before reporting done',
  '',
  'Run typecheck, lint, tests before opening the PR.',
  '',
  '## Verification — the phase between review and merge',
  '',
  'Runs the Test Plan against a booted app.'
].join('\n')

describe('extractDeveloperSection', () => {
  it('returns a `## <heading>` section body up to the next `## ` heading, trimmed', () => {
    expect(extractDeveloperSection(REFERENCE_BODY, 'Stop conditions')).toBe(
      'STOP when a pre-flight check fails.\n- a `depends-on` PR is not merged'
    )
    // Bounded by the NEXT `## ` — never bleeds into `## Verification — the
    // phase between review and merge`, which follows it.
    expect(extractDeveloperSection(REFERENCE_BODY, 'Verification before reporting done')).toBe(
      'Run typecheck, lint, tests before opening the PR.'
    )
  })

  it('returns an empty string when the heading is absent', () => {
    expect(extractDeveloperSection(REFERENCE_BODY, 'What you check')).toBe('')
  })
})

describe('assembleDeveloperDoctrine', () => {
  it('is the short version (trailing rule stripped) plus both checklist sections, in doctrine order', () => {
    const out = assembleDeveloperDoctrine(DEV_SHORT, REFERENCE_BODY)
    expect(out).toBe(
      [
        'THE SHORT VERSION.\n\nYou execute one brief on one branch.',
        '## Stop conditions\n\nSTOP when a pre-flight check fails.\n- a `depends-on` PR is not merged',
        '## Verification before reporting done\n\nRun typecheck, lint, tests before opening the PR.'
      ].join('\n\n')
    )
    // The trailing `---` that closes the short version never survives into the block.
    expect(out).not.toContain('---')
    // The two headings appear in the ruled order — Stop conditions before Verification.
    const [a, b] = DEVELOPER_CHECKLIST_HEADINGS
    expect((out ?? '').indexOf(`## ${a}`)).toBeLessThan((out ?? '').indexOf(`## ${b}`))
  })

  it('drops a section absent from the source rather than fabricating it — the reviewer graceful-degrade precedent', () => {
    const onlyStop = '## Stop conditions\n\nSTOP when a pre-flight check fails.'
    expect(assembleDeveloperDoctrine(DEV_SHORT, onlyStop)).toBe(
      'THE SHORT VERSION.\n\nYou execute one brief on one branch.\n\n## Stop conditions\n\nSTOP when a pre-flight check fails.'
    )
  })

  it('returns the short version alone when the source carries neither section', () => {
    expect(assembleDeveloperDoctrine(DEV_SHORT, 'no headings here')).toBe(
      'THE SHORT VERSION.\n\nYou execute one brief on one branch.'
    )
  })

  it('reads both sections from the same body — the adopter-override shape, where they live inline', () => {
    const overrideBody = `${DEV_SHORT}\n\n${REFERENCE_BODY}`
    const out = assembleDeveloperDoctrine(DEV_SHORT, overrideBody)
    expect(out).toContain('## Stop conditions')
    expect(out).toContain('## Verification before reporting done')
  })

  it('returns null when there is no short version at all (an unresolved role)', () => {
    expect(assembleDeveloperDoctrine(null, REFERENCE_BODY)).toBeNull()
    expect(assembleDeveloperDoctrine('   \n  ', REFERENCE_BODY)).toBeNull()
  })
})

describe('renderDeveloperDoctrineBlock', () => {
  it('labels the block and names the doctrine COMMAND, never a repository path an adopter lacks (O2)', () => {
    const block = renderDeveloperDoctrineBlock(assembleDeveloperDoctrine(DEV_SHORT, REFERENCE_BODY) ?? '')
    expect(block).toContain('YOUR ROLE DOCTRINE')
    expect(block).toContain('THE SHORT VERSION.')
    expect(block).toContain('## Stop conditions')
    expect(block).toContain(' doctrine --role developer --print')
    expect(block).not.toContain('executing/developer/doctrine.md')
  })

  it('names the command form it is handed, and the published one when handed none (O1)', () => {
    const given = renderDeveloperDoctrineBlock('doctrine', 'bun apps/cli/src/index.ts')
    expect(given).toContain('`bun apps/cli/src/index.ts doctrine --role developer --print`')
    const bare = renderDeveloperDoctrineBlock('doctrine')
    expect(bare).toContain(`\`${briefCliInvocation(null, '')} doctrine --role developer --print\``)
    expect(bare).not.toContain('apps/cli')
  })

  it('says a dispatched session gives no read receipt, and a missing doctrine still sends no block (O1, O3)', () => {
    const block = renderDeveloperDoctrineBlock(assembleDeveloperDoctrine(DEV_SHORT, REFERENCE_BODY) ?? '')
    expect(block).toContain('A session the review loop dispatched gives no receipt')
    expect(assembleDeveloperDoctrine('   \n  ', REFERENCE_BODY)).toBeNull()
  })
})

// O1: real git, real worktree — `createTaskWorktree`
// shells out directly (`sh()`, no injectable deps), so these drive a real
// local checkout with a real `origin` remote rather than faking git calls.
describe('createTaskWorktree (O1)', () => {
  function initRepoWithOrigin(): { repoDir: string; originDir: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-create-task-worktree-')))
    const originDir = join(base, 'origin.git')
    const repoDir = join(base, 'repo')
    execFileSync('git', ['init', '--bare', '-b', 'main', originDir])
    execFileSync('git', ['init', '-b', 'main', repoDir])
    const run = (args: string[]): void => {
      execFileSync('git', args, { cwd: repoDir })
    }
    run(['config', 'user.email', 'test@example.com'])
    run(['config', 'user.name', 'Test'])
    run(['commit', '--allow-empty', '-m', 'initial'])
    run(['remote', 'add', 'origin', originDir])
    run(['push', 'origin', 'main'])
    run(['fetch', 'origin'])
    return { repoDir, originDir }
  }

  const cwdStack: string[] = []
  function withCwd<T>(dir: string, fn: () => T): T {
    cwdStack.push(process.cwd())
    process.chdir(dir)
    try {
      return fn()
    } finally {
      const prev = cwdStack.pop()
      if (prev) process.chdir(prev)
    }
  }

  const cleanupDirs: string[] = []
  afterEach(() => {
    for (const d of cleanupDirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('creates the worktree on a fresh branch cut from origin/main, then pushes it from the worktree with upstream set', () => {
    const { repoDir, originDir } = initRepoWithOrigin()
    cleanupDirs.push(repoDir, originDir)
    const branch = 'task/x/1'

    withCwd(repoDir, () => createTaskWorktree(branch))

    const worktreeDir = join(repoDir, '.worktrees', branch)
    expect(existsSync(worktreeDir)).toBe(true)
    const checkedOutBranch = execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8'
    }).trim()
    expect(checkedOutBranch).toBe(branch)

    // Pushed FROM the worktree, reached the remote, and the worktree's own
    // upstream is now set (never the bare `--no-track origin/main` the
    // `--no-track` flag left it with at creation).
    const remoteBranches = execFileSync('git', ['-C', originDir, 'branch', '--list', branch], { encoding: 'utf8' })
    expect(remoteBranches).toContain(branch)
    const upstream = execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`], {
      encoding: 'utf8'
    }).trim()
    expect(upstream).toBe(`origin/${branch}`)
  })

  // Ruling 1, finding 4: a regression test that fails if `--no-verify` is
  // ever dropped from the branch-creation ref push. A managed pre-push hook
  // that unconditionally exits 1 stands in for the real dispatch-readiness
  // gate a fresh worktree (no `apps/cli/dist`) cannot pass — hooks live in
  // the shared `.git` common dir, so this one hook covers a push run from
  // either the main checkout or the worktree. `createTaskWorktree` must
  // still succeed (the ref push is commit-free and `--no-verify`d), proving
  // the hook was bypassed rather than satisfied.
  it('creates the remote branch even when the local pre-push hook unconditionally refuses (--no-verify)', () => {
    const { repoDir, originDir } = initRepoWithOrigin()
    cleanupDirs.push(repoDir, originDir)
    const branch = 'task/x/3'

    const hooksDir = join(repoDir, '.git', 'hooks')
    mkdirSync(hooksDir, { recursive: true })
    const hookPath = join(hooksDir, 'pre-push')
    writeFileSync(hookPath, '#!/bin/sh\nexit 1\n', { mode: 0o755 })

    withCwd(repoDir, () => createTaskWorktree(branch))

    const remoteBranches = execFileSync('git', ['-C', originDir, 'branch', '--list', branch], { encoding: 'utf8' })
    expect(remoteBranches).toContain(branch)
    const worktreeDir = join(repoDir, '.worktrees', branch)
    const upstream = execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`], {
      encoding: 'utf8'
    }).trim()
    expect(upstream).toBe(`origin/${branch}`)
  })

  it('reuses an already-existing worktree rather than recreating it (Traps to avoid)', () => {
    const { repoDir, originDir } = initRepoWithOrigin()
    cleanupDirs.push(repoDir, originDir)
    const branch = 'task/x/2'

    withCwd(repoDir, () => createTaskWorktree(branch))
    const worktreeDir = join(repoDir, '.worktrees', branch)
    const headAfterFirst = execFileSync('git', ['-C', worktreeDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

    // A second call must not attempt `git worktree add` again (which would
    // fail outright against an already-existing branch/dir) — it only
    // re-pushes/re-asserts the upstream.
    withCwd(repoDir, () => createTaskWorktree(branch))
    const headAfterSecond = execFileSync('git', ['-C', worktreeDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    expect(headAfterSecond).toBe(headAfterFirst)
  })

  describe('git ignores the worktrees folder', () => {
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

    function repo(): string {
      const { repoDir, originDir } = initRepoWithOrigin()
      cleanupDirs.push(repoDir, originDir)
      return repoDir
    }

    const excludePath = (repoDir: string): string => join(repoDir, '.git', 'info', 'exclude')
    const ruleLines = (repoDir: string): number =>
      readFileSync(excludePath(repoDir), 'utf8')
        .split('\n')
        .filter((line) => line === '/.worktrees/').length
    const create = (dir: string, branch: string): void => withCwd(dir, () => createTaskWorktree(branch))

    it('keeps the worktree out of `git add -A` and the main folder status', () => {
      const repoDir = repo()
      create(repoDir, 'task/x/1')

      git(repoDir, 'add', '-A')
      expect(git(repoDir, 'diff', '--cached', '--name-only')).toBe('')
      const worktreeDir = join(repoDir, '.worktrees', 'task/x/1')
      writeFileSync(join(worktreeDir, 'work.txt'), 'work\n')
      git(worktreeDir, 'add', 'work.txt')
      git(worktreeDir, 'commit', '-m', 'work')
      expect(git(repoDir, 'status', '--porcelain')).toBe('')
    })

    it('writes the rule once however many worktrees are made', () => {
      const repoDir = repo()
      create(repoDir, 'task/x/1')
      create(repoDir, 'task/x/2')
      create(repoDir, 'task/x/1')

      expect(ruleLines(repoDir)).toBe(1)
    })

    it('keeps a last line that has no line end whole', () => {
      const repoDir = repo()
      writeFileSync(excludePath(repoDir), '# mine\nnotes.txt')
      create(repoDir, 'task/x/1')

      expect(readFileSync(excludePath(repoDir), 'utf8')).toBe('# mine\nnotes.txt\n/.worktrees/\n')
    })

    it('makes the missing info folder', () => {
      const repoDir = repo()
      rmSync(join(repoDir, '.git', 'info'), { recursive: true, force: true })
      create(repoDir, 'task/x/1')

      expect(ruleLines(repoDir)).toBe(1)
    })

    it('adds no line when the repository already ignores the folder', () => {
      const repoDir = repo()
      writeFileSync(join(repoDir, '.gitignore'), '.worktrees/\n')
      create(repoDir, 'task/x/1')

      expect(ruleLines(repoDir)).toBe(0)
    })

    it('writes the shared file when called from a linked worktree', () => {
      const repoDir = repo()
      const linked = `${repoDir}-linked`
      cleanupDirs.push(linked)
      git(repoDir, 'worktree', 'add', '-b', 'side', linked)
      create(linked, 'task/x/1')

      expect(ruleLines(repoDir)).toBe(1)
      expect(git(linked, 'status', '--porcelain')).toBe('')
    })

    it('leaves a folder of the same name deeper in the project visible', () => {
      const repoDir = repo()
      create(repoDir, 'task/x/1')
      mkdirSync(join(repoDir, 'docs', '.worktrees'), { recursive: true })
      writeFileSync(join(repoDir, 'docs', '.worktrees', 'page.md'), 'page\n')

      expect(git(repoDir, 'status', '--porcelain', '-uall')).toBe('?? docs/.worktrees/page.md')
    })

    it('writes the rule for an existing worktree at the next start', () => {
      const repoDir = repo()
      create(repoDir, 'task/x/1')
      writeFileSync(excludePath(repoDir), '')
      create(repoDir, 'task/x/1')

      expect(ruleLines(repoDir)).toBe(1)
    })

    // Permissions, not a folder in the file's place: git itself refuses every checkout and status on a folder there.
    it.each([
      ['neither read nor written', 0o000],
      ['not written', 0o444]
    ])('still makes the worktree when info/exclude can be %s', (_case, mode) => {
      const repoDir = repo()
      writeFileSync(excludePath(repoDir), '# mine\n')
      chmodSync(excludePath(repoDir), mode)
      create(repoDir, 'task/x/1')
      chmodSync(excludePath(repoDir), 0o644)

      expect(existsSync(join(repoDir, '.worktrees', 'task/x/1', '.git'))).toBe(true)
      expect(readFileSync(excludePath(repoDir), 'utf8')).toBe('# mine\n')
    })
  })
})

// The controller's own steps on a task worktree start no hook, committed or left behind untracked.
describe('no hook of the worktree runs', () => {
  let programs: LeftBehind
  let base: string
  const home = process.cwd()
  beforeEach(() => {
    programs = leftBehindPrograms()
    base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-left-behind-worktree-')))
  })
  afterEach(() => {
    process.chdir(home)
    programs.restore()
    rmSync(base, { recursive: true, force: true })
  })

  const BRANCH = 'task/issue-9'
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  /** A checkout with an `origin`, its hooks armed, the process standing in it. */
  function setup() {
    const originDir = join(base, 'origin.git')
    const repoDir = join(base, 'repo')
    git(base, 'init', '-q', '--bare', '-b', 'main', originDir)
    git(base, 'init', '-q', '-b', 'main', repoDir)
    git(repoDir, 'config', 'user.name', 't')
    git(repoDir, 'config', 'user.email', 't@t')
    git(repoDir, 'commit', '-q', '--allow-empty', '-m', 'initial')
    const arm = programs.commitHook(repoDir)
    git(repoDir, 'remote', 'add', 'origin', originDir)
    git(repoDir, 'push', '-q', 'origin', 'main')
    git(repoDir, 'fetch', '-q', 'origin')
    arm()
    process.chdir(repoDir)
    return { repoDir, originDir, worktreeDir: join(repoDir, '.worktrees', BRANCH) }
  }

  /** A commit pushed to `ref` from another clone, so the checkout under test starts no hook making it. */
  function moveRemote(originDir: string, from: string, ref: string): string {
    const other = join(base, `other-${ref}`.replaceAll('/', '-'))
    git(base, 'clone', '-q', '-b', from, originDir, other)
    git(other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'moved')
    git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${ref}`)
    return git(other, 'rev-parse', 'HEAD')
  }

  it('on the creation of a worktree and its remote branch', () => {
    const { worktreeDir } = setup()
    createTaskWorktree(BRANCH)
    expect(existsSync(worktreeDir)).toBe(true)
    expect(programs.written()).toBe('')
  })

  it('on the creation of a worktree from the branch already on origin, new local branch or not', () => {
    const { repoDir, originDir, worktreeDir } = setup()
    const head = moveRemote(originDir, 'main', BRANCH)
    createTaskWorktree(BRANCH)
    expect(git(worktreeDir, 'rev-parse', 'HEAD')).toBe(head)
    expect(programs.written()).toBe('')
    git(repoDir, '-c', 'core.hooksPath=/dev/null', 'worktree', 'remove', '--force', worktreeDir)
    createTaskWorktreeFromRemote(BRANCH)
    expect(git(worktreeDir, 'rev-parse', 'HEAD')).toBe(head)
    expect(programs.written()).toBe('')
  })

  it('on the reset of an empty branch to the default tip', () => {
    const { originDir, worktreeDir } = setup()
    createTaskWorktree(BRANCH)
    const tip = moveRemote(originDir, 'main', 'main')
    programs.clear()
    createTaskWorktree(BRANCH, { branchHasTaskCommits: false })
    expect(git(worktreeDir, 'rev-parse', 'HEAD')).toBe(tip)
    expect(git(originDir, 'rev-parse', BRANCH)).toBe(tip)
    expect(programs.written()).toBe('')
  })

  it('on the catch-up of a worktree with its remote branch', () => {
    const { originDir, worktreeDir } = setup()
    createTaskWorktree(BRANCH)
    const head = moveRemote(originDir, BRANCH, BRANCH)
    programs.clear()
    createTaskWorktree(BRANCH)
    expect(git(worktreeDir, 'rev-parse', 'HEAD')).toBe(head)
    expect(programs.written()).toBe('')
  })
})

// A restarted task's existing worktree is reconciled with the remote branch,
// never overwritten: real git, a real `origin`, a default branch that moves on.
describe('createTaskWorktree on a restart with an existing worktree', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function setup(): { repoDir: string; originDir: string; worktreeDir: string; branch: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-restart-worktree-')))
    dirs.push(base)
    const originDir = join(base, 'origin.git')
    const repoDir = join(base, 'repo')
    execFileSync('git', ['init', '--bare', '-b', 'main', originDir])
    execFileSync('git', ['init', '-b', 'main', repoDir])
    const git = (args: string[], cwd = repoDir): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    git(['commit', '--allow-empty', '-m', 'initial'])
    git(['remote', 'add', 'origin', originDir])
    git(['push', 'origin', 'main'])
    git(['fetch', 'origin'])
    const branch = 'task/issue-9'
    const cwd = process.cwd()
    process.chdir(repoDir)
    try {
      createTaskWorktree(branch)
    } finally {
      process.chdir(cwd)
    }
    return { repoDir, originDir, worktreeDir: join(repoDir, '.worktrees', branch), branch }
  }

  function advanceMain(repoDir: string): void {
    writeFileSync(join(repoDir, 'from-main.txt'), 'main moved on\n')
    execFileSync('git', ['add', 'from-main.txt'], { cwd: repoDir })
    execFileSync('git', ['commit', '-m', 'main moves on'], { cwd: repoDir })
    execFileSync('git', ['push', 'origin', 'main'], { cwd: repoDir })
  }

  const rev = (dir: string, ref: string): string =>
    execFileSync('git', ['-C', dir, 'rev-parse', ref], { encoding: 'utf8' }).trim()

  it('leaves the remote branch unmoved and the task publishes only its own paths', () => {
    const { repoDir, originDir, worktreeDir, branch } = setup()
    const remoteBefore = rev(originDir, branch)
    writeFileSync(join(worktreeDir, 'own-work.txt'), 'unpublished\n')
    advanceMain(repoDir)

    const cwd = process.cwd()
    process.chdir(repoDir)
    try {
      createTaskWorktree(branch)
    } finally {
      process.chdir(cwd)
    }

    expect(rev(originDir, branch)).toBe(remoteBefore)
    expect(existsSync(join(worktreeDir, 'own-work.txt'))).toBe(true)
    expect(rev(worktreeDir, 'HEAD')).toBe(remoteBefore)
  })

  it('creates a missing remote branch at the worktree head, not at the default branch tip', () => {
    const { repoDir, originDir, worktreeDir, branch } = setup()
    const worktreeHead = rev(worktreeDir, 'HEAD')
    execFileSync('git', ['push', 'origin', `:refs/heads/${branch}`], { cwd: repoDir })
    advanceMain(repoDir)

    const cwd = process.cwd()
    process.chdir(repoDir)
    try {
      createTaskWorktree(branch)
    } finally {
      process.chdir(cwd)
    }

    expect(rev(originDir, branch)).toBe(worktreeHead)
    expect(rev(originDir, 'main')).not.toBe(worktreeHead)
  })

  it('throws with both heads named when the worktree cannot fast-forward to the remote branch', () => {
    const { repoDir, originDir, worktreeDir, branch } = setup()
    writeFileSync(join(worktreeDir, 'own.txt'), 'task commit\n')
    execFileSync('git', ['-C', worktreeDir, 'add', 'own.txt'])
    execFileSync('git', ['-C', worktreeDir, 'commit', '-m', 'task commit'])
    const worktreeHead = rev(worktreeDir, 'HEAD')
    // Another machine put a different commit on the remote branch.
    const other = join(repoDir, '..', 'other')
    execFileSync('git', ['clone', '-b', branch, originDir, other])
    writeFileSync(join(other, 'elsewhere.txt'), 'elsewhere\n')
    execFileSync('git', ['-C', other, 'add', 'elsewhere.txt'])
    execFileSync('git', ['-C', other, '-c', 'user.email=a@b.c', '-c', 'user.name=T', 'commit', '-m', 'elsewhere'])
    execFileSync('git', ['-C', other, 'push', 'origin', branch])
    const remoteHead = rev(originDir, branch)

    const cwd = process.cwd()
    process.chdir(repoDir)
    let thrown: unknown
    try {
      createTaskWorktree(branch)
    } catch (err) {
      thrown = err
    } finally {
      process.chdir(cwd)
    }

    expect(thrown).toBeInstanceOf(TaskWorktreeDivergedError)
    const diverged = thrown as TaskWorktreeDivergedError
    expect(diverged.branch).toBe(branch)
    expect(diverged.worktreeHead).toBe(worktreeHead)
    expect(diverged.remoteHead).toBe(remoteHead)
    expect(rev(originDir, branch)).toBe(remoteHead)
  })

  function createIn(repoDir: string, branch: string, opts: { branchHasTaskCommits?: boolean }): void {
    const cwd = process.cwd()
    process.chdir(repoDir)
    try {
      createTaskWorktree(branch, opts)
    } finally {
      process.chdir(cwd)
    }
  }

  it('moves an empty branch worktree and its remote branch to the default tip', () => {
    const { repoDir, originDir, worktreeDir, branch } = setup()
    const oldTip = rev(worktreeDir, 'HEAD')
    advanceMain(repoDir)
    const newTip = rev(originDir, 'main')
    expect(newTip).not.toBe(oldTip)

    createIn(repoDir, branch, { branchHasTaskCommits: false })

    expect(rev(worktreeDir, 'HEAD')).toBe(newTip)
    expect(rev(originDir, branch)).toBe(newTip)
    expect(existsSync(join(worktreeDir, 'from-main.txt'))).toBe(true)
  })

  it('leaves a worktree whose branch has task commits where it is', () => {
    const { repoDir, originDir, worktreeDir, branch } = setup()
    writeFileSync(join(worktreeDir, 'own.txt'), 'task commit\n')
    execFileSync('git', ['-C', worktreeDir, 'add', 'own.txt'])
    execFileSync('git', ['-C', worktreeDir, 'commit', '-m', 'task commit'])
    execFileSync('git', ['-C', worktreeDir, 'push', '--no-verify', 'origin', `HEAD:refs/heads/${branch}`])
    const taskHead = rev(worktreeDir, 'HEAD')
    advanceMain(repoDir)

    createIn(repoDir, branch, { branchHasTaskCommits: true })

    expect(rev(worktreeDir, 'HEAD')).toBe(taskHead)
    expect(rev(originDir, branch)).toBe(taskHead)
    expect(existsSync(join(worktreeDir, 'from-main.txt'))).toBe(false)
  })

  it('leaves a worktree holding a local commit no push carried, even on a remote branch with none', () => {
    const { repoDir, originDir, worktreeDir, branch } = setup()
    const remoteBefore = rev(originDir, branch)
    writeFileSync(join(worktreeDir, 'own.txt'), 'unpushed task commit\n')
    execFileSync('git', ['-C', worktreeDir, 'add', 'own.txt'])
    execFileSync('git', ['-C', worktreeDir, 'commit', '-m', 'unpushed task commit'])
    const localHead = rev(worktreeDir, 'HEAD')
    advanceMain(repoDir)

    createIn(repoDir, branch, { branchHasTaskCommits: false })

    expect(rev(worktreeDir, 'HEAD')).toBe(localHead)
    expect(rev(originDir, branch)).toBe(remoteBefore)
  })

  it('measures changed paths from the merge base when the pushed head is not an ancestor of the worktree head', () => {
    const { repoDir, worktreeDir } = setup()
    const base = rev(worktreeDir, 'HEAD')
    advanceMain(repoDir)
    const mainTip = rev(repoDir, 'origin/main')
    writeFileSync(join(worktreeDir, 'own.txt'), 'task\n')
    execFileSync('git', ['-C', worktreeDir, 'add', 'own.txt'])
    execFileSync('git', ['-C', worktreeDir, 'commit', '-m', 'task'])

    // The newer default-branch tip is not an ancestor of the task's head.
    expect(ownChangesRangeBase(worktreeDir, mainTip)).toBe(base)
    const paths = execFileSync(
      'git',
      ['-C', worktreeDir, 'diff', '--name-only', ownChangesRangeBase(worktreeDir, mainTip) ?? ''],
      {
        encoding: 'utf8'
      }
    )
      .trim()
      .split('\n')
    expect(paths).toEqual(['own.txt'])
    // An ancestor stays the bound as it is; no bound stays none.
    expect(ownChangesRangeBase(worktreeDir, base)).toBe(base)
    expect(ownChangesRangeBase(worktreeDir, null)).toBeNull()
  })
})

describe('createTaskWorktreeFromRemote', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

  function setup(): { repoDir: string; originDir: string; remoteHead: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-from-remote-')))
    dirs.push(base)
    const originDir = join(base, 'origin.git')
    const repoDir = join(base, 'repo')
    const otherDir = join(base, 'other')
    execFileSync('git', ['init', '--bare', '-b', 'main', originDir])
    for (const dir of [repoDir, otherDir]) {
      execFileSync('git', ['init', '-b', 'main', dir])
      git(dir, 'config', 'user.email', 'test@example.com')
      git(dir, 'config', 'user.name', 'Test')
      git(dir, 'remote', 'add', 'origin', originDir)
    }
    git(repoDir, 'commit', '--allow-empty', '-m', 'initial')
    git(repoDir, 'push', 'origin', 'main')
    // Another machine pushes the task branch with a task commit.
    git(otherDir, 'fetch', 'origin')
    git(otherDir, 'checkout', '-b', 'task/x/2', 'origin/main')
    git(otherDir, 'commit', '--allow-empty', '-m', 'task work')
    git(otherDir, 'push', 'origin', 'task/x/2')
    return { repoDir, originDir, remoteHead: git(otherDir, 'rev-parse', 'HEAD') }
  }

  function inDir<T>(dir: string, fn: () => T): T {
    const prev = process.cwd()
    process.chdir(dir)
    try {
      return fn()
    } finally {
      process.chdir(prev)
    }
  }

  it('creates a tracking worktree at the pushed head though this machine never fetched the branch', () => {
    const { repoDir, remoteHead } = setup()
    inDir(repoDir, () => createTaskWorktreeFromRemote('task/x/2'))
    const wt = join(repoDir, '.worktrees', 'task/x/2')
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(remoteHead)
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'task/x/2@{upstream}')).toBe('origin/task/x/2')
  })

  it('reuses a local branch at the remote head', () => {
    const { repoDir, remoteHead } = setup()
    git(repoDir, 'fetch', 'origin')
    git(repoDir, 'branch', 'task/x/2', remoteHead)
    inDir(repoDir, () => createTaskWorktreeFromRemote('task/x/2'))
    expect(git(join(repoDir, '.worktrees', 'task/x/2'), 'rev-parse', 'HEAD')).toBe(remoteHead)
  })

  it('refuses a local branch at another head, naming both heads, and leaves it untouched', () => {
    const { repoDir, remoteHead } = setup()
    git(repoDir, 'branch', 'task/x/2', 'main')
    const localHead = git(repoDir, 'rev-parse', 'task/x/2')
    expect(() => inDir(repoDir, () => createTaskWorktreeFromRemote('task/x/2'))).toThrow(
      new RegExp(`${localHead}[\\s\\S]*${remoteHead}`)
    )
    expect(git(repoDir, 'rev-parse', 'task/x/2')).toBe(localHead)
    expect(existsSync(join(repoDir, '.worktrees', 'task/x/2'))).toBe(false)
  })
})

describe('retryOnConfigLock', () => {
  it('waits out a held .git/config lock, then writes', () => {
    let calls = 0
    const waits: number[] = []
    const result = retryOnConfigLock(
      () => {
        calls += 1
        if (calls < 3) throw new Error('error: could not lock config file .git/config: File exists')
        return 'written'
      },
      (ms) => void waits.push(ms)
    )
    expect(result).toBe('written')
    expect(waits).toEqual([500, 500])
  })

  it('any other failure is thrown at once', () => {
    let calls = 0
    expect(() =>
      retryOnConfigLock(
        () => {
          calls += 1
          throw new Error('fatal: not a git repository')
        },
        () => {}
      )
    ).toThrow('not a git repository')
    expect(calls).toBe(1)
  })

  describe('a lock left behind', () => {
    const dirs: string[] = []
    afterEach(() => {
      for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
    })
    const LOCKED = 'error: could not lock config file .git/config: File exists'
    const NOW = 1_000_000_000_000

    function lockAged(ageMs: number): { lockPath: string; logs: string[]; env: ConfigLockEnv } {
      const dir = mkdtempSync(join(tmpdir(), 'vinaya-config-lock-'))
      dirs.push(dir)
      const lockPath = join(dir, 'config.lock')
      writeFileSync(lockPath, '')
      utimesSync(lockPath, (NOW - ageMs) / 1000, (NOW - ageMs) / 1000)
      const logs: string[] = []
      return { lockPath, logs, env: { lockPath: () => lockPath, now: () => NOW, log: (line) => void logs.push(line) } }
    }

    it('is removed once after every retry, logged with its path and age, and the write is made once more', () => {
      const { lockPath, logs, env } = lockAged(CONFIG_LOCK_STALE_MS + 5 * 60_000)
      let calls = 0
      const waits: number[] = []
      const result = retryOnConfigLock(
        () => {
          calls += 1
          if (existsSync(lockPath)) throw new Error(LOCKED)
          return 'written'
        },
        (ms) => void waits.push(ms),
        env
      )
      expect(result).toBe('written')
      expect(calls).toBe(6)
      expect(waits).toEqual([500, 500, 500, 500])
      expect(existsSync(lockPath)).toBe(false)
      expect(logs).toHaveLength(1)
      expect(logs[0]).toContain(lockPath)
      expect(logs[0]).toContain('15 minutes')
    })

    it('younger than the stale age is kept, and the write fails as before after its retries', () => {
      const { lockPath, logs, env } = lockAged(CONFIG_LOCK_STALE_MS - 60_000)
      let calls = 0
      expect(() =>
        retryOnConfigLock(
          () => {
            calls += 1
            throw new Error(LOCKED)
          },
          () => {},
          env
        )
      ).toThrow('could not lock config file')
      expect(calls).toBe(5)
      expect(existsSync(lockPath)).toBe(true)
      expect(logs).toEqual([])
    })

    it('removed lock does not excuse a second failure: the retry write throws', () => {
      const { env } = lockAged(CONFIG_LOCK_STALE_MS * 2)
      let calls = 0
      expect(() =>
        retryOnConfigLock(
          () => {
            calls += 1
            throw new Error(LOCKED)
          },
          () => {},
          env
        )
      ).toThrow('could not lock config file')
      expect(calls).toBe(6)
    })

    it('the worktree-from-remote upstream write waits out and clears a stale repository config lock', () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-config-lock-repo-')))
      dirs.push(base)
      const originDir = join(base, 'origin.git')
      const repoDir = join(base, 'repo')
      const git = (cwd: string, ...args: string[]): string =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
      execFileSync('git', ['init', '--bare', '-b', 'main', originDir])
      execFileSync('git', ['init', '-b', 'main', repoDir])
      git(repoDir, 'config', 'user.email', 'test@example.com')
      git(repoDir, 'config', 'user.name', 'Test')
      git(repoDir, 'remote', 'add', 'origin', originDir)
      git(repoDir, 'commit', '--allow-empty', '-m', 'initial')
      git(repoDir, 'push', 'origin', 'main')
      git(repoDir, 'push', 'origin', 'main:refs/heads/task/x/3')
      git(repoDir, 'fetch', 'origin')
      git(repoDir, 'branch', 'task/x/3', 'main')
      const lockPath = join(repoDir, '.git', 'config.lock')
      writeFileSync(lockPath, '')
      const old = (Date.now() - CONFIG_LOCK_STALE_MS - 60_000) / 1000
      utimesSync(lockPath, old, old)
      const prev = process.cwd()
      process.chdir(repoDir)
      try {
        createTaskWorktreeFromRemote('task/x/3')
      } finally {
        process.chdir(prev)
      }
      expect(existsSync(lockPath)).toBe(false)
      expect(git(join(repoDir, '.worktrees', 'task/x/3'), 'rev-parse', '--abbrev-ref', 'task/x/3@{upstream}')).toBe(
        'origin/task/x/3'
      )
    })
  })
})

/**
 * A `gh` on PATH whose GraphQL and REST budgets each answer or refuse as the
 * test says — the reads under test shell out to `gh`, so this is the seam.
 */
describe('reads through whichever GitHub budget is not spent', () => {
  const REFUSE_GRAPHQL = 'GraphQL: API rate limit already exceeded for user ID 1. (HTTP 403)'
  const REFUSE_REST = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)'
  const ENV_KEYS = [
    'PATH',
    'FAKE_GH_GRAPHQL',
    'FAKE_GH_REST',
    'FAKE_GH_LIST',
    'FAKE_GH_GQL_COMMENTS',
    'FAKE_GH_REST_COMMENTS',
    'GH_REPO',
    'VINAYA_DEV_REVIEW_LOOP_GH_RETRY_ATTEMPTS'
  ]
  let binDir: string
  const saved: Record<string, string | undefined> = {}

  function installGh(): void {
    binDir = mkdtempSync(join(tmpdir(), 'vinaya-fake-gh-'))
    const script = `#!/bin/sh
case "$*" in
  "repo view "*)
    if [ -n "$FAKE_GH_GRAPHQL" ]; then echo "$FAKE_GH_GRAPHQL" >&2; exit 1; fi
    echo 'acme/widgets' ;;
  "api repos/{owner}/{repo} --jq .full_name")
    if [ -n "$FAKE_GH_REST" ]; then echo "$FAKE_GH_REST" >&2; exit 1; fi
    echo 'acme/widgets' ;;
  "pr view "*"--json body")
    if [ -n "$FAKE_GH_GRAPHQL" ]; then echo "$FAKE_GH_GRAPHQL" >&2; exit 1; fi
    echo '{"body":"Closes #7 via graphql"}' ;;
  "pr view "*"--json comments"|"issue view "*"--json comments")
    if [ -n "$FAKE_GH_GRAPHQL" ]; then echo "$FAKE_GH_GRAPHQL" >&2; exit 1; fi
    if [ -n "$FAKE_GH_GQL_COMMENTS" ]; then echo "$FAKE_GH_GQL_COMMENTS"; exit 0; fi
    echo '{"comments":[{"body":"graphql comment","author":{"login":"principal-1"},"url":"u"}]}' ;;
  "api repos/{owner}/{repo}/pulls/"*)
    if [ -n "$FAKE_GH_REST" ]; then echo "$FAKE_GH_REST" >&2; exit 1; fi
    echo '{"body":"Closes #7 via rest"}' ;;
  "api repos/{owner}/{repo}/issues/"*|"api repos/acme/widgets/issues/"*)
    if [ -n "$FAKE_GH_REST" ]; then echo "$FAKE_GH_REST" >&2; exit 1; fi
    if [ -n "$FAKE_GH_REST_COMMENTS" ]; then echo "$FAKE_GH_REST_COMMENTS"; exit 0; fi
    case "$*" in
      *--include*) echo '[{"body":"rest comment","user":{"login":"principal-1"},"html_url":"https://github.com/acme/widgets/issues/7#issuecomment-3","created_at":"2026-12-22T11:00:00Z"}]' ;;
      *) echo '[{"body":"rest comment","user":{"login":"principal-1"},"html_url":"u"}]' ;;
    esac ;;
  "api graphql --include "*)
    if [ -n "$FAKE_GH_GRAPHQL" ]; then echo "$FAKE_GH_GRAPHQL" >&2; exit 1; fi
    echo '{"data":{"repository":{"issueOrPullRequest":{"__typename":"Issue","comments":{"nodes":[{"body":"graphql comment","author":{"login":"principal-1"},"url":"https://github.com/acme/widgets/issues/7#issuecomment-3","createdAt":"2026-12-22T10:00:00Z"}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}}' ;;
  "api -i graphql "*)
    printf 'HTTP/2.0 200 OK\\nX-Ratelimit-Remaining: 0\\nX-Ratelimit-Reset: 1800000000\\n\\n{}\\n'; exit 1 ;;
  "api rate_limit")
    echo '{"resources":{"graphql":{"remaining":0,"reset":1800000000},"core":{"remaining":0,"reset":1800000600}}}' ;;
  "pr list "*)
    if [ -n "$FAKE_GH_GRAPHQL" ]; then echo "$FAKE_GH_GRAPHQL" >&2; exit 1; fi
    echo "$FAKE_GH_LIST" ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
`
    const ghPath = join(binDir, 'gh')
    writeFileSync(ghPath, script)
    chmodSync(ghPath, 0o755)
  }

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key]
      if (key !== 'PATH') delete process.env[key]
    }
    process.env.VINAYA_DEV_REVIEW_LOOP_GH_RETRY_ATTEMPTS = '1'
    process.env.GH_REPO = 'acme/widgets'
    installGh()
    process.env.PATH = `${binDir}:${saved.PATH ?? ''}`
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(binDir, { recursive: true, force: true })
  })

  it('reads a pull request body through GraphQL while that budget has calls left', () => {
    expect(fetchPrBody(7)).toBe('Closes #7 via graphql')
  })

  it('reads the pull request body through REST when GraphQL refuses on the rate limit', () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    expect(fetchPrBody(7)).toBe('Closes #7 via rest')
  })

  it('refuses naming both resets when both budgets refuse the body read', () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    process.env.FAKE_GH_REST = REFUSE_REST
    expect(() => fetchPrBody(7)).toThrow(CodeHostBudgetsSpentError)
    expect(() => fetchPrBody(7)).toThrow(
      /GitHub rate limit \(GraphQL\), resets at .* UTC.*GitHub rate limit \(REST\), resets at .* UTC/
    )
  })

  it('does not fall back on a failure that is not a rate limit', () => {
    process.env.FAKE_GH_GRAPHQL = 'GraphQL: Could not resolve to a PullRequest with the number of 7.'
    expect(() => fetchPrBody(7)).toThrow(/Could not resolve/)
  })

  it('reads the ruling comments through GraphQL, as the same rows, when REST refuses on the rate limit', async () => {
    process.env.FAKE_GH_REST = REFUSE_REST
    expect(await readRulingCommentRows(7, 'pr')).toEqual([{ body: 'graphql comment', user: { login: 'principal-1' } }])
    expect(await readRulingCommentRows(7, 'issue')).toEqual([
      { body: 'graphql comment', user: { login: 'principal-1' } }
    ])
  })

  it('reads pull request comments through REST, as the same rows, when GraphQL refuses on the rate limit', () => {
    expect(readPrComments(7)).toEqual([{ body: 'graphql comment', author: 'principal-1', url: 'u' }])
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    expect(readPrComments(7)).toEqual([{ body: 'rest comment', author: 'principal-1', url: 'u' }])
    process.env.FAKE_GH_REST = REFUSE_REST
    expect(() => readPrComments(7)).toThrow(CodeHostBudgetsSpentError)
  })

  it('keeps reading task comments on the remaining budget, and refuses when both are spent', async () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    expect((await fetchTaskComments(7, 'test'))[0]?.body).toBe('rest comment')
    process.env.FAKE_GH_REST = REFUSE_REST
    await expect(fetchIssueRulings(7)).rejects.toThrow(CodeHostBudgetsSpentError)
  })

  /** With `GH_REPO` unset the repository is looked up; a directory of its own, so no earlier answer is kept. */
  async function lookingUpTheRepository(read: () => Promise<void>): Promise<void> {
    const cwd = process.cwd()
    delete process.env.GH_REPO
    process.chdir(binDir)
    try {
      await read()
    } finally {
      process.chdir(cwd)
    }
  }

  it('names the repository through REST when the lookup is refused on the GraphQL budget', async () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    await lookingUpTheRepository(async () => {
      expect((await fetchTaskComments(7, 'test'))[0]?.body).toBe('rest comment')
    })
  })

  it('refuses naming both resets when both budgets refuse the repository lookup', async () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    process.env.FAKE_GH_REST = REFUSE_REST
    await lookingUpTheRepository(async () => {
      await expect(fetchIssueRulings(7)).rejects.toThrow(CodeHostBudgetsSpentError)
      await expect(fetchIssueRulings(7)).rejects.toThrow(
        /GitHub rate limit \(GraphQL\), resets at .* UTC.*GitHub rate limit \(REST\), resets at .* UTC/
      )
    })
  })

  it('asks the budget for its reset when the refused task comment reads carry none', async () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    process.env.FAKE_GH_REST = REFUSE_REST
    await expect(fetchIssueRulings(7)).rejects.toThrow(
      /GitHub rate limit \(GraphQL\), resets at .* UTC.*GitHub rate limit \(REST\), resets at .* UTC/
    )
  })

  it('reads the creation time of each comment from REST and from GraphQL, and of none when the read carries none', async () => {
    process.env.FAKE_GH_REST_COMMENTS = JSON.stringify([
      {
        body: 'r',
        user: { login: 'p' },
        html_url: 'https://github.com/acme/widgets/issues/7#issuecomment-3',
        created_at: '2026-12-22T11:00:00Z'
      }
    ])
    expect(await readTimedComments({ issue: 7 })).toEqual([
      {
        body: 'r',
        author: 'p',
        url: 'https://github.com/acme/widgets/issues/7#issuecomment-3',
        createdAt: '2026-12-22T11:00:00Z'
      }
    ])
    delete process.env.FAKE_GH_REST_COMMENTS
    process.env.FAKE_GH_REST = REFUSE_REST
    process.env.FAKE_GH_GQL_COMMENTS = JSON.stringify({
      comments: [{ body: 'g', author: { login: 'p' }, url: 'u', createdAt: '2026-12-22T10:00:00Z' }]
    })
    expect(await readTimedComments({ pr: 7 })).toEqual([
      { body: 'g', author: 'p', url: 'u', createdAt: '2026-12-22T10:00:00Z' }
    ])
    delete process.env.FAKE_GH_GQL_COMMENTS
    expect(await readTimedComments({ pr: 7 })).toEqual([{ body: 'graphql comment', author: 'principal-1', url: 'u' }])
  })

  it('reads the ruling comments through REST while that budget has calls left', async () => {
    expect(await readRulingCommentRows(7, 'pr')).toMatchObject([
      { body: 'rest comment', user: { login: 'principal-1' } }
    ])
  })

  it('refuses when both budgets refuse the ruling read', async () => {
    process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
    process.env.FAKE_GH_REST = REFUSE_REST
    await expect(readRulingCommentRows(7, 'pr')).rejects.toThrow(CodeHostBudgetsSpentError)
  })

  it('falls back only on a rate-limit refusal, whichever budget answers first', () => {
    const rateLimited = (): never => {
      throw new Error(REFUSE_GRAPHQL)
    }
    const other = (): never => {
      throw new Error('connection reset')
    }
    expect(readThroughEitherBudget('x', { viaGraphql: rateLimited, viaRest: () => 'rest' }, 'GraphQL')).toBe('rest')
    expect(readThroughEitherBudget('x', { viaGraphql: () => 'graphql', viaRest: rateLimited }, 'REST')).toBe('graphql')
    expect(() => readThroughEitherBudget('x', { viaGraphql: other, viaRest: () => 'rest' }, 'GraphQL')).toThrow(
      'connection reset'
    )
    expect(() => readThroughEitherBudget('x', { viaGraphql: rateLimited, viaRest: other }, 'GraphQL')).toThrow(
      'connection reset'
    )
  })

  describe('the branch lookup', () => {
    const listing = JSON.stringify([
      { number: 11, headRefName: 'task/x/1', isCrossRepository: false, baseRefName: 'release' },
      { number: 12, headRefName: 'task/x/1', isCrossRepository: true, baseRefName: 'main' },
      { number: 13, headRefName: 'task/x/1', isCrossRepository: false, baseRefName: 'main' }
    ])

    it('takes only a pull request from this repository whose base is the default branch', () => {
      process.env.FAKE_GH_LIST = listing
      expect(findOpenPrForBranchStrict('task/x/1', 'main')).toEqual({ number: 13, branch: 'task/x/1' })
    })

    it('finds none when the only same-repository pull request is based on another branch', () => {
      process.env.FAKE_GH_LIST = JSON.stringify([
        { number: 11, headRefName: 'task/x/1', isCrossRepository: false, baseRefName: 'release' }
      ])
      expect(findOpenPrForBranchStrict('task/x/1', 'main')).toBeNull()
    })

    it('throws on a failed read instead of reading as none open', () => {
      process.env.FAKE_GH_GRAPHQL = REFUSE_GRAPHQL
      expect(() => findOpenPrForBranchStrict('task/x/1', 'main')).toThrow(/rate limit/)
    })
  })
})

describe('rulingOrdinalsAround — the newest ruling as the pause saw it and as it reads now', () => {
  const allowlist = ['principal-1']
  const ruling = (ordinal: number, createdAt?: string | null) => ({
    body: `<!-- vinaya:principal:ruling:7-${ordinal} -->\nrule`,
    author: 'principal-1',
    ...(createdAt === undefined ? {} : { createdAt })
  })
  const PAUSED = Date.parse('2026-12-22T10:00:00Z')

  it('counts a ruling created at or before the pause as the pause saw it, and one created after as newer', () => {
    const around = rulingOrdinalsAround(
      [ruling(1, '2026-12-22T09:00:00Z'), ruling(2, '2026-12-22T10:00:00Z'), ruling(3, '2026-12-22T10:00:01Z')],
      allowlist,
      7,
      PAUSED
    )
    expect(around).toEqual({ atPause: 2, newest: 3 })
  })

  it('counts a comment whose creation time cannot be read as older, so it never resumes a pause', () => {
    expect(rulingOrdinalsAround([ruling(4), ruling(5, 'not a time'), ruling(6, null)], allowlist, 7, PAUSED)).toEqual({
      atPause: 6,
      newest: 6
    })
  })

  it('reads no ruling as newer when the pause time cannot be read, and ignores a non-principal author', () => {
    expect(rulingOrdinalsAround([ruling(3, '2026-12-23T00:00:00Z')], allowlist, 7, Number.NaN)).toEqual({
      atPause: 3,
      newest: 3
    })
    expect(
      rulingOrdinalsAround([{ ...ruling(9, '2026-12-23T00:00:00Z'), author: 'someone' }], allowlist, 7, PAUSED)
    ).toEqual({ atPause: 0, newest: 0 })
  })
})

describe('rulingsAfterNewestBrief — which Issue rulings count', () => {
  const principal = 'principal-1'
  const comment = (body: string, author: string | null = principal): MarkerComment => ({ body, author })
  const ruling = (n: number, text: string, author: string | null = principal) =>
    comment(`<!-- vinaya:principal:ruling:7-${n} -->\n${text}`, author)
  const brief = (v: number) => comment(`<!-- vinaya:brief:v${v} -->\nBrief hash: ab\nBody ${v}`)

  it('delivers the rulings posted after the brief, in comment order', () => {
    expect(rulingsAfterNewestBrief([brief(1), ruling(1, 'one'), ruling(2, 'two')], [principal])).toEqual(['one', 'two'])
  })

  it('leaves out a ruling posted before a superseding brief', () => {
    const comments = [brief(1), ruling(1, 'old'), brief(2), ruling(2, 'new')]
    expect(rulingsAfterNewestBrief(comments, [principal])).toEqual(['new'])
    expect(rulingsAfterNewestBrief([brief(1), ruling(1, 'old'), brief(2)], [principal])).toEqual([])
  })

  it('leaves out a ruling from a non-principal', () => {
    expect(rulingsAfterNewestBrief([brief(1), ruling(1, 'forged', 'someone-else')], [principal])).toEqual([])
  })

  it('gives no ruling when the Issue carries none', () => {
    expect(rulingsAfterNewestBrief([brief(1), comment('just a note')], [principal])).toEqual([])
  })
})

describe('withDeveloperModelsLine — the pull request body names each Developer model by its rounds', () => {
  it('withDeveloperModelsLine edits only the header line and treats model names literally', () => {
    const body = ['**For:** old', '', '## Brief', '', '**For:** [model] copy'].join('\n')
    const runs = [
      { model: 'a$&b', firstRound: 1, lastRound: 2 },
      { model: 'codex', firstRound: 3, lastRound: 3 }
    ]
    const out = withDeveloperModelsLine(body, runs)
    expect(out).toBe(
      ['**For:** a$&b (rounds `1`–`2`), codex (round `3` on)', '', '## Brief', '', '**For:** [model] copy'].join('\n')
    )
    expect(withDeveloperModelsLine(body, [])).toBe(body)
  })
})

describe('the one start read gives the branch on its own', () => {
  it('derives the task branch from the one start read alone, with no second labels read', async () => {
    const task = 9001
    const startRead = {
      title: `[dev-review-loop-v1] ${task} \u2014 test task`,
      url: `https://github.com/acme/repo/issues/${task}`,
      labels: [{ name: 'vinaya/tranche:x' }],
      milestone: null,
      body: ''
    }
    const read = await readIssueStartWithLabels(task, () => startRead)
    const lookups = branchLookupsAfterStart(
      read,
      () => 'unused',
      () => {
        throw new Error('the labels read must not run after a successful start read')
      }
    )
    expect((await developerBranchAndTitleFor(task, lookups.fetchTitle, lookups.fetchLabels)).branch).toBe(
      `task/dev-review-loop-v1/${task}`
    )
  })
})

describe('ownRepoPrForBranch — the bind and the attach only ever take this repository’s own pull request', () => {
  it('refuses a fork’s pull request from a head ref of the same name, and takes the one from this repository', () => {
    const branch = 'task/issue-1165'
    expect(ownRepoPrForBranch([{ number: 9, headRefName: branch, isCrossRepository: true }], branch)).toBeNull()
    expect(
      ownRepoPrForBranch(
        [
          { number: 9, headRefName: branch, isCrossRepository: true },
          { number: 10, headRefName: branch, isCrossRepository: false }
        ],
        branch
      )
    ).toEqual({ number: 10, branch })
    expect(
      ownRepoPrForBranch([{ number: 11, headRefName: 'task/issue-1', isCrossRepository: false }], branch)
    ).toBeNull()
  })
})

describe('a draft is a task in review', () => {
  const branch = 'task/x/1'
  const draft = { number: 21, headRefName: branch, isCrossRepository: false, baseRefName: 'main', isDraft: true }
  let binDir: string
  let savedPath: string | undefined

  // Answers only the fields it is asked for, as the code host does, and logs the list of fields.
  beforeEach(() => {
    binDir = mkdtempSync(join(tmpdir(), 'vinaya-draft-gh-'))
    const script = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs')
const args = process.argv.slice(2)
const fields = args[args.indexOf('--json') + 1].split(',')
appendFileSync(${JSON.stringify(join(binDir, 'asked'))}, fields.join(',') + '\\n')
const listing = JSON.parse(readFileSync(${JSON.stringify(join(binDir, 'listing.json'))}, 'utf8'))
const asked = listing.map((pr) => Object.fromEntries(fields.filter((f) => f in pr).map((f) => [f, pr[f]])))
console.log(JSON.stringify(args[1] === 'view' ? asked[0] : asked))
`
    writeFileSync(join(binDir, 'gh'), script)
    chmodSync(join(binDir, 'gh'), 0o755)
    savedPath = process.env.PATH
    process.env.PATH = `${binDir}:${savedPath ?? ''}`
  })

  afterEach(() => {
    process.env.PATH = savedPath
    rmSync(binDir, { recursive: true, force: true })
  })

  const list = (...pulls: object[]) => writeFileSync(join(binDir, 'listing.json'), JSON.stringify(pulls))
  const askedFields = () => readFileSync(join(binDir, 'asked'), 'utf8').trim().split('\n')[0]?.split(',')

  it('the strict search asks for isDraft and returns nothing for a draft', () => {
    list(draft)
    expect(findOpenPrForBranchStrict(branch)).toBeNull()
    expect(askedFields()).toContain('isDraft')
  })

  it('the lenient search asks for isDraft and returns nothing for a draft', () => {
    list(draft)
    expect(findOpenPrForBranch(branch)).toBeNull()
    expect(askedFields()).toContain('isDraft')
  })

  it('the search a cancel uses asks for isDraft and returns nothing for a draft', () => {
    list({ ...draft, baseRefName: resolveParentBranch() })
    expect(findOpenDefaultBranchPrForBranch(branch)).toBeNull()
    expect(askedFields()).toContain('isDraft')
  })

  it("the Developer's pull request view asks for isDraft and is empty for a draft", async () => {
    list({ ...draft, state: 'OPEN', body: 'draft body' })
    const view = await defaultReadPrView({ branch, repo: null })
    expect(view).toMatchObject({ prNumber: null, state: null, head: null, body: null })
    expect(askedFields()).toContain('isDraft')
  })

  it('returns an open pull request listed beside a draft', () => {
    list(draft, { ...draft, number: 22, isDraft: false })
    expect(findOpenPrForBranchStrict(branch)).toEqual({ number: 22, branch })
    expect(findOpenPrForBranch(branch)).toEqual({ number: 22, branch })
  })

  it('reads an answer without the field as open', () => {
    const { isDraft: _, ...unsaid } = draft
    list(unsaid)
    expect(findOpenPrForBranchStrict(branch)).toEqual({ number: 21, branch })
  })
})

describe('createTaskWorktree — a fresh host resumes the remote task branch (real git, two clones of a bare remote)', () => {
  const GIT_ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t'
  }
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.trim()
  }
  const TASK_BRANCH = 'task/resume-v1/1'
  const hostDirs: string[] = []
  afterEach(() => {
    for (const d of hostDirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  /** A bare remote, plus host A (which pushes the task branch with two commits) and a fresh host B. */
  function twoHosts(): { remote: string; hostA: string; hostB: string; taskHead: string } {
    const root = mkdtempSync(join(tmpdir(), 'resume-worktree-'))
    hostDirs.push(root)
    const remote = join(root, 'remote.git')
    const hostA = join(root, 'a')
    const hostB = join(root, 'b')
    git(root, 'init', '--bare', '--initial-branch=main', remote)
    git(root, 'clone', '--quiet', remote, hostA)
    writeFileSync(join(hostA, 'f.txt'), 'base\n')
    git(hostA, 'add', '.')
    git(hostA, 'commit', '-q', '-m', 'base')
    git(hostA, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    git(hostA, 'checkout', '-q', '-b', TASK_BRANCH)
    for (const n of ['one', 'two']) {
      writeFileSync(join(hostA, `${n}.txt`), `${n}\n`)
      git(hostA, 'add', '.')
      git(hostA, 'commit', '-q', '-m', n)
    }
    git(hostA, 'push', '-q', 'origin', `HEAD:refs/heads/${TASK_BRANCH}`)
    const taskHead = git(hostA, 'rev-parse', 'HEAD')
    git(root, 'clone', '--quiet', remote, hostB)
    return { remote, hostA, hostB, taskHead }
  }

  async function inHost<T>(
    dir: string,
    run: (fn: typeof import('@harness/workflow/loops/dev-review/driver/developer-dispatch.js').createTaskWorktree) => T
  ): Promise<T> {
    const { createTaskWorktree } = await import('@harness/workflow/loops/dev-review/driver/developer-dispatch.js')
    const previous = process.cwd()
    process.chdir(dir)
    try {
      return run(createTaskWorktree)
    } finally {
      process.chdir(previous)
    }
  }

  it('starts the worktree at the remote task head and keeps its commits, never pushing a replacement', async () => {
    const { remote, hostB, taskHead } = twoHosts()
    await inHost(hostB, (create) => create(TASK_BRANCH))
    expect(git(join(hostB, '.worktrees', TASK_BRANCH), 'rev-parse', 'HEAD')).toBe(taskHead)
    expect(git(remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(taskHead)
    expect(git(join(hostB, '.worktrees', TASK_BRANCH), 'rev-parse', '--abbrev-ref', '@{u}')).toBe(
      `origin/${TASK_BRANCH}`
    )
  })

  it('a new task with no remote branch starts from the fetched default branch and creates the remote branch there', async () => {
    const { remote, hostB } = twoHosts()
    git(remote, 'branch', '-D', TASK_BRANCH)
    const main = git(remote, 'rev-parse', 'refs/heads/main')
    await inHost(hostB, (create) => create(TASK_BRANCH))
    expect(git(join(hostB, '.worktrees', TASK_BRANCH), 'rev-parse', 'HEAD')).toBe(main)
    expect(git(remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(main)
  })

  it('refuses a local branch at another head, leaving the remote task branch untouched', async () => {
    const { remote, hostB, taskHead } = twoHosts()
    git(hostB, 'branch', TASK_BRANCH, 'origin/main')
    await expect(inHost(hostB, (create) => create(TASK_BRANCH))).rejects.toThrow(/reconcile them/)
    expect(git(remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(taskHead)
  })

  it('refuses when the remote cannot be read, creating nothing', async () => {
    const { remote, hostB } = twoHosts()
    rmSync(remote, { recursive: true, force: true })
    await expect(inHost(hostB, (create) => create(TASK_BRANCH))).rejects.toThrow()
    expect(existsSync(join(hostB, '.worktrees', TASK_BRANCH))).toBe(false)
  })
})

describe('the tracker a run reads its task from', () => {
  it('is that of the repository the pull request commands resolve', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'vinaya-engine-repository-'))
    const calls = join(bin, 'calls')
    const task = JSON.stringify({
      number: 7,
      title: 'A task',
      body: '',
      state: 'open',
      labels: [],
      html_url: 'https://github.com/set/default/issues/7',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    })
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$1 $2" in\n"repo view") echo set/default ;;\n*) printf 'HTTP/2.0 200 OK\\nX-Ratelimit-Remaining: 1\\n\\n%s' '${task}' ;;\nesac\n`,
      { mode: 0o755 }
    )
    const before = { path: process.env.PATH, repo: process.env.GH_REPO, cwd: process.cwd() }
    process.env.PATH = `${bin}:${before.path}`
    delete process.env.GH_REPO
    process.chdir(bin)
    try {
      expect((await readTask(7)).title).toBe('A task')
    } finally {
      process.chdir(before.cwd)
      process.env.PATH = before.path
      if (before.repo === undefined) delete process.env.GH_REPO
      else process.env.GH_REPO = before.repo
    }
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
      'repo view --json nameWithOwner --jq .nameWithOwner',
      'api repos/set/default/issues/7 --include'
    ])
    rmSync(bin, { recursive: true, force: true })
  })
})

describe('a failed tracker read is never taken for an absent brief, objective, stop or ruling', () => {
  const unreadable = async () =>
    createMemoryTracker({
      faults: { listComments: 'the tracker did not answer', getTask: 'the tracker did not answer' }
    })

  // The principals come from the default branch through `gh`: a stand-in answers that one read, so only the tracker fails.
  let bin = ''
  let path: string | undefined
  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'vinaya-unreadable-tracker-'))
    const config = Buffer.from(JSON.stringify({ principals: ['principal'] })).toString('base64')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${config}'\n`, { mode: 0o755 })
    path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
  })
  afterEach(() => {
    process.env.PATH = path
    rmSync(bin, { recursive: true, force: true })
  })

  it("a comment read makes one request: the retries are its caller's", async () => {
    let requests = 0
    const source = async () => ({
      ...createMemoryTracker(),
      listComments: async (): Promise<never> => {
        requests += 1
        throw new Error('the tracker did not answer')
      }
    })
    await expect(fetchFrozenBrief(7, source)).rejects.toThrow('the tracker did not answer')
    expect(requests).toBe(1)
  })

  it.each([
    ['the frozen brief', () => fetchFrozenBrief(7, unreadable)],
    ['the source revision', () => fetchSourceRevision(7, unreadable)],
    ['the objectives', () => resolveIssueObjectives(7, unreadable)],
    ['the Developer stop', () => fetchDeveloperStop(7, unreadable)],
    ['the Issue rulings', () => fetchIssueRulingsAfterBrief(7, unreadable)],
    ['the dismissed findings', () => fetchDismissedRegions(7, null, unreadable)],
    ['the newest ruling ordinal', () => fetchTaskRulingOrdinal(7, unreadable)],
    ['the task Surface', () => readTaskSurface(7, unreadable)]
  ] as Array<[string, () => Promise<unknown>]>)(
    'a read of %s that fails rejects',
    async (_what, read) => {
      await expect(read()).rejects.toThrow('the tracker did not answer')
    },
    20_000
  )
})
