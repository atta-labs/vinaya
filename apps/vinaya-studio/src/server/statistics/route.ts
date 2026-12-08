import type { ServerResponse } from 'node:http'
import { filtersFromParams, isStatisticsAnswerId, type StatisticsReply } from '@vinaya/statistics'
import type { RouteHandler } from '../host.ts'
import { presentStatisticsDetail, presentStatisticsPicture } from './present.ts'
import type { StatisticsService } from './service.ts'

/**
 * The Statistics route: reads the chosen repository's runs through the shared service and answers the finished
 * picture, or one answer opened. The host's session, Host and Origin checks run before it. Only `GET` is answered; an
 * unknown repository or answer is not found.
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
    const filters = filtersFromParams({
      repository: query.get('repository'),
      period: query.get('period'),
      process: query.get('process')
    })
    const answer = query.get('answer')
    if (answer !== null && !isStatisticsAnswerId(answer)) {
      answerJson(res, 404, { error: 'no such answer' })
      return
    }
    const read = service === null ? null : await service.read(filters.repository)
    if (read === null) {
      answerJson(res, 404, { error: 'no such repository in this launch' })
      return
    }
    const at = now()
    const sources = { repositoryOf: read.repositoryOf, sources: read.sources }
    const reply: StatisticsReply =
      answer === null
        ? { kind: 'picture', picture: presentStatisticsPicture(read.summaries, filters, at, sources) }
        : { kind: 'detail', detail: presentStatisticsDetail(answer, read.summaries, filters, at, sources) }
    answerJson(res, 200, reply)
  }
}
