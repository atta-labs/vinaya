import { DEFAULT_THRESHOLDS } from '@harness/kernel/telemetry/findings/findings'
import { statusWords } from '@harness/kernel/telemetry/findings/status'
import type { FindingsAnswer, StatisticsAnswerId, StatisticsFilters, StatisticsReply } from '@vinaya/statistics'
import {
  createLogRuns,
  findingsOfRuns,
  type FindingsOfRuns,
  type LogRuns,
  presentStatisticsDetail,
  presentStatisticsPicture,
  type Remember,
  type RunsFetch,
  type StatisticsReadSources
} from '@vinaya/statistics-reading'
import { LOG_SERVER_VARIABLE, READ_TOKEN_VARIABLE, recordsBase } from './log-reading'
import { sinceText } from './standing'
import { LIVE_REPOSITORY_ID, type LiveFailure, type LiveFindingsPeriod, statisticsSinceMs } from './wire'

/* The live page's Statistics: every run of the one repository's Log in the period `statisticsSinceMs` gives, summarized once per server instance and answered
   with the Brain's own translation. The first read can take over a minute, so a request waits a bounded time and
   is then told how far the reading has come; it is never handed figures from half the runs. It keeps no timer and
   writes no file. The repository, its records route and the workflow are fixed on this server. */

/** Figures read less than this long ago are served as they are, and the Log is not read again. */
export const STATISTICS_FRESH_MS = 60_000
/** Older figures are still served at once while the Log is read again; past this age a request waits for new ones. */
export const STATISTICS_OLD_MS = 5 * 60_000
/** The least time between two tries while the Log cannot be read. */
const RETRY_MS = 3_000
/** The longest one request waits for the reading, which goes on for the next one. */
const STATISTICS_WAIT_MS = 20_000
/** Before any figures, a request waits this long only, so the page can say how far the reading is. */
const FIRST_WAIT_MS = 3_000

/** What a request may choose. Mission Control and the header show one workflow here, so these figures are of that one. */
export type LiveStatisticsQuery = {
  project: string | null
  answer: StatisticsAnswerId | null
}

export type LiveStatistics = {
  /** The board's picture, or one answer opened; the picture too when the answer has no run behind it or is not read yet. */
  read(query: LiveStatisticsQuery): Promise<LiveStatisticsReply | LiveFailure>
  /** What happens again in those runs; `'reading'` until every run is read once, never an empty answer. */
  findings(period: LiveFindingsPeriod): Promise<{ answer: FindingsAnswer; settled: boolean } | 'reading' | LiveFailure>
  /** Resolves once the reading under way, if any, has ended. */
  settled(): Promise<void>
}

/** `settled` says whether the figures are whole and fresh, so that everyone may be served the same answer for a while. */
export type LiveStatisticsReply = { reply: StatisticsReply; settled: boolean }

/** A whole reply as one instance served it, and when its runs were read. */
export type KeptReply = { at: number; reply: StatisticsReply }

/**
 * Where the last whole figures are kept for instances that have read nothing yet: a new one serves them at once, with
 * their age, while its own reading goes on. A failure to load or save only means the reader waits for the reading.
 */
export type Keep = {
  load(key: string, now: number): Promise<KeptReply | null>
  save(key: string, now: number, kept: KeptReply): Promise<void>
}

/** The kept reply with its age said on the picture, so old figures are never read as new. */
function aged({ at, reply }: KeptReply, now: number): StatisticsReply {
  if (reply.kind !== 'picture' || reply.picture.kind !== 'answers') return reply
  const { footLine } = reply.picture
  const age = `Read ${sinceText(now, at)} ago; newer runs are being read.`
  return { kind: 'picture', picture: { ...reply.picture, footLine: footLine ? `${footLine} ${age}` : age } }
}

export type LiveStatisticsOptions = {
  keep?: Keep
  env: Record<string, string | undefined>
  fetchImpl: RunsFetch
  remember?: Remember
  clock?: () => number
  waitMs?: number
}

/**
 * The answer a visitor gets. Stored proposals are files of the machine that investigated, which this server does not
 * have: no finding has a status or a proposal here.
 */
export function publicFindings(computed: FindingsOfRuns, readAt: number, failed: boolean): FindingsAnswer {
  return {
    repository: LIVE_REPOSITORY_ID,
    readAt: new Date(readAt).toISOString(),
    ...computed,
    findings: computed.findings.map((finding) => ({
      ...finding,
      status: null,
      statusWords: statusWords(null, true),
      proposals: []
    })),
    sources: [
      failed
        ? { source: 'log-server', state: 'not-read', reason: 'not reached' }
        : { source: 'log-server', state: 'read' }
    ],
    unreadableProposals: null
  }
}

