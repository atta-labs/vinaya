/**
 * `task-sweep.ts` — the keep-policy (`classifyTaskFolder`/`sweepModernTasks`)
 * and the earlier-layout listing/attribution (`sweepLegacyLayout`). Every
 * forge read is injected (`TaskSweepDeps`), so these run in-process against
 * plain temp directories rather than shelling out to real `gh`.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyTaskFolder,
  classifyTaskFolderAsync,
  developerBranchForSync,
  fetchIssueState,
  fetchIssueStateAsync,
  IssueNotFoundError,
  parseWorktreeList,
  removeTree,
  removeWorktreeAsync,
  runTaskSweep,
  sweepLegacyLayout,
  sweepModernTasks,
  sweepModernTasksAsync,
  type TaskSweepAsyncDeps,
  type TaskSweepDeps,
  worktreeHasUncommittedAsync,
  worktreeHasUnpushedCommitsAsync,
  removeFinishedTaskWorktree
} from '../../loops/dev-review/run-control/task-sweep.js'
import { runPath } from '@harness/kernel/run-paths.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function baseDeps(root: string, overrides: Partial<TaskSweepDeps> = {}): TaskSweepDeps {
  return {
    runtimeDir: () => root,
    isDriverPidAlive: () => false,
    readDriverLockForScope: () => null,
    readPauseStateForScope: () => null,
    fetchIssueState: () => {
      throw new Error('fetchIssueState: not stubbed for this test')
    },
    developerBranchFor: (issue) => `task/issue-${issue}`,
    fetchPrForBranch: () => null,
    fetchPrBody: () => {
      throw new Error('fetchPrBody: not stubbed for this test')
    },
    taskFromPrBody: () => null,
    rm: (p) => rmSync(p, { recursive: true, force: true }),
    resolveRepo: () => ({ owner: 'atta-labs', repo: 'vinaya' }),
    commitExistsInThisRepo: () => false,
    ...overrides
  }
}

describe('classifyTaskFolder', () => {
  it('live: a driver lock naming a live pid wins outright, before any forge read', () => {
    const root = tempDir('vinaya-sweep-live-')
    const deps = baseDeps(root, {
      readDriverLockForScope: () => ({
        pid: 4242,
        startedAt: '2026-09-21T00:00:00.000Z'
      }),
      isDriverPidAlive: (pid) => pid === 4242,
      fetchIssueState: () => {
        throw new Error('must never be called — a live driver wins before any forge read')
      }
    })
    const cls = classifyTaskFolder(101, root, deps)
    expect(cls.kind).toBe('live')
    expect(cls.reason).toContain('4242')
  })

  it('finished: Issue closed', () => {
    const root = tempDir('vinaya-sweep-finished-issue-')
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })
    const cls = classifyTaskFolder(102, root, deps)
    expect(cls).toEqual({ kind: 'finished', reason: 'Issue #102 is closed' })
  })

  it('finished: Issue open but pull request merged', () => {
    const root = tempDir('vinaya-sweep-finished-pr-merged-')
    const deps = baseDeps(root, {
      fetchIssueState: () => 'OPEN',
      fetchPrForBranch: () => ({ number: 55, state: 'MERGED' })
    })
    const cls = classifyTaskFolder(103, root, deps)
    expect(cls.kind).toBe('finished')
    expect(cls.reason).toContain('PR #55 is merged')
  })

  it('finished: Issue open but pull request closed (never merged)', () => {
    const root = tempDir('vinaya-sweep-finished-pr-closed-')
    const deps = baseDeps(root, {
      fetchIssueState: () => 'OPEN',
      fetchPrForBranch: () => ({ number: 56, state: 'CLOSED' })
    })
    const cls = classifyTaskFolder(104, root, deps)
    expect(cls.kind).toBe('finished')
    expect(cls.reason).toContain('PR #56 is closed')
  })

  it('open: Issue open, pull request open', () => {
    const root = tempDir('vinaya-sweep-open-')
    const deps = baseDeps(root, {
      fetchIssueState: () => 'OPEN',
      fetchPrForBranch: () => ({ number: 57, state: 'OPEN' })
    })
    const cls = classifyTaskFolder(105, root, deps)
    expect(cls.kind).toBe('open')
    expect(cls.reason).toContain('PR #57 open')
  })

  it('open: Issue open, no pull request yet', () => {
    const root = tempDir('vinaya-sweep-open-no-pr-')
    const deps = baseDeps(root, {
      fetchIssueState: () => 'OPEN',
      fetchPrForBranch: () => null
    })
    const cls = classifyTaskFolder(106, root, deps)
    expect(cls.kind).toBe('open')
    expect(cls.reason).toContain('no pull request yet')
  })

  it('paused: a pause-awaiting-ruling record, even with an open PR', () => {
    const root = tempDir('vinaya-sweep-paused-')
    const deps = baseDeps(root, {
      fetchIssueState: () => 'OPEN',
      fetchPrForBranch: () => ({ number: 58, state: 'OPEN' }),
      readPauseStateForScope: () => ({ reason: 'escalation' })
    })
    const cls = classifyTaskFolder(107, root, deps)
    expect(cls.kind).toBe('paused')
    expect(cls.reason).toContain('escalation')
  })

  it('unknown: the forge cannot be read — kept, never guessed as finished', () => {
    const root = tempDir('vinaya-sweep-unreadable-')
    const deps = baseDeps(root, {
      fetchIssueState: () => {
        throw new Error('gh: rate limited')
      }
    })
    const cls = classifyTaskFolder(108, root, deps)
    expect(cls.kind).toBe('unknown')
    expect(cls.reason).toContain('gh: rate limited')
  })

  it('finished: the forge reports the Issue as nonexistent — an orphan, removed', () => {
    const root = tempDir('vinaya-sweep-orphan-')
    const deps = baseDeps(root, {
      fetchIssueState: (issue) => {
        throw new IssueNotFoundError(issue)
      }
    })
    const cls = classifyTaskFolder(9001, root, deps)
    expect(cls.kind).toBe('finished')
    expect(cls.reason).toContain('does not exist')
  })

  it('unknown: an unscoped dispatch folder has nothing to check against the forge', () => {
    const root = tempDir('vinaya-sweep-unscoped-')
    const deps = baseDeps(root)
    const cls = classifyTaskFolder('unscoped', root, deps)
    expect(cls.kind).toBe('unknown')
    expect(cls.reason).toContain('unscoped')
  })

  it("a {pr} scope resolves its task via the PR body's `Closes #N`", () => {
    const root = tempDir('vinaya-sweep-pr-scope-')
    const deps = baseDeps(root, {
      fetchPrBody: () => 'Some report\n\nCloses #109\n',
      taskFromPrBody: (body) => {
        const m = /Closes #(\d+)/.exec(body)
        return m ? Number(m[1]) : null
      },
      fetchIssueState: () => 'CLOSED'
    })
    const cls = classifyTaskFolder({ pr: 60 }, root, deps)
    expect(cls).toEqual({ kind: 'finished', reason: 'Issue #109 is closed' })
  })

  it('unknown: a {pr} scope whose body carries no `Closes #N`', () => {
    const root = tempDir('vinaya-sweep-pr-scope-no-closes-')
    const deps = baseDeps(root, { fetchPrBody: () => 'no closes line here' })
    const cls = classifyTaskFolder({ pr: 61 }, root, deps)
    expect(cls.kind).toBe('unknown')
    expect(cls.reason).toContain('Closes #N')
  })
})

describe('sweepModernTasks', () => {
  it('removes exactly the finished folders and keeps the rest, each with its reason — never touching the excluded (own) task', () => {
    const root = tempDir('vinaya-sweep-modern-')
    for (const task of [201, 202, 203, 204, 205]) {
      mkdirSync(runPath(root, task, { area: 'task' }), { recursive: true })
      writeFileSync(runPath(root, task, { area: 'task', file: 'marker.txt' }), String(task))
    }
    const deps = baseDeps(root, {
      fetchIssueState: (issue) => (issue === 201 ? 'CLOSED' : 'OPEN'),
      fetchPrForBranch: (branch) => (branch.endsWith('202') ? { number: 1, state: 'MERGED' } : null),
      readDriverLockForScope: (r, scope) =>
        scope === 204 ? { pid: process.pid, startedAt: '2026-09-21T00:00:00.000Z' } : null,
      isDriverPidAlive: (pid) => pid === process.pid,
      readPauseStateForScope: (r, scope) => (scope === 203 ? { reason: 'confidence' } : null)
    })

    const report = sweepModernTasks(deps, 205)

    const removedFolders = report.removed.map((r) => r.folder).sort()
    expect(removedFolders).toEqual(['Issue #201', 'Issue #202'])
    expect(existsSync(runPath(root, 201, { area: 'task' }))).toBe(false)
    expect(existsSync(runPath(root, 202, { area: 'task' }))).toBe(false)

    const kept = Object.fromEntries(report.kept.map((k) => [k.folder, k.reason]))
    expect(kept['Issue #203']).toContain('paused')
    expect(kept['Issue #204']).toContain('live')
    expect(kept['Issue #205']).toContain('own task')
    expect(existsSync(runPath(root, 203, { area: 'task' }))).toBe(true)
    expect(existsSync(runPath(root, 204, { area: 'task' }))).toBe(true)
    expect(existsSync(runPath(root, 205, { area: 'task' }))).toBe(true)
  })

  it('removes nothing when the tasks-execution directory does not exist yet', () => {
    const root = tempDir('vinaya-sweep-empty-')
    const deps = baseDeps(root)
    const report = sweepModernTasks(deps)
    expect(report).toEqual({ removed: [], kept: [] })
  })

  it('removes nothing when the forge read fails for every folder', () => {
    const root = tempDir('vinaya-sweep-all-unreadable-')
    for (const task of [301, 302]) {
      mkdirSync(runPath(root, task, { area: 'task' }), { recursive: true })
    }
    const deps = baseDeps(root, {
      fetchIssueState: () => {
        throw new Error('gh: not authenticated')
      }
    })
    const report = sweepModernTasks(deps)
    expect(report.removed).toEqual([])
    expect(report.kept.every((k) => k.reason.includes('not authenticated'))).toBe(true)
    expect(existsSync(runPath(root, 301, { area: 'task' }))).toBe(true)
    expect(existsSync(runPath(root, 302, { area: 'task' }))).toBe(true)
  })
})

describe('sweepLegacyLayout', () => {
  function homeDir(): string {
    return tempDir('vinaya-sweep-legacy-home-')
  }

  it('attributes control-store/<task>/ via its own manifest record, and removes it only when finished AND --include-legacy', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root-')
    const manifestDir = join(home, 'control-store', '401', 'manifest')
    mkdirSync(manifestDir, { recursive: true })
    writeFileSync(
      join(manifestDir, 'round-000001.json'),
      JSON.stringify({
        repository: 'atta-labs/vinaya',
        pr: 1,
        branch: 'task/issue-401',
        round: 1
      })
    )
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const listOnly = sweepLegacyLayout(false, deps, home)
    const entry = listOnly.entries.find((e) => e.dirname === 'control-store')
    expect(entry?.attribution.kind).toBe('this-repo')
    expect(entry?.class?.kind).toBe('finished')
    expect(entry?.removed).toBe(false)
    expect(existsSync(join(home, 'control-store', '401'))).toBe(true)

    const withRemoval = sweepLegacyLayout(true, deps, home)
    const removedEntry = withRemoval.entries.find((e) => e.dirname === 'control-store')
    expect(removedEntry?.removed).toBe(true)
    expect(existsSync(join(home, 'control-store', '401'))).toBe(false)
  })

  it('reports a control-store task with no manifest record as unattributable, and never removes it', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root2-')
    mkdirSync(join(home, 'control-store', '402'), { recursive: true })
    writeFileSync(join(home, 'control-store', '402', 'driver.pid.json'), '{}')
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const report = sweepLegacyLayout(true, deps, home)
    const entry = report.entries.find((e) => e.dirname === 'control-store')
    expect(entry?.attribution.kind).toBe('unattributable')
    expect(entry?.removed).toBe(false)
    expect(existsSync(join(home, 'control-store', '402'))).toBe(true)
  })

  it('never attributes a control-store task whose manifest names a different repository', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root3-')
    const manifestDir = join(home, 'control-store', '403', 'manifest')
    mkdirSync(manifestDir, { recursive: true })
    writeFileSync(join(manifestDir, 'round-000001.json'), JSON.stringify({ repository: 'other-org/other-repo' }))
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const report = sweepLegacyLayout(true, deps, home)
    const entry = report.entries.find((e) => e.dirname === 'control-store')
    expect(entry?.attribution.kind).toBe('other-repo')
    expect(entry?.removed).toBe(false)
    expect(existsSync(join(home, 'control-store', '403'))).toBe(true)
  })

  it('attributes loops/<owner>-<repo>/<issue>.log by its own repo-segment directory name', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root4-')
    mkdirSync(join(home, 'loops', 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(home, 'loops', 'atta-labs-vinaya', '404.log'), 'narration')
    mkdirSync(join(home, 'loops', 'other-owner-other-repo'), {
      recursive: true
    })
    writeFileSync(join(home, 'loops', 'other-owner-other-repo', '999.log'), 'narration')
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const report = sweepLegacyLayout(true, deps, home)
    const mine = report.entries.find((e) => e.path.includes('404.log'))
    const theirs = report.entries.find((e) => e.path.includes('999.log'))
    expect(mine?.attribution).toEqual({ kind: 'this-repo', scope: 404 })
    expect(mine?.removed).toBe(true)
    expect(existsSync(join(home, 'loops', 'atta-labs-vinaya', '404.log'))).toBe(false)
    expect(theirs?.attribution.kind).toBe('other-repo')
    expect(existsSync(join(home, 'loops', 'other-owner-other-repo', '999.log'))).toBe(true)
  })

  it('attributes dispatch-resume records by repo segment and scope suffix, and keeps an unscoped one always', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root5-')
    const repoDir = join(home, 'dispatch-resume', 'atta-labs-vinaya')
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(join(repoDir, 'developer-claude-issue405.json'), '{}')
    writeFileSync(join(repoDir, 'developer-claude-unscoped.json'), '{}')
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const report = sweepLegacyLayout(true, deps, home)
    const scoped = report.entries.find((e) => e.path.includes('issue405'))
    const unscoped = report.entries.find((e) => e.path.includes('unscoped'))
    expect(scoped?.attribution).toEqual({ kind: 'this-repo', scope: 405 })
    expect(scoped?.removed).toBe(true)
    expect(unscoped?.attribution.kind).toBe('unattributable')
    expect(unscoped?.removed).toBe(false)
    expect(existsSync(join(repoDir, 'developer-claude-unscoped.json'))).toBe(true)
  })

  it('dispatch-output, dispatch-settings and task-start are always reported unattributable, never removed', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root6-')
    mkdirSync(join(home, 'dispatch-output'), { recursive: true })
    writeFileSync(join(home, 'dispatch-output', 'effect-abc123.log'), 'raw bytes')
    mkdirSync(join(home, 'dispatch-settings'), { recursive: true })
    writeFileSync(join(home, 'dispatch-settings', 'deny-background-bash.mjs'), '// script')
    mkdirSync(join(home, 'task-start'), { recursive: true })
    writeFileSync(join(home, 'task-start', 'req-xyz.json'), '{}')
    const deps = baseDeps(root)

    const report = sweepLegacyLayout(true, deps, home)
    const byDirname = (d: string) => report.entries.filter((e) => e.dirname === d)
    for (const dirname of ['dispatch-output', 'dispatch-settings', 'task-start']) {
      const entries = byDirname(dirname)
      expect(entries.length).toBeGreaterThan(0)
      for (const e of entries) {
        expect(e.attribution.kind).toBe('unattributable')
        expect(e.removed).toBe(false)
      }
    }
    expect(existsSync(join(home, 'dispatch-output', 'effect-abc123.log'))).toBe(true)
    expect(existsSync(join(home, 'dispatch-settings', 'deny-background-bash.mjs'))).toBe(true)
    expect(existsSync(join(home, 'task-start', 'req-xyz.json'))).toBe(true)
  })

  it('never removes an attributed entry when --include-legacy is absent, listing it only', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root7-')
    mkdirSync(join(home, 'loops', 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(home, 'loops', 'atta-labs-vinaya', '406.log'), 'narration')
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const report = sweepLegacyLayout(false, deps, home)
    const entry = report.entries.find((e) => e.path.includes('406.log'))
    expect(entry?.attribution.kind).toBe('this-repo')
    expect(entry?.class?.kind).toBe('finished')
    expect(entry?.removed).toBe(false)
    expect(existsSync(join(home, 'loops', 'atta-labs-vinaya', '406.log'))).toBe(true)
  })

  it('never removes an attributed entry that is not finished, even with --include-legacy', () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root8-')
    mkdirSync(join(home, 'loops', 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(home, 'loops', 'atta-labs-vinaya', '407.log'), 'narration')
    const deps = baseDeps(root, {
      fetchIssueState: () => 'OPEN',
      fetchPrForBranch: () => null
    })

    const report = sweepLegacyLayout(true, deps, home)
    const entry = report.entries.find((e) => e.path.includes('407.log'))
    expect(entry?.class?.kind).toBe('open')
    expect(entry?.removed).toBe(false)
    expect(existsSync(join(home, 'loops', 'atta-labs-vinaya', '407.log'))).toBe(true)
  })

  it("drivers/*.out — an operator's own ad hoc files — are always reported unattributable, never removed", () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root9-')
    mkdirSync(join(home, 'drivers'), { recursive: true })
    writeFileSync(join(home, 'drivers', '560-r7.out'), 'narration')
    writeFileSync(join(home, 'drivers', '575vps.out'), 'narration')
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

    const report = sweepLegacyLayout(true, deps, home)
    const entries = report.entries.filter((e) => e.dirname === 'drivers')
    expect(entries.length).toBe(2)
    for (const e of entries) {
      expect(e.attribution.kind).toBe('unattributable')
      expect(e.removed).toBe(false)
    }
    expect(existsSync(join(home, 'drivers', '560-r7.out'))).toBe(true)
    expect(existsSync(join(home, 'drivers', '575vps.out'))).toBe(true)
  })

  it("attributes control-store/<task>/ via an escalation record's branch+pr when no manifest exists (the real historical shape)", () => {
    const home = homeDir()
    const root = tempDir('vinaya-sweep-legacy-root10-')
    const escalationDir = join(home, 'control-store', '625', 'escalation')
    mkdirSync(escalationDir, { recursive: true })
    writeFileSync(
      join(escalationDir, '625-1-unknown.json'),
      JSON.stringify({
        task: 625,
        branch: 'task/driver-lifecycle-v1/7',
        pr: 630
      })
    )
    const deps = baseDeps(root, {
      fetchIssueState: () => 'CLOSED',
      fetchPrForBranch: (branch) => (branch === 'task/driver-lifecycle-v1/7' ? { number: 630, state: 'OPEN' } : null)
    })

    const report = sweepLegacyLayout(true, deps, home)
    const entry = report.entries.find((e) => e.dirname === 'control-store')
    expect(entry?.attribution).toEqual({ kind: 'this-repo', scope: 625 })
    expect(entry?.removed).toBe(true)
    expect(existsSync(join(home, 'control-store', '625'))).toBe(false)
  })

  describe('outbox task folders (O3) — the even-older tree nested inside the telemetry outbox', () => {
    function outboxTaskDir(home: string, task: number): string {
      return join(home, 'outbox', 'dev-review-loop', String(task))
    }

    it("attributes via pause-state.json's own branch+prNumber, and removes it only when finished AND --include-legacy", () => {
      const home = homeDir()
      const root = tempDir('vinaya-sweep-legacy-outbox1-')
      const taskDir = outboxTaskDir(home, 560)
      mkdirSync(taskDir, { recursive: true })
      writeFileSync(
        join(taskDir, 'pause-state.json'),
        JSON.stringify({
          task: 560,
          branch: 'task/worker-isolation-v1/3',
          prNumber: 623,
          reason: 'infrastructure'
        })
      )
      const deps = baseDeps(root, {
        fetchIssueState: () => 'CLOSED',
        fetchPrForBranch: (branch) =>
          branch === 'task/worker-isolation-v1/3' ? { number: 623, state: 'CLOSED' } : null
      })

      const listOnly = sweepLegacyLayout(false, deps, home)
      const entry = listOnly.entries.find((e) => e.dirname === 'outbox task folders')
      expect(entry?.attribution).toEqual({ kind: 'this-repo', scope: 560 })
      expect(entry?.class?.kind).toBe('finished')
      expect(entry?.removed).toBe(false)

      const withRemoval = sweepLegacyLayout(true, deps, home)
      const removedEntry = withRemoval.entries.find((e) => e.dirname === 'outbox task folders')
      expect(removedEntry?.removed).toBe(true)
      expect(existsSync(taskDir)).toBe(false)
    })

    it("attributes via a held round verdict's own Judged head sha when no pause-state or escalation record exists", () => {
      const home = homeDir()
      const root = tempDir('vinaya-sweep-legacy-outbox2-')
      const taskDir = outboxTaskDir(home, 636)
      mkdirSync(taskDir, { recursive: true })
      writeFileSync(
        join(taskDir, 'round-1-reviewer.md'),
        'VERDICT: REQUEST CHANGES\n\nJudged head: 1ead23d57d2bae9ecfcf457b1abe845e1ee58729\n'
      )
      const deps = baseDeps(root, {
        fetchIssueState: () => 'OPEN',
        fetchPrForBranch: () => ({ number: 641, state: 'OPEN' }),
        commitExistsInThisRepo: (sha) => sha === '1ead23d57d2bae9ecfcf457b1abe845e1ee58729'
      })

      const report = sweepLegacyLayout(false, deps, home)
      const entry = report.entries.find((e) => e.dirname === 'outbox task folders')
      expect(entry?.attribution).toEqual({ kind: 'this-repo', scope: 636 })
      expect(entry?.class?.kind).toBe('open')
    })

    it('reports unattributable when the folder carries neither a pause/escalation record nor a round verdict', () => {
      const home = homeDir()
      const root = tempDir('vinaya-sweep-legacy-outbox3-')
      const taskDir = outboxTaskDir(home, 553)
      mkdirSync(taskDir, { recursive: true })
      writeFileSync(
        join(taskDir, 'driver.pid.json'),
        JSON.stringify({ pid: 999999, startedAt: '2026-09-14T11:08:26.582Z' })
      )
      const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })

      const report = sweepLegacyLayout(true, deps, home)
      const entry = report.entries.find((e) => e.dirname === 'outbox task folders')
      expect(entry?.attribution.kind).toBe('unattributable')
      expect(entry?.removed).toBe(false)
      expect(existsSync(taskDir)).toBe(true)
    })

    it('never touches the live telemetry ndjson directories sitting beside it in the same outbox root', () => {
      const home = homeDir()
      const root = tempDir('vinaya-sweep-legacy-outbox4-')
      mkdirSync(join(home, 'outbox', 'atta-labs-vinaya'), { recursive: true })
      writeFileSync(join(home, 'outbox', 'atta-labs-vinaya', '999.ndjson'), '{"line":"one"}\n')
      const deps = baseDeps(root)

      const report = sweepLegacyLayout(true, deps, home)
      expect(report.entries.some((e) => e.path.includes('.ndjson'))).toBe(false)
      expect(existsSync(join(home, 'outbox', 'atta-labs-vinaya', '999.ndjson'))).toBe(true)
    })
  })
})

describe('runTaskSweep', () => {
  it('composes the modern sweep and the legacy listing behind one call', () => {
    const root = tempDir('vinaya-sweep-combined-')
    const home = tempDir('vinaya-sweep-combined-home-')
    mkdirSync(runPath(root, 501, { area: 'task' }), { recursive: true })
    const deps = baseDeps(root, { fetchIssueState: () => 'CLOSED' })
    const result = runTaskSweep({ includeLegacy: false }, deps, undefined, home)
    expect(result.modern.removed.map((r) => r.folder)).toEqual(['Issue #501'])
    expect(result.legacy.entries).toEqual([])
  })
})

describe('sweepModernTasksAsync — task worktrees under .worktrees/', () => {
  const MAIN = '/repo'
  const wt = (branch: string | null, extra: { locked?: boolean; name?: string } = {}) => ({
    path: `${MAIN}/.worktrees/${extra.name ?? branch ?? 'detached'}`,
    branch,
    locked: extra.locked ?? false
  })

  function asyncDeps(root: string, overrides: Partial<TaskSweepAsyncDeps> = {}) {
    const removedPaths: string[] = []
    const deps: TaskSweepAsyncDeps = {
      runtimeDir: () => root,
      isDriverPidAlive: () => false,
      readDriverLockForScope: () => null,
      readPauseStateForScope: () => null,
      fetchIssueState: async () => 'OPEN',
      resolveRepo: () => ({ owner: 'atta-labs', repo: 'vinaya' }),
      developerBranchFor: async (issue) => `task/issue-${issue}`,
      fetchPrForBranch: async () => null,
      fetchPrBody: async () => '',
      taskFromPrBody: () => null,
      rm: () => {},
      listWorktrees: async () => ({ main: MAIN, entries: [] }),
      worktreeHasUncommitted: async () => false,
      worktreeHasUnpushedCommits: async () => false,
      removeWorktree: async (_main, path) => {
        removedPaths.push(path)
      },
      ...overrides
    }
    return { deps, removedPaths }
  }

  const merged = async () => ({ number: 9, state: 'MERGED' as const })

  it('removes a worktree whose pull request is merged or closed, fully pushed and clean, and lists it', async () => {
    const root = tempDir('vinaya-sweep-wt-')
    const { deps, removedPaths } = asyncDeps(root, {
      listWorktrees: async () => ({
        main: MAIN,
        entries: [wt('task/issue-1'), wt('task/issue-2')]
      }),
      fetchPrForBranch: async (b) =>
        b.endsWith('1') ? { number: 9, state: 'MERGED' } : { number: 10, state: 'CLOSED' }
    })
    const report = await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(removedPaths).toEqual([`${MAIN}/.worktrees/task/issue-1`, `${MAIN}/.worktrees/task/issue-2`])
    expect(report.removed.map((r) => r.folder)).toEqual([
      'worktree .worktrees/task/issue-1',
      'worktree .worktrees/task/issue-2'
    ])
    expect(report.removed[0]?.reason).toContain('PR #9 is merged')
  })

  it('marks a finished worktree whose removal threw as failed, and no other decision', async () => {
    const root = tempDir('vinaya-sweep-wt-failed-')
    const { deps } = asyncDeps(root, {
      listWorktrees: async () => ({ main: MAIN, entries: [wt('task/issue-1'), wt('task/issue-2')] }),
      fetchPrForBranch: async () => merged(),
      removeWorktree: async (_main, path) => {
        if (path.endsWith('issue-1')) throw new Error('disk busy')
      }
    })
    const decisions: { folder: string; removed: boolean; failed?: boolean }[] = []
    await sweepModernTasksAsync(undefined, (d) => decisions.push(d), deps)
    expect(decisions.find((d) => d.folder.endsWith('issue-1'))).toMatchObject({ removed: false, failed: true })
    expect(decisions.find((d) => d.folder.endsWith('issue-2'))?.failed).toBeUndefined()
  })

  it('reads the branch from the worktree list, never from the folder name', async () => {
    const root = tempDir('vinaya-sweep-wt-name-')
    const asked: string[] = []
    const { deps, removedPaths } = asyncDeps(root, {
      listWorktrees: async () => ({
        main: MAIN,
        entries: [wt('task/issue-3', { name: 'something-else' })]
      }),
      fetchPrForBranch: async (b) => {
        asked.push(b)
        return merged()
      }
    })
    await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(asked).toContain('task/issue-3')
    expect(removedPaths).toEqual([`${MAIN}/.worktrees/something-else`])
  })

  const keepCases: [string, Partial<TaskSweepAsyncDeps>, ReturnType<typeof wt>, string][] = [
    [
      'open pull request',
      { fetchPrForBranch: async () => ({ number: 4, state: 'OPEN' }) },
      wt('task/issue-4'),
      'PR #4 is open'
    ],
    ['no pull request', { fetchPrForBranch: async () => null }, wt('task/issue-5'), 'no pull request'],
    [
      'unpushed commits',
      {
        fetchPrForBranch: merged,
        worktreeHasUnpushedCommits: async () => true
      },
      wt('task/issue-6'),
      'commits the remote lacks'
    ],
    [
      'uncommitted changes',
      { fetchPrForBranch: merged, worktreeHasUncommitted: async () => true },
      wt('task/issue-7'),
      'uncommitted changes'
    ],
    [
      'forge read failure',
      {
        fetchPrForBranch: async () => {
          throw new Error('gh: offline')
        }
      },
      wt('task/issue-8'),
      'gh: offline'
    ],
    ['locked worktree', { fetchPrForBranch: merged }, wt('task/issue-10', { locked: true }), 'locked'],
    ['detached HEAD', { fetchPrForBranch: merged }, wt(null), 'no branch'],
    ['non-task branch', { fetchPrForBranch: merged }, wt('feature/x'), 'not a task branch']
  ]
  for (const [name, overrides, entry, reason] of keepCases) {
    it(`keeps a worktree with ${name}, with the reason`, async () => {
      const root = tempDir('vinaya-sweep-wt-keep-')
      const { deps, removedPaths } = asyncDeps(root, {
        ...overrides,
        listWorktrees: async () => ({ main: MAIN, entries: [entry] })
      })
      const report = await sweepModernTasksAsync(undefined, () => {}, deps)
      expect(removedPaths).toEqual([])
      expect(report.removed).toEqual([])
      expect(report.kept).toHaveLength(1)
      expect(report.kept[0]?.reason).toContain(reason)
    })
  }

  it('keeps a worktree whose task a live driver lock names, and the run’s own task', async () => {
    const root = tempDir('vinaya-sweep-wt-live-')
    mkdirSync(runPath(root, 11, { area: 'task' }), { recursive: true })
    const { deps, removedPaths } = asyncDeps(root, {
      listWorktrees: async () => ({
        main: MAIN,
        entries: [wt('task/issue-11'), wt('task/issue-12')]
      }),
      fetchPrForBranch: merged,
      readDriverLockForScope: (_r, scope) => (scope === 11 ? { pid: 4242, startedAt: 'now' } : null),
      isDriverPidAlive: (pid) => pid === 4242
    })
    const report = await sweepModernTasksAsync(12, () => {}, deps)
    expect(removedPaths).toEqual([])
    const kept = Object.fromEntries(report.kept.map((k) => [k.folder, k.reason]))
    expect(kept['worktree .worktrees/task/issue-11']).toContain('live driver lock')
    expect(kept['worktree .worktrees/task/issue-12']).toContain('own task')
  })

  it('keeps every worktree when a live lock cannot be resolved to a branch', async () => {
    const root = tempDir('vinaya-sweep-wt-unresolved-')
    mkdirSync(runPath(root, { pr: 30 }, { area: 'task' }), { recursive: true })
    const { deps, removedPaths } = asyncDeps(root, {
      listWorktrees: async () => ({
        main: MAIN,
        entries: [wt('task/issue-13')]
      }),
      fetchPrForBranch: merged,
      readDriverLockForScope: () => ({ pid: 4242, startedAt: 'now' }),
      isDriverPidAlive: () => true
    })
    await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(removedPaths).toEqual([])
  })

  it('ignores worktrees outside .worktrees/', async () => {
    const root = tempDir('vinaya-sweep-wt-outside-')
    const { deps, removedPaths } = asyncDeps(root, {
      listWorktrees: async () => ({
        main: MAIN,
        entries: [
          {
            path: '/elsewhere/task-14',
            branch: 'task/issue-14',
            locked: false
          }
        ]
      }),
      fetchPrForBranch: merged
    })
    const report = await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(removedPaths).toEqual([])
    expect(report).toEqual({ removed: [], kept: [] })
  })

  it('keeps the worktree when the pull request moves between the first read and the removal', async () => {
    const root = tempDir('vinaya-sweep-wt-recheck-')
    let reads = 0
    const { deps, removedPaths } = asyncDeps(root, {
      listWorktrees: async () => ({
        main: MAIN,
        entries: [wt('task/issue-15')]
      }),
      fetchPrForBranch: async () => ({
        number: 9,
        state: ++reads === 1 ? 'MERGED' : 'OPEN'
      })
    })
    const report = await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(removedPaths).toEqual([])
    expect(report.kept[0]?.reason).toContain('PR #9 is open')
  })

  it('parses git worktree list --porcelain: main first, branch from refs/heads, locked flag', () => {
    const listing = parseWorktreeList(
      [
        'worktree /repo\nHEAD aaa\nbranch refs/heads/main',
        'worktree /repo/.worktrees/task/issue-1\nHEAD bbb\nbranch refs/heads/task/issue-1\nlocked reason',
        'worktree /repo/.worktrees/x\nHEAD ccc\ndetached',
        ''
      ].join('\n\n')
    )
    expect(listing.main).toBe('/repo')
    expect(listing.entries).toEqual([
      {
        path: '/repo/.worktrees/task/issue-1',
        branch: 'task/issue-1',
        locked: true
      },
      { path: '/repo/.worktrees/x', branch: null, locked: false }
    ])
  })
})

describe('worktree removal against a real temporary repository', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()

  function setup() {
    const base = realpathSync(tempDir('vinaya-sweep-real-'))
    const origin = join(base, 'origin.git')
    const main = join(base, 'main')
    execFileSync('git', ['init', '--bare', '-b', 'main', origin])
    execFileSync('git', ['clone', '-q', origin, main])
    writeFileSync(join(main, 'a.txt'), 'a')
    git(main, 'add', '.')
    git(main, 'commit', '-q', '-m', 'init')
    git(main, 'push', '-q', 'origin', 'HEAD:main')
    const wtPath = join(main, '.worktrees', 'task', 'issue-1')
    git(main, 'worktree', 'add', '-q', '-b', 'task/issue-1', wtPath)
    return { main, wtPath }
  }

  it('removes a pushed, clean worktree through git, leaving the worktree list consistent', async () => {
    const { main, wtPath } = setup()
    writeFileSync(join(wtPath, 'b.txt'), 'b')
    git(wtPath, 'add', '.')
    git(wtPath, 'commit', '-q', '-m', 'work')
    git(wtPath, 'push', '-q', 'origin', 'task/issue-1')
    expect(await worktreeHasUncommittedAsync(wtPath)).toBe(false)
    expect(await worktreeHasUnpushedCommitsAsync(wtPath, null)).toBe(false)

    await removeWorktreeAsync(main, wtPath)

    expect(existsSync(wtPath)).toBe(false)
    expect(git(main, 'worktree', 'list', '--porcelain')).not.toContain('issue-1')
  })

  it('sees an unpushed commit and an uncommitted file, and git refuses to remove a dirty worktree', async () => {
    const { main, wtPath } = setup()
    writeFileSync(join(wtPath, 'b.txt'), 'b')
    git(wtPath, 'add', '.')
    git(wtPath, 'commit', '-q', '-m', 'work')
    expect(await worktreeHasUnpushedCommitsAsync(wtPath, null)).toBe(true)
    expect(await worktreeHasUnpushedCommitsAsync(wtPath, git(wtPath, 'rev-parse', 'HEAD'))).toBe(false)

    writeFileSync(join(wtPath, 'c.txt'), 'c')
    expect(await worktreeHasUncommittedAsync(wtPath)).toBe(true)
    await expect(removeWorktreeAsync(main, wtPath)).rejects.toThrow()
    expect(existsSync(wtPath)).toBe(true)
  })
})

describe("the forge's not-found answer for an Issue — the one read failure that makes a folder an orphan", () => {
  const savedPath = process.env.PATH

  afterEach(() => {
    process.env.PATH = savedPath
  })

  /** Puts a `gh` first on PATH that prints `stderr` and exits 1, so the real `fetchIssueState*` run unmodified. */
  function fakeGhFailingWith(stderr: string): void {
    const bin = tempDir('vinaya-sweep-fake-gh-')
    const gh = join(bin, 'gh')
    writeFileSync(gh, `#!/bin/sh\necho '${stderr}' >&2\nexit 1\n`)
    chmodSync(gh, 0o755)
    process.env.PATH = `${bin}:${savedPath}`
  }

  const NOT_FOUND = 'GraphQL: Could not resolve to an issue or pull request with the number of 999999.'
  const REPO = 'atta-labs/vinaya'

  it('fetchIssueState throws IssueNotFoundError for the not-found stderr', () => {
    fakeGhFailingWith(NOT_FOUND)
    expect(() => fetchIssueState(999999, REPO)).toThrow(IssueNotFoundError)
  })

  it('fetchIssueStateAsync throws IssueNotFoundError for the not-found stderr', async () => {
    fakeGhFailingWith(NOT_FOUND)
    await expect(fetchIssueStateAsync(999999, REPO)).rejects.toBeInstanceOf(IssueNotFoundError)
  })

  it('any other failure (network, auth) is not a not-found — it stays a plain error', async () => {
    for (const stderr of ['error connecting to api.github.com', 'HTTP 401: Bad credentials', 'HTTP 502: Bad Gateway']) {
      fakeGhFailingWith(stderr)
      let syncErr: unknown
      try {
        fetchIssueState(1, REPO)
      } catch (err) {
        syncErr = err
      }
      expect(syncErr).toBeInstanceOf(Error)
      expect(syncErr).not.toBeInstanceOf(IssueNotFoundError)
      const asyncErr = await fetchIssueStateAsync(1, REPO).catch((err: unknown) => err)
      expect(asyncErr).toBeInstanceOf(Error)
      expect(asyncErr).not.toBeInstanceOf(IssueNotFoundError)
    }
  })

  it('both lookups pass --repo <owner>/<repo> to gh issue view', async () => {
    const bin = tempDir('vinaya-sweep-fake-gh-args-')
    const log = join(bin, 'args.log')
    const gh = join(bin, 'gh')
    writeFileSync(gh, `#!/bin/sh\necho "$@" >> '${log}'\necho '{"state":"OPEN"}'\n`)
    chmodSync(gh, 0o755)
    process.env.PATH = `${bin}:${savedPath}`
    expect(fetchIssueState(1067, REPO)).toBe('OPEN')
    expect(await fetchIssueStateAsync(1067, REPO)).toBe('OPEN')
    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls).toEqual([
      'issue view 1067 --repo atta-labs/vinaya --json state',
      'issue view 1067 --repo atta-labs/vinaya --json state'
    ])
  })

  it('classifyTaskFolder passes the resolved repository to the Issue lookup', () => {
    const root = tempDir('vinaya-sweep-repo-arg-')
    const seen: string[] = []
    const deps = baseDeps(root, {
      fetchIssueState: (_issue, repo) => {
        seen.push(repo)
        return 'CLOSED'
      }
    })
    classifyTaskFolder(101, root, deps)
    expect(seen).toEqual(['atta-labs/vinaya'])
  })

  it('a null repository keeps the folder as unknown and never reads the Issue (sync and async)', async () => {
    const root = tempDir('vinaya-sweep-no-repo-')
    const never = () => {
      throw new IssueNotFoundError(101)
    }
    const sync = classifyTaskFolder(101, root, baseDeps(root, { resolveRepo: () => null, fetchIssueState: never }))
    expect(sync.kind).toBe('unknown')
    const asyncDeps = {
      ...asyncClassifyDeps(root, async () => never()),
      resolveRepo: () => null
    } as unknown as Parameters<typeof classifyTaskFolderAsync>[2]
    const asyncCls = await classifyTaskFolderAsync(101, root, asyncDeps)
    expect(asyncCls.kind).toBe('unknown')
  })

  function asyncClassifyDeps(root: string, fetchIssueStateImpl: (issue: number) => Promise<'OPEN' | 'CLOSED'>) {
    return {
      runtimeDir: () => root,
      isDriverPidAlive: () => false,
      readDriverLockForScope: () => null,
      readPauseStateForScope: () => null,
      fetchIssueState: fetchIssueStateImpl,
      developerBranchFor: async (issue: number) => `task/issue-${issue}`,
      fetchPrForBranch: async () => null,
      fetchPrBody: async () => '',
      taskFromPrBody: () => null,
      resolveRepo: () => ({ owner: 'atta-labs', repo: 'vinaya' }),
      rm: () => {}
    } as unknown as Parameters<typeof classifyTaskFolderAsync>[2]
  }

  it('classifyTaskFolderAsync: a nonexistent Issue is finished; any other read failure stays unknown', async () => {
    const root = tempDir('vinaya-sweep-async-orphan-')
    const orphan = await classifyTaskFolderAsync(
      9001,
      root,
      asyncClassifyDeps(root, async (issue) => {
        throw new IssueNotFoundError(issue)
      })
    )
    expect(orphan.kind).toBe('finished')
    expect(orphan.reason).toContain('does not exist')

    const unreadable = await classifyTaskFolderAsync(
      9001,
      root,
      asyncClassifyDeps(root, async () => {
        throw new Error('gh: rate limited')
      })
    )
    expect(unreadable.kind).toBe('unknown')
  })
})

