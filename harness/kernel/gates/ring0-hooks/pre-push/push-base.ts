/**
 * Whether a push has a base to measure its change against. `resolveRemoteBase` always answers with a name, the
 * previous commit last of all; a repository with one commit and no remote has none of them, so that name points at
 * nothing and a read against it says nothing about the change. The hook steps that read the change refuse a base
 * they could not read, and treat this one case — no base at all — as a first push.
 */
import { execFileSync } from 'node:child_process'
import { resolveRemoteBase } from '@harness/kernel/connectors/git/remote-base.js'

const PREVIOUS_COMMIT = 'HEAD~1'

function resolves(repoRoot: string, ref: string): boolean {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
      env
    })
    return true
  } catch {
    return false
  }
}

/** The base the push is measured against, or `null` when the repository has no base at all (a first push of one commit). */
export function pushBase(repoRoot: string): string | null {
  const base = resolveRemoteBase(repoRoot)
  if (base === PREVIOUS_COMMIT && !resolves(repoRoot, PREVIOUS_COMMIT)) return null
  return base
}
