import { afterEach, beforeEach, describe, expect, it, beforeAll, afterAll } from 'bun:test'
import { type Tracker, TrackerError } from '@harness/kernel/adapters/tracker/tracker'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDecisionsText } from '../../tools/task-contract/issue-validation.js'
import { spawnBudgetedAsync } from '@harness/kernel/conformance/unit/process-fixture.js'
import {
  assembleAndRenderBrief,
  assembleAndRenderBriefForIssue,
  canRenderBriefFromHere,
  checkDirtyPinnedFiles,
  checkStaleAgainstRemote,
  dispatchPremiseRefusals,
  DRAFT_ISSUE_SENTINEL,
  fastForwardToRemoteIfSafe,
  readFileAtRevision,
  readinessForRender,
  registeredCheckNames,
  repeatUnansweredReads,
  type RepeatableForgeReads,
  repoBriefCommandFacts,
  step0InstallCommand,
  resolveBoundaryPaths,
  resolveRemoteDefaultBranch,
  resolveTrancheTaskId,
  taskIssueReadRefusal,
  taskNotFoundMessage,
  fetchIssueForBrief,
  reviewRecordReadersOf
} from '../../tools/task-contract/brief-assembly.js'
import { tasksFromIssues } from '../../tools/task-contract/forge/list-tasks.js'

/** The default branch's `vinaya.config.json` the Principal read (`gh api repos/<owner>/<repo>/contents/vinaya.config.json`) is served, base64-encoded as the contents API returns it. */
const PRINCIPALS_CONFIG_B64 = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')

/**
 * Puts a `gh` on `PATH` that answers only the Principal read, and names the
 * repository through `GITHUB_REPOSITORY`, for a fixture that stubs no other
 * `gh` call; returns the function that restores both.
 */
function servePrincipalsConfig(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-principals-gh-'))
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh\nif [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${PRINCIPALS_CONFIG_B64}'; exit 0; fi\nexit 1\n`
  )
  execFileSync('chmod', ['+x', join(dir, 'gh')])
  const originalPath = process.env.PATH
  const originalRepository = process.env.GITHUB_REPOSITORY
  process.env.PATH = `${dir}:${process.env.PATH ?? ''}`
  process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
  return () => {
    process.env.PATH = originalPath
    if (originalRepository === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = originalRepository
    rmSync(dir, { recursive: true, force: true })
  }
}

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'apps', 'cli')
const REPO_ROOT = join(CLI_ROOT, '..', '..')

// The gate reads the repository `gh` acts on; the stand-in commands here answer for this one.
const savedGhRepo = process.env.GH_REPO
beforeAll(() => {
  process.env.GH_REPO = 'o/r'
})
afterAll(() => {
  if (savedGhRepo === undefined) delete process.env.GH_REPO
  else process.env.GH_REPO = savedGhRepo
})

/**
 * O2 (task-run-v1 task 11) — a dispatch not-found message names the title
 * form, the label, and the count of open Issues carrying it, so the three
 * distinct causes (no Issue yet, wrong label, wrong title) are
 * distinguishable from the message alone.
 */
describe('taskNotFoundMessage (O2)', () => {
  it('names the title form, the label, and the open-Issue count', () => {
    const msg = taskNotFoundMessage('task-run-v1', '11', 3)
    expect(msg).toContain('task "11" is not present in tranche "task-run-v1"')
    expect(msg).toContain('[task-run-v1] 11 —')
    expect(msg).toContain('vinaya/tranche:task-run-v1')
    expect(msg).toContain('3 open Issue(s) carry that label')
  })

  it('reports zero cleanly when no open Issue carries the label at all', () => {
    const msg = taskNotFoundMessage('task-run-v1', '99', 0)
    expect(msg).toContain('0 open Issue(s) carry that label')
  })
})

/**
 * The refusal for a task Issue brief assembly cannot render from, decided from
 * the read's outcome alone: a failed read is worded as a failed read, and a
 * read that succeeded without the Issue keeps the absence message byte for
 * byte.
 */
