/**
 * agent-confinement-v1 — unit tests for the pure gate logic the driver's
 * publishing tools run: commit-header validation (O2) and the pre-publication
 * checks (O7). The orchestration itself (the tool context's commit → push →
 * open, the reask loop) is covered through the in-process loop harness in
 * `inproc-5.test.ts`.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordedBeyondSurfacePaths } from '@harness/workflow/tools/task-contract/issue-validation'
import {
  type LoopDeps,
  defaultClassifyAgainstDefaultTip,
  defaultGitWorktreeChangedPaths,
  defaultGitWorktreeUntrackedPaths,
  defaultReadMergedDefaultCommit,
  defaultMergeDefaultTip,
  defaultRebaseOntoDefaultTip,
  defaultRestoreWorktreeHead,
  defaultUpdatePrBody,
  pushBranchClassified
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop.js'
import { ProtectedPathError } from '@harness/kernel/tools/host/broker.js'
import { VINAYA_BROKER_ROLES } from '@harness/workflow/integration/policies/roles.js'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log.js'
import {
  createLivePublicationState,
  type LivePublicationScope,
  mergeMovedDefaultBranch,
  mergeMovedDefaultBranchReport,
  resolvePublicationBase
} from '@harness/workflow/loops/dev-review/actions/live-developer-context.js'
import {
  checkPublicationPreconditions,
  fastForwardedOntoDefaultTip,
  mergedMovedParent,
  validateCommitHeader
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-publication.js'
import {
  cleanupWorlds,
  makeInProcessDeps,
  makeWorld,
  runLoopInProcess,
  defaultDeveloperTurnOutput,
  withWorldEnv
} from '../dev-review-loop-harness.js'

afterEach(cleanupWorlds)

describe('validateCommitHeader (O2)', () => {
  it('accepts a conforming Type(scope): Description header', () => {
    const r = validateCommitHeader('Feat(cli): add the publication step')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.header).toBe('Feat(cli): add the publication step')
  })

  it('accepts a scope-less Type: Description header', () => {
    expect(validateCommitHeader('Fix: correct the gate').ok).toBe(true)
  })

  it('trims a trailing newline and still accepts', () => {
    const r = validateCommitHeader('Docs: update the loop spec\n')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.header).toBe('Docs: update the loop spec')
  })

  it('rejects a missing header (null)', () => {
    const r = validateCommitHeader(null)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(/no commit header/)
      expect(r.code).toBe('missing')
    }
  })

  it('rejects an empty header file', () => {
    const r = validateCommitHeader('   \n')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(/empty/)
      expect(r.code).toBe('empty')
    }
  })

  it('rejects a multi-line body', () => {
    const r = validateCommitHeader('Feat(cli): add the step\n\nA longer body paragraph.')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(/more than one non-empty line/)
      expect(r.code).toBe('multi-line')
    }
  })

  it('rejects a non-conforming first line', () => {
    const r = validateCommitHeader('added the thing')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(/does not match `Type\(scope\): Description`/)
      expect(r.code).toBe('format')
    }
  })

  it('rejects a header longer than 72 characters', () => {
    const header = `Feat(cli): ${'x'.repeat(70)}`
    expect(header.length).toBeGreaterThan(72)
    const r = validateCommitHeader(header)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(/72/)
      expect(r.code).toBe('too-long')
    }
  })

  it('accepts a header exactly 72 characters long', () => {
    const header = `Feat(cli): ${'x'.repeat(61)}`
    expect(header.length).toBe(72)
    expect(validateCommitHeader(header).ok).toBe(true)
  })
})

describe('checkPublicationPreconditions (O7)', () => {
  const ok = {
    worktreeBranch: 'task/t/1',
    expectedBranch: 'task/t/1',
    worktreeHead: 'a'.repeat(40),
    recordedHead: 'a'.repeat(40),
    base: 'b'.repeat(40),
    expectedBase: 'b'.repeat(40),
    changedPaths: ['apps/cli/src/lib/x.ts'],
    surface: { in: ['apps/cli'], out: ['packages'] }
  }

  it('passes when branch, base and head hold, recording no path beyond the Surface', () => {
    expect(checkPublicationPreconditions(ok)).toEqual({ ok: true, beyondSurface: [] })
  })

  it('fails when the worktree is on the wrong branch', () => {
    const r = checkPublicationPreconditions({ ...ok, worktreeBranch: 'task/t/2' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/not the task branch/)
  })

  it('fails when the worktree branch is unreadable', () => {
    const r = checkPublicationPreconditions({ ...ok, worktreeBranch: null })
    expect(r.ok).toBe(false)
  })

  it('fails when the base is not the expected base', () => {
    const r = checkPublicationPreconditions({ ...ok, base: 'c'.repeat(40) })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/not the expected base/)
  })

  it('fails closed when the branch base cannot be read', () => {
    const r = checkPublicationPreconditions({ ...ok, base: null })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/could not read the worktree branch base/)
  })

  it('fails when the head moved during the turn (the Developer committed)', () => {
    const r = checkPublicationPreconditions({ ...ok, worktreeHead: 'z'.repeat(40) })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/do not commit yourself/)
  })

  it("accepts undoing only the driver's own unpushed commit", () => {
    const remote = 'r'.repeat(40)
    const r = checkPublicationPreconditions({
      ...ok,
      worktreeHead: remote,
      recordedHead: 'd'.repeat(40),
      remoteHead: remote,
      driverUnpushedCommit: { sha: 'd'.repeat(40), parent: remote }
    })
    expect(r.ok).toBe(true)
  })

  it('refuses a moved head that is a Developer commit, not the driver unpushed commit', () => {
    const remote = 'r'.repeat(40)
    const moved = {
      ...ok,
      recordedHead: 'd'.repeat(40),
      remoteHead: remote,
      driverUnpushedCommit: { sha: 'd'.repeat(40), parent: remote }
    }
    // Developer commit on top of the remote head
    expect(checkPublicationPreconditions({ ...moved, worktreeHead: 'e'.repeat(40) }).ok).toBe(false)
    // head equals the remote head but the recorded head is not a driver commit
    expect(checkPublicationPreconditions({ ...moved, worktreeHead: remote, driverUnpushedCommit: null }).ok).toBe(false)
    // driver commit whose parent is not the remote head
    expect(
      checkPublicationPreconditions({
        ...moved,
        worktreeHead: remote,
        driverUnpushedCommit: { sha: 'd'.repeat(40), parent: 'p'.repeat(40) }
      }).ok
    ).toBe(false)
  })

  describe('a worktree fast-forwarded onto the default branch tip', () => {
    const recorded = 'a'.repeat(40)
    const tip = 't'.repeat(40)
    const movedReason = (head: string) =>
      `the worktree head moved to \`${head}\` during your turn (expected the recorded \`${recorded}\`) — do not commit yourself; call \`publish_changes\` to make this turn's single commit`
    const fastForward = {
      ...ok,
      recordedHead: recorded,
      worktreeHead: tip,
      base: tip,
      defaultBranchTip: { sha: tip, recordedHeadIsAncestor: true }
    }

    it('accepts a head equal to the tip, the recorded head its ancestor and the base that tip', () => {
      expect(fastForwardedOntoDefaultTip(fastForward)).toBe(true)
      expect(checkPublicationPreconditions(fastForward).ok).toBe(true)
    })

    it('refuses a commit the Developer made, with the existing reason', () => {
      const own = 'e'.repeat(40)
      expect(checkPublicationPreconditions({ ...fastForward, worktreeHead: own, base: 'b'.repeat(40) })).toEqual({
        ok: false,
        reason: movedReason(own)
      })
    })

    it('refuses a merge commit of the tip, with the existing reason', () => {
      const merge = 'm'.repeat(40)
      expect(checkPublicationPreconditions({ ...fastForward, worktreeHead: merge, expectedBase: tip })).toEqual({
        ok: false,
        reason: movedReason(merge)
      })
    })

    it('refuses a rebase onto anything but the tip, with the existing reason', () => {
      const rebased = 'r'.repeat(40)
      const other = 'o'.repeat(40)
      const verdict = checkPublicationPreconditions({
        ...fastForward,
        worktreeHead: rebased,
        base: other,
        expectedBase: other,
        defaultBranchTip: { sha: tip, recordedHeadIsAncestor: true }
      })
      expect(verdict).toEqual({ ok: false, reason: movedReason(rebased) })
    })

    it('needs every one of the three facts', () => {
      const noAncestor = { ...fastForward, defaultBranchTip: { sha: tip, recordedHeadIsAncestor: false } }
      const baseElsewhere = { ...fastForward, base: 'c'.repeat(40), expectedBase: 'c'.repeat(40) }
      const tipUnread = { ...fastForward, expectedBase: tip, defaultBranchTip: null }
      for (const input of [noAncestor, baseElsewhere, tipUnread]) {
        expect(fastForwardedOntoDefaultTip(input)).toBe(false)
        expect(checkPublicationPreconditions({ ...input, expectedBase: input.base })).toEqual({
          ok: false,
          reason: movedReason(tip)
        })
      }
    })
  })

  describe('a task branch that merged its moved parent', () => {
    const recorded = 'a'.repeat(40)
    const oldBase = 'b'.repeat(40)
    const newBase = 'n'.repeat(40)
    const merge = 'm'.repeat(40)
    const facts = {
      expectedBaseIsAncestorOfBase: true,
      baseIsOnDefaultBranch: true,
      recordedHeadIsAncestorOfHead: true,
      baseIsAncestorOfHead: true
    }
    const merged = {
      ...ok,
      recordedHead: recorded,
      worktreeHead: merge,
      base: newBase,
      expectedBase: oldBase,
      parentMerge: facts
    }
    const baseReason = `the worktree branch's base is \`${newBase}\`, not the expected base \`${oldBase}\` — rebase onto the base this task was cut from before leaving changes to publish`

    it('accepts a merge head over a base that contains the old base and lies on the parent', () => {
      expect(mergedMovedParent(merged)).toBe(true)
      expect(checkPublicationPreconditions(merged).ok).toBe(true)
    })

    it('refuses a rewritten base, a base off the parent and an unread fact with the base reason', () => {
      const rewritten = { ...merged, parentMerge: { ...facts, expectedBaseIsAncestorOfBase: false } }
      const offParent = { ...merged, parentMerge: { ...facts, baseIsOnDefaultBranch: false } }
      for (const input of [
        rewritten,
        offParent,
        { ...merged, parentMerge: null },
        { ...merged, parentMerge: undefined }
      ]) {
        expect(checkPublicationPreconditions(input)).toEqual({ ok: false, reason: baseReason })
      }
    })

    it('refuses a head that does not descend from the recorded head or the new base', () => {
      for (const parentMerge of [
        { ...facts, recordedHeadIsAncestorOfHead: false },
        { ...facts, baseIsAncestorOfHead: false }
      ]) {
        expect(checkPublicationPreconditions({ ...merged, parentMerge }).ok).toBe(false)
      }
    })
  })

  it('publishes a changed path that crosses an out: glob, recording it with the glob', () => {
    const r = checkPublicationPreconditions({
      ...ok,
      changedPaths: ['apps/cli/src/lib/x.ts', 'packages/core/src/x.ts']
    })
    expect(r).toEqual({
      ok: true,
      beyondSurface: [{ path: 'packages/core/src/x.ts', reason: 'out', glob: 'packages' }]
    })
  })

  it('publishes a changed path that matches no in: glob, recording it', () => {
    const r = checkPublicationPreconditions({ ...ok, changedPaths: ['apps/log-server/x.ts'] })
    expect(r).toEqual({ ok: true, beyondSurface: [{ path: 'apps/log-server/x.ts', reason: 'in', glob: null }] })
  })

  it('a beyond-Surface path never hides a failing precondition', () => {
    const r = checkPublicationPreconditions({
      ...ok,
      worktreeHead: 'c'.repeat(40),
      changedPaths: ['apps/log-server/x.ts']
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/do not commit yourself/)
  })

  it('allows an initial unrecorded expected base and inactive head/Surface checks', () => {
    expect(
      checkPublicationPreconditions({
        worktreeBranch: 'task/t/1',
        expectedBranch: 'task/t/1',
        worktreeHead: 'a'.repeat(40),
        recordedHead: null,
        base: 'b'.repeat(40),
        expectedBase: null,
        changedPaths: ['anything/at/all.ts'],
        surface: null
      }).ok
    ).toBe(true)
  })
})

describe('publication range after a default-branch merge', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()

  const remotes = new Map<string, string>()
  /** The reader as the driver calls it: with the repository URL, never the worktree's `origin`. */
  const readMerged = (dir: string, since: string | null) =>
    defaultReadMergedDefaultCommit(dir, since, remotes.get(dir) ?? null)

  /** A repo with a real bare `origin` whose main is the first commit, and a task branch cut from it. */
  const fixture = (fixtureDir?: string, taskBranch = 'task'): { dir: string; base: string } => {
    const dir = fixtureDir ?? mkdtempSync(join(tmpdir(), 'pub-range-'))
    const remote = mkdtempSync(join(tmpdir(), 'pub-origin-'))
    mkdirSync(dir, { recursive: true })
    git(remote, 'init', '-q', '--bare', '-b', 'main')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'remote', 'add', 'origin', remote)
    remotes.set(dir, remote)
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'base')
    const base = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', '-b', taskBranch)
    writeFileSync(join(dir, 'own.txt'), 'own\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'own')
    return { dir, base }
  }

  const advanceMain = (dir: string, file: string, taskBranch = 'task'): string => {
    git(dir, 'checkout', '-q', 'main')
    writeFileSync(join(dir, file), 'main\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', `main ${file}`)
    const tip = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', taskBranch)
    return tip
  }

  it('reads nothing when the turn merged no default-branch commit', () => {
    const { dir, base } = fixture()
    expect(readMerged(dir, base)).toBeNull()
  })

  it('refuses a merged side branch cut from the default branch: its paths stay task changes', () => {
    const { dir, base } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'checkout', '-q', '-b', 'side', base)
    writeFileSync(join(dir, 'guarded.txt'), 'sneaky\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'side')
    git(dir, 'checkout', '-q', 'task')
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    expect(readMerged(dir, pushed)).toBeNull()
    expect(defaultGitWorktreeChangedPaths(dir, pushed)).toContain('guarded.txt')
  })

  it('a crafted merge of a side commit never moves the base off a genuine default-branch merge', () => {
    const { dir, base } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    const tip = advanceMain(dir, 'main-only.txt')
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    git(dir, 'checkout', '-q', '-b', 'side', base)
    writeFileSync(join(dir, 'guarded.txt'), 'sneaky\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'side')
    git(dir, 'checkout', '-q', 'task')
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    expect(readMerged(dir, pushed)?.commit).toBe(tip)
    expect(defaultGitWorktreeChangedPaths(dir, tip)).toContain('guarded.txt')
  })

  it('reads the repository URL, not a worktree origin the Developer repointed', () => {
    const { dir } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    const tip = advanceMain(dir, 'main-only.txt')
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    git(dir, 'remote', 'set-url', 'origin', join(tmpdir(), 'pub-nowhere-does-not-exist'))
    expect(readMerged(dir, pushed)?.commit).toBe(tip)
    expect(defaultReadMergedDefaultCommit(dir, pushed, null)).toBeNull()
  })

  it('ignores a merged commit unrelated to the default branch', () => {
    const { dir } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'checkout', '-q', '--orphan', 'other')
    writeFileSync(join(dir, 'x.txt'), 'x\n')
    git(dir, 'add', 'x.txt')
    git(dir, 'commit', '-q', '-m', 'other')
    git(dir, 'checkout', '-q', 'task')
    git(dir, 'merge', '-q', '--allow-unrelated-histories', '-m', 'merge other', 'other')
    expect(readMerged(dir, pushed)).toBeNull()
  })

  it('reads the committed merge parent of a genuine default-branch merge, fetching the remote head itself', () => {
    const { dir } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    const tip = advanceMain(dir, 'main-only.txt')
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    expect(readMerged(dir, pushed)).toEqual({ commit: tip, regressedPaths: [] })
    expect(defaultGitWorktreeChangedPaths(dir, tip)).toEqual(['own.txt'])
    expect(defaultGitWorktreeChangedPaths(dir, pushed)).toContain('main-only.txt')
    // The remote moves on; its new head is missing locally until the reader fetches it.
    const clone = mkdtempSync(join(tmpdir(), 'pub-clone-'))
    git(clone, 'clone', '-q', git(dir, 'remote', 'get-url', 'origin'), '.')
    writeFileSync(join(clone, 'later.txt'), 'later\n')
    git(clone, 'add', '.')
    git(clone, 'commit', '-q', '-m', 'later')
    git(clone, 'push', '-q', 'origin', 'main')
    expect(readMerged(dir, pushed)).toEqual({ commit: tip, regressedPaths: ['later.txt'] })
  })

  it('reports a file reset to an older default-branch state after merging an older commit', () => {
    const { dir } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'checkout', '-q', 'main')
    writeFileSync(join(dir, 'guarded.txt'), 'old\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'guarded old')
    const older = git(dir, 'rev-parse', 'HEAD')
    writeFileSync(join(dir, 'guarded.txt'), 'new\n')
    git(dir, 'commit', '-q', '-am', 'guarded new')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', 'task')
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', older)
    const merged = readMerged(dir, pushed)
    expect(merged?.commit).toBe(older)
    expect(merged?.regressedPaths).toEqual(['guarded.txt'])
  })

  it('allows the publication tool during an uncommitted merge without treating default-branch files as task changes', async () => {
    const world = makeWorld({
      worktreeExists: true,
      surface: { in: ['own.txt', 'untracked.txt'], out: ['main-only.txt'] }
    })
    const dir = join(world.repoRoot, '.worktrees', world.branch)
    const { base } = fixture(dir, world.branch)
    const pushed = git(dir, 'rev-parse', 'HEAD')
    const tip = advanceMain(dir, 'main-only.txt', world.branch)
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'main')
    writeFileSync(join(dir, 'untracked.txt'), 'untracked\n')
    world.head = pushed
    world.worktreeHead = pushed
    world.base = base
    world.mergeBase = base
    world.worktreeDirty = ['main-only.txt', 'untracked.txt']

    const baseDeps = makeInProcessDeps(world)
    const publicationResults: boolean[] = []
    const recorded: (string[] | undefined)[] = []
    await runLoopInProcess(
      world,
      { task: world.task, agent: 'codex' },
      {
        ...baseDeps,
        resolveHead: () => world.head,
        readWorktreeHead: () => world.worktreeHead,
        readUnpushedWorkDetail: () => ({ dirtyFiles: [...world.worktreeDirty], aheadCount: 0 }),
        gitMergeBase: async () => base,
        gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
        readMergedDefaultCommit: (_worktree, sinceBase) => readMerged(dir, sinceBase),
        dispatchRole: async (role, agent, prompt, opts) => {
          if (role !== 'developer') return baseDeps.dispatchRole!(role, agent, prompt, opts)
          const publicationResult = await world.devToolContext!.publishChanges('Fix(cli): publish uncommitted merge')
          publicationResults.push(publicationResult.ok)
          if (publicationResult.ok) recorded.push(publicationResult.result.beyondSurface)
          if (publicationResult.ok) {
            await world.devToolContext!.openPullRequest(world.issueTitle, '## Scope\n\n**Tier:** 3\n')
          }
          return {
            exitCode: 0,
            durationMs: 1,
            usage: null,
            resumeId: 'dev',
            timedOut: false,
            effectId: 'dev',
            turnOutput: defaultDeveloperTurnOutput(prompt)
          }
        }
      }
    )

    expect(readMerged(dir, pushed)?.commit).toBe(tip)
    expect(publicationResults).toEqual([true])
    // The default branch's own `main-only.txt` is no task change, so it is
    // never recorded beyond the Surface though an `out:` glob covers it.
    expect(recorded).toEqual([[]])
    expect(world.commits).toHaveLength(1)
  })

  it('still records a file the Developer itself changed outside the Surface', () => {
    const { dir } = fixture()
    const pushed = git(dir, 'rev-parse', 'HEAD')
    advanceMain(dir, 'main-only.txt')
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'main')
    writeFileSync(join(dir, 'a.txt'), 'edited in the merge\n')
    git(dir, 'add', '.')
    const merged = readMerged(dir, pushed)
    const changed = [
      ...defaultGitWorktreeChangedPaths(dir, merged?.commit as string),
      ...defaultGitWorktreeUntrackedPaths(dir)
    ]
    expect(changed.sort()).toEqual(['a.txt', 'own.txt'])
    const verdict = checkPublicationPreconditions({
      worktreeBranch: 't',
      expectedBranch: 't',
      worktreeHead: 'a'.repeat(40),
      recordedHead: 'a'.repeat(40),
      base: 'b'.repeat(40),
      expectedBase: 'b'.repeat(40),
      changedPaths: changed,
      surface: { in: ['own.txt'], out: [] }
    })
    expect(verdict).toEqual({ ok: true, beyondSurface: [{ path: 'a.txt', reason: 'in', glob: null }] })
  })

  it('publishes a worktree fast-forwarded onto the default tip, measured from that tip, and keeps the re-recorded head for the next check', async () => {
    const world = makeWorld({
      worktreeExists: true,
      surface: { in: ['own.txt', 'stray.txt'], out: ['main-only.txt', 'stray.txt'] }
    })
    const dir = join(world.repoRoot, '.worktrees', world.branch)
    const remote = mkdtempSync(join(tmpdir(), 'pub-origin-'))
    mkdirSync(dir, { recursive: true })
    git(remote, 'init', '-q', '--bare', '-b', 'main')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'remote', 'add', 'origin', remote)
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'base')
    const base = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', '-b', world.branch)
    const tip = advanceMain(dir, 'main-only.txt', world.branch)
    world.head = base
    world.base = base
    world.mergeBase = base

    const realHead = (): string => git(dir, 'rev-parse', 'HEAD')
    const dirty = (): string[] =>
      git(dir, 'status', '--porcelain')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => l.slice(3))
    let tipReads = 0
    const baseDeps = makeInProcessDeps(world)
    const results: { ok: boolean; reason: string; beyondSurface?: string[] }[] = []
    await runLoopInProcess(
      world,
      { task: world.task, agent: 'codex' },
      {
        ...baseDeps,
        resolveHead: () => world.head,
        readWorktreeHead: () => realHead(),
        readUnpushedWorkDetail: () => ({ dirtyFiles: dirty(), aheadCount: 0 }),
        gitMergeBase: async (head) => git(dir, 'merge-base', head, 'main'),
        gitIsAncestor: (ancestor, descendant) => {
          try {
            git(dir, 'merge-base', '--is-ancestor', ancestor, descendant)
            return true
          } catch {
            return false
          }
        },
        gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
        // The first read sees the tip; every later read sees the default
        // branch moved on, so only a re-recorded head lets the second check pass.
        // The first read is the driver's pre-turn merge check; the second is the publication's.
        readDefaultBranchTip: () => (tipReads++ <= 1 ? tip : 'f'.repeat(40)),
        dispatchRole: async (role, agent, prompt, opts) => {
          if (role !== 'developer') return baseDeps.dispatchRole!(role, agent, prompt, opts)
          if (results.length === 0) {
            git(dir, 'merge', '-q', '--ff-only', 'main')
            writeFileSync(join(dir, 'own.txt'), 'own\n')
            writeFileSync(join(dir, 'stray.txt'), 'stray\n')
            const first = await world.devToolContext!.publishChanges('Fix(cli): publish after a fast-forward')
            results.push(
              first.ok
                ? { ok: true, reason: '', beyondSurface: first.result.beyondSurface }
                : { ok: false, reason: JSON.stringify(first) }
            )
            rmSync(join(dir, 'stray.txt'))
            const second = await world.devToolContext!.publishChanges('Fix(cli): publish after a fast-forward')
            results.push(
              second.ok
                ? { ok: true, reason: '', beyondSurface: second.result.beyondSurface }
                : { ok: false, reason: JSON.stringify(second) }
            )
            if (second.ok) await world.devToolContext!.openPullRequest(world.issueTitle, '## Scope\n\n**Tier:** 3\n')
          }
          return {
            exitCode: 0,
            durationMs: 1,
            usage: null,
            resumeId: 'dev',
            timedOut: false,
            effectId: 'dev',
            turnOutput: defaultDeveloperTurnOutput(prompt)
          }
        }
      }
    )

    expect(realHead()).toBe(tip)
    // The first check accepted the fast-forward, measured from the tip: it
    // records the stray file beyond the Surface, never the default branch's
    // own `main-only.txt`, and publishes rather than refusing.
    expect(results[0]).toEqual({ ok: true, reason: '', beyondSurface: ['stray.txt'] })
    // The second check sees the head the first publication recorded, and
    // measures from it: the stray file is gone, so nothing is beyond.
    expect(results[1]).toEqual({ ok: true, reason: '', beyondSurface: [] })
    expect(world.commits).toHaveLength(2)
  })
})

