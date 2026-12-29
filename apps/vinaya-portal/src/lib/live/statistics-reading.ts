import { DEFAULT_THRESHOLDS } from '@harness/kernel/telemetry/findings/findings'
import { statusWords } from '@harness/kernel/telemetry/findings/status'
import {
  type FindingsAnswer,
  STATISTICS_ANSWER_IDS,
  type StatisticsAnswerId,
  type StatisticsFilters,
  type StatisticsReply
} from '@vinaya/statistics'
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
import {
  LIVE_FINDINGS_PERIODS,
  LIVE_REPOSITORY_ID,
  type LiveFailure,
  type LiveFindingsPeriod,
  statisticsSinceMs
} from './wire'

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
  /** Resolves after the reading under way and its writes. */
  settled(): Promise<void>
}

/** `settled` says whether the figures are whole and fresh, so that everyone may be served the same answer for a while. */
export type LiveStatisticsReply = { reply: StatisticsReply; settled: boolean }

/** A whole answer and when its runs were read. Each board, detail or period has its own cache entry. */
export type KeptReply = { at: number } & ({ reply: StatisticsReply } | { findings: FindingsAnswer })
export const KEPT_MS = 24 * 60 * 60_000

type WholeReading = {
  at: number
  summaries: ReturnType<LogRuns['summaries']>
  merges: ReturnType<LogRuns['merges']>
  findings: Map<LiveFindingsPeriod, FindingsAnswer>
}

/**
 * Where the last whole figures are kept for instances that have read nothing yet: a new one serves them at once, with
 * their age, while its own reading goes on. A failure to load or save only means the reader waits for the reading.
 */
export type Keep = {
  load(key: string, now: number): Promise<KeptReply | null>
  save(key: string, now: number, kept: KeptReply): Promise<void>
}

/** The kept reply with its age said on the picture, so old figures are never read as new. */
function aged(reply: StatisticsReply, at: number, now: number): StatisticsReply {
  const age = `Read ${sinceText(now, at)} ago; newer runs are being read.`
  const after = (words: string | undefined) => (words ? `${words} ${age}` : age)
  if (reply.kind === 'detail') {
    const { detail } = reply
    return detail === null ? reply : { kind: 'detail', detail: { ...detail, footnote: after(detail.footnote) } }
  }
  if (reply.picture.kind !== 'answers') return reply
  return { kind: 'picture', picture: { ...reply.picture, footLine: after(reply.picture.footLine) } }
}

/** A kept empty board has no words for its age, so it is not served: the visitor is told the Log is being read. */
function canSayAge(reply: StatisticsReply): boolean {
  return reply.kind !== 'picture' || reply.picture.kind === 'answers'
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
export function publicFindings(computed: FindingsOfRuns, readAt: number): FindingsAnswer {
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
    sources: [{ source: 'log-server', state: 'read' }],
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
  let whole: WholeReading | null = null
  let triedAt = Number.NEGATIVE_INFINITY
  let failed = false
  let busy: Promise<void> | null = null
  let keeping: Promise<void> | null = null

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
      const at = clock()
      whole = { at, summaries: reading.summaries(), merges: reading.merges(), findings: new Map() }
      failed = false
      keeping = saveWhole(whole).catch(() => {})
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

  function sourcesFor(reading: WholeReading, now: number): StatisticsReadSources {
    const held = { name: 'Runs already read', reached: true, detail: `read ${sinceText(now, reading.at)} ago` }
    return {
      repositoryOf: () => LIVE_REPOSITORY_ID,
      // The project registry is a file of a checkout, which this server does not have: a run is counted under the
      // projects it recorded itself, and one that recorded none is in "All projects" alone.
      registry: [],
      merges: reading.merges,
      sources: failed ? [held, { name: 'Log server', reached: false, detail: 'not reached' }] : [held]
    }
  }

  function filtersOf(project: string | null): StatisticsFilters {
    return { repository: LIVE_REPOSITORY_ID, period: 'all', process: 'vinaya-strict', ...(project ? { project } : {}) }
  }

  function findingsKey(period: LiveFindingsPeriod): string {
    return `findings:${period}`
  }

  function findingsFor(reading: WholeReading, period: LiveFindingsPeriod): FindingsAnswer {
    let answer = reading.findings.get(period)
    if (answer === undefined) {
      answer = publicFindings(findingsOfRuns(reading.summaries, period, DEFAULT_THRESHOLDS), reading.at)
      reading.findings.set(period, answer)
    }
    return answer
  }

  async function saveWhole(reading: WholeReading): Promise<void> {
    if (!keep) return
    const { at } = reading
    const read = [reading.summaries, filtersOf(null), at, sourcesFor(reading, at)] as const
    const board = { kind: 'picture', picture: presentStatisticsPicture(...read) } as const
    // A cache failure (including an oversized answer) must not affect this reading or the other saved answers.
    await Promise.allSettled([
      ...LIVE_FINDINGS_PERIODS.map(async (period) =>
        keep.save(findingsKey(period), at, { at, findings: findingsFor(reading, period) })
      ),
      ...[null, ...STATISTICS_ANSWER_IDS].map(async (answer) => {
        const detail =
          answer !== null && board.picture.kind === 'answers' ? presentStatisticsDetail(answer, ...read) : null
        await keep.save(answer ?? '', at, { at, reply: detail === null ? board : { kind: 'detail', detail } })
      })
    ])
  }

  async function load(key: string): Promise<KeptReply | null> {
    if (!keep || whole !== null) return null
    const entry = await keep.load(key, clock()).catch(() => null)
    return whole === null && entry && clock() - entry.at <= KEPT_MS ? entry : null
  }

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
      const kept = await load(findingsKey(period))
      if (kept && 'findings' in kept) return { answer: kept.findings, settled: false }
      if (whole === null || clock() - whole.at >= STATISTICS_OLD_MS) await wait(waitMs)
      if (whole === null) return busy === null ? 'unreachable' : 'reading'
      const last = findingsFor(whole, period)
      const answer: FindingsAnswer = failed
        ? { ...last, sources: [{ source: 'log-server', state: 'not-read', reason: 'not reached' }] }
        : last
      return { answer, settled: !failed && busy === null }
    },
    async read({ project, answer }) {
      const reading = current()
      if (reading === null) return 'not-configured'
      // A project is any name a visitor writes. The cache holds the all-projects board and its known answers.
      const kept = project === null ? await load(answer ?? '') : null
      if (kept && 'reply' in kept && canSayAge(kept.reply))
        return { reply: aged(kept.reply, kept.at, clock()), settled: false }
      if (whole === null) await wait(Math.min(waitMs, FIRST_WAIT_MS))
      else if (clock() - whole.at >= STATISTICS_OLD_MS) await wait(waitMs)
      if (whole === null) {
        if (busy === null) return 'unreachable'
        const reach = reading.reach()
        const since = new Date(statisticsSinceMs(clock())).toISOString()
        const picture = {
          kind: 'reading',
          filters: filtersOf(project),
          progress: reading.progress(),
          ...(reach ? { log: { ...reach, since } } : {})
        } as const
        return { reply: { kind: 'picture', picture }, settled: false }
      }
      const now = clock()
      const read = [whole.summaries, filtersOf(project), now, sourcesFor(whole, now)] as const
      const detail = answer === null ? null : presentStatisticsDetail(answer, ...read)
      const reply: StatisticsReply =
        detail === null ? { kind: 'picture', picture: presentStatisticsPicture(...read) } : { kind: 'detail', detail }
      return { reply, settled: !failed && busy === null }
    },
    settled: async () => {
      await busy
      await keeping
    }
  }
}
