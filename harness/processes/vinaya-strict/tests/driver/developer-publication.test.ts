/**
 * agent-confinement-v1 — unit tests for the pure gate logic the driver's
 * publishing tools run: commit-header validation (O2) and the pre-publication
 * checks (O7). The orchestration itself (the tool context's commit → push →
 * open, the reask loop) is covered through the in-process loop harness in
 * `inproc-5.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defaultClassifyAgainstDefaultTip,
  defaultGitWorktreeChangedPaths,
  defaultGitWorktreeUntrackedPaths,
  defaultReadMergedDefaultCommit,
  defaultReadDefaultBranchTip,
  defaultGitWorktreeDiffText,
  defaultMergeDefaultTip,
  defaultRebaseOntoDefaultTip,
  defaultRestoreWorktreeHead,
  uncommittedPaths,
  withMonitorProgramOff
} from '@harness/workflow/loops/dev-review/driver/git-defaults.js'
import { gitEnvOf } from '@harness/workflow/loops/dev-review/v2/flow-v2-live.js'
import { type LeftBehind, leftBehindPrograms } from '../left-behind-programs-fixture'
import {
  defaultCommitWorktree,
  defaultUpdatePrBody,
  pushBranchClassified
} from '@harness/workflow/loops/dev-review/driver/developer-defaults.js'
import {
  checkPublicationPreconditions,
  fastForwardedOntoDefaultTip,
  mergedMovedParent,
  validateCommitHeader
} from '@harness/workflow/loops/dev-review/driver/developer-publication.js'
import { readUnpushedWorkDetail } from '@harness/workflow/loops/dev-review/driver/unpushed-work.js'
import { engineLiveDevToolsContext, publicationGitEnv } from '../../bin/run-engine'
import { BRANCH, fakeDeps, makeWorld } from '../live-developer-context-world'
import { cleanupWorlds } from './dev-review-loop-harness.js'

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

describe("validateCommitHeader with a project's own format", () => {
  const format = { pattern: '^(feat|fix|chore): [a-z].*$', template: 'chore: {summary}' }

  it('accepts a header that matches the pattern', () => {
    expect(validateCommitHeader('chore: update the lockfile', format).ok).toBe(true)
  })

  it("refuses Vinaya's own format, naming the pattern and the example", () => {
    const r = validateCommitHeader('Chore: Update the lockfile', format)
    expect(r).toMatchObject({ ok: false, code: 'format' })
    if (!r.ok) {
      expect(r.reason).toContain(format.pattern)
      expect(r.reason).toContain('chore: update the lockfile')
    }
  })

  it('keeps the 72 characters, and every refusal names the declared format', () => {
    const long = `chore: ${'x'.repeat(66)}`
    expect(long.length).toBe(73)
    expect(validateCommitHeader(long, format)).toMatchObject({ ok: false, code: 'too-long' })
    for (const raw of [null, '', 'chore: a\nbody', long]) {
      const r = validateCommitHeader(raw, format)
      expect(r.ok ? '' : r.reason).toContain(format.pattern)
    }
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

describe('merge left open: the pre-turn merge the Developer cannot start', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const CLAUDE_FILE = '.claude/commands/c.md'
  const CODEX_FILE = '.codex/rules.md'
  const mergeOpen = (dir: string): boolean => existsSync(join(dir, git(dir, 'rev-parse', '--git-path', 'MERGE_HEAD')))

  const write = (dir: string, file: string, content: string): void => {
    mkdirSync(join(dir, file, '..'), { recursive: true })
    writeFileSync(join(dir, file), content)
  }
  const commit = (dir: string, files: Record<string, string>, message: string): string => {
    for (const [file, content] of Object.entries(files)) write(dir, file, content)
    git(dir, 'add', '-f', '.')
    git(dir, 'commit', '-q', '-m', message)
    return git(dir, 'rev-parse', 'HEAD')
  }

  /** A task branch that changed `shared.txt`, and a default branch that changed it too, plus `mainFiles`. */
  const fixture = (mainFiles: Record<string, string>, taskFiles: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'open-merge-'))
    const remote = mkdtempSync(join(tmpdir(), 'open-merge-origin-'))
    git(remote, 'init', '-q', '--bare', '-b', 'main')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'user.name', 't')
    git(dir, 'config', 'user.email', 't@t')
    git(dir, 'config', 'core.hooksPath', '/dev/null')
    git(dir, 'remote', 'add', 'origin', remote)
    const baseFiles = { 'shared.txt': 'base\n', [CLAUDE_FILE]: 'base\n', 'bun.lock': 'base\n', 'docs.md': 'base\n' }
    commit(dir, baseFiles, 'base')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', '-b', BRANCH)
    const head = commit(dir, { 'shared.txt': 'task\n', ...taskFiles }, 'task')
    git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`)
    git(dir, 'checkout', '-q', 'main')
    const tip = commit(dir, { 'shared.txt': 'main\n', ...mainFiles }, 'main')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'checkout', '-q', BRANCH)
    return { dir, remote, head, tip }
  }

  const merge = (wt: ReturnType<typeof fixture>, agent: string, tip = wt.tip) =>
    defaultMergeDefaultTip(wt.dir, tip, wt.remote, agent)

  /** The Engine's live context over the real worktree, with only the forge and the installer standing in. */
  const live = (wt: ReturnType<typeof fixture>) => {
    const world = makeWorld({ head: wt.head, remote: wt.head, surface: { in: ['shared.txt'], out: [] } })
    const context = engineLiveDevToolsContext({
      branch: BRANCH,
      worktreePath: wt.dir,
      task: 8,
      runtimeDir: mkdtempSync(join(tmpdir(), 'open-merge-run-')),
      agent: 'claude',
      repo: null,
      round: () => 1,
      deps: {
        ...fakeDeps(world),
        readDefaultBranchTip: () => defaultReadDefaultBranchTip(wt.remote),
        mergeDefaultTip: (path, tip, _url, agent) => defaultMergeDefaultTip(path, tip, wt.remote, agent),
        readMergedDefaultCommit: (path, since) => defaultReadMergedDefaultCommit(path, since, wt.remote),
        classifyAgainstDefaultTip: (path, head, tip, paths) =>
          defaultClassifyAgainstDefaultTip(path, head, tip, paths, wt.remote),
        readWorktreeHead: (path) => git(path, 'rev-parse', 'HEAD'),
        readWorktreeBranch: (path) => git(path, 'rev-parse', '--abbrev-ref', 'HEAD'),
        gitMergeBase: async (head) => git(wt.dir, 'merge-base', head, git(wt.remote, 'rev-parse', 'main')),
        gitIsAncestor: (ancestor, descendant) => {
          try {
            git(wt.dir, 'merge-base', '--is-ancestor', ancestor, descendant)
            return true
          } catch {
            return false
          }
        },
        gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
        gitWorktreeDiffText: defaultGitWorktreeDiffText,
        readUnpushedWorkDetail,
        commitWorktree: defaultCommitWorktree
      },
      recordLaunch: () => 'run-open-merge',
      completeLaunch: () => {}
    })
    return { world, context }
  }

  it('merge left open: a changed .claude file keeps the merge open for Claude, and not for Codex', () => {
    const wt = fixture({ [CLAUDE_FILE]: 'main\n' })
    expect(merge(wt, 'codex')).not.toHaveProperty('openMerge')
    expect(mergeOpen(wt.dir)).toBe(false)
    expect(merge(wt, 'claude')).toMatchObject({
      ok: false,
      conflictFiles: ['shared.txt'],
      openMerge: { mergedTip: wt.tip, started: true }
    })
    expect(mergeOpen(wt.dir)).toBe(true)
  })

  it('merge left open: a new .codex file keeps the merge open for Codex, and not for Claude', () => {
    const wt = fixture({ [CODEX_FILE]: 'main\n' })
    expect(merge(wt, 'claude')).not.toHaveProperty('openMerge')
    expect(mergeOpen(wt.dir)).toBe(false)
    expect(merge(wt, 'codex')).toMatchObject({ conflictFiles: ['shared.txt'], openMerge: { started: true } })
    expect(mergeOpen(wt.dir)).toBe(true)
  })

  it('merge left open: a conflict with no configuration file is aborted as before', () => {
    const wt = fixture({})
    const result = merge(wt, 'claude')
    expect(result).toMatchObject({ ok: false, conflictFiles: ['shared.txt'] })
    expect(result).not.toHaveProperty('openMerge')
    expect(result).not.toHaveProperty('unwritableFiles')
    expect(mergeOpen(wt.dir)).toBe(false)
    expect(git(wt.dir, 'rev-parse', 'HEAD')).toBe(wt.head)
  })

  it('merge left open: none is, when the conflict is inside a configuration file, and the head is unchanged', () => {
    const wt = fixture({ [CLAUDE_FILE]: 'main\n' }, { [CLAUDE_FILE]: 'task\n' })
    expect(merge(wt, 'claude')).toMatchObject({ ok: false, unwritableFiles: [CLAUDE_FILE] })
    expect(mergeOpen(wt.dir)).toBe(false)
    expect(git(wt.dir, 'rev-parse', 'HEAD')).toBe(wt.head)
    expect(git(wt.dir, 'status', '--porcelain', '--untracked-files=no')).toBe('')
  })

  it('merge left open: none is, for a configuration file whose name git would quote', () => {
    const file = '.claude/commands/caf\u00e9.md'
    const wt = fixture({ [file]: 'main\n' }, { [file]: 'task\n' })
    expect(merge(wt, 'claude')).toMatchObject({ ok: false, unwritableFiles: [file] })
    expect(mergeOpen(wt.dir)).toBe(false)
    expect(git(wt.dir, 'rev-parse', 'HEAD')).toBe(wt.head)
  })

  it('merge left open: a second call names the files still in conflict and starts nothing, after main moved too', () => {
    const wt = fixture({ [CLAUDE_FILE]: 'main\n' })
    merge(wt, 'claude')
    const again = merge(wt, 'claude')
    expect(again).toMatchObject({ conflictFiles: ['shared.txt'], openMerge: { started: false, mergedTip: wt.tip } })
    const clone = mkdtempSync(join(tmpdir(), 'open-merge-clone-'))
    git(clone, 'clone', '-q', wt.remote, '.')
    git(clone, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'later')
    git(clone, 'push', '-q', 'origin', 'main')
    const later = git(clone, 'rev-parse', 'HEAD')
    write(wt.dir, 'shared.txt', 'resolved\n')
    const resolved = merge(wt, 'claude', later)
    expect(resolved).toMatchObject({ conflictFiles: [], openMerge: { started: false, mergedTip: wt.tip } })
    expect(git(wt.dir, 'rev-parse', 'MERGE_HEAD')).toBe(wt.tip)
    expect(git(wt.dir, 'rev-parse', 'HEAD')).toBe(wt.head)
  })

  it('merge left open: a changed lockfile installs once', async () => {
    const wt = fixture({ [CLAUDE_FILE]: 'main\n', 'bun.lock': 'main\n' })
    const { world, context } = live(wt)
    expect(await context.beginTurn()).toMatchObject({ openMergeFiles: ['shared.txt'] })
    expect(await context.beginTurn()).toMatchObject({ openMergeFiles: ['shared.txt'] })
    expect(world.installs).toEqual([wt.dir])
  })

  it('merge left open: a lockfile in conflict installs at the turn after it is resolved', async () => {
    const wt = fixture({ [CLAUDE_FILE]: 'main\n', 'bun.lock': 'main\n' }, { 'bun.lock': 'task\n' })
    const { world, context } = live(wt)
    expect(await context.beginTurn()).toMatchObject({ openMergeFiles: ['bun.lock', 'shared.txt'] })
    await context.beginTurn()
    expect(world.installs).toEqual([])
    write(wt.dir, 'bun.lock', 'resolved\n')
    expect(await context.beginTurn()).toMatchObject({ openMergeFiles: ['shared.txt'] })
    await context.beginTurn()
    expect(world.installs).toEqual([wt.dir])
  })

  it('merge left open: the resolved merge publishes with both parents and no refusal for configuration files', async () => {
    // A marker line the default branch quotes is not one git left behind.
    const wt = fixture({ [CLAUDE_FILE]: 'main\n', 'docs.md': '<<<<<<< HEAD\n' })
    const { world, context } = live(wt)
    await context.beginTurn()
    write(wt.dir, 'shared.txt', 'resolved\n')
    git(wt.dir, 'add', 'shared.txt')
    expect(await context.context.publishChanges('Fix(cli): Resolve the merge')).toMatchObject({ ok: true })
    expect(git(wt.dir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1)).toEqual([wt.head, wt.tip])
    expect(world.pushes.map((push) => push.sha)).toEqual([git(wt.dir, 'rev-parse', 'HEAD')])
    expect(world.pushes[0]?.touchedPaths).toEqual(['shared.txt'])
    expect(mergeOpen(wt.dir)).toBe(false)
  })

  it.each(['unstaged', 'staged'])(
    'merge left open: a file with markers left is refused by name with nothing committed (%s)',
    async (state) => {
      const wt = fixture({ [CLAUDE_FILE]: 'main\n' })
      const { world, context } = live(wt)
      await context.beginTurn()
      if (state === 'staged') git(wt.dir, 'add', 'shared.txt')
      const index = git(wt.dir, 'ls-files', '-s', 'shared.txt')
      expect(await context.context.publishChanges('Fix(cli): Resolve the merge')).toMatchObject({
        ok: false,
        error: { check: 'conflict-markers', output: expect.stringContaining('`shared.txt`') }
      })
      expect(git(wt.dir, 'ls-files', '-s', 'shared.txt')).toBe(index)
      expect(git(wt.dir, 'rev-parse', 'HEAD')).toBe(wt.head)
      expect(mergeOpen(wt.dir)).toBe(true)
      expect(world.pushes).toEqual([])
    }
  )
})

/** A clone of a bare `origin`: a task branch with one commit, and a default branch that moved after it. */
function leftBehindRepo(programs: LeftBehind, conflicting: boolean, mainFiles: Record<string, string> = {}) {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const dir = mkdtempSync(join(tmpdir(), 'left-behind-repo-'))
  const remote = mkdtempSync(join(tmpdir(), 'left-behind-origin-'))
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'user.email', 't@t')
  git(dir, 'remote', 'add', 'origin', remote)
  const commit = (files: Record<string, string>): string => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true })
      writeFileSync(join(dir, file), content)
    }
    git(dir, 'add', '-f', ...Object.keys(files))
    git(dir, 'commit', '-q', '-m', Object.keys(files).join(' '))
    return git(dir, 'rev-parse', 'HEAD')
  }
  commit({ 'shared.txt': 'base\n' })
  const arm = programs.commitHook(dir)
  git(dir, 'push', '-q', 'origin', 'main')
  git(dir, 'checkout', '-q', '-b', 'task/t/1')
  const head = commit({ [conflicting ? 'shared.txt' : 'own.txt']: 'task\n' })
  git(dir, 'checkout', '-q', 'main')
  const tip = commit({ 'shared.txt': 'main\n', ...mainFiles })
  git(dir, 'push', '-q', 'origin', 'main')
  git(dir, 'checkout', '-q', 'task/t/1')
  return { dir, remote, head, tip, git, arm }
}

describe('no monitor program starts', () => {
  let programs: LeftBehind
  beforeEach(() => {
    programs = leftBehindPrograms()
  })
  afterEach(() => programs.restore())

  for (const settings of ['shared', 'worktree'] as const) {
    /** A repository whose named settings file names the monitor program, proved to start it when nothing turns it off. */
    const monitored = (): string => {
      const { dir, git } = leftBehindRepo(programs, false)
      if (settings === 'worktree') git(dir, 'config', 'extensions.worktreeConfig', 'true')
      git(dir, 'config', settings === 'worktree' ? '--worktree' : '--local', 'core.fsmonitor', programs.monitor)
      programs.clear()
      const bare = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
      execFileSync('git', ['-C', dir, 'status', '--porcelain'], { env: bare, stdio: 'ignore' })
      expect(programs.written()).toContain('monitor invented')
      programs.clear()
      return dir
    }

    it(`on a read of the worktree through the driver, named in the ${settings} settings`, () => {
      expect(uncommittedPaths(monitored())).not.toBeNull()
      expect(programs.written()).toBe('')
    })

    it(`on a git status of the second flow, named in the ${settings} settings`, () => {
      const dir = monitored()
      execFileSync('git', ['-C', dir, 'status', '--porcelain'], { env: gitEnvOf(), stdio: 'ignore' })
      expect(programs.written()).toBe('')
    })

    it(`on a git status of the publication push, named in the ${settings} settings`, () => {
      const dir = monitored()
      const env = publicationGitEnv(dir, 'https', process.env)
      execFileSync('git', ['-C', dir, 'status', '--porcelain'], { env, stdio: 'ignore' })
      expect(programs.written()).toBe('')
    })
  }

  it('and an earlier inline git setting is kept', () => {
    const earlier = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.commitGraph', GIT_CONFIG_VALUE_0: 'false' }
    expect(withMonitorProgramOff({ ...earlier })).toEqual({
      ...earlier,
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_1: 'core.fsmonitor',
      GIT_CONFIG_VALUE_1: 'false'
    })
  })
})

describe('no hook of the worktree runs', () => {
  let programs: LeftBehind
  beforeEach(() => {
    programs = leftBehindPrograms()
  })
  afterEach(() => programs.restore())

  const repo = (conflicting: boolean, mainFiles: Record<string, string> = {}) => {
    const made = leftBehindRepo(programs, conflicting, mainFiles)
    made.arm()
    return made
  }

  it('on a clean merge of the default branch, which a plain merge would have started', () => {
    const { dir, remote, tip, git } = repo(false)
    expect(defaultMergeDefaultTip(dir, tip, remote)).toMatchObject({ ok: true, merged: true })
    expect(programs.written()).toBe('')
    git(dir, 'reset', '-q', '--hard', 'HEAD^')
    programs.clear()
    git(dir, 'merge', '-q', '--no-edit', '--no-ff', tip)
    expect(programs.written()).toContain('post-merge invented')
  })

  it('on a conflicting merge of the default branch and its undo', () => {
    const { dir, remote, head, tip, git } = repo(true)
    expect(defaultMergeDefaultTip(dir, tip, remote)).toMatchObject({ ok: false, conflictFiles: ['shared.txt'] })
    expect(programs.written()).toBe('')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('on a conflicting merge left open and found again', () => {
    const { dir, remote, tip } = repo(true, { '.claude/commands/c.md': 'main\n' })
    const open = { ok: false, conflictFiles: ['shared.txt'] }
    expect(defaultMergeDefaultTip(dir, tip, remote, 'claude')).toMatchObject({ ...open, openMerge: { started: true } })
    expect(defaultMergeDefaultTip(dir, tip, remote, 'claude')).toMatchObject({ ...open, openMerge: { started: false } })
    expect(programs.written()).toBe('')
  })

  it('on a clean rebase onto the default branch and the move back', () => {
    const { dir, remote, head, tip } = repo(false)
    expect(defaultRebaseOntoDefaultTip(dir, tip, remote)).toMatchObject({ ok: true })
    expect(defaultRestoreWorktreeHead(dir, head)).toBe(true)
    expect(programs.written()).toBe('')
  })

  it('on a conflicting rebase onto the default branch and its undo', () => {
    const { dir, remote, head, tip, git } = repo(true)
    expect(defaultRebaseOntoDefaultTip(dir, tip, remote)).toMatchObject({ ok: false, conflictFiles: ['shared.txt'] })
    expect(programs.written()).toBe('')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
  })
})

describe('the commit and the push still run their hooks', () => {
  let programs: LeftBehind
  beforeEach(() => {
    programs = leftBehindPrograms()
  })
  afterEach(() => programs.restore())

  it("on the controller's commit", () => {
    const { dir, arm } = leftBehindRepo(programs, false)
    arm()
    writeFileSync(join(dir, 'own.txt'), 'edited\n')
    expect(defaultCommitWorktree(dir, 'Fix(loop): edit')).toMatchObject({ ok: true })
    expect(programs.written()).toContain('pre-commit')
    expect(programs.written()).toContain('commit-msg')
  })

  it('on its publication push', () => {
    const { dir, head, git, remote, arm } = leftBehindRepo(programs, false)
    arm()
    pushBranchClassified(dir, 'task/t/1')
    expect(programs.written()).toContain('pre-push')
    expect(git(remote, 'rev-parse', 'refs/heads/task/t/1')).toBe(head)
  })
})
