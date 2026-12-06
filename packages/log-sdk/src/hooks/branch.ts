import { spawnSync } from 'node:child_process'

/** The branch and commit checked out in `repoRoot`; `undefined` when git cannot say or the head is detached. */
export function checkedOut(repoRoot: string): { branch: string; commit: string } | undefined {
  const git = (...args: string[]): string | undefined => {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: 300, killSignal: 'SIGKILL' })
    return result.status === 0 ? result.stdout.trim() : undefined
  }
  const branch = git('symbolic-ref', '--quiet', '--short', 'HEAD')
  const commit = git('rev-parse', 'HEAD')
  if (branch === undefined || branch === '' || commit === undefined || !/^[0-9a-f]{40,64}$/.test(commit))
    return undefined
  return { branch, commit }
}
