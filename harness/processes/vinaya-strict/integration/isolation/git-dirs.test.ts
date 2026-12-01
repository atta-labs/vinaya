import { describe, expect, it } from 'vitest'
import { mkdtempSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addCodexWritableDirs } from '../../loops/dev-review/dispatch/dispatch'
import { resolveGitCommonDir } from '@harness/kernel/connectors/git/git-dirs'

function tempDir(prefix: string): string {
  // `realpathSync`: on macOS `tmpdir()` is `/var/...`, a symlink to
  // `/private/var/...`, and the profile builder writes the CANONICAL path.
  // Comparing against the uncanonical one fails on Darwin only — the exact
  // host this boundary is built for. Canonicalise here, once.
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

/**
 * Principal ruling 1, failure 2: a REAL git repo with a REAL linked
 * worktree (`git worktree add`) — a plain temp directory never exercises
 * `resolveGitCommonDir`'s own `git -C <dir> rev-parse --git-common-dir`,
 * since that call fails outright on a non-worktree and contributes nothing.
 */
function initRealGitWorktree(): { repoDir: string; worktreeDir: string; gitCommonDir: string } {
  const repoDir = tempDir('vinaya-wb-git-common-repo-')
  execFileSync('git', ['init', '-b', 'main', repoDir])
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', repoDir, 'commit', '--allow-empty', '-m', 'initial'])
  const worktreeDir = join(repoDir, '.worktrees', 'task', 'x', '1')
  execFileSync('git', ['-C', repoDir, 'worktree', 'add', worktreeDir, '-b', 'task/x/1'])
  const gitCommonDir = realpathSync(
    execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8'
    }).trim()
  )
  return { repoDir, worktreeDir, gitCommonDir }
}

describe('resolveGitCommonDir — round 3 Principal ruling: the ONE resolver both Claude and Codex grant, replacing codexGitMetadataWritableDirs', () => {
  it('resolves the real git common dir from inside an already-created linked worktree, whose own .git is a gitlink file', () => {
    const { worktreeDir, gitCommonDir } = initRealGitWorktree()
    expect(resolveGitCommonDir(worktreeDir)).toBe(gitCommonDir)
  })

  it('resolves the SAME common dir from the main checkout itself, not only from a linked worktree', () => {
    const { repoDir, gitCommonDir } = initRealGitWorktree()
    expect(resolveGitCommonDir(repoDir)).toBe(gitCommonDir)
  })

  it('returns null when the directory is not inside a git repository at all — boundary construction, not this helper, is the fail-closed response', () => {
    const notARepo = tempDir('vinaya-codex-not-a-repo-')
    expect(resolveGitCommonDir(notARepo)).toBeNull()
  })

  it("addCodexWritableDirs threads the resolved common dir into Codex's own --add-dir writable roots, never scoped to just refs/logs/worktrees", () => {
    const { worktreeDir, gitCommonDir } = initRealGitWorktree()
    const commonDir = resolveGitCommonDir(worktreeDir)
    expect(commonDir).not.toBeNull()
    const args = addCodexWritableDirs(['exec'], [commonDir as string], false)
    expect(args).toEqual(['exec', '--add-dir', gitCommonDir])
  })
})