describe('taskIssueReadRefusal', () => {
  it('words a failed read as a failed request to the forge, with its reason, and asks for a rerun', () => {
    const msg = taskIssueReadRefusal('task-run-v1', '11', 101, { ok: false, reason: '502 Bad Gateway' })
    expect(msg).toBe(
      'Issue #101 for task "11" could not be read because the request to the forge failed: 502 Bad Gateway. Run the command again.'
    )
    expect(msg).not.toContain('closed')
    expect(msg).not.toContain('not labeled')
  })

  it('words a failed read with no reason the same way, leaving the reason out', () => {
    const msg = taskIssueReadRefusal('task-run-v1', '11', 101, { ok: false, reason: null })
    expect(msg).toBe(
      'Issue #101 for task "11" could not be read because the request to the forge failed. Run the command again.'
    )
  })

  it('gives the absence message word for word when the read succeeded without the Issue', () => {
    const issues = new Map([['task-run-v1', [{ number: 7, body: '', labels: [] }]]])
    const msg = taskIssueReadRefusal('task-run-v1', '11', 101, { ok: true, issues })
    expect(msg).toBe(
      'Issue #101 for task "11" could not be read (closed, or not labeled `vinaya/tranche:task-run-v1`) — a brief renders only from an open, labeled task Issue.'
    )
  })

  it('refuses nothing when the read found the Issue', () => {
    const issues = new Map([['task-run-v1', [{ number: 101, body: '', labels: [] }]]])
    expect(taskIssueReadRefusal('task-run-v1', '11', 101, { ok: true, issues })).toBeNull()
  })
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/**
 * `resolveBoundaryPaths` — the impure-adjacent half of task 5 (Issue #447,
 * O3): resolving `extractBoundaryFilePaths` tokens (tested purely in
 * `harness/processes/vinaya-strict/tools/task-contract/brief-render.test.ts`) against a real `git
 * ls-files` snapshot. The snapshot is injected here so this stays a fast,
 * network-free unit test.
 */
describe('resolveBoundaryPaths', () => {
  it('admits a new exact pinned path only inside the Surface, without guessing bare filenames', () => {
    const surface = { in: ['src'], out: ['src/excluded'] }
    expect(
      resolveBoundaryPaths(['src/new.ts', 'new.ts', 'other/new.ts', 'src/excluded/new.ts'], ['src/old.ts'], surface)
    ).toEqual(['src/new.ts'])
  })
  it('resolves a full repo-relative path via an exact match', () => {
    const files = ['apps/cli/src/lib/dispatch-task.ts', 'apps/cli/src/lib/brief-assembly.ts']
    expect(resolveBoundaryPaths(['apps/cli/src/lib/dispatch-task.ts'], files)).toEqual([
      'apps/cli/src/lib/dispatch-task.ts'
    ])
  })

  it('resolves a path elided from a shared directory prefix via a unique suffix match', () => {
    const files = ['docs/roles/developer.md', 'docs/process.md', 'docs/manual-flow.md']
    expect(resolveBoundaryPaths(['roles/developer.md'], files)).toEqual(['docs/roles/developer.md'])
  })

  it('reads a bare file name as a repository-root file: exact match only, never a deeper file of the same name', () => {
    const files = ['README.md', 'docs/process.md']
    expect(resolveBoundaryPaths(['README.md'], files)).toEqual(['README.md'])
    expect(resolveBoundaryPaths(['process.md'], files)).toEqual([])
  })

  it('keeps a new repository-root file the Surface covers', () => {
    const surface = { in: ['*'], out: [] }
    expect(resolveBoundaryPaths(['CONTRIBUTING.md'], ['README.md'], surface)).toEqual(['CONTRIBUTING.md'])
    expect(resolveBoundaryPaths(['CONTRIBUTING.md'], ['README.md'], { in: ['src'], out: [] })).toEqual([])
  })

  it('drops a token with zero matches, never guessing a new/renamed path', () => {
    expect(resolveBoundaryPaths(['this-file-does-not-exist.ts'], ['apps/cli/src/lib/dispatch-task.ts'])).toEqual([])
  })

  it('drops an ambiguous token that suffix-matches more than one tracked file', () => {
    const files = ['apps/cli/src/commands/brief.ts', 'apps/core/src/other/brief.ts']
    expect(resolveBoundaryPaths(['brief.ts'], files)).toEqual([])
  })

  it('deduplicates when two tokens resolve to the same tracked file', () => {
    const files = ['docs/roles/developer.md']
    expect(resolveBoundaryPaths(['roles/developer.md', 'docs/roles/developer.md'], files)).toEqual([
      'docs/roles/developer.md'
    ])
  })
})

/**
 * task-run-v1 task 4, Issue #483, O1 — Part 1's own Test plan sentence:
 * "proven with a fixture repo in both states." A real remote/local repo
 * pair, no network, no mocked `git` — `resolveRemoteDefaultBranch`/
 * `checkStaleAgainstRemote`/`checkDirtyPinnedFiles` are the exact functions
 * `assembleAndRenderBrief` calls.
 */
describe('checkStaleAgainstRemote / checkDirtyPinnedFiles — fixture repo, both states', () => {
  let tmpDir: string
  let remoteDir: string
  let localDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-brief-freshness-'))
    remoteDir = join(tmpDir, 'remote')
    localDir = join(tmpDir, 'local')
    mkdirSync(remoteDir, { recursive: true })
    git(remoteDir, ['init', '-q', '-b', 'main'])
    git(remoteDir, ['config', 'user.email', 'a@example.com'])
    git(remoteDir, ['config', 'user.name', 'A'])
    writeFileSync(join(remoteDir, 'pinned.md'), 'v1\n')
    git(remoteDir, ['add', 'pinned.md'])
    git(remoteDir, ['commit', '-q', '-m', 'first'])

    git(tmpDir, ['clone', '-q', remoteDir, localDir])
    git(localDir, ['config', 'user.email', 'a@example.com'])
    git(localDir, ['config', 'user.name', 'A'])
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('resolveRemoteDefaultBranch reads the real remote default branch name and sha', () => {
    const headSha = git(remoteDir, ['rev-parse', 'HEAD'])
    const resolved = resolveRemoteDefaultBranch(localDir)
    expect(resolved).toEqual({ branch: 'main', sha: headSha })
  })

  it('checkStaleAgainstRemote passes cleanly when HEAD equals the remote default branch tip', () => {
    const headSha = git(localDir, ['rev-parse', 'HEAD'])
    const result = checkStaleAgainstRemote(headSha, () => resolveRemoteDefaultBranch(localDir))
    expect(result).toEqual([])
  })

  it('checkStaleAgainstRemote refuses, naming both revisions, when the local checkout is one commit behind', () => {
    const staleHeadSha = git(localDir, ['rev-parse', 'HEAD'])

    // Advance the remote's main past the local checkout's HEAD.
    writeFileSync(join(remoteDir, 'pinned.md'), 'v2\n')
    git(remoteDir, ['add', 'pinned.md'])
    git(remoteDir, ['commit', '-q', '-m', 'second'])
    const newRemoteSha = git(remoteDir, ['rev-parse', 'HEAD'])

    const result = checkStaleAgainstRemote(staleHeadSha, () => resolveRemoteDefaultBranch(localDir))
    expect(result.length).toBe(1)
    expect(result[0]).toContain(staleHeadSha)
    expect(result[0]).toContain(newRemoteSha)
    expect(result[0]).toContain('main')
  })

  it('checkStaleAgainstRemote refuses when the remote cannot be resolved (offline)', () => {
    const result = checkStaleAgainstRemote('deadbeef', () => null)
    expect(result.length).toBe(1)
    expect(result[0]).toMatch(/could not be resolved/)
  })

  it('checkDirtyPinnedFiles passes cleanly on a clean tree', () => {
    expect(checkDirtyPinnedFiles(['pinned.md'], localDir)).toEqual([])
  })

  it('checkDirtyPinnedFiles refuses, naming the file, when a pinned file has an uncommitted edit — even though HEAD still equals the remote tip', () => {
    const headSha = git(localDir, ['rev-parse', 'HEAD'])
    expect(checkStaleAgainstRemote(headSha, () => resolveRemoteDefaultBranch(localDir))).toEqual([])

    writeFileSync(join(localDir, 'pinned.md'), 'uncommitted edit\n')

    const result = checkDirtyPinnedFiles(['pinned.md'], localDir)
    expect(result.length).toBe(1)
    expect(result[0]).toContain('pinned.md')
  })

  it('checkDirtyPinnedFiles never blocks on a dirty file it was not asked to pin (Traps to avoid: no unrelated dirty file blocks)', () => {
    writeFileSync(join(localDir, 'scratch.md'), 'an operator scratch file\n')
    expect(checkDirtyPinnedFiles(['pinned.md'], localDir)).toEqual([])
  })
})

/**
 * Issue #839, O1/O2/O3 — `fastForwardToRemoteIfSafe` on a real remote/local
 * repo pair, no network, no mocked `git`. A clean default-branch checkout that
 * is only behind is fast-forwarded to the remote tip; the three unsafe cases
 * (another branch, uncommitted tracked change, local commits the remote lacks)
 * and an unreachable remote each refuse, moving nothing. This is the fixture
 * the Test plan calls for: "a clean default-branch checkout two commits behind
 * its remote prepares after fast-forwarding, while the same checkout with a
 * local commit, an uncommitted tracked change, or on another branch is refused."
 */
describe('fastForwardToRemoteIfSafe (Issue #839)', () => {
  let tmpDir: string
  let remoteDir: string
  let localDir: string

  // Advances the remote's default branch by one commit past the local clone,
  // returning the new remote tip sha — so the local checkout is strictly behind.
  const advanceRemote = (content: string): string => {
    writeFileSync(join(remoteDir, 'pinned.md'), content)
    git(remoteDir, ['add', 'pinned.md'])
    git(remoteDir, ['commit', '-q', '-m', `advance ${content.trim()}`])
    return git(remoteDir, ['rev-parse', 'HEAD'])
  }

  const resolve = () => resolveRemoteDefaultBranch(localDir)

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-brief-ff-'))
    remoteDir = join(tmpDir, 'remote')
    localDir = join(tmpDir, 'local')
    mkdirSync(remoteDir, { recursive: true })
    git(remoteDir, ['init', '-q', '-b', 'main'])
    git(remoteDir, ['config', 'user.email', 'a@example.com'])
    git(remoteDir, ['config', 'user.name', 'A'])
    writeFileSync(join(remoteDir, 'pinned.md'), 'v1\n')
    git(remoteDir, ['add', 'pinned.md'])
    git(remoteDir, ['commit', '-q', '-m', 'first'])

    git(tmpDir, ['clone', '-q', remoteDir, localDir])
    git(localDir, ['config', 'user.email', 'a@example.com'])
    git(localDir, ['config', 'user.name', 'A'])
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('fast-forwards a clean default-branch checkout that is two commits behind, and moves HEAD to the remote tip (O1)', () => {
    advanceRemote('v2\n')
    const newTip = advanceRemote('v3\n')
    const before = git(localDir, ['rev-parse', 'HEAD'])
    expect(before).not.toBe(newTip)

    const result = fastForwardToRemoteIfSafe(localDir, resolve)

    expect(result).toEqual({ kind: 'moved', from: before, to: newTip })
    // The checkout actually advanced — a real fast-forward, not just a report.
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(newTip)
  })

  it('is a no-op when the checkout already equals the remote tip, moving nothing', () => {
    const tip = git(localDir, ['rev-parse', 'HEAD'])
    const result = fastForwardToRemoteIfSafe(localDir, resolve)
    expect(result).toEqual({ kind: 'noop' })
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(tip)
  })

  it('refuses, naming the branch and `git switch`, when on another branch — and never moves (O2)', () => {
    advanceRemote('v2\n')
    git(localDir, ['switch', '-c', 'feature'])
    const before = git(localDir, ['rev-parse', 'HEAD'])

    const result = fastForwardToRemoteIfSafe(localDir, resolve)

    expect(result.kind).toBe('refused')
    if (result.kind === 'refused') {
      expect(result.reason).toContain('feature')
      expect(result.reason).toContain('not the remote default branch `main`')
      expect(result.reason).toContain('git switch main')
    }
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
  })

  it('refuses, naming the tracked file and `git stash`, on an uncommitted tracked change — and never moves (O2)', () => {
    advanceRemote('v2\n')
    const before = git(localDir, ['rev-parse', 'HEAD'])
    writeFileSync(join(localDir, 'pinned.md'), 'uncommitted local edit\n')

    const result = fastForwardToRemoteIfSafe(localDir, resolve)

    expect(result.kind).toBe('refused')
    if (result.kind === 'refused') {
      expect(result.reason).toContain('uncommitted changes to tracked file(s)')
      expect(result.reason).toContain('pinned.md')
      expect(result.reason).toContain('git stash')
    }
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
  })

  it('refuses, naming the local commits and `git push`, when the checkout is ahead — and never moves (O2)', () => {
    // Local commits the remote does not have, with the remote NOT advanced:
    // ahead of the remote tip, so a fast-forward would have to discard them.
    writeFileSync(join(localDir, 'local-only.md'), 'a local commit\n')
    git(localDir, ['add', 'local-only.md'])
    git(localDir, ['commit', '-q', '-m', 'local only'])
    const before = git(localDir, ['rev-parse', 'HEAD'])

    const result = fastForwardToRemoteIfSafe(localDir, resolve)

    expect(result.kind).toBe('refused')
    if (result.kind === 'refused') {
      expect(result.reason).toContain('local commit(s) the remote default branch `main` does not have')
      expect(result.reason).toContain('git push')
    }
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
  })

  it('fast-forwards past an untracked file, which never blocks (Traps to avoid)', () => {
    const newTip = advanceRemote('v2\n')
    writeFileSync(join(localDir, 'scratch.md'), 'an operator scratch file\n')

    const result = fastForwardToRemoteIfSafe(localDir, resolve)

    expect(result.kind).toBe('moved')
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(newTip)
  })

  it('refuses when the remote cannot be reached, moving nothing (O3)', () => {
    advanceRemote('v2\n')
    const before = git(localDir, ['rev-parse', 'HEAD'])
    const result = fastForwardToRemoteIfSafe(localDir, () => null)
    expect(result.kind).toBe('refused')
    if (result.kind === 'refused') expect(result.reason).toMatch(/could not be resolved/)
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
  })
})

/**
 * Two starts preparing one checkout at once. A fake `git` placed first on the
 * path slows or fails the `merge` call; the two overlapping preparations are
 * real processes started through the shared budgeted asynchronous helper.
 */
describe('fastForwardToRemoteIfSafe with another preparation of the same checkout', () => {
  let tmpDir: string
  let remoteDir: string
  let localDir: string
  let fakeDir: string
  let originalPath: string | undefined

  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const FF_REFUSAL_PART = 'update the checkout by hand first'

  const advanceRemote = (content: string): string => {
    writeFileSync(join(remoteDir, 'pinned.md'), content)
    git(remoteDir, ['add', 'pinned.md'])
    git(remoteDir, ['commit', '-q', '-m', `advance ${content.trim()}`])
    return git(remoteDir, ['rev-parse', 'HEAD'])
  }

  const writeFakeGit = (mergeBody: string): void => {
    writeFileSync(
      join(fakeDir, 'git'),
      `#!/bin/sh\nif [ "$1" = "merge" ]; then\n${mergeBody}\nfi\nexec '${realGit}' "$@"\n`
    )
    chmodSync(join(fakeDir, 'git'), 0o755)
  }

  const resolve = () => resolveRemoteDefaultBranch(localDir)

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-brief-ff-conc-'))
    remoteDir = join(tmpDir, 'remote')
    localDir = join(tmpDir, 'local')
    fakeDir = join(tmpDir, 'fake')
    mkdirSync(remoteDir, { recursive: true })
    mkdirSync(fakeDir, { recursive: true })
    git(remoteDir, ['init', '-q', '-b', 'main'])
    git(remoteDir, ['config', 'user.email', 'a@example.com'])
    git(remoteDir, ['config', 'user.name', 'A'])
    writeFileSync(join(remoteDir, 'pinned.md'), 'v1\n')
    git(remoteDir, ['add', 'pinned.md'])
    git(remoteDir, ['commit', '-q', '-m', 'first'])
    git(tmpDir, ['clone', '-q', remoteDir, localDir])
    git(localDir, ['config', 'user.email', 'a@example.com'])
    git(localDir, ['config', 'user.name', 'A'])
    originalPath = process.env.PATH
  })

  afterEach(() => {
    process.env.PATH = originalPath
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('lets two preparations in separate processes both finish with the checkout at the remote tip (O1)', async () => {
    const tip = advanceRemote('v2\n')
    const state = join(tmpDir, 'state')
    mkdirSync(state)
    // The first `merge` to arrive claims the state folder, holds the
    // fast-forward for a second, then performs it; the second `merge` fails at
    // once, as a fast-forward that lost the race to the index lock does.
    writeFakeGit(
      `if mkdir '${state}/first' 2>/dev/null; then touch '${state}/winner-merging'; sleep 1; else echo 'fatal: Unable to create index.lock' >&2; exit 128; fi`
    )
    const child = join(tmpDir, 'prepare.ts')
    const moduleUrl = new URL('../../tools/task-contract/brief-assembly.js', import.meta.url).href
    writeFileSync(
      child,
      `import { fastForwardToRemoteIfSafe } from '${moduleUrl}'\nconsole.log(JSON.stringify(fastForwardToRemoteIfSafe(process.argv[2])))\n`
    )
    const env = { ...process.env, PATH: `${fakeDir}:${process.env.PATH ?? ''}` }
    const first = spawnBudgetedAsync([process.execPath, child, localDir], { env }, 30_000, 'first preparation')
    const deadline = Date.now() + 15_000
    while (!existsSync(join(state, 'winner-merging')) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(existsSync(join(state, 'winner-merging'))).toBe(true)
    const second = await spawnBudgetedAsync([process.execPath, child, localDir], { env }, 30_000, 'second preparation')
    const firstResult = await first

    expect(firstResult.status).toBe(0)
    expect(second.status).toBe(0)
    const a = JSON.parse(firstResult.stdout.trim().split('\n').pop() ?? '')
    const b = JSON.parse(second.stdout.trim().split('\n').pop() ?? '')
    expect(a.kind).toBe('moved')
    expect(b).toEqual({ kind: 'noop' })
    expect(JSON.stringify([a, b])).not.toContain(FF_REFUSAL_PART)
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(tip)
  }, 60_000)

  it('continues as at the tip when its own fast-forward fails after the checkout reached the tip (O2)', () => {
    const tip = advanceRemote('v2\n')
    writeFakeGit(`'${realGit}' "$@"; exit 1`)
    process.env.PATH = `${fakeDir}:${originalPath ?? ''}`
    const result = fastForwardToRemoteIfSafe(localDir, resolve, 1000)
    expect(result).toEqual({ kind: 'noop' })
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(tip)
  })

  it('still refuses with the message it has when the fast-forward fails and the checkout stays behind (O4)', () => {
    advanceRemote('v2\n')
    const before = git(localDir, ['rev-parse', 'HEAD'])
    writeFakeGit('exit 1')
    process.env.PATH = `${fakeDir}:${originalPath ?? ''}`
    const result = fastForwardToRemoteIfSafe(localDir, resolve, 300)
    expect(result.kind).toBe('refused')
    if (result.kind === 'refused') {
      expect(result.reason).toContain('failed — update the checkout by hand first: `git pull --ff-only`.')
    }
    expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
  })

  describe('the three unsafe cases keep their refusals while another git operation holds the checkout (O3)', () => {
    beforeEach(() => {
      advanceRemote('v2\n')
      writeFileSync(join(localDir, '.git', 'index.lock'), '')
    })

    it('refuses an uncommitted tracked change', () => {
      writeFileSync(join(localDir, 'pinned.md'), 'uncommitted local edit\n')
      const before = git(localDir, ['rev-parse', 'HEAD'])
      const result = fastForwardToRemoteIfSafe(localDir, resolve, 300)
      expect(result.kind).toBe('refused')
      if (result.kind === 'refused') {
        expect(result.reason).toContain('uncommitted changes to tracked file(s): pinned.md')
        expect(result.reason).toContain('git stash')
      }
      expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
    })

    it('refuses a local commit the remote does not have', () => {
      rmSync(join(localDir, '.git', 'index.lock'))
      git(localDir, ['fetch', '-q', 'origin'])
      git(localDir, ['reset', '-q', '--hard', 'origin/main'])
      writeFileSync(join(localDir, 'local.md'), 'local\n')
      git(localDir, ['add', 'local.md'])
      git(localDir, ['commit', '-q', '-m', 'local only'])
      writeFileSync(join(localDir, '.git', 'index.lock'), '')
      const before = git(localDir, ['rev-parse', 'HEAD'])
      const result = fastForwardToRemoteIfSafe(localDir, resolve, 300)
      expect(result.kind).toBe('refused')
      if (result.kind === 'refused') {
        expect(result.reason).toContain('local commit(s) the remote default branch `main` does not have')
        expect(result.reason).toContain('git push')
      }
      expect(git(localDir, ['rev-parse', 'HEAD'])).toBe(before)
    })

    it('refuses a checkout on another branch', () => {
      rmSync(join(localDir, '.git', 'index.lock'))
      git(localDir, ['switch', '-q', '-c', 'feature'])
      writeFileSync(join(localDir, '.git', 'index.lock'), '')
      const result = fastForwardToRemoteIfSafe(localDir, resolve, 300)
      expect(result.kind).toBe('refused')
      if (result.kind === 'refused') {
        expect(result.reason).toContain('not the remote default branch `main`')
        expect(result.reason).toContain('git switch main')
      }
    })
  })
})

/**
 * `assembleAndRenderBriefForIssue`'s pre-write `override`
 * escape hatch and `canRenderBriefFromHere`'s infra-readiness gate. Reuses
 * this file's own real-fixture-repo pattern (no mocked git) rather than a
 * live network call — `assembleAndRenderBriefForIssue` shells out to real
 * `git`, so a fixture repo with a local `origin` remote is the same
 * network-free discipline `checkStaleAgainstRemote`'s own tests above already
 * use. `VINAYA_REPO` substitutes for a real GitHub remote (this fixture's origin
 * is a local file path, which `resolveRepo`'s GitHub-URL patterns don't
 * match) — the same env-var escape hatch production code already reads.
 */
describe('assembleAndRenderBriefForIssue — pre-write override', () => {
  let tmpDir: string
  let remoteDir: string
  let localDir: string
  let originalCwd: string
  let originalRepo: string | undefined

  let restorePrincipals: () => void = () => {}

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-brief-override-'))
    remoteDir = join(tmpDir, 'remote')
    localDir = join(tmpDir, 'local')
    mkdirSync(remoteDir, { recursive: true })
    git(remoteDir, ['init', '-q', '-b', 'main'])
    git(remoteDir, ['config', 'user.email', 'a@example.com'])
    git(remoteDir, ['config', 'user.name', 'A'])
    mkdirSync(join(remoteDir, 'harness/processes/vinaya-strict/artifacts/templates'), { recursive: true })
    cpSync(
      join(REPO_ROOT, 'harness/processes/vinaya-strict/artifacts/templates/brief-template.md'),
      join(remoteDir, 'harness/processes/vinaya-strict/artifacts/templates/brief-template.md')
    )
    mkdirSync(join(remoteDir, 'src'), { recursive: true })
    writeFileSync(join(remoteDir, 'src', 'fixture.ts'), 'export const fixture = true\n')
    git(remoteDir, ['add', '.'])
    git(remoteDir, ['commit', '-q', '-m', 'seed'])
    git(tmpDir, ['clone', '-q', remoteDir, localDir])
    git(localDir, ['config', 'user.email', 'a@example.com'])
    git(localDir, ['config', 'user.name', 'A'])

    originalCwd = process.cwd()
    originalRepo = process.env.VINAYA_REPO
    process.chdir(localDir)
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    restorePrincipals = servePrincipalsConfig()
  })

  afterEach(() => {
    restorePrincipals()
    process.chdir(originalCwd)
    if (originalRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = originalRepo
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('canRenderBriefFromHere is ok once the template resolves, the repo resolves, and we are in a work tree', () => {
    expect(canRenderBriefFromHere().ok).toBe(true)
  })

  // O1 — the plan-time gate must render in an adopter that installs Vinaya from
  // the registry and has NO doctrine folder of its own: dispatch resolves the
  // PACKAGED template (`PACKAGED_TEMPLATE_PATH`), so `canRenderBriefFromHere`
  // must too, never the workspace copy only Vinaya's own repo carries. Removing
  // the local doctrine folder therefore does NOT switch the gate off — that silent
  // switch-off was the bug that printed a plan-time pass for an Issue `task
  // run` then refused at brief render.
  it('stays renderable when the adopter has no doctrine directory (dispatch resolves the packaged template)', () => {
    rmSync(join(localDir, 'harness/processes/vinaya-strict'), { recursive: true, force: true })
    expect(canRenderBriefFromHere().ok).toBe(true)
  })

  it('is not renderable, naming the reason, with no resolvable repo even with the template present', () => {
    delete process.env.VINAYA_REPO
    const result = canRenderBriefFromHere()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/owner\/repo/)
  })

  it('is not renderable, naming the reason, outside a git work tree', () => {
    process.chdir(tmpDir) // `tmpDir` itself is not a git repo (only `localDir`/`remoteDir` are)
    const result = canRenderBriefFromHere()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/work tree/)
  })

  const RATIONALE = [
    "## Task Issue — Planner's rationale",
    '',
    // issue-657, O3 — the render now refuses when the Surface resolves to a
    // tracked file but the Boundary names none of them; this shared
    // fixture's own `## Surface` `in:` entry resolves to real tracked
    // files, so the Boundary must name one.
    "**Boundary** — In: `src/fixture.ts`, the fixture's own committed source file. Out: nothing.",
    '',
    '**Sizing** — n/a, test fixture.',
    '',
    '**Project(s) + blast radius** — `Project: cli`. No shared-primitive fan-out.',
    '',
    '**Dependency rationale** — `Depends-on: —`; `Conflicts-with: —`.',
    '',
    '**Traps to avoid** — n/a.',
    '',
    '**Suggested agent-class** — fast — test fixture.',
    '',
    '**Stop-and-escalate** — n/a.',
    '',
    '**Docs to keep coherent** — no-doc-surface.'
  ].join('\n')

  it('renders from the SUPPLIED override body, never fetching the (nonexistent) live Issue', () => {
    rmSync(join(localDir, 'harness/processes/vinaya-strict'), { recursive: true, force: true })
    const body = [
      '**Project:** cli',
      '',
      '## Objectives',
      '',
      'O1. The fixture renders without a live forge fetch.',
      '',
      '## Documentation',
      '',
      'None.',
      '',
      '## Surface',
      '',
      'in: src',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — proves the override path never calls `gh`.',
      '',
      '## Test plan',
      '',
      'Test Plan: unit-tests-only',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE
    ].join('\n')

    const result = assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, {
      title: '[fixture] draft issue',
      body,
      labels: []
    })
    return result.then((r) => {
      expect(r.ok, JSON.stringify(r)).toBe(true)
      if (r.ok) {
        expect(r.brief).toContain('O1. The fixture renders without a live forge fetch.')
        expect(r.brief).toContain('Part 1 (O1)')
      }
    })
  })

  describe('the Project line', () => {
    const bodyWithProject = (projectLine: string) =>
      [
        projectLine,
        '',
        '## Objectives',
        '',
        'O1. The fixture names its projects.',
        '',
        '## Documentation',
        '',
        'None.',
        '',
        '## Surface',
        '',
        'in: src',
        'out: —',
        '',
        '## Parts',
        '',
        'Part 1 (O1) — names the projects.',
        '',
        '## Test plan',
        '',
        'Test Plan: unit-tests-only',
        '',
        '## Stop conditions',
        '',
        '- None.',
        '',
        RATIONALE
      ].join('\n')

    const projectLineOf = (brief: string) => brief.split('\n').find((l) => l.startsWith('**Project:**'))

    for (const [header, expected] of [
      ['**Project:** cli', '**Project:** cli'],
      ['**Project(s):** cli, core', '**Project:** cli, core'],
      ['Project: cli', '**Project:** cli']
    ] as const) {
      it(`names only the projects of a single Issue whose header reads \`${header}\``, async () => {
        const r = await assembleAndRenderBriefForIssue(
          7,
          { title: 'A single fix', body: bodyWithProject(header), labels: [] },
          { skipFreshness: true }
        )
        expect(r.ok, JSON.stringify(r)).toBe(true)
        if (r.ok) expect(projectLineOf(r.brief)).toBe(expected)
      })
    }

    it('names only the projects of a tranche task with a bold Project header, on the preview path and the start path', async () => {
      const body = bodyWithProject('**Project:** cli')
      const title = '[fixture-plan] 1 — Fix(cli): The fixture names its projects'
      const labels = ['vinaya/tranche:fixture-plan']
      const preview = await assembleAndRenderBriefForIssue(
        DRAFT_ISSUE_SENTINEL,
        { title, body, labels },
        { skipFreshness: true, preview: true, trancheDraft: { slug: 'fixture-plan', taskId: '1', tasks: [] } }
      )
      expect(preview.ok, JSON.stringify(preview)).toBe(true)

      const issue = { number: 11, body, labels }
      const listed = {
        ...issue,
        title,
        state: 'OPEN' as const,
        labels: labels.map((name) => ({ name })),
        milestone: null
      }
      const start = await assembleAndRenderBrief('fixture-plan', '1', undefined, undefined, {
        skipFreshness: true,
        forgeReads: {
          tranche: async () => ({ tasks: tasksFromIssues([listed]) }),
          openIssues: async (slug) => ({ ok: true, issues: new Map([[slug, [issue]]]) }),
          taskFacts: async () => new Map()
        }
      })
      expect(start.ok, JSON.stringify(start)).toBe(true)
      if (!preview.ok || !start.ok) return
      expect(projectLineOf(preview.brief)).toBe('**Project:** cli')
      expect(projectLineOf(start.brief)).toBe('**Project:** cli')
      expect(preview.brief.replaceAll('#TBD', '#11')).toBe(start.brief)
    })
  })

  it('renders when a Surface entry names a new directory pinned by the Boundary', () => {
    const body = [
      '**Project:** cli',
      '',
      '## Objectives',
      '',
      'O1. The fixture renders a pinned new directory.',
      '',
      '## Documentation',
      '',
      'None.',
      '',
      '## Surface',
      '',
      'in: src, decisions',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — proves a pinned new directory resolves.',
      '',
      '## Test plan',
      '',
      'Test Plan: unit-tests-only',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE.replace(
        "`src/fixture.ts`, the fixture's own committed source file",
        "`src/fixture.ts`, the fixture's own committed source file, and `decisions/first.md`, a new file"
      )
    ].join('\n')

    return assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, {
      title: '[fixture] pinned new directory',
      body,
      labels: []
    }).then((result) => {
      expect(result.ok, JSON.stringify(result)).toBe(true)
      if (!result.ok) return
      expect(/\*\*Create:\*\*\n([\s\S]*?)\n\n/.exec(result.brief)?.[1]).toBe('- decisions/first.md')
      expect(/\*\*Modify:\*\*\n([\s\S]*?)\n\n/.exec(result.brief)?.[1]).toBe('- src/fixture.ts')
    })
  })

  it('refuses, naming the missing section, when the override body has no `## Test plan`', () => {
    const body = [
      '## Objectives',
      '',
      'O1. The fixture is missing its Test plan section.',
      '',
      '## Surface',
      '',
      'in: harness/processes/vinaya-strict',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — proves a missing section refuses the render.',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE
    ].join('\n')

    const result = assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, {
      title: '[fixture] draft issue',
      body,
      labels: []
    })
    return result.then((r) => {
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.missing.some((m) => /Test plan/i.test(m))).toBe(true)
      }
    })
  })

  it('refuses, naming the offending line, when the override body’s Test plan runs a whole-suite command', () => {
    const body = [
      '## Objectives',
      '',
      'O1. The fixture names a whole-suite Test plan line.',
      '',
      '## Surface',
      '',
      'in: harness/processes/vinaya-strict',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — proves a whole-suite Test plan line refuses the render.',
      '',
      '## Test plan',
      '',
      '```',
      'bun test apps/cli/tests',
      '```',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE
    ].join('\n')

    const result = assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, {
      title: '[fixture] draft issue',
      body,
      labels: []
    })
    return result.then((r) => {
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.missing.some((m) => m.includes('bun test apps/cli/tests'))).toBe(true)
      }
    })
  })

  it('a preview of a task that can start carries no waiting reason; a render made to start carries no waiting field', async () => {
    const body = [
      '**Project:** cli',
      '',
      '## Objectives',
      '',
      'O1. The fixture previews a task with nothing open.',
      '',
      '## Documentation',
      '',
      'None.',
      '',
      '## Surface',
      '',
      'in: src',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — proves a task with nothing open previews with no reason.',
      '',
      '## Test plan',
      '',
      'Test Plan: unit-tests-only',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE
    ].join('\n')
    const draft = { title: '[fixture] draft issue', body, labels: [] }

    const preview = await assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, draft, { preview: true })
    expect(preview.ok, JSON.stringify(preview)).toBe(true)
    if (preview.ok) expect(preview.waiting).toEqual([])

    const start = await assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, draft)
    expect(start.ok, JSON.stringify(start)).toBe(true)
    if (start.ok) expect('waiting' in start).toBe(false)
  })

  describe('the review record in a preview', () => {
    const recordBody = [
      '**Project:** cli',
      '',
      '## Objectives',
      '',
      'O1. The fixture previews a published task.',
      '',
      '## Documentation',
      '',
      'None.',
      '',
      '## Surface',
      '',
      'in: src',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — proves the record is listed among the waiting reasons.',
      '',
      '## Test plan',
      '',
      'Test Plan: unit-tests-only',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE
    ].join('\n')
    const readersOf = (verdictComments: Array<{ body: string; author: string | null }>) => ({
      readIssue: () => ({ title: '[fixture] published issue', body: recordBody, labels: [] }),
      readComments: () => verdictComments,
      principals: () => ['daniboomerang'],
      questionVersion: '1'
    })
    const throwingReaders = {
      readIssue: () => {
        throw new Error('an unpublished task has no record to read')
      },
      readComments: () => {
        throw new Error('an unpublished task has no record to read')
      },
      principals: () => {
        throw new Error('an unpublished task has no record to read')
      },
      questionVersion: '1'
    }

    /** A `gh` that serves Issue 77 as a published, open Issue and the Principal read, ahead of the fixture's own. */
    function servePublishedIssue(): () => void {
      const dir = mkdtempSync(join(tmpdir(), 'vinaya-published-gh-'))
      // The Issue as the tracker reads it.
      const issueJson = JSON.stringify({
        number: 77,
        title: '[fixture] published issue',
        body: recordBody,
        labels: [],
        state: 'open',
        html_url: 'https://github.com/o/r/issues/77',
        created_at: '2026-10-18T09:00:00Z',
        updated_at: '2026-10-18T09:00:00Z'
      })
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/sh\ncase "$2" in repos/*/issues/77) cat <<'JSON'\n${issueJson}\nJSON\nexit 0 ;; esac\nif [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${PRINCIPALS_CONFIG_B64}'; exit 0; fi\nexit 1\n`
      )
      execFileSync('chmod', ['+x', join(dir, 'gh')])
      const originalPath = process.env.PATH
      process.env.PATH = `${dir}:${process.env.PATH ?? ''}`
      return () => {
        process.env.PATH = originalPath
        rmSync(dir, { recursive: true, force: true })
      }
    }

    it('a published Issue without a record lists the missing record among the reasons it cannot start yet', async () => {
      const restore = servePublishedIssue()
      try {
        const r = await assembleAndRenderBriefForIssue(77, undefined, {
          preview: true,
          skipFreshness: true,
          reviewRecordReaders: readersOf([])
        })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        if (r.ok) {
          expect(r.waiting).toHaveLength(1)
          expect(r.waiting?.[0]).toContain('no review record')
          expect(r.waiting?.[0]).toContain('plan_publish')
        }
      } finally {
        restore()
      }
    })

    it('a published Issue whose record could not be read lists a failed read, not a missing record', async () => {
      const restore = servePublishedIssue()
      try {
        const r = await assembleAndRenderBriefForIssue(77, undefined, {
          preview: true,
          skipFreshness: true,
          reviewRecordReaders: {
            ...readersOf([]),
            readComments: () => {
              throw new Error('HTTP 502')
            }
          }
        })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        if (r.ok) {
          expect(r.waiting?.[0]).toContain('could not be read')
          expect(r.waiting?.[0]).not.toContain('no review record')
        }
      } finally {
        restore()
      }
    })

    it('a render made to start carries no waiting field, so it reads no record', async () => {
      const restore = servePublishedIssue()
      try {
        const r = await assembleAndRenderBriefForIssue(77, undefined, {
          skipFreshness: true,
          reviewRecordReaders: throwingReaders
        })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        if (r.ok) expect('waiting' in r).toBe(false)
      } finally {
        restore()
      }
    })

    it('an unpublished draft task never lists the record, and never reads one', async () => {
      const draft = { title: '[fixture] draft issue', body: recordBody, labels: [] }
      const r = await assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, draft, {
        preview: true,
        reviewRecordReaders: throwingReaders
      })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      if (r.ok) expect(r.waiting).toEqual([])
      const asTrancheDraft = await assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, draft, {
        preview: true,
        reviewRecordReaders: throwingReaders,
        trancheDraft: { slug: 'fixture', taskId: '1', tasks: [{ id: '1', issue: null }] }
      })
      expect(asTrancheDraft.ok, JSON.stringify(asTrancheDraft)).toBe(true)
      if (asTrancheDraft.ok) expect(asTrancheDraft.waiting).toEqual([])
    })
  })

  it('refuses (never rendering) when the override body carries a `vinaya/tranche:*` label — that shape belongs to the tranche path', () => {
    const result = assembleAndRenderBriefForIssue(DRAFT_ISSUE_SENTINEL, {
      title: '[fixture] draft issue',
      body: '## Objectives\n\nO1. Anything.\n',
      labels: ['vinaya/tranche:demo']
    })
    return result.then((r) => {
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.missing[0]).toMatch(/vinaya\/tranche:\*/)
      }
    })
  })
})