describe('a refused publication never advances the recorded base', () => {
  const turnStartHead = 'a'.repeat(40)
  const recordedBase = 'b'.repeat(40)
  const newerTip = 'e'.repeat(40)
  const rebasedHead = 'd'.repeat(40)
  type Outcome = { ok: true } | { ok: false; check: string; output: string }

  /** Runs one Developer turn whose `attempts` each prepare the worktree and call `publish_changes`, returning every outcome. */
  async function publishAttempts(
    world: ReturnType<typeof makeWorld>,
    mergeBaseOf: (head: string) => string,
    attempts: (() => void)[]
  ): Promise<Outcome[]> {
    mkdirSync(join(world.repoRoot, '.worktrees', world.branch), { recursive: true })
    const baseDeps = makeInProcessDeps(world)
    const outcomes: Outcome[] = []
    let dispatched = false
    await runLoopInProcess(
      world,
      { task: world.task, agent: 'codex' },
      {
        ...baseDeps,
        gitMergeBase: async (head) => mergeBaseOf(head),
        // The newer default-branch tip descends from the recorded base.
        gitIsAncestor: (ancestor, descendant) =>
          ancestor === descendant || (ancestor === recordedBase && descendant === newerTip),
        dispatchRole: async (role, agent, prompt, opts) => {
          if (role !== 'developer' || dispatched) return baseDeps.dispatchRole!(role, agent, prompt, opts)
          dispatched = true
          for (const prepare of attempts) {
            prepare()
            const result = await world.devToolContext!.publishChanges('Fix(cli): publish the turn')
            outcomes.push(
              result.ok ? { ok: true } : { ok: false, check: result.error.check, output: result.error.output }
            )
          }
          if (outcomes.some((o) => o.ok)) {
            await world.devToolContext!.openPullRequest(world.issueTitle, '## Scope\n\n**Tier:** 3\n')
          }
          return {
            exitCode: 0,
            durationMs: 1,
            usage: null,
            resumeId: 'dev',
            timedOut: false,
            effectId: 'dev',
            turnOutput: defaultDeveloperTurnOutput(prompt)
          }
        }
      }
    )
    return outcomes
  }

  it('refuses a rebase onto a newer tip by the base check, then publishes the reset turn-start head against the turn-start base', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.worktreeHead = turnStartHead
    world.worktreeChangedPaths = ['apps/cli/src/lib/x.ts']
    const outcomes = await publishAttempts(world, (head) => (head === rebasedHead ? newerTip : recordedBase), [
      () => {
        // The Developer rebases its work onto the newer default-branch tip.
        world.worktreeHead = rebasedHead
        world.worktreeDirty = ['apps/cli/src/lib/x.ts']
      },
      () => {
        // It undoes the rebase, back to the head the turn started from.
        world.worktreeHead = turnStartHead
      }
    ])

    expect(outcomes[0]).toEqual({
      ok: false,
      check: 'publication-preconditions',
      output: expect.stringContaining(
        `the worktree branch's base is \`${newerTip}\`, not the expected base \`${recordedBase}\``
      )
    })
    expect(outcomes[1]).toEqual({ ok: true })
    expect(world.commits).toHaveLength(1)
    expect(world.pushes).toEqual([{ sha: world.nextCommitSha }])
  })

  it('retries the driver merge commit whose push the hook refused, its base past the recorded one', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.worktreeHead = turnStartHead
    world.worktreeChangedPaths = ['apps/cli/src/lib/x.ts']
    world.pushRefusal = 'pre-push: a test failed'
    const mergeCommit = world.nextCommitSha
    const outcomes = await publishAttempts(world, (head) => (head === mergeCommit ? newerTip : recordedBase), [
      () => {
        // An uncommitted merge of the newer tip: the head and its base are unmoved until the driver commits.
        world.worktreeDirty = ['apps/cli/src/lib/x.ts']
      },
      () => {
        world.pushRefusal = null
      }
    ])

    expect(outcomes[0]).toMatchObject({ ok: false, check: 'pre-push-hook' })
    expect(outcomes[1]).toEqual({ ok: true })
    expect(world.pushes).toEqual([{ sha: mergeCommit }])
  })
})