export function createLiveStatistics({
  env,
  fetchImpl,
  remember,
  keep,
  clock = Date.now,
  waitMs = STATISTICS_WAIT_MS
}: LiveStatisticsOptions): LiveStatistics {
  let runs: LogRuns | null = null
  /** When every run was last read; 0 before the first time. */
  let readAt = 0
  let triedAt = Number.NEGATIVE_INFINITY
  let failed = false
  let busy: Promise<void> | null = null

  function open(token: string): LogRuns {
    return createLogRuns({
      recordsUrl: `${recordsBase(env[LOG_SERVER_VARIABLE])}/records`,
      headers: { authorization: `Bearer ${token}` },
      fetchImpl,
      sinceMs: () => statisticsSinceMs(clock()),
      ...(remember ? { remember } : {})
    })
  }

  async function follow(reading: LogRuns): Promise<void> {
    try {
      await reading.refresh()
      readAt = clock()
      failed = false
    } catch {
      // The upstream's words name this server's settings; a visitor is told only that the Log was not reached.
      failed = true
    } finally {
      triedAt = clock()
      busy = null
    }
  }

  async function wait(patienceMs: number): Promise<void> {
    if (busy === null) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const patience = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, patienceMs)
    })
    await Promise.race([busy, patience])
    clearTimeout(timer)
  }

  function sources(now: number): StatisticsReadSources {
    const kept = { name: 'Runs already read', reached: true, detail: `read ${sinceText(now, readAt)} ago` }
    return {
      repositoryOf: () => LIVE_REPOSITORY_ID,
      // The project registry is a file of a checkout, which this server does not have: a run is counted under the
      // projects it recorded itself, and one that recorded none is in "All projects" alone.
      registry: [],
      merges: runs?.merges() ?? [],
      sources: failed ? [kept, { name: 'Log server', reached: false, detail: 'not reached' }] : [kept]
    }
  }

  const answered = new Map<LiveFindingsPeriod, { readAt: number; failed: boolean; answer: FindingsAnswer }>()

  /** The runs, with a new reading started when the last one is old enough; `null` without the read credential. */
  function current(): LogRuns | null {
    const token = env[READ_TOKEN_VARIABLE]
    if (!token) return null
    runs ??= open(token)
    if (busy === null && clock() - triedAt >= (failed ? RETRY_MS : STATISTICS_FRESH_MS)) busy = follow(runs)
    return runs
  }

  return {
    async findings(period) {
      const reading = current()
      if (reading === null) return 'not-configured'
      if (readAt === 0 || clock() - readAt >= STATISTICS_OLD_MS) await wait(waitMs)
      if (readAt === 0) return busy === null ? 'unreachable' : 'reading'
      // Anyone may ask, so one reading's figures are worked out once a period and not once a request.
      let made = answered.get(period)
      if (made === undefined || made.readAt !== readAt || made.failed !== failed) {
        const answer = publicFindings(findingsOfRuns(reading.summaries(), period, DEFAULT_THRESHOLDS), readAt, failed)
        made = { readAt, failed, answer }
        answered.set(period, made)
      }
      const { answer } = made
      return { answer, settled: !failed && busy === null }
    },
    async read({ project, answer }) {
      const reading = current()
      if (reading === null) return 'not-configured'
      // A project is any name a visitor writes, so only the board and its known answers are kept: a bounded set of keys.
      const key = project === null ? (answer ?? '') : null
      if (readAt === 0 && keep && key !== null) {
        const kept = await keep.load(key, clock()).catch(() => null)
        if (kept) return { reply: aged(kept, clock()), settled: false }
      }
      if (readAt === 0) await wait(Math.min(waitMs, FIRST_WAIT_MS))
      else if (clock() - readAt >= STATISTICS_OLD_MS) await wait(waitMs)
      const filters: StatisticsFilters = {
        repository: LIVE_REPOSITORY_ID,
        // Every run the reading gives, which holds none from before the period starts.
        period: 'all',
        process: 'vinaya-strict',
        ...(project ? { project } : {})
      }
      if (readAt === 0) {
        if (busy === null) return 'unreachable'
        const reach = reading.reach()
        const since = new Date(statisticsSinceMs(clock())).toISOString()
        const picture = {
          kind: 'reading',
          filters,
          progress: reading.progress(),
          ...(reach ? { log: { ...reach, since } } : {})
        } as const
        return { reply: { kind: 'picture', picture }, settled: false }
      }
      const now = clock()
      const read = [reading.summaries(), filters, now, sources(now)] as const
      const detail = answer === null ? null : presentStatisticsDetail(answer, ...read)
      const reply: StatisticsReply =
        detail === null ? { kind: 'picture', picture: presentStatisticsPicture(...read) } : { kind: 'detail', detail }
      if (!failed && key !== null) await keep?.save(key, now, { at: readAt, reply }).catch(() => {})
      return { reply, settled: !failed && busy === null }
    },
    settled: async () => {
      await busy
    }
  }
}
