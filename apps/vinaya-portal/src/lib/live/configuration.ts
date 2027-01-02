import type { ConfigurationAnswer } from '@vinaya/configuration'
import { createGitHubConfigReader, readingsOf, type SourceDeps } from '@vinaya/configuration/reading'
import { LIVE_REPOSITORY } from './wire'

/* The configuration of Vinaya's own repository, from the public file on its default branch. */

const NOT_READ = 'The configuration file could not be read on GitHub.'

export function createLiveConfiguration(deps: SourceDeps = {}) {
  const read = createGitHubConfigReader(deps)
  return async (): Promise<ConfigurationAnswer> => {
    const team = await read(LIVE_REPOSITORY)
    if (team === null) return { state: 'not-read', reason: NOT_READ }
    return { state: 'read', source: 'github', ...readingsOf(team, { mode: 'public', own: null, logKeys: false }) }
  }
}
