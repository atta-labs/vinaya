import type { ConfigurationAnswer } from '@vinaya/configuration'
import { createGitHubConfigReader, readingsOf, type SourceDeps } from '@vinaya/configuration/reading'
import { READ_TOKEN_VARIABLE } from './log-reading'
import { LIVE_REPOSITORY } from './wire'

/* The configuration of Vinaya's own repository, from the public file on its default branch. */

const NOT_READ = 'The configuration file could not be read on GitHub.'

export function createLiveConfiguration(deps: SourceDeps & { env: Record<string, string | undefined> }) {
  const read = createGitHubConfigReader(deps)
  return async (): Promise<ConfigurationAnswer> => {
    const config = await read(LIVE_REPOSITORY)
    if (config === null) return { state: 'not-read', reason: NOT_READ }
    const logKeys = Boolean(deps.env[READ_TOKEN_VARIABLE])
    return { state: 'read', source: 'github', ...readingsOf(config, { mode: 'public', local: null, logKeys }) }
  }
}
