/**
 * The two requests that name the task of a checked-out branch. Each runs `gh` in the directory the branch was read
 * from, and is killed at its deadline, so it holds no process open. A failed request throws `gh`'s own error, with
 * its `stderr`, and is never an empty answer.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

type BranchQueryOptions = {
  cwd: string
  /** `owner/name`; `null` leaves `gh` to pick the repository from the directory's remote. */
  repo: string | null
  timeoutMs: number
}

const repoArgs = (repo: string | null): string[] => (repo === null ? [] : ['--repo', repo])

async function ask(args: string[], { cwd, timeoutMs }: BranchQueryOptions, maxBuffer?: number): Promise<string> {
  const { stdout } = await execFileAsync('gh', args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    ...(maxBuffer === undefined ? {} : { maxBuffer })
  })
  return stdout
}

/** The number, title and labels of the tasks under one label, open and closed, as JSON. */
export function queryBranchTasksByLabel(label: string, limit: number, options: BranchQueryOptions): Promise<string> {
  const args = ['issue', 'list', '--state', 'all', '--label', label, '--json', 'number,title,labels']
  return ask([...args, '--limit', String(limit), ...repoArgs(options.repo)], options, 8 * 1024 * 1024)
}

/** The number of one task, as JSON. */
export function queryBranchTaskNumber(issue: number, options: BranchQueryOptions): Promise<string> {
  return ask(['issue', 'view', String(issue), '--json', 'number', ...repoArgs(options.repo)], options)
}
