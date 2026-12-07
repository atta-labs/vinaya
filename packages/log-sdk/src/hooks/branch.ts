import { spawnSync } from 'node:child_process'

/**
 * The branch and commit checked out in `repoRoot`; `undefined` when git cannot say or the head is detached. `own` is
 * set when the commit was made by this repository's git user (its committer email is `user.email`), with the time it
 * was committed; `defaultBranch` when the branch is the one the remote's head names.
 */
export type CheckedOut = {
  branch: string
  commit: string
  own?: { committedAt: number }
  defaultBranch?: boolean
}

const PROBE_BUDGET_MS = 600

export function checkedOut(repoRoot: string): CheckedOut | undefined {
  // One budget for every probe: a stalled git costs the hook at most this long, however many probes remain.
  const deadline = Date.now() + PROBE_BUDGET_MS
  const git = (...args: string[]): string | undefined => {
    const left = deadline - Date.now()
    if (left <= 0) return undefined
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: left, killSignal: 'SIGKILL' })
    return result.status === 0 ? result.stdout.trim() : undefined
  }
  const branch = git('symbolic-ref', '--quiet', '--short', 'HEAD')
  if (branch === undefined || branch === '') return undefined
  const [commit, committedAt, committer] = (git('log', '-1', '--format=%H%x00%ct%x00%ce') ?? '').split('\0')
  if (commit === undefined || !/^[0-9a-f]{40,64}$/.test(commit)) return undefined
  const user = git('config', 'user.email')
  const seconds = Number(committedAt)
  const remoteHead = git('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
  return {
    branch,
    commit,
    ...(user !== undefined && user !== '' && committer === user && Number.isFinite(seconds)
      ? { own: { committedAt: seconds * 1000 } }
      : {}),
    ...(remoteHead !== undefined && remoteHead.replace(/^origin\//, '') === branch ? { defaultBranch: true } : {})
  }
}