describe('readinessForRender — what a preview and a start each hand the render', () => {
  const dependency = {
    class: 'depends-on-not-merged' as const,
    message: 'dispatch-gate depends-on: task 2 depends on 1 (#10), whose PR is not merged yet'
  }
  const conflict = {
    class: 'conflicts-with' as const,
    message: 'dispatch-gate conflicts-with: task 2 conflicts with 3 (#11), whose PR is open or in-flight'
  }
  const unresolvable = { class: 'depends-on-unresolvable' as const, message: 'dispatch-gate depends-on: UNRESOLVABLE' }
  const gateOf = (...details: Array<typeof dependency | typeof conflict | typeof unresolvable>) => ({
    ready: details.length === 0,
    blockers: details.map((d) => d.message),
    blockerDetails: details
  })

  it('a preview of a task with an open dependency is ready, naming the dependency as waiting, and holds back deferred premises', () => {
    expect(readinessForRender(gateOf(dependency), true)).toEqual({
      ready: true,
      blockers: [],
      waiting: [dependency.message],
      holdBackDeferredPremises: true
    })
  })

  it('a preview of a task with an open conflicting task is ready, naming that task as waiting', () => {
    const r = readinessForRender(gateOf(conflict), true)
    expect(r.ready).toBe(true)
    expect(r.waiting).toEqual([conflict.message])
  })

  it('a preview with both an open dependency and an open conflicting task names both and still holds back deferred premises', () => {
    const r = readinessForRender(gateOf(dependency, conflict), true)
    expect(r.ready).toBe(true)
    expect(r.waiting).toEqual([dependency.message, conflict.message])
    expect(r.holdBackDeferredPremises).toBe(true)
  })

  it('a render made to start refuses an open dependency with the same blocker as before', () => {
    expect(readinessForRender(gateOf(dependency), false)).toEqual({
      ready: false,
      blockers: [dependency.message],
      waiting: [],
      holdBackDeferredPremises: true
    })
  })

  it('a render made to start holds back deferred premises only when an open dependency is the only blocker', () => {
    expect(readinessForRender(gateOf(dependency, conflict), false).holdBackDeferredPremises).toBe(false)
  })

  it('a preview still refuses when any blocker is not a waiting one', () => {
    const r = readinessForRender(gateOf(dependency, unresolvable), true)
    expect(r.ready).toBe(false)
    expect(r.blockers).toEqual([dependency.message, unresolvable.message])
    expect(r.waiting).toEqual([])
  })

  it('a task with nothing open previews ready with no waiting reason', () => {
    expect(readinessForRender(gateOf(), true)).toEqual({
      ready: true,
      blockers: [],
      waiting: [],
      holdBackDeferredPremises: false
    })
  })
})