describe('the beyond-Surface record when an input cannot be read', () => {
  const handWritten =
    '## Scope\n\nScope.\n\n<!-- VINAYA:BEYOND-SURFACE:START -->\n- `src/sneaked.ts` hand-added\n<!-- VINAYA:BEYOND-SURFACE:END -->\n\n**Tier:** 3\n'

  /**
   * Runs a loop whose first round's review blocks; between that review and
   * the second round's Developer dispatch the open body carries `handWritten` and
   * `unreadable` replaces the reads, so the body returned is the one the
   * driver writes before that dispatch (its `**For:**` line update).
   */
  async function writtenBody(world: ReturnType<typeof makeWorld>, unreadable: Partial<LoopDeps>): Promise<string> {
    const baseDeps = makeInProcessDeps(world)
    let broken = false
    let firstUpdate = -1
    const read = <K extends 'resolveTaskSurface' | 'readWorktreeHead' | 'gitMergeBase'>(key: K): LoopDeps[K] =>
      ((...args: unknown[]) =>
        ((broken && unreadable[key] ? unreadable[key] : baseDeps[key]) as (...a: unknown[]) => unknown)(
          ...args
        )) as LoopDeps[K]
    await runLoopInProcess(
      world,
      { task: world.task, agent: 'codex' },
      {
        ...baseDeps,
        resolveTaskSurface: read('resolveTaskSurface'),
        readWorktreeHead: read('readWorktreeHead'),
        gitMergeBase: read('gitMergeBase'),
        dispatchRole: async (role, agent, prompt, opts) => {
          if (role === 'developer') broken = false
          const handle = await baseDeps.dispatchRole!(role, agent, prompt, opts)
          if (role === 'code-reviewer' && (opts.round ?? 1) === 1) {
            world.prBody = handWritten
            firstUpdate = world.prBodyUpdates.length
            broken = true
          }
          return handle
        }
      }
    )
    return world.prBodyUpdates[firstUpdate] ?? ''
  }

  function surfaceWorld(): ReturnType<typeof makeWorld> {
    return makeWorld({
      worktreeExists: true,
      developerPushed: true,
      prOpened: true,
      surface: { in: ['apps/cli/src'], out: [] },
      worktreeChangedPaths: ['apps/cli/src/lib/x.ts', 'docs/z.md'],
      roleOutcomes: {
        1: {
          reviewer: {
            findings: 'BLOCKER|apps/cli/src/lib/x.ts:1|clarify the PR body',
            report: 'BRIEF_CONFORMANCE: yes\nSPEC_CONFORMANCE: yes\nSCOPE: small\nTESTS: pass\nDOCS: n/a\n',
            objectives: 'O1|MET|done.\n',
            sessionId: 'rev-session-1'
          }
        }
      }
    })
  }

  it('lists the paths beyond the Surface when the Surface, head and merge base all read', async () => {
    const body = await writtenBody(surfaceWorld(), {})
    expect(recordedBeyondSurfacePaths(body)).toEqual(['docs/z.md'])
    expect(body).not.toContain('src/sneaked.ts')
  })

  const unreadable: [string, Partial<LoopDeps>][] = [
    ['the Surface', { resolveTaskSurface: () => null }],
    ['the worktree head', { readWorktreeHead: () => null }],
    [
      'the merge base',
      {
        gitMergeBase: async () => {
          throw new Error('no merge base')
        }
      }
    ]
  ]
  for (const [input, overrides] of unreadable) {
    it(`writes the block empty when ${input} cannot be read, dropping the hand-written list`, async () => {
      const body = await writtenBody(surfaceWorld(), overrides)
      expect(body).toContain('<!-- VINAYA:BEYOND-SURFACE:START -->\n<!-- VINAYA:BEYOND-SURFACE:END -->')
      expect(recordedBeyondSurfacePaths(body)).toEqual([])
      expect(body).not.toContain('src/sneaked.ts')
    })
  }
})

