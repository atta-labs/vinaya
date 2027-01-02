/**
 * What is done to a task on GitHub Issues that the tracker contract does not hold: a person's own `gh issue`
 * options when a task is written, and removing a trial task with its label. Both stay `gh` commands.
 */

import { execFileSync } from 'node:child_process'

/**
 * Creates or edits a task with the options a person typed, passed on as they are, so none is dropped. Returns what
 * `gh` printed, and throws when it fails. The caller runs its own checks first.
 */
export function writeTaskByCommand(command: 'create' | 'edit', args: readonly string[]): string {
  return execFileSync('gh', ['issue', command, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

/** Runs one `gh` command through the caller, which chooses the environment. */
type CommandRunner<T> = (args: string[]) => T

/** Deletes one task of the named repository. */
export function removeTask<T>(repository: string, ref: string, run: CommandRunner<T>): T {
  return run(['issue', 'delete', ref, '-R', repository, '--yes'])
}

/** Deletes one label of the named repository. */
export function removeLabel<T>(repository: string, name: string, run: CommandRunner<T>): T {
  return run(['label', 'delete', name, '-R', repository, '--yes'])
}
