'use client'

import {
  filtersFromParams,
  paramsFromFilters,
  paramsFromShown,
  shownFromParams,
  type StatisticsAnswerId,
  type StatisticsFilters,
  type StatisticsLinks,
  type StatisticsPicture,
  type StatisticsReply,
  type StatisticsShown
} from '@vinaya/statistics'
import { KeepPlace, StatePanel, StatisticsAnswerPage, StatisticsAnswerTable, StatisticsBoard } from '@vinaya/ui'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LIVE_STATISTICS_ROUTE, type LiveFailure, statisticsSinceText } from '@/lib/live/wire'
import { useLive } from './live-picture'

/* Statistics on the live Log: the shared board and answer page, fed the finished picture this site's server reads. The
   project lives in the page address and the period is fixed; the browser never counts anything. */

const BOARD = '/live/statistics'
/** The pause before asking again while the server is still reading the Log. The server itself waits before it answers. */
const READING_AGAIN_MS = 1_000

/** The address's query. Of the filters only the project is a visitor's choice; `shown` adds how the page is laid out. */
function queryOf({ project }: StatisticsFilters, shown?: StatisticsShown): string {
  const query = new URLSearchParams({
    ...paramsFromFilters({ ...filtersFromParams({}), project }),
    ...(shown ? paramsFromShown(shown) : {})
  }).toString()
  return query ? `?${query}` : ''
}

type Read = { state: 'reading' } | { state: 'read'; reply: StatisticsReply } | { state: 'failed'; failure: LiveFailure }

async function ask(address: string, signal: AbortSignal): Promise<Read> {
  const response = await fetch(address, { signal })
  if (response.ok) return { state: 'read', reply: (await response.json()) as StatisticsReply }
  const text = await response.text()
  return { state: 'failed', failure: text.includes('"not-configured"') ? 'not-configured' : 'unreachable' }
}

const stillReading = (read: Read) =>
  read.state === 'read' && read.reply.kind === 'picture' && read.reply.picture.kind === 'reading'

/**
 * Reads `address`, and again while the server says it is still reading the Log. `retry` reads once more: what was read
 * before stays until the answer comes, and `retrying` says so.
 */
function useReply(address: string): { read: Read; retry: () => void; retrying: boolean } {
  const [read, setRead] = useState<Read>({ state: 'reading' })
  const [attempt, setAttempt] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const made = useRef(attempt)
  const retry = useCallback(() => {
    setRetrying(true)
    setAttempt((count) => count + 1)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    if (made.current === attempt) {
      setRead({ state: 'reading' })
      setRetrying(false)
    }
    made.current = attempt
    const next = async () => {
      const answer = await ask(address, controller.signal).catch(
        (): Read => ({ state: 'failed', failure: 'unreachable' })
      )
      if (controller.signal.aborted) return
      setRead(answer)
      setRetrying(false)
      if (stillReading(answer)) timer = setTimeout(next, READING_AGAIN_MS)
    }
    void next()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [address, attempt])
  return { read, retry, retrying }
}

const FAILED: Record<LiveFailure, string> = {
  unreachable: 'cannot be read right now',
  'not-configured': 'this copy of the site has no access to it'
}

/** The picture of a read that brought none: its one source not reached, which the board never shows as an empty Log. */
function pictureWithout(read: Exclude<Read, { state: 'read' }>, filters: StatisticsFilters): StatisticsPicture {
  if (read.state === 'reading') return { kind: 'reading', filters, progress: null }
  return {
    kind: 'empty',
    filters,
    processRuns: null,
    gap: {
      title: 'Statistics not read.',
      text: "Vinaya's Log could not be read for these answers.",
      sources: [{ name: "Vinaya's Log", reached: false, detail: FAILED[read.failure] }]
    }
  }
}

/** The table of the answer picked in the list, read as an opened answer is. */
function PickedTable({ id, query }: { id: StatisticsAnswerId; query: string }) {
  const { read } = useReply(`${LIVE_STATISTICS_ROUTE}${query ? `${query}&` : '?'}answer=${id}`)
  if (read.state === 'reading') return <StatePanel size='line' state='loading' title='Reading this answer.' />
  return read.state === 'read' && read.reply.kind === 'detail' && read.reply.detail !== null ? (
    <StatisticsAnswerTable key={id} detail={read.reply.detail} />
  ) : null
}

/** The Statistics board or, with `answer`, that answer opened; the board says why when no run stands behind an answer. */
export function LiveStatistics({ answer }: { answer?: StatisticsAnswerId }) {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const live = useLive().picture
  const filters = useMemo(() => filtersFromParams({ period: 'all', project: params.get('project') }), [params])
  const shown = useMemo(() => shownFromParams((name) => params.get(name)), [params])
  const query = queryOf(filters)
  const kept = queryOf(filters, shown)
  const asked = answer ? `${query ? `${query}&` : '?'}answer=${answer}` : query
  const { read, retry, retrying } = useReply(`${LIVE_STATISTICS_ROUTE}${asked}`)

  const links: StatisticsLinks = useMemo(() => {
    // Only a task the live picture holds has a page here; an older run is named without a link.
    const held = new Set([...(live?.repository.tasks ?? []), ...(live?.finished ?? [])].map(({ task }) => task))
    return {
      answerHref: (id) => `${BOARD}/${id}${kept}`,
      boardHref: `${BOARD}${kept}`,
      runHref: ({ taskNumber }) => (taskNumber !== null && held.has(taskNumber) ? `/live/task/${taskNumber}` : null),
      connectHref: '/docs/start'
    }
  }, [live, kept])

  const onRetry = read.state === 'failed' && read.failure === 'not-configured' ? undefined : retry
  return (
    <KeepPlace pending={retrying}>
      {read.state === 'read' && read.reply.kind === 'detail' && read.reply.detail !== null ? (
        <StatisticsAnswerPage
          detail={read.reply.detail}
          links={links}
          period={statisticsSinceText(Date.now())}
          onRetry={onRetry}
          retrying={retrying}
        />
      ) : (
        <StatisticsBoard
          picture={
            read.state === 'read' && read.reply.kind === 'picture'
              ? read.reply.picture
              : pictureWithout(read.state === 'read' ? { state: 'failed', failure: 'unreachable' } : read, filters)
          }
          links={links}
          processChips={false}
          fixedPeriod={statisticsSinceText(Date.now())}
          onRetry={onRetry}
          retrying={retrying}
          onFiltersChange={(next) => router.replace(`${pathname}${queryOf(next, shown)}`, { scroll: false })}
          shown={shown}
          onShownChange={(next) => router.replace(`${pathname}${queryOf(filters, next)}`, { scroll: false })}
          renderPicked={(id) => <PickedTable id={id} query={query} />}
        />
      )}
    </KeepPlace>
  )
}
