'use client'

import { StatisticsAnswerPage, StatisticsBoard } from '@vinaya/ui'
import {
  filtersFromParams,
  paramsFromFilters,
  type StatisticsAnswerDetail,
  type StatisticsAnswerId,
  type StatisticsFilters,
  type StatisticsLinks,
  type StatisticsPicture,
  type StatisticsReply
} from '@vinaya/statistics'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import type { StudioRoutes } from '@/lib/studio-routes'
import { taskPageHref, useStudioRoutes } from '@/ui/mission-control/links'

/**
 * Statistics on the real Log: the shared board and answer page, fed the finished picture Studio's server reads. The
 * filters live in the page address, so a reload or a shared link keeps them; the browser never counts anything. A
 * filter the address does not name is left to the server, which reads one repository and one process and says which
 * in the picture's filters; the links then carry them. A demo page reads the demo Log the same way, at the demo's
 * route, and links under the demo's pages.
 */

/** How to connect a workflow to the Log, for the empty state. */
const CONNECT_HREF = 'https://vinaya.attalabs.dev/docs/start'

function queryOf(filters: StatisticsFilters, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ ...paramsFromFilters(filters), ...extra }).toString()
  return query ? `?${query}` : ''
}

function linksFor(filters: StatisticsFilters, routes: StudioRoutes): StatisticsLinks {
  const board = `${routes.pages}/statistics`
  return {
    answerHref: (id) => `${board}/${id}${queryOf(filters)}`,
    boardHref: `${board}${queryOf(filters)}`,
    runHref: (run) => (run.taskNumber === null ? null : taskPageHref(run.repository, run.taskNumber, routes)),
    connectHref: CONNECT_HREF
  }
}

/** The filters the page address names, and the query that asks the server for exactly those, nothing assumed. */
function useFilters(): { filters: StatisticsFilters; named: Record<string, string> } {
  const params = useSearchParams()
  return useMemo(() => {
    const named: Record<string, string> = {}
    for (const key of ['repository', 'period', 'process', 'project']) {
      const value = params.get(key)
      if (value) named[key] = value
    }
    return { filters: filtersFromParams(named), named }
  }, [params])
}

type Read<T> = { state: 'reading' } | { state: 'read'; value: T } | { state: 'failed'; message: string }

/** Reads the Statistics route for the `named` filters (and one answer, when named); a newer read replaces an older one. */
function useStatistics(
  route: string,
  named: Record<string, string>,
  answer: StatisticsAnswerId | null
): Read<StatisticsReply> {
  const [read, setRead] = useState<Read<StatisticsReply>>({ state: 'reading' })
  const search = new URLSearchParams({ ...named, ...(answer ? { answer } : {}) }).toString()
  const query = search ? `?${search}` : ''
  useEffect(() => {
    const controller = new AbortController()
    setRead({ state: 'reading' })
    fetch(`${route}${query}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Studio answered ${response.status}`)
        setRead({ state: 'read', value: (await response.json()) as StatisticsReply })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setRead({ state: 'failed', message: error instanceof Error ? error.message : 'the read failed' })
      })
    return () => controller.abort()
  }, [route, query])
  return read
}

/** A read that failed, as the board's gap: the source is named, and no figure is drawn. */
function failedPicture(filters: StatisticsFilters, message: string): StatisticsPicture {
  return {
    kind: 'empty',
    filters,
    processRuns: null,
    gap: {
      title: 'Statistics not read.',
      text: 'Studio could not read the Log for these answers.',
      sources: [{ name: 'Studio server', reached: false, detail: message }]
    }
  }
}

/** The Statistics board on the real Log. */
export function LiveStatisticsBoard() {
  const { filters, named } = useFilters()
  const router = useRouter()
  const pathname = usePathname()
  const routes = useStudioRoutes()
  const read = useStatistics(routes.statistics, named, null)
  const picture: StatisticsPicture =
    read.state === 'reading'
      ? { kind: 'reading', filters, progress: null }
      : read.state === 'failed'
        ? failedPicture(filters, read.message)
        : read.value.kind === 'picture'
          ? read.value.picture
          : failedPicture(filters, 'Studio answered something other than a picture')
  return (
    <StatisticsBoard
      picture={picture}
      links={linksFor(picture.filters, routes)}
      processChips={false}
      onFiltersChange={(next) => router.replace(`${pathname}${queryOf(next)}`, { scroll: false })}
    />
  )
}

/** One answer opened, on the real Log. */
export function LiveStatisticsAnswer({ id }: { id: StatisticsAnswerId }) {
  const { filters, named } = useFilters()
  const routes = useStudioRoutes()
  const read = useStatistics(routes.statistics, named, id)
  const links = linksFor(filters, routes)
  const detail: StatisticsAnswerDetail | null =
    read.state === 'read' && read.value.kind === 'detail' ? read.value.detail : null
  if (read.state === 'read' && detail !== null) return <StatisticsAnswerPage detail={detail} links={links} />
  const picture: StatisticsPicture =
    read.state === 'reading'
      ? { kind: 'reading', filters, progress: null }
      : read.state === 'failed'
        ? failedPicture(filters, read.message)
        : { kind: 'empty', filters, processRuns: null, gap: null }
  return <StatisticsBoard picture={picture} links={links} processChips={false} />
}