describe('removing a folder that holds a read-only reviewer snapshot', () => {
  function readOnlySnapshot(folder: string): void {
    const snapshot = join(folder, 'reviewer-candidate', 'src')
    mkdirSync(snapshot, { recursive: true })
    writeFileSync(join(snapshot, 'a.ts'), 'export {}\n')
    chmodSync(join(snapshot, 'a.ts'), 0o444)
    chmodSync(snapshot, 0o555)
    chmodSync(join(folder, 'reviewer-candidate'), 0o555)
  }

  it('removeTree removes the tree, and changes no permission outside it', () => {
    const outer = tempDir('vinaya-sweep-ro-')
    const sibling = join(outer, 'sibling')
    mkdirSync(sibling)
    chmodSync(sibling, 0o750)
    const folder = join(outer, 'task')
    mkdirSync(folder)
    readOnlySnapshot(folder)
    removeTree(folder)
    expect(existsSync(folder)).toBe(false)
    expect(statSync(sibling).mode & 0o777).toBe(0o750)
  })

  it('never follows a symlink inside the tree', () => {
    const outer = tempDir('vinaya-sweep-ro-link-')
    const elsewhere = join(outer, 'elsewhere')
    mkdirSync(elsewhere)
    chmodSync(elsewhere, 0o500)
    const folder = join(outer, 'task')
    mkdirSync(folder)
    symlinkSync(elsewhere, join(folder, 'link'))
    removeTree(folder)
    expect(existsSync(folder)).toBe(false)
    expect(statSync(elsewhere).mode & 0o777).toBe(0o500)
    chmodSync(elsewhere, 0o700)
  })

  it('both sweeps remove a finished task folder with a read-only snapshot', async () => {
    const root = tempDir('vinaya-sweep-ro-default-')
    const syncFolder = runPath(root, 1, { area: 'task' })
    const asyncFolder = runPath(root, 2, { area: 'task' })
    for (const folder of [syncFolder, asyncFolder]) {
      mkdirSync(folder, { recursive: true })
      readOnlySnapshot(folder)
    }
    const syncReport = sweepModernTasks(baseDeps(root, { fetchIssueState: () => 'CLOSED', rm: removeTree }), 2)
    expect(syncReport.removed.map((r) => r.folder)).toEqual(['Issue #1'])
    expect(existsSync(syncFolder)).toBe(false)
    const { deps } = engineAsyncDeps(root, { rm: removeTree, fetchIssueState: async () => 'CLOSED' })
    const asyncReport = await sweepModernTasksAsync(1, () => {}, deps)
    expect(asyncReport.removed.map((r) => r.folder)).toEqual(['Issue #2'])
    expect(existsSync(asyncFolder)).toBe(false)
  })
})