/**
 * A tranche-labeled EDIT is not circular the way a tranche-labeled CREATE
 * is: the task already exists in its tranche's forge-derived task list, with
 * a real Issue number to look up. `resolveTrancheTaskId` is the lookup that
 * lets `forge-write.ts` route such an edit through `assembleAndRenderBrief`
 * instead of leaving the whole-brief render dormant.
 *
 * The live read (`createForgeSource(...).getTranche(slug)`) goes through
 * the forge-state `gh` module, whose `execFileSync('gh', ...)`
 * calls run against a `PATH` snapshotted into a module-level constant at
 * import time — a PATH-boundary fake bin placed after that snapshot is
 * silently ignored, so these cases hand the lookup its reader instead.
 */
describe('resolveTrancheTaskId', () => {
  const withRepo = async (run: () => Promise<void>): Promise<void> => {
    const originalRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    try {
      await run()
    } finally {
      if (originalRepo === undefined) delete process.env.VINAYA_REPO
      else process.env.VINAYA_REPO = originalRepo
    }
  }
  const listed = { tranche: async () => ({ tasks: [{ id: '1', issue: 501 } as never] }) }

  it('leaves a failed read as a failure, never an empty answer', () =>
    withRepo(async () => {
      const reads = {
        tranche: async (): Promise<never> => {
          throw new Error('error connecting to api.github.com')
        }
      }
      await expect(resolveTrancheTaskId('fixture-tranche', 501, reads)).rejects.toThrow('error connecting')
    }))

  it('gives the number of a task in the list', () =>
    withRepo(async () => {
      expect(await resolveTrancheTaskId('fixture-tranche', 501, listed)).toBe('1')
    }))

  it('gives nothing for a task the list does not hold', () =>
    withRepo(async () => {
      expect(await resolveTrancheTaskId('fixture-tranche', 502, listed)).toBeNull()
    }))

  it('returns null when the repo cannot be resolved at all', () => {
    const originalRepo = process.env.VINAYA_REPO
    delete process.env.VINAYA_REPO
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-no-repo-'))
    const originalCwd = process.cwd()
    process.chdir(dir)
    return resolveTrancheTaskId('fixture-tranche', 501)
      .then((id) => {
        expect(id).toBeNull()
      })
      .finally(() => {
        process.chdir(originalCwd)
        rmSync(dir, { recursive: true, force: true })
        if (originalRepo === undefined) delete process.env.VINAYA_REPO
        else process.env.VINAYA_REPO = originalRepo
      })
  })
})

