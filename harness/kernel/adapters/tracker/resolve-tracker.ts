import type { ForgeRunner } from '@harness/kernel/adapters/code-host/github/forge-read'
import { createGitHubTracker } from './github-issues/github-tracker'
import type { Tracker } from './tracker'

export type ResolveTrackerOptions = {
  /** Runs `gh`; tests pass a scripted one. Defaults to the real `gh`. */
  runner?: ForgeRunner
  /** The environment the CI snapshot rule reads. Defaults to the process's own. */
  env?: NodeJS.ProcessEnv
}

/**
 * The tracker for one repository, written `owner/name`. Today that is always
 * the GitHub Issues tracker; choosing another tracker belongs to later
 * configuration work, and this takes no setting to choose one. Each call
 * returns its own tracker, and every request it makes names its own repository.
 */
export function resolveTracker(repository: string, options: ResolveTrackerOptions = {}): Tracker {
  return createGitHubTracker({ repository, runner: options.runner, env: options.env })
}