function engineAsyncDeps(root: string, overrides: Partial<TaskSweepAsyncDeps> = {}) {
  const rmPaths: string[] = []
  const deps: TaskSweepAsyncDeps = {
    runtimeDir: () => root,
    isDriverPidAlive: () => false,
    readDriverLockForScope: () => null,
    readPauseStateForScope: () => null,
    fetchIssueState: async () => 'OPEN',
    resolveRepo: () => ({ owner: 'atta-labs', repo: 'vinaya' }),
    developerBranchFor: async (issue) => `task/issue-${issue}`,
    fetchPrForBranch: async () => null,
    fetchPrBody: async () => '',
    taskFromPrBody: () => null,
    rm: (path) => {
      rmPaths.push(path)
    },
    listWorktrees: async () => ({ main: '/repo', entries: [] }),
    worktreeHasUncommitted: async () => false,
    worktreeHasUnpushedCommits: async () => false,
    removeWorktree: async () => {},
    ...overrides
  }
  return { deps, rmPaths }
}

describe('sweepModernTasksAsync — Engine run folders under engine-runs/', () => {
  function engineRun(root: string, task: number): string {
    const folder = join(root, 'engine-runs', String(task))
    mkdirSync(folder, { recursive: true })
    return folder
  }

  it('removes a finished task’s Engine run folder, reads it twice, and keeps the run’s own task', async () => {
    const root = tempDir('vinaya-sweep-engine-')
    const finished = engineRun(root, 5)
    engineRun(root, 6)
    const reads: number[] = []
    const { deps, rmPaths } = engineAsyncDeps(root, {
      fetchIssueState: async (issue) => {
        reads.push(issue)
        return 'CLOSED'
      }
    })
    const report = await sweepModernTasksAsync(6, () => {}, deps)
    expect(rmPaths).toEqual([finished])
    expect(reads).toEqual([5, 5])
    expect(report.removed.map((r) => r.folder)).toEqual(['engine run Issue #5'])
    expect(report.kept.map((r) => r.folder)).toEqual(['engine run Issue #6'])
  })

  it('keeps an Engine run folder whose task has a live driver, an open pull request, a pause, or an unreadable forge', async () => {
    const root = tempDir('vinaya-sweep-engine-keep-')
    for (const task of [1, 2, 3, 4]) engineRun(root, task)
    const { deps, rmPaths } = engineAsyncDeps(root, {
      isDriverPidAlive: () => true,
      readDriverLockForScope: (_root, scope) => (scope === 1 ? { pid: 99, startedAt: 'now' } : null),
      readPauseStateForScope: (_root, scope) => (scope === 3 ? { reason: 'round cap' } : null),
      fetchIssueState: async (issue) => {
        if (issue === 4) throw new Error('forge down')
        return 'OPEN'
      },
      fetchPrForBranch: async (branch) => (branch.endsWith('2') ? { number: 20, state: 'OPEN' } : null)
    })
    const report = await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(rmPaths).toEqual([])
    expect(report.removed).toEqual([])
    const kinds = new Map(report.kept.map((k) => [k.folder, k.reason.split(' — ')[0]]))
    expect(Object.fromEntries(kinds)).toEqual({
      'engine run Issue #1': 'live',
      'engine run Issue #2': 'open',
      'engine run Issue #3': 'paused',
      'engine run Issue #4': 'unknown'
    })
  })

  it('keeps the folder when the second read no longer says finished', async () => {
    const root = tempDir('vinaya-sweep-engine-recheck-')
    engineRun(root, 8)
    let reads = 0
    const { deps, rmPaths } = engineAsyncDeps(root, {
      fetchIssueState: async () => (++reads === 1 ? 'CLOSED' : 'OPEN')
    })
    const report = await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(rmPaths).toEqual([])
    expect(report.kept[0]?.reason.startsWith('open')).toBe(true)
  })

  it('reports a finished Engine run folder whose removal threw as failed', async () => {
    const root = tempDir('vinaya-sweep-engine-fail-')
    engineRun(root, 9)
    const { deps } = engineAsyncDeps(root, {
      fetchIssueState: async () => 'CLOSED',
      rm: () => {
        throw new Error('EACCES')
      }
    })
    const decisions: { failed?: boolean; removed: boolean }[] = []
    await sweepModernTasksAsync(undefined, (d) => decisions.push(d), deps)
    expect(decisions).toEqual([expect.objectContaining({ removed: false, failed: true })])
  })

  it('removes a finished task’s worktree, task folder and Engine run folder in one sweep', async () => {
    const root = tempDir('vinaya-sweep-engine-all-')
    const taskFolder = runPath(root, 5, { area: 'task' })
    mkdirSync(taskFolder, { recursive: true })
    const runFolder = engineRun(root, 5)
    const worktrees: string[] = []
    const { deps, rmPaths } = engineAsyncDeps(root, {
      fetchIssueState: async () => 'CLOSED',
      fetchPrForBranch: async () => ({ number: 9, state: 'MERGED' }),
      listWorktrees: async () => ({
        main: '/repo',
        entries: [{ path: '/repo/.worktrees/task/issue-5', branch: 'task/issue-5', locked: false }]
      }),
      removeWorktree: async (_main, path) => {
        worktrees.push(path)
      }
    })
    const report = await sweepModernTasksAsync(undefined, () => {}, deps)
    expect(worktrees).toEqual(['/repo/.worktrees/task/issue-5'])
    expect([...rmPaths].sort()).toEqual([runFolder, taskFolder].sort())
    expect(report.removed).toHaveLength(3)
  })
})