/**
 * Issue #807 — a brief's commands are written the way the repository it is
 * rendered for reaches the CLI, so an adopter never receives one naming a path
 * only this repository has.
 */
describe('step0InstallCommand', () => {
  const withFiles = (files: string[], read: (dir: string) => void): void => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-step0-install-'))
    try {
      for (const f of files) writeFileSync(join(dir, f), '')
      read(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('names the package manager whose lockfile the repository commits', () => {
    const withLock = (lock: string, expected: string): void =>
      withFiles(['package.json', lock], (d) => expect(step0InstallCommand(d)).toBe(expected))
    withLock('bun.lock', 'bun install --frozen-lockfile --silent')
    withLock('bun.lockb', 'bun install --frozen-lockfile --silent')
    withLock('package-lock.json', 'npm ci')
    withLock('pnpm-lock.yaml', 'pnpm install --frozen-lockfile')
    withLock('yarn.lock', 'yarn install --frozen-lockfile')
  })

  it('says nothing to install for a folder with no package.json, whatever else it holds', () => {
    withFiles([], (d) => expect(step0InstallCommand(d)).toBeNull())
    withFiles(['Cargo.toml', 'Cargo.lock'], (d) => expect(step0InstallCommand(d)).toBeNull())
    withFiles(['bun.lock'], (d) => expect(step0InstallCommand(d)).toBeNull())
  })

  it('keeps the Bun install for no lockfile, unlike no package.json, and prefers Bun when both are committed', () => {
    withFiles(['package.json'], (d) => expect(step0InstallCommand(d)).toBe('bun install --frozen-lockfile --silent'))
    withFiles(['package.json', 'bun.lock', 'package-lock.json'], (d) =>
      expect(step0InstallCommand(d)).toBe('bun install --frozen-lockfile --silent')
    )
  })
})

describe('repoBriefCommandFacts', () => {
  it('this repository vendors the CLI: the source entry, plus the unabridged gate derivations it ships', () => {
    const facts = repoBriefCommandFacts(REPO_ROOT)
    expect(facts.cliInvocation).toBe('bun apps/cli/src/index.ts')
    expect(facts.localGateCommands).toEqual({
      install: 'bun install --frozen-lockfile --silent',
      dispatchReadiness: 'bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts',
      docCoverage: 'bun harness/processes/vinaya-strict/checks/standalone/verify-docs.ts'
    })
  })

  it('a repository is not credited with a derivation it merely has a file at the path of (round 2, security F4)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-cli-lookalike-'))
    try {
      // Vendors the CLI, so the invocation is the vendored one — but its
      // the process package declares someone else's name, so the bin files it
      // carries are not this package's own derivations and are never named to
      // a Developer as commands to run.
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'lookalike', workspaces: ['apps/*', 'packages/*'] })
      )
      mkdirSync(join(dir, 'apps', 'cli', 'src'), { recursive: true })
      writeFileSync(join(dir, 'apps', 'cli', 'package.json'), JSON.stringify({ name: '@attalabs/vinaya' }))
      // A real entry, so this case isolates the package-name identity check
      // rather than also tripping the entry-existence one below.
      writeFileSync(join(dir, 'apps', 'cli', 'src', 'index.ts'), '')
      mkdirSync(join(dir, 'harness', 'processes', 'vinaya-strict'), { recursive: true })
      mkdirSync(join(dir, 'harness', 'processes', 'vinaya-strict', 'checks', 'standalone'), { recursive: true })
      writeFileSync(
        join(dir, 'harness', 'processes', 'vinaya-strict', 'package.json'),
        JSON.stringify({ name: 'not-process-vinaya' })
      )
      writeFileSync(
        join(dir, 'harness', 'processes', 'vinaya-strict', 'checks', 'standalone', 'verify-dispatch.ts'),
        ''
      )
      writeFileSync(join(dir, 'harness', 'processes', 'vinaya-strict', 'checks', 'standalone', 'verify-docs.ts'), '')

      const facts = repoBriefCommandFacts(dir)
      expect(facts.cliInvocation).toBe('bun apps/cli/src/index.ts')
      expect(facts.localGateCommands).toEqual({
        install: 'bun install --frozen-lockfile --silent',
        dispatchReadiness: null,
        docCoverage: null
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a vendored member with no src/index.ts falls back to the registry form rather than naming a missing file (round 3, security F2)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-cli-layout-'))
    try {
      // `detectVendoredVinaya` matches on the member's package NAME, which says
      // nothing about where its sources live. Without the entry check, every
      // command in this repository's brief named a file that is not there.
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'odd-layout', workspaces: ['tools/*'] }))
      mkdirSync(join(dir, 'tools', 'vinaya'), { recursive: true })
      writeFileSync(
        join(dir, 'tools', 'vinaya', 'package.json'),
        JSON.stringify({ name: '@attalabs/vinaya', bin: 'lib/main.js' })
      )

      const facts = repoBriefCommandFacts(dir)
      expect(facts.cliInvocation).toMatch(/^npx --yes @attalabs\/vinaya@\d+\.\d+\.\d+$/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a repository that installs from the registry: the pinned npx form, and no local derivation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-cli-adopter-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'adopter' }))
      const facts = repoBriefCommandFacts(dir)
      expect(facts.cliInvocation).toMatch(/^npx --yes @attalabs\/vinaya@\d+\.\d+\.\d+$/)
      expect(facts.localGateCommands).toEqual({
        install: 'bun install --frozen-lockfile --silent',
        dispatchReadiness: null,
        docCoverage: null
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('registeredCheckNames', () => {
  it('holds the core checks and a check only the repository configuration registers', () => {
    const names = registeredCheckNames()
    expect(names).toContain('changeset-coverage')
    expect(names).toContain('atta-labs/process-version-bump')
  })

  it('lets a decision for a configuration-only check reach the brief section', () => {
    const body = '`atta-labs/process-version-bump`: no process definition is edited by this change.\n'
    expect(checkDecisionsText(body, registeredCheckNames())).toBe(
      '`atta-labs/process-version-bump`: no process definition is edited by this change.'
    )
  })
})

/**
 * Every premise on the Issue, prefixed or not, is
 * re-asserted against the default branch before a brief renders, and a failing
 * one refuses the dispatch naming it. `readFileAtRevision` is exercised against
 * a real fixture repository, so the "reads the commit, not the working tree"
 * property is proved rather than asserted.
 */
describe('dispatchPremiseRefusals', () => {
  let tmpDir: string
  let repoDir: string

  const bodyWithPremises = (premises: string): string =>
    ['**Boundary** — a task.', '', '## Premises', '', premises, ''].join('\n')

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-brief-premise-'))
    repoDir = join(tmpDir, 'repo')
    mkdirSync(repoDir, { recursive: true })
    git(repoDir, ['init', '-q', '-b', 'main'])
    git(repoDir, ['config', 'user.email', 'a@example.com'])
    git(repoDir, ['config', 'user.name', 'A'])
    writeFileSync(join(repoDir, 'cancel.ts'), 'export const signal = new AbortController()\n')
    git(repoDir, ['add', 'cancel.ts'])
    git(repoDir, ['commit', '-q', '-m', 'first'])
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  const readAt = (rev: string, path: string): string | null => readFileAtRevision(rev, path, repoDir)

  it('passes an Issue with no `## Premises` section — nothing to assert', () => {
    expect(dispatchPremiseRefusals('**Boundary** — a task.\n', 'HEAD', 'all', readAt)).toEqual([])
  })

  it('passes a premise the default branch holds', () => {
    const refusals = dispatchPremiseRefusals(
      bodyWithPremises('`cancel.ts` contains `AbortController`'),
      'HEAD',
      'all',
      readAt
    )
    expect(refusals).toEqual([])
  })

  it('refuses, naming the premise, when the default branch does not hold it', () => {
    const refusals = dispatchPremiseRefusals(
      bodyWithPremises('`cancel.ts` contains `drainOutbox`'),
      'HEAD',
      'all',
      readAt
    )
    expect(refusals.length).toBe(1)
    expect(refusals[0]).toContain('premise 1 binds `cancel.ts contains:drainOutbox`')
  })

  it('checks a deferred `after #<n>:` premise too — dispatch is the first moment it can be asserted at all', () => {
    const refusals = dispatchPremiseRefusals(
      bodyWithPremises('after #841: `cancel.ts` contains `drainOutbox`'),
      'HEAD',
      'all',
      readAt
    )
    expect(refusals.length).toBe(1)
    expect(refusals[0]).toContain('premise 1 binds')
  })

  it('accepts the same deferred premise once the text lands on the branch', () => {
    writeFileSync(
      join(repoDir, 'cancel.ts'),
      'export const signal = new AbortController()\nexport function drainOutbox() {}\n'
    )
    git(repoDir, ['add', 'cancel.ts'])
    git(repoDir, ['commit', '-q', '-m', 'second'])
    const refusals = dispatchPremiseRefusals(
      bodyWithPremises('after #841: `cancel.ts` contains `drainOutbox`'),
      'HEAD',
      'all',
      readAt
    )
    expect(refusals).toEqual([])
  })

  it('reads the commit, never the working tree — an uncommitted edit neither satisfies a premise nor breaks one', () => {
    writeFileSync(join(repoDir, 'cancel.ts'), 'export function drainOutbox() {}\n')
    expect(
      dispatchPremiseRefusals(bodyWithPremises('`cancel.ts` contains `drainOutbox`'), 'HEAD', 'all', readAt).length
    ).toBe(1)
    expect(
      dispatchPremiseRefusals(bodyWithPremises('`cancel.ts` contains `AbortController`'), 'HEAD', 'all', readAt)
    ).toEqual([])
  })

  it('refuses a premise naming a path the revision does not carry', () => {
    const refusals = dispatchPremiseRefusals(bodyWithPremises('`gone.ts` contains `x`'), 'HEAD', 'all', readAt)
    expect(refusals.length).toBe(1)
    expect(refusals[0]).toContain('could not be read')
  })

  it('reports a malformed `## Premises` section rather than rendering from it', () => {
    const refusals = dispatchPremiseRefusals(bodyWithPremises('the signal is already wired.'), 'HEAD', 'all', readAt)
    expect(refusals.length).toBe(1)
    expect(refusals[0]).toMatch(/^Premises: /)
    expect(refusals[0]).toContain('is not a premise')
  })

  it("asserts nothing under `'none'` — a plan-time render must not refuse a premise that has not merged yet", () => {
    const deferred = bodyWithPremises('after #841: `cancel.ts` contains `drainOutbox`')
    expect(dispatchPremiseRefusals(deferred, 'HEAD', 'all', readAt).length).toBe(1)
    expect(dispatchPremiseRefusals(deferred, 'HEAD', 'none', readAt)).toEqual([])
  })

  it("asserts nothing under `'none'` for an unprefixed premise either — plan time has its own reader", () => {
    const body = bodyWithPremises('`cancel.ts` contains `drainOutbox`')
    expect(dispatchPremiseRefusals(body, 'HEAD', 'all', readAt).length).toBe(1)
    expect(dispatchPremiseRefusals(body, 'HEAD', 'none', readAt)).toEqual([])
  })

  it("leaves a malformed section to `checkIssuePremises` under `'none'`, rather than reporting it twice", () => {
    const body = bodyWithPremises('not a premise')
    expect(dispatchPremiseRefusals(body, 'HEAD', 'all', readAt).length).toBe(1)
    expect(dispatchPremiseRefusals(body, 'HEAD', 'none', readAt)).toEqual([])
  })

  it("reads no revision at all under `'none'` — nothing to assert means nothing to fetch", () => {
    let reads = 0
    const counting = (rev: string, path: string): string | null => {
      reads++
      return readAt(rev, path)
    }
    dispatchPremiseRefusals(bodyWithPremises('`cancel.ts` contains `AbortController`'), 'HEAD', 'none', counting)
    expect(reads).toBe(0)
  })

  it('asserts every premise when no scope is given — a dispatch is the default caller', () => {
    const body = bodyWithPremises('after #841: `cancel.ts` contains `drainOutbox`')
    expect(dispatchPremiseRefusals(body, 'HEAD', undefined, readAt).length).toBe(1)
  })

  it('readFileAtRevision returns the revision’s bytes untrimmed, and null for an absent path', () => {
    expect(readFileAtRevision('HEAD', 'cancel.ts', repoDir)).toBe('export const signal = new AbortController()\n')
    expect(readFileAtRevision('HEAD', 'gone.ts', repoDir)).toBeNull()
  })
})

describe('a brief read that got no answer', () => {
  const connectionLost = () =>
    Object.assign(new Error('Command failed: gh issue list'), { stderr: 'error connecting to api.github.com\n' })
  const TASKS = { tasks: [] }
  const OPEN_ISSUES = { ok: true as const, issues: new Map() }
  const FACTS = { facts: new Map() }
  const UNANSWERED_ISSUES = { ok: false as const, reason: 'read ECONNRESET', noResponse: true as const }
  const UNANSWERED_FACTS = { facts: new Map(), noResponse: true as const }

  /** The three reads, each serving its queued outcomes in turn (a thrown `Error` is thrown), then its answer. */
  function scripted(queued: { tranche?: unknown[]; openIssues?: unknown[]; taskFacts?: unknown[] }) {
    const calls = { tranche: 0, openIssues: 0, taskFacts: 0 }
    const waits: number[] = []
    const next = async <T>(name: keyof typeof calls, answer: T): Promise<T> => {
      const outcome = queued[name]?.[calls[name]++]
      if (outcome instanceof Error) throw outcome
      return (outcome ?? answer) as T
    }
    const reads: RepeatableForgeReads = {
      tranche: () => next('tranche', TASKS),
      openIssues: () => next('openIssues', OPEN_ISSUES),
      taskFacts: () => next('taskFacts', FACTS)
    }
    const repeated = repeatUnansweredReads(reads, async (ms) => {
      waits.push(ms)
    })
    return { repeated, calls, waits }
  }

  it("repeats the read of the plan's tasks once and hands on the answer", async () => {
    const s = scripted({ tranche: [connectionLost()] })
    expect(await s.repeated.tranche('fixture')).toBe(TASKS)
    expect(s.calls.tranche).toBe(2)
    expect(s.waits).toEqual([2000])
  })

  it('repeats the read of the open Issues once and hands on the answer', async () => {
    const s = scripted({ openIssues: [UNANSWERED_ISSUES] })
    expect(await s.repeated.openIssues('fixture')).toBe(OPEN_ISSUES)
    expect(s.calls.openIssues).toBe(2)
    expect(s.waits).toEqual([2000])
  })

  it('repeats the read of the merge facts once and hands on the answer', async () => {
    const s = scripted({ taskFacts: [UNANSWERED_FACTS] })
    expect(await s.repeated.taskFacts('fixture', [])).toBe(FACTS)
    expect(s.calls.taskFacts).toBe(2)
    expect(s.waits).toEqual([2000])
  })

  it("throws the fourth failure of the plan's tasks after waits of two, five and fifteen seconds", async () => {
    const failures = [connectionLost(), connectionLost(), connectionLost(), connectionLost()]
    const s = scripted({ tranche: failures })
    await expect(s.repeated.tranche('fixture')).rejects.toBe(failures[3])
    expect(s.calls.tranche).toBe(4)
    expect(s.waits).toEqual([2000, 5000, 15000])
  })

  it('returns the fourth failure of the two other reads as it is', async () => {
    const lastIssues = { ...UNANSWERED_ISSUES, reason: 'the last one' }
    const lastFacts = { ...UNANSWERED_FACTS }
    const issues = scripted({ openIssues: [UNANSWERED_ISSUES, UNANSWERED_ISSUES, UNANSWERED_ISSUES, lastIssues] })
    const facts = scripted({ taskFacts: [UNANSWERED_FACTS, UNANSWERED_FACTS, UNANSWERED_FACTS, lastFacts] })
    expect(await issues.repeated.openIssues('fixture')).toBe(lastIssues)
    expect(await facts.repeated.taskFacts('fixture', [])).toBe(lastFacts)
    expect(issues.waits).toEqual([2000, 5000, 15000])
    expect(facts.waits).toEqual([2000, 5000, 15000])
  })

  for (const [answer, message] of [
    ['a refusal', 'gh: Bad credentials (HTTP 401)'],
    ['a rate limit', 'GraphQL: API rate limit exceeded for user ID 1.']
  ] as const) {
    it(`asks once for ${answer}, with no wait`, async () => {
      const failed = { ok: false as const, reason: message }
      const unavailable = { facts: new Map() }
      const s = scripted({ tranche: [new Error(message)], openIssues: [failed], taskFacts: [unavailable] })
      await expect(s.repeated.tranche('fixture')).rejects.toThrow(message)
      expect(await s.repeated.openIssues('fixture')).toBe(failed)
      expect(await s.repeated.taskFacts('fixture', [])).toBe(unavailable)
      expect(s.calls).toEqual({ tranche: 1, openIssues: 1, taskFacts: 1 })
      expect(s.waits).toEqual([])
    })
  }

  it('asks once for an answer without the Issue', async () => {
    const without = { ok: true as const, issues: new Map([['fixture', []]]) }
    const s = scripted({ openIssues: [without] })
    expect(await s.repeated.openIssues('fixture')).toBe(without)
    expect(s.calls.openIssues).toBe(1)
    expect(s.waits).toEqual([])
  })
})

describe('a start builds its reads with the repeats', () => {
  const ASSEMBLY = join(dirname(fileURLToPath(import.meta.url)), '../../tools/task-contract/brief-assembly.ts')
  const ISSUE = {
    number: 11,
    title: '[fixture] 1 — Fix(cli): The fixture task',
    body: 'fixture body',
    state: 'open',
    labels: [{ name: 'vinaya/tranche:fixture' }],
    html_url: 'https://github.com/acme/widgets/issues/11',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    milestone: null
  }

  /**
   * Runs one read of `forgeReadsOf`, given only the wait, in a process of its
   * own: a stand-in `gh` on its `PATH` and a stand-in `fetch` below it, the one
   * the read goes through losing its first connection.
   */
  async function runRead(read: string, lose: 'gh' | 'network', data: unknown) {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-start-reads-'))
    try {
      const lost = join(dir, 'lost')
      if (lose !== 'gh') writeFileSync(lost, '')
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/sh\nif [ ! -f '${lost}' ]; then : > '${lost}'; echo 'error connecting to api.github.com' >&2; exit 1; fi\ncase "$2" in\n  repos/acme/widgets/issues?*) cat '${join(dir, 'issues.json')}' ;;\n  *) echo '[]' ;;\nesac\n`
      )
      chmodSync(join(dir, 'gh'), 0o755)
      writeFileSync(join(dir, 'issues.json'), JSON.stringify([ISSUE]))
      writeFileSync(
        join(dir, 'run.ts'),
        `const { forgeReadsOf } = await import(${JSON.stringify(ASSEMBLY)})
let requests = 0
globalThis.fetch = (async () => {
  requests++
  if (${lose === 'network'} && requests === 1) {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) })
  }
  return new Response(${JSON.stringify(JSON.stringify({ data }))}, { headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const waits: number[] = []
const reads = forgeReadsOf({ owner: 'acme', repo: 'widgets' }, async (ms: number) => {
  waits.push(ms)
})
const answer = await ${read}
console.log(JSON.stringify({ answer, waits, requests }, (_, v) => (v instanceof Map ? [...v] : v)))
`
      )
      const result = await spawnBudgetedAsync(['bun', join(dir, 'run.ts')], {
        cwd: REPO_ROOT,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_TOKEN: 'fixture-token' }
      })
      expect(result.status, result.stderr).toBe(0)
      return JSON.parse(result.stdout.trim().split('\n').at(-1) as string)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it("answers the read of the plan's tasks after one lost connection", async () => {
    const out = await runRead("reads.tranche('fixture')", 'gh', null)
    expect(out.answer.tasks.map((t: { id: string; issue: number }) => [t.id, t.issue])).toEqual([['1', 11]])
    expect(out.waits).toEqual([2000])
  })

  it('answers the read of the open Issues after one lost connection', async () => {
    const out = await runRead("reads.openIssues('fixture')", 'gh', null)
    expect(out.answer).toEqual({
      ok: true,
      issues: [['fixture', [{ number: 11, body: ISSUE.body, labels: ['vinaya/tranche:fixture'] }]]]
    })
    expect(out.waits).toEqual([2000])
    expect(out.requests).toBe(0)
  })

  it('answers the read of the merge facts after one lost connection', async () => {
    const data = {
      repository: {
        i_11_issue: {
          state: 'OPEN',
          stateReason: null,
          closedAt: null,
          assignees: { totalCount: 0 },
          labels: { nodes: [] },
          timelineItems: { nodes: [] }
        },
        i_11_ref: null,
        i_11_prs: { nodes: [] }
      }
    }
    const out = await runRead("reads.taskFacts('fixture', [{ id: '1', issue: 11 }])", 'network', data)
    expect(out.answer.map(([id]: [string]) => id)).toEqual(['1'])
    expect(out.waits).toEqual([2000])
    expect(out.requests).toBe(2)
  })
})

describe("the brief's and the review record's reads over a dropped connection", () => {
  /** A tracker whose reads fail `failures` times before they answer. */
  function tracker(failures: number, stderr = 'error connecting to api.github.com\n') {
    const calls: string[] = []
    const waits: number[] = []
    const answer = <T>(operation: 'getTask' | 'listComments', value: T): T => {
      calls.push(operation)
      if (calls.length <= failures) {
        const cause = Object.assign(new Error('Command failed: gh'), { stderr })
        throw new TrackerError(operation, 'Command failed: gh', { cause })
      }
      return value
    }
    const source = async () =>
      ({
        getTask: async () => answer('getTask', { title: 't', body: 'b', labels: ['bug'], state: 'open' }),
        listComments: async () => answer('listComments', [{ body: 'c', author: 'ada' }])
      }) as unknown as Tracker
    return { source, calls, waits, wait: async (ms: number) => void waits.push(ms) }
  }

  it("a backlog task's Issue is read again after a dropped connection; after the fourth it is not read", async () => {
    const answered = tracker(3)
    expect(await fetchIssueForBrief(7, answered.source, answered.wait)).toEqual({
      title: 't',
      body: 'b',
      labels: ['bug'],
      state: 'OPEN'
    })
    expect(answered.waits).toEqual([2000, 5000, 15000])
    const lost = tracker(4)
    expect(await fetchIssueForBrief(7, lost.source, lost.wait)).toBeNull()
    expect(lost.calls).toHaveLength(4)
  })

  it('the comments of a review record are read again after a dropped connection; after the fourth it throws', async () => {
    const answered = tracker(1)
    expect(await reviewRecordReadersOf(answered.source, answered.wait).readComments(7)).toEqual([
      { body: 'c', author: 'ada' }
    ])
    expect(answered.waits).toEqual([2000])
    const lost = tracker(4)
    await expect(Promise.resolve(reviewRecordReadersOf(lost.source, lost.wait).readComments(7))).rejects.toThrow(
      'Command failed: gh'
    )
    expect(lost.calls).toHaveLength(4)
  })

  it('the Issue a review record judges is read again after a dropped connection; after the fourth it throws', async () => {
    const answered = tracker(1)
    expect((await reviewRecordReadersOf(answered.source, answered.wait).readIssue(7)).labels).toEqual(['bug'])
    expect(answered.waits).toEqual([2000])
    const lost = tracker(4)
    await expect(Promise.resolve(reviewRecordReadersOf(lost.source, lost.wait).readIssue(7))).rejects.toThrow(
      'Command failed: gh'
    )
    expect(lost.calls).toHaveLength(4)
  })

  it('a refusal, unlike a dropped connection, is asked once', async () => {
    const refused = tracker(9, 'gh: Resource not accessible (HTTP 403)')
    const readers = reviewRecordReadersOf(refused.source, refused.wait)
    expect(await fetchIssueForBrief(7, refused.source, refused.wait)).toBeNull()
    await expect(Promise.resolve(readers.readIssue(7))).rejects.toThrow()
    await expect(Promise.resolve(readers.readComments(7))).rejects.toThrow()
    expect(refused.calls).toHaveLength(3)
    expect(refused.waits).toEqual([])
  })

  it('an Issue that is not there is told from a read that failed', async () => {
    const source = async () => ({ getTask: async () => null }) as unknown as Tracker
    expect(await fetchIssueForBrief(7, source)).toBeNull()
    await expect(Promise.resolve(reviewRecordReadersOf(source).readIssue(7))).rejects.toThrow('there is no Issue #7')
    const down = async () =>
      ({
        getTask: async () => {
          throw new TrackerError('getTask', 'gh: Server Error (HTTP 500)')
        }
      }) as unknown as Tracker
    await expect(Promise.resolve(reviewRecordReadersOf(down).readIssue(7))).rejects.toThrow('HTTP 500')
  })
})
