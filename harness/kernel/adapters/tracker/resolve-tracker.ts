import { createGitHubTracker, type GitHubTrackerOptions } from './github-issues/github-tracker'
import type { Tracker } from './tracker'

export type ResolveTrackerOptions = Omit<GitHubTrackerOptions, 'repository'>

/**
 * The tracker for one repository, written `owner/name`. Today that is always
 * the GitHub Issues tracker; choosing another tracker belongs to later
 * configuration work, and this takes no setting to choose one. Each call
 * returns its own tracker, and every request it makes names its own repository.
 */
export function resolveTracker(repository: string, options: ResolveTrackerOptions = {}): Tracker {
  return createGitHubTracker({ ...options, repository })
}