describe('main drift on a protected path, against a real repository', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const CI = '.github/workflows/ci.yml'

  const commit = (dir: string, file: string, content: string, message: string): string => {
    mkdirSync(join(dir, file, '..'), { recursive: true })
    writeFileSync(join(dir, file), content)
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', message)
    return git(dir, 'rev-parse', 'HEAD')
  }

  /**
   * A bare `origin` and a clone whose task branch was cut, committed `own.txt`
   * and pushed before main changed the CI workflow — the branch never touched it.
   */
  const fixture = (): { dir: string; remote: string; base: string; pushed: string; tip: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'drift-'))
    const remote = mkdtempSync(join(tmpdir(), 'drift-origin-'))
    git(remote, 'init', '-q', '--bare', '-b', 'main')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'user.name', 't')
    git(dir, 'config', 'user.email', 't@t')
    git(dir, 'remote', 'add', 'origin', remote)
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    const base = commit(dir, CI, 'v1\n', 'base')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', '-b', 'task/t/1')
    const pushed = commit(dir, 'own.txt', 'own\n', 'own')
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/task/t/1')
    git(dir, 'checkout', '-q', 'main')
    const tip = commit(dir, CI, 'v2\n', 'main moves ci')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', 'task/t/1')
    return { dir, remote, base, pushed, tip }
  }
  const rebaseInProgress = (dir: string): boolean =>
    ['rebase-merge', 'rebase-apply'].some((name) => existsSync(join(dir, git(dir, 'rev-parse', '--git-path', name))))

  it("classifies a path only main changed as main drift, the task's own file as a task change, and an untouched one as the tip's", () => {
    const { dir, remote, pushed, tip } = fixture()
    expect(defaultClassifyAgainstDefaultTip(dir, pushed, tip, [CI, 'own.txt', 'a.txt'], remote)).toEqual({
      sameAsTip: ['a.txt'],
      mainDrift: [CI],
      taskChanged: ['own.txt']
    })
  })

  it('fetches a missing tip from the repository URL it is given, and answers null without one', () => {
    const { remote, tip } = fixture()
    const clone = mkdtempSync(join(tmpdir(), 'drift-clone-'))
    git(clone, 'clone', '-q', '--single-branch', '-b', 'task/t/1', `file://${remote}`, '.')
    const head = git(clone, 'rev-parse', 'HEAD')
    expect(defaultClassifyAgainstDefaultTip(clone, head, tip, [CI], null)).toBeNull()
    expect(defaultClassifyAgainstDefaultTip(clone, head, tip, [CI], remote)?.mainDrift).toEqual([CI])
  })

  it("rebases the task's one commit onto the tip, rewriting nothing reachable from it, and the lease push lands it", () => {
    const { dir, remote, pushed, tip } = fixture()
    const rebased = defaultRebaseOntoDefaultTip(dir, tip, remote)
    if (!rebased.ok) throw new Error(rebased.reason)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(rebased.head)
    expect(git(dir, 'rev-list', `${tip}..${rebased.head}`).split('\n')).toHaveLength(1)
    expect(git(dir, 'rev-parse', `${rebased.head}^`)).toBe(tip)
    expect(git(dir, 'show', `${rebased.head}:${CI}`)).toBe('v2')
    pushBranchClassified(dir, 'task/t/1', pushed)
    expect(git(remote, 'rev-parse', 'refs/heads/task/t/1')).toBe(rebased.head)
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(tip)
  })

  it('refuses a lease whose expected head is stale, and the remote branch keeps its head', () => {
    const { dir, remote, base, tip } = fixture()
    const remoteHead = git(remote, 'rev-parse', 'refs/heads/task/t/1')
    const rebased = defaultRebaseOntoDefaultTip(dir, tip, remote)
    expect(rebased.ok).toBe(true)
    expect(() => pushBranchClassified(dir, 'task/t/1', base)).toThrow(/stale info|rejected/)
    expect(git(remote, 'rev-parse', 'refs/heads/task/t/1')).toBe(remoteHead)
  })

  it('aborts a conflicting rebase, naming the file, with the head unchanged and no rebase in progress', () => {
    const { dir, remote, pushed: head, tip } = fixture()
    git(dir, 'checkout', '-q', 'main')
    const conflictingTip = commit(dir, 'own.txt', 'main\n', 'main writes own.txt')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', 'task/t/1')
    expect(conflictingTip).not.toBe(tip)
    const rebased = defaultRebaseOntoDefaultTip(dir, conflictingTip, remote)
    expect(rebased).toMatchObject({ ok: false, conflictFiles: ['own.txt'] })
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(rebaseInProgress(dir)).toBe(false)
    expect(git(dir, 'status', '--porcelain', '--untracked-files=no')).toBe('')
  })

  it('refuses a range holding a merge commit without rebasing', () => {
    const { dir, remote, tip } = fixture()
    git(dir, 'checkout', '-q', '-b', 'side')
    commit(dir, 'side.txt', 'side\n', 'side')
    git(dir, 'checkout', '-q', 'task/t/1')
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    const head = git(dir, 'rev-parse', 'HEAD')
    const rebased = defaultRebaseOntoDefaultTip(dir, tip, remote)
    expect(rebased).toMatchObject({ ok: false, conflictFiles: [], reason: expect.stringContaining('merge commit') })
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('moves a rebased worktree back to the head it was rebased from', () => {
    const { dir, remote, pushed, tip } = fixture()
    const rebased = defaultRebaseOntoDefaultTip(dir, tip, remote)
    expect(rebased.ok).toBe(true)
    expect(defaultRestoreWorktreeHead(dir, pushed)).toBe(true)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(pushed)
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('task/t/1')
    expect(git(dir, 'show', `HEAD:${CI}`)).toBe('v1')
  })

  it('refuses a worktree with uncommitted tracked changes without rebasing', () => {
    const { dir, remote, pushed, tip } = fixture()
    writeFileSync(join(dir, 'own.txt'), 'edited\n')
    const rebased = defaultRebaseOntoDefaultTip(dir, tip, remote)
    expect(rebased).toMatchObject({ ok: false, reason: expect.stringContaining('uncommitted') })
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(pushed)
  })

  describe('the pre-turn merge of the default branch', () => {
    const mergeInProgress = (dir: string): boolean =>
      existsSync(join(dir, git(dir, 'rev-parse', '--git-path', 'MERGE_HEAD')))

    it('merges a moved default branch with an ordinary merge commit that keeps the task commit reachable', () => {
      const { dir, remote, pushed, tip } = fixture()
      const merged = defaultMergeDefaultTip(dir, tip, remote)
      if (!merged.ok || !merged.merged) throw new Error(JSON.stringify(merged))
      expect(merged.oldHead).toBe(pushed)
      expect(git(dir, 'rev-parse', 'HEAD')).toBe(merged.head)
      expect(git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toEqual([merged.head, pushed, tip])
      expect(git(dir, 'show', `HEAD:${CI}`)).toBe('v2')
    })

    it('does nothing for a branch that already holds the default branch tip', () => {
      const { dir, remote, pushed, tip } = fixture()
      git(dir, 'merge', '-q', '--no-edit', tip)
      const head = git(dir, 'rev-parse', 'HEAD')
      expect(head).not.toBe(pushed)
      expect(defaultMergeDefaultTip(dir, tip, remote)).toEqual({ ok: true, merged: false, head })
      expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
    })

    it('aborts a conflicting merge, naming the file, with the head unchanged and no merge in progress', () => {
      const { dir, remote, pushed } = fixture()
      git(dir, 'checkout', '-q', 'main')
      const conflictingTip = commit(dir, 'own.txt', 'main\n', 'main writes own.txt')
      git(dir, 'push', '-q', 'origin', 'main')
      git(dir, 'checkout', '-q', 'task/t/1')
      const merged = defaultMergeDefaultTip(dir, conflictingTip, remote)
      expect(merged).toMatchObject({ ok: false, conflictFiles: ['own.txt'] })
      expect(git(dir, 'rev-parse', 'HEAD')).toBe(pushed)
      expect(mergeInProgress(dir)).toBe(false)
      expect(git(dir, 'status', '--porcelain', '--untracked-files=no')).toBe('')
    })

    it('refuses a worktree with uncommitted tracked changes without merging', () => {
      const { dir, remote, pushed, tip } = fixture()
      writeFileSync(join(dir, 'own.txt'), 'edited\n')
      expect(defaultMergeDefaultTip(dir, tip, remote)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('uncommitted')
      })
      expect(git(dir, 'rev-parse', 'HEAD')).toBe(pushed)
      expect(readFileSync(join(dir, 'own.txt'), 'utf8')).toBe('edited\n')
    })

    it('returns the conflicting files for the turn prompt, logging the skip for a non-conflict refusal', () => {
      const { dir, tip } = fixture()
      const scopeWith = (merge: LoopDeps['mergeDefaultTip']): LivePublicationScope =>
        ({
          d: { readDefaultBranchTip: () => tip, mergeDefaultTip: merge } as unknown as LoopDeps,
          task: 1,
          branch: 'task/t/1',
          repo: null,
          worktree: dir,
          runtimeRoot: dir,
          loopLogPath: join(dir, 'loop.log'),
          state: createLivePublicationState(null)
        }) as LivePublicationScope
      expect(
        mergeMovedDefaultBranch(scopeWith(() => ({ ok: false, conflictFiles: ['x.ts', 'y.ts'], reason: 'conflicts' })))
      ).toEqual({ conflictFiles: ['x.ts', 'y.ts'] })
      expect(
        mergeMovedDefaultBranch(scopeWith(() => ({ ok: false, conflictFiles: [], reason: 'the worktree is dirty' })))
      ).toEqual({ conflictFiles: null })
      expect(readFileSync(join(dir, 'loop.log'), 'utf8')).toContain('the worktree is dirty')
    })

    it('records the merged head as the turn start, so the base check accepts the merge', async () => {
      const { dir, base, tip } = fixture()
      const d = {
        readDefaultBranchTip: () => tip,
        mergeDefaultTip: defaultMergeDefaultTip,
        readWorktreeHead: () => git(dir, 'rev-parse', 'HEAD'),
        gitMergeBase: async (head: string) => git(dir, 'merge-base', head, tip),
        gitIsAncestor: (a: string, b: string) => {
          try {
            git(dir, 'merge-base', '--is-ancestor', a, b)
            return true
          } catch {
            return false
          }
        }
      } as unknown as LoopDeps
      const state = createLivePublicationState(base)
      const scope = {
        d,
        task: 1,
        branch: 'task/t/1',
        repo: null,
        worktree: dir,
        runtimeRoot: dir,
        loopLogPath: join(dir, 'loop.log'),
        state
      } as LivePublicationScope
      // A repo-less scope has no remote URL, so the tip must already be present locally.
      expect(mergeMovedDefaultBranch(scope)).toEqual({ conflictFiles: null })
      state.turnPreHead = git(dir, 'rev-parse', 'HEAD')
      expect(state.turnPreHead).not.toBe(base)
      expect(await resolvePublicationBase(scope, state.turnPreHead)).toBe(tip)
      expect(state.publicationExpectedBase).toBe(tip)
    })

    describe('whether the merge changed a dependency input', () => {
      /** Commits `file` on main, pushes it, and returns the new default branch tip with the task branch checked out again. */
      const moveMain = (dir: string, change: (dir: string) => void, message: string): string => {
        git(dir, 'checkout', '-q', 'main')
        change(dir)
        git(dir, 'add', '-A')
        git(dir, 'commit', '-q', '-m', message)
        git(dir, 'push', '-q', 'origin', 'main')
        const moved = git(dir, 'rev-parse', 'HEAD')
        git(dir, 'checkout', '-q', 'task/t/1')
        return moved
      }
      const reportFor = (
        dir: string,
        tip: string,
        mergeDefaultTip: LoopDeps['mergeDefaultTip'] = defaultMergeDefaultTip
      ) =>
        mergeMovedDefaultBranchReport({
          d: { readDefaultBranchTip: () => tip, mergeDefaultTip } as unknown as LoopDeps,
          task: 1,
          branch: 'task/t/1',
          repo: null,
          worktree: dir,
          runtimeRoot: dir,
          loopLogPath: join(dir, 'loop.log'),
          state: createLivePublicationState(null)
        } as LivePublicationScope)

      it('reports a merge that brought in a lockfile change as one that changed a dependency input', () => {
        const { dir } = fixture()
        const moved = moveMain(dir, (d) => writeFileSync(join(d, 'bun.lock'), 'lock\n'), 'main adds the lockfile')
        expect(reportFor(dir, moved)).toEqual({ conflictFiles: null, dependencyInputsChanged: true })
      })

      it('reports a merge that brought in a nested manifest as one that changed a dependency input', () => {
        const { dir } = fixture()
        const moved = moveMain(
          dir,
          (d) => {
            mkdirSync(join(d, 'packages', 'x'), { recursive: true })
            writeFileSync(join(d, 'packages', 'x', 'package.json'), '{}\n')
          },
          'main adds a manifest'
        )
        expect(reportFor(dir, moved).dependencyInputsChanged).toBe(true)
      })

      it('reports a merge whose default-branch change touched no dependency input as one that changed none', () => {
        const { dir, tip } = fixture()
        expect(reportFor(dir, tip)).toEqual({ conflictFiles: null, dependencyInputsChanged: false })
        expect(git(dir, 'rev-parse', 'HEAD')).not.toBe(tip)
      })

      it('reports a merge that removed a package manifest as one that changed a dependency input', () => {
        const { dir } = fixture()
        const added = moveMain(dir, (d) => writeFileSync(join(d, 'package.json'), '{}\n'), 'main adds a manifest')
        expect(reportFor(dir, added).dependencyInputsChanged).toBe(true)
        const removed = moveMain(dir, (d) => rmSync(join(d, 'package.json')), 'main removes the manifest')
        expect(reportFor(dir, removed)).toEqual({ conflictFiles: null, dependencyInputsChanged: true })
        expect(existsSync(join(dir, 'package.json'))).toBe(false)
      })

      it('reports an aborted conflicting merge, and a tip already merged, as no merge', () => {
        const { dir, tip } = fixture()
        const conflicting = moveMain(dir, (d) => writeFileSync(join(d, 'own.txt'), 'main\n'), 'main writes own.txt')
        expect(reportFor(dir, conflicting)).toEqual({ conflictFiles: ['own.txt'], dependencyInputsChanged: false })
        git(dir, 'merge', '-q', '--no-edit', tip)
        expect(reportFor(dir, tip)).toEqual({ conflictFiles: null, dependencyInputsChanged: false })
      })
    })
  })
})