describe("removes one finished task's worktree", () => {
  const entries = [1, 2, 3].map((n) => ({
    path: `/repo/.worktrees/task/issue-${n}`,
    branch: `task/issue-${n}`,
    locked: false
  }))

  /** Three finished tasks, each with its task folder and Engine run folder; the removal of task 2 is asked for. */
  function finished(overrides: Partial<TaskSweepAsyncDeps> = {}) {
    const root = tempDir('vinaya-remove-own-')
    const folders = [1, 2, 3].flatMap((n) => [runPath(root, n, { area: 'task' }), join(root, 'engine-runs', String(n))])
    for (const folder of folders) mkdirSync(folder, { recursive: true })
    const removed: string[] = []
    const { deps, rmPaths } = engineAsyncDeps(root, {
      listWorktrees: async () => ({ main: '/repo', entries }),
      fetchPrForBranch: async () => ({ number: 9, state: 'MERGED' }),
      removeWorktree: async (_main, path) => {
        removed.push(path)
      },
      ...overrides
    })
    return { deps, removed, rmPaths, folders }
  }

  it('removes the named task’s worktree alone and leaves every folder', async () => {
    const { deps, removed, rmPaths, folders } = finished()
    expect(await removeFinishedTaskWorktree(2, deps)).toEqual({
      outcome: 'removed',
      folder: 'worktree .worktrees/task/issue-2',
      reason: 'PR #9 is merged, fully pushed and clean'
    })
    expect(removed).toEqual(['/repo/.worktrees/task/issue-2'])
    expect(rmPaths).toEqual([])
    for (const folder of folders) expect(existsSync(folder)).toBe(true)
  })

  const keeps: [string, Partial<TaskSweepAsyncDeps>, string][] = [
    ['an uncommitted change', { worktreeHasUncommitted: async () => true }, 'uncommitted changes'],
    ['a commit the remote lacks', { worktreeHasUnpushedCommits: async () => true }, 'commits the remote lacks'],
    [
      'a lock',
      { listWorktrees: async () => ({ main: '/repo', entries: entries.map((e) => ({ ...e, locked: true })) }) },
      'locked'
    ],
    ['an open pull request', { fetchPrForBranch: async () => ({ number: 4, state: 'OPEN' }) }, 'PR #4 is open'],
    ['a missing pull request', { fetchPrForBranch: async () => null }, 'no pull request'],
    [
      'a live run of the task',
      {
        readDriverLockForScope: (_root, scope) => (scope === 2 ? { pid: 4242, startedAt: 'now' } : null),
        isDriverPidAlive: () => true
      },
      'live driver lock'
    ],
    [
      'a code host that cannot be read',
      {
        fetchPrForBranch: async () => {
          throw new Error('gh: offline')
        }
      },
      'gh: offline'
    ],
    [
      'a branch that cannot be read',
      {
        developerBranchFor: async () => {
          throw new Error('gh: offline')
        }
      },
      'gh: offline'
    ]
  ]
  for (const [name, overrides, reason] of keeps) {
    it(`keeps it on ${name}, with the reason`, async () => {
      const { deps, removed } = finished(overrides)
      const result = await removeFinishedTaskWorktree(2, deps)
      expect(result.outcome).toBe('kept')
      expect(result.reason).toContain(reason)
      expect(removed).toEqual([])
    })
  }

  it('keeps it when a change is made between the two reads', async () => {
    let reads = 0
    const { deps, removed } = finished({ worktreeHasUncommitted: async () => ++reads > 1 })
    const result = await removeFinishedTaskWorktree(2, deps)
    expect(result).toMatchObject({ outcome: 'kept', reason: 'it has uncommitted changes' })
    expect(removed).toEqual([])
  })

  it('keeps it when the task folders cannot be listed, and says so', async () => {
    const notAFolder = join(tempDir('vinaya-remove-unlisted-'), 'file')
    writeFileSync(notAFolder, '')
    const { deps, removed } = finished({ runtimeDir: () => notAFolder })
    const result = await removeFinishedTaskWorktree(2, deps)
    expect(result).toMatchObject({ outcome: 'kept' })
    expect(result.reason).toContain('task folders could not be listed')
    expect(removed).toEqual([])
  })

  it('reports a removal that throws', async () => {
    const { deps } = finished({
      removeWorktree: async () => {
        throw new Error('disk busy')
      }
    })
    const result = await removeFinishedTaskWorktree(2, deps)
    expect(result.outcome).toBe('failed')
    expect(result.reason).toContain('disk busy')
  })
})

describe('the branch lookup of the synchronous sweep', () => {
  const savedPath = process.env.PATH
  const savedBackoff = process.env.VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS

  afterEach(() => {
    process.env.PATH = savedPath
    if (savedBackoff === undefined) delete process.env.VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS
    else process.env.VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS = savedBackoff
  })

  it('repeats a read that failed once, and names the branch from the label and title', () => {
    const bin = tempDir('vinaya-sweep-branch-gh-')
    const gh = join(bin, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh
if [ ! -f '${bin}/failed' ]; then : > '${bin}/failed'; echo 'error connecting to api.github.com' >&2; exit 1; fi
echo '{"labels":[{"name":"vinaya/tranche:demo"}],"title":"[demo] 2 — a task"}'
`
    )
    chmodSync(gh, 0o755)
    process.env.PATH = `${bin}:${savedPath}`
    process.env.VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS = '1'
    expect(developerBranchForSync(7)).toBe('task/demo/2')
  })
})
