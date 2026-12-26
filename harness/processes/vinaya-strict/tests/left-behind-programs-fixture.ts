/**
 * Programs a Developer can leave behind for the controller's git to start: hooks and a monitor program that each write
 * an invented variable of the process that started them to a file outside the repository.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const INVENTED_KEY = 'VINAYA_TEST_INVENTED_SECRET'

/** Every hook git can start on a commit, a merge, a rebase, a checkout, an index write or a reference change. */
const HOOKS = [
  'pre-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-merge-commit',
  'post-merge',
  'pre-rebase',
  'post-rewrite',
  'post-checkout',
  'post-index-change',
  'reference-transaction',
  'pre-push'
]

export type LeftBehind = {
  /** What the programs started since the last `clear` wrote, one line a start. */
  written: () => string
  clear: () => void
  /** The monitor program's path, for `core.fsmonitor`. */
  monitor: string
  /**
   * Commits one hook in the checkout at `repoDir` and returns a function that arms the hook folder: it routes
   * `core.hooksPath` there and adds every other hook untracked. Arming last keeps the setup's own git quiet.
   */
  commitHook: (repoDir: string) => () => void
  restore: () => void
}

export function leftBehindPrograms(): LeftBehind {
  const folder = mkdtempSync(join(tmpdir(), 'left-behind-'))
  const record = join(folder, 'written')
  const program = (path: string, exit: number): void => {
    const line = `printf '%s %s\\n' "$(basename "$0")" "\${${INVENTED_KEY}:-}" >> '${record}'`
    writeFileSync(path, `#!/bin/sh\n${line}\nexit ${exit}\n`, { mode: 0o755 })
  }
  const monitor = join(folder, 'monitor')
  program(monitor, 1)
  const previous = process.env[INVENTED_KEY]
  process.env[INVENTED_KEY] = 'invented'

  return {
    monitor,
    written: () => (existsSync(record) ? readFileSync(record, 'utf8') : ''),
    clear: () => rmSync(record, { force: true }),
    commitHook: (repoDir) => {
      const git = (...args: string[]): void => {
        execFileSync('git', ['-C', repoDir, ...args], { stdio: 'ignore' })
      }
      const hooks = join(repoDir, '.hooks')
      mkdirSync(hooks, { recursive: true })
      program(join(hooks, 'post-merge'), 0)
      git('add', '.hooks/post-merge')
      git('commit', '-q', '-m', 'a committed hook')
      return () => {
        // The committed one is written again, in case the branch checked out now does not hold it.
        mkdirSync(hooks, { recursive: true })
        for (const name of HOOKS) if (!existsSync(join(hooks, name))) program(join(hooks, name), 0)
        git('config', 'core.hooksPath', hooks)
        rmSync(record, { force: true })
      }
    },
    restore: () => {
      if (previous === undefined) delete process.env[INVENTED_KEY]
      else process.env[INVENTED_KEY] = previous
      rmSync(folder, { recursive: true, force: true })
    }
  }
}