describe('main drift on a protected path, through the driver', () => {
  const CI = '.github/workflows/ci.yml'
  const OWN = 'apps/cli/src/lib/x.ts'
  const tip = 't'.repeat(40)
  type Outcome = { ok: true } | { ok: false; errorClass: string; check: string; output: string }

  /** One Developer turn that changes `OWN` and calls `publish_changes` once; returns its outcome. */
  async function publishOnce(
    world: ReturnType<typeof makeWorld>,
    overrides: Partial<LoopDeps> = {}
  ): Promise<Outcome | null> {
    return (await publishAttempts(world, [() => {}], overrides))[0] ?? null
  }

  /** One Developer turn that changes `OWN`, then runs each of `attempts` before one `publish_changes` call; returns every outcome. */
  async function publishAttempts(
    world: ReturnType<typeof makeWorld>,
    attempts: (() => void)[],
    overrides: Partial<LoopDeps> = {}
  ): Promise<Outcome[]> {
    mkdirSync(join(world.repoRoot, '.worktrees', world.branch), { recursive: true })
    world.surface = { in: ['apps/cli/**'], out: ['packages/**'] }
    world.worktreeChangedPaths = [CI, OWN]
    world.defaultBranchTip = tip
    const baseDeps = makeInProcessDeps(world)
    const outcomes: Outcome[] = []
    let dispatched = false
    await runLoopInProcess(
      world,
      { task: world.task, agent: 'codex' },
      {
        ...baseDeps,
        // From the tip, only the task's own file differs.
        gitWorktreeChangedPaths: (_worktree, base) => (base === tip ? [OWN] : [...world.worktreeChangedPaths]),
        ...overrides,
        dispatchRole: async (role, agent, prompt, opts) => {
          if (role !== 'developer') return baseDeps.dispatchRole!(role, agent, prompt, opts)
          if (!dispatched) {
            dispatched = true
            world.worktreeDirty = [OWN]
            for (const prepare of attempts) {
              prepare()
              const result = await world.devToolContext!.publishChanges('Fix(cli): publish the turn')
              outcomes.push(
                result.ok
                  ? { ok: true }
                  : {
                      ok: false,
                      errorClass: result.error.errorClass,
                      check: result.error.check,
                      output: result.error.output
                    }
              )
            }
            if (outcomes.some((o) => o.ok)) {
              await world.devToolContext!.openPullRequest(world.issueTitle, '## Scope\n\n**Tier:** 3\n')
            }
          }
          return {
            exitCode: 0,
            durationMs: 1,
            usage: null,
            resumeId: 'dev',
            timedOut: false,
            effectId: 'dev',
            turnOutput: defaultDeveloperTurnOutput(prompt)
          }
        }
      }
    )
    return outcomes
  }

  const driverLog = (world: ReturnType<typeof makeWorld>): Promise<string> =>
    withWorldEnv(world, () => readFileSync(loopLogPathFor(null, world.task), 'utf8'))

  it('rebases a drift-only publish, pushes it with a lease against the remote head before the publish, and lands', async () => {
    const world = makeWorld({ worktreeExists: true })
    const remoteHeadBefore = world.base
    world.tipClassification = { sameAsTip: [], mainDrift: [CI], taskChanged: [OWN] }
    const outcome = await publishOnce(world)

    expect(outcome).toEqual({ ok: true })
    expect(world.rebases).toEqual([{ tip }])
    expect(world.leasePushes).toEqual([
      { sha: 'r'.repeat(40), expectedRemoteHead: remoteHeadBefore, touchedPaths: [OWN] }
    ])
    expect(world.pushes).toEqual([])
    const rebasedLines = (await driverLog(world)).split('\n').filter((line) => line.includes('Rebased '))
    expect(rebasedLines).toHaveLength(1)
    expect(rebasedLines[0]).toContain(
      `Rebased ${world.branch} onto main ${tip} (${world.nextCommitSha} → ${'r'.repeat(40)}) and pushed with lease`
    )
  })

  it('returns a conflict refusal naming the file and the tip when the rebase conflicts, and pushes nothing', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.tipClassification = { sameAsTip: [], mainDrift: [CI], taskChanged: [OWN] }
    world.rebaseResult = { ok: false, conflictFiles: [OWN], reason: `the rebase onto ${tip} conflicts` }
    const outcome = await publishOnce(world)

    expect(outcome).toMatchObject({ ok: false, errorClass: 'conflict', check: 'main-drift-rebase' })
    const output = (outcome as { output: string }).output
    expect(output).toContain(`- ${OWN}`)
    expect(output).toContain(`git merge --no-commit ${tip}`)
    expect(world.pushes).toEqual([])
    expect(world.leasePushes).toEqual([])
  })

  it('returns a conflict refusal when the lease is rejected after a clean rebase', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.tipClassification = { sameAsTip: [], mainDrift: [CI], taskChanged: [OWN] }
    world.leasePushRejected = true
    const outcome = await publishOnce(world)

    expect(outcome).toMatchObject({ ok: false, errorClass: 'conflict', check: 'main-drift-rebase' })
    expect(world.pushes).toEqual([])
    expect(world.leasePushes).toEqual([])
    // The worktree is back at the head it published from, so merging the tip there means something.
    expect(world.restores).toEqual([world.nextCommitSha])
    expect(world.worktreeHead).toBe(world.nextCommitSha)
  })

  it('moves the worktree back when the pre-push hook refuses the lease push, and the next publish rebases and lands', async () => {
    const world = makeWorld({ worktreeExists: true })
    const remoteHeadBefore = world.base
    world.tipClassification = { sameAsTip: [], mainDrift: [CI], taskChanged: [OWN] }
    world.pushRefusal = 'pre-push: a test failed'
    const outcomes = await publishAttempts(world, [
      () => {},
      () => {
        // The refused head is back in the worktree, unchanged; the hook now passes.
        expect(world.worktreeHead).toBe(world.nextCommitSha)
        world.pushRefusal = null
      }
    ])

    expect(outcomes[0]).toMatchObject({ ok: false, check: 'pre-push-hook', output: 'pre-push: a test failed' })
    expect(outcomes[1]).toEqual({ ok: true })
    expect(world.restores).toEqual([world.nextCommitSha])
    expect(world.rebases).toEqual([{ tip }, { tip }])
    expect(world.leasePushes).toEqual([
      { sha: 'r'.repeat(40), expectedRemoteHead: remoteHeadBefore, touchedPaths: [OWN] }
    ])
    expect(world.pushes).toEqual([])
    expect(world.commits).toHaveLength(1)
  })

  it('still refuses a protected path the task changed, with no rebase and no lease push', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.tipClassification = { sameAsTip: [], mainDrift: [], taskChanged: [CI, OWN] }
    const touched: string[][] = []
    const outcome = await publishOnce(world, {
      // The Broker's own protected-path refusal, as the real push returns it.
      pushTaskBranch: (input) => {
        touched.push([...input.touchedPaths])
        return {
          ok: false,
          refusal: new ProtectedPathError(CI, VINAYA_BROKER_ROLES.surfaceOwner).message,
          hook: false
        }
      }
    })

    expect(outcome).toMatchObject({
      ok: false,
      output: expect.stringContaining('protected administrative policy path')
    })
    expect(touched).toEqual([[CI, OWN]])
    expect(world.rebases).toEqual([])
    expect(world.leasePushes).toEqual([])
  })

  it('drops a path equal to the tip from the touched paths, and pushes the rest plainly', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.tipClassification = { sameAsTip: [CI], mainDrift: [], taskChanged: [OWN] }
    const baseDeps = makeInProcessDeps(world)
    const touched: string[][] = []
    const outcome = await publishOnce(world, {
      pushTaskBranch: (input) => {
        touched.push([...input.touchedPaths])
        return baseDeps.pushTaskBranch!(input)
      }
    })

    expect(outcome).toEqual({ ok: true })
    expect(touched).toEqual([[OWN]])
    expect(world.rebases).toEqual([])
  })

  it('keeps every path counted when the tip cannot be read', async () => {
    const world = makeWorld({ worktreeExists: true })
    world.tipClassification = { sameAsTip: [CI], mainDrift: [], taskChanged: [OWN] }
    const touched: string[][] = []
    const baseDeps = makeInProcessDeps(world)
    const outcome = await publishOnce(world, {
      readDefaultBranchTip: () => null,
      pushTaskBranch: (input) => {
        touched.push([...input.touchedPaths])
        return baseDeps.pushTaskBranch!(input)
      }
    })

    expect(outcome).toEqual({ ok: true })
    expect(touched).toEqual([[CI, OWN]])
    expect(world.rebases).toEqual([])
  })
})

