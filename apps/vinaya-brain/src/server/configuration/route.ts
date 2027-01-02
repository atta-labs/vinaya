import type { ServerResponse } from 'node:http'
import type { ConfigurationAnswer } from '@vinaya/configuration'
import { readingsOf, type SourceDeps } from '@vinaya/configuration/reading'
import { credentialVarNames } from '@vinaya/mission-control-reading'
import { filtersFromParams } from '@vinaya/statistics'
import { chosenRepository } from '../../lib/scope.ts'
import type { RouteHandler } from '../host.ts'
import { type BrainRepository, repositoryWireId } from '../repositories.ts'
import { createTeamConfigReader, readOwnFile } from './source.ts'

/**
 * The Configuration screen's route. It only reads: `GET` and `HEAD`. The answer never holds a header, an environment
 * value, a folder of this computer or an error's text; a failed read is one fixed sentence.
 */

export type ConfigurationRouteDeps = SourceDeps & {
  repositories: readonly BrainRepository[]
  mode: 'laptop' | 'team'
  env?: Record<string, string | undefined>
}

const LOG_KEY_NAMES = ['VINAYA_LOG_TOKEN', 'VINAYA_LOG_READ_TOKEN']
const NOT_READ = 'The configuration file could not be read, on GitHub or in the project folder.'

function answerJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

export function createConfigurationRoute(deps: ConfigurationRouteDeps): RouteHandler {
  const teamConfig = createTeamConfigReader(deps)
  const env = deps.env ?? process.env
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET')
      answerJson(res, 405, { error: 'only GET is answered' })
      return
    }
    const query = new URL(req.url ?? '/', 'http://brain.invalid').searchParams
    const named = filtersFromParams({ repository: query.get('repository') })
    const id = chosenRepository(
      deps.repositories.map(repositoryWireId).filter((wireId) => wireId !== null),
      named.repository
    )
    const repository = deps.repositories.find((r) => repositoryWireId(r) === id)
    if (id === null || repository === undefined) {
      answerJson(res, 404, { error: 'no repository in this launch' })
      return
    }
    const team = await teamConfig(repository)
    if (team === null) {
      const answer: ConfigurationAnswer = { state: 'not-read', reason: NOT_READ }
      answerJson(res, 200, answer)
      return
    }
    const headers = ['logs.headers', 'logs.readHeaders', 'logs.otlp.headers'].map(
      (name) => team.team.settings.get(name) as Record<string, string> | undefined
    )
    const keyNames = [...LOG_KEY_NAMES, ...headers.flatMap((each) => credentialVarNames(each ?? {}))]
    // a folder's own file stands in for the team's here too: its locks count as every other value of it does
    const own = deps.mode === 'laptop' ? readOwnFile(repository.root, team.team) : null
    const answer: ConfigurationAnswer = {
      state: 'read',
      source: team.source,
      ...(own &&
        (own.refused || own.strict || own.ignored > 0) && {
          ownFile: { refused: own.refused, strict: own.strict, ignored: own.ignored }
        }),
      ...readingsOf(team.team, {
        mode: deps.mode,
        own: own?.values ?? null,
        logKeys: keyNames.some((name) => Boolean(env[name]))
      })
    }
    answerJson(res, 200, answer)
  }
}
