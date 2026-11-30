import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'

/**
 * Principal ruling 1, failure 2: a linked worktree's `.git` is a FILE
 * pointing at this real directory (`<repo>/.git/worktrees/<branch>`), not a
 * directory of its own — every git operation inside the worktree (`status`,
 * `diff`, `log`, the branch-creation push's own `branch -u`) opens it, so a
 * confinement that grants only `worktreeDir` leaves git reporting "fatal:
 * not a git repository" the moment it needs to read or lock anything there.
 * Resolved fresh, from INSIDE `worktreeDir`, best-effort — `null` on any
 * failure (no `git`, or `worktreeDir` not actually a worktree yet), which
 * simply contributes nothing extra to the grant rather than widening it on a
 * guess.
 *
 * Round 3 Principal ruling: exported so `dispatch.ts` can thread the SAME
 * resolved grant into Codex's `sandbox_workspace_write.writable_roots`
 * (`addCodexWritableDirs`) that Claude's own `buildClaudeSandboxSettings`
 * already uses — one resolver, both vendors — in place of the narrower,
 * Codex-only `codexGitMetadataWritableDirs` this replaces.
 */
export function resolveGitCommonDir(worktreeDir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return out.length > 0 ? realpathSync(out) : null
  } catch {
    return null
  }
}

/** Exact per-worktree metadata directory; never infer it before worktree creation. */
export function resolveGitDir(worktreeDir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--path-format=absolute', '--absolute-git-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return out.length > 0 ? realpathSync(out) : null
  } catch {
    return null
  }
}