describe('the pull-request body write', () => {
  const capture = () => {
    const calls: { command: string; args: string[]; sent: unknown }[] = []
    const run = (command: string, args: string[]) => {
      const file = args[args.indexOf('--input') + 1] as string
      calls.push({ command, args, sent: JSON.parse(readFileSync(file, 'utf8')) })
    }
    return { calls, run }
  }
  const BODY = 'Closes #1\n\n## Summary\n\nA body with `--flags` and "quotes".\n'

  it('replaces the body through the REST endpoint for the repository the caller names, the body in a JSON file', async () => {
    const { calls, run } = capture()
    await defaultUpdatePrBody({ prNumber: 42, body: BODY, repo: { owner: 'acme', repo: 'widgets' } }, run)
    expect(calls).toHaveLength(1)
    const [call] = calls
    const file = call?.args[5] as string
    expect(call?.command).toBe('gh')
    expect(call?.args).toEqual(['api', '--method', 'PATCH', 'repos/acme/widgets/pulls/42', '--input', file, '--silent'])
    expect(call?.sent).toEqual({ body: BODY })
    expect(call?.args.some((arg) => arg.includes(BODY) || arg.startsWith('body='))).toBe(false)
    expect(call?.args).not.toContain('edit')
    // The file is gone once the write returns.
    expect(existsSync(file)).toBe(false)
  })

  it('with no repository, leaves the path to gh to fill from the working directory', async () => {
    const { calls, run } = capture()
    await defaultUpdatePrBody({ prNumber: 7, body: BODY, repo: null }, run)
    expect(calls[0]?.args.slice(0, 4)).toEqual(['api', '--method', 'PATCH', 'repos/{owner}/{repo}/pulls/7'])
    expect(calls[0]?.sent).toEqual({ body: BODY })
  })
})
