import type { ServerResponse } from 'node:http'
import { filtersFromParams, isStatisticsAnswerId, isStatisticsProcess, type StatisticsReply } from '@vinaya/statistics'
import { chosenRepository, chosenWorkflow } from '../../lib/scope.ts'
import type { RouteHandler } from '../host.ts'
import { presentStatisticsDetail, presentStatisticsPicture } from './present.ts'
import type { StatisticsService } from './service.ts'

/**
 * The Statistics route: reads one repository's runs through the shared service and answers the finished picture of one
 * process, or one answer opened. Repositories and processes are never mixed: with no repository named it reads the
 * launch's first by `owner/repo`, and with no process named Vinaya strict, the same rules the header's scope menu
 * follows; the picture's filters say which. A repository the launch does not have reads the first too, as the header
 * shows it. The host's session, Host and Origin checks run before it. Only `GET` is answered; an unknown answer is not
 * found, and so is any read when the launch has no repository.
 */

function answerJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

export function createStatisticsRoute(service: StatisticsService | null, now: () => number): RouteHandler {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET')
      answerJson(res, 405, { error: 'only GET is answered' })
      return
    }
    const query = new URL(req.url ?? '/', 'http://studio.invalid').searchParams
    const named = filtersFromParams({ repository: query.get('repository'), period: query.get('period') })
    const process = query.get('process')
    const project = query.get('project')
    const answer = query.get('answer')
    if (answer !== null && !isStatisticsAnswerId(answer)) {
      answerJson(res, 404, { error: 'no such answer' })
      return
    }
    const repositories = service?.repositories() ?? []
    // The same rule the header follows: a repository this launch does not have falls back to the first, so the page
    // and the header always name the repository the figures are from.
    const repository = chosenRepository(repositories, named.repository)
    const read = service === null || repository === null ? null : await service.read(repository)
    if (read === null) {
      answerJson(res, 404, { error: 'no repository in this launch' })
      return
    }
    const at = now()
    const filters = {
      ...named,
      repository,
      process: chosenWorkflow(isStatisticsProcess(process) ? process : null),
      ...(project ? { project } : {})
    }
    const sources = { repositoryOf: read.repositoryOf, registry: read.registry, sources: read.sources }
    const reply: StatisticsReply =
      answer === null
        ? { kind: 'picture', picture: presentStatisticsPicture(read.summaries, filters, at, sources) }
        : { kind: 'detail', detail: presentStatisticsDetail(answer, read.summaries, filters, at, sources) }
    answerJson(res, 200, reply)
  }
}
