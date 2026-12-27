'use client'

import {
  DEFAULT_STATISTICS_SHOWN,
  STATISTICS_PERIOD_LABELS,
  STATISTICS_TOPICS,
  type StatisticsAnswerId,
  type StatisticsFilters,
  type StatisticsLinks,
  type StatisticsPicture,
  type StatisticsShown
} from '@vinaya/statistics'
import { type ReactNode, useState } from 'react'
import { ReadingLog } from '../brain/reading-log'
import { FrameSurface, Text } from '../components'
import { countText } from '../lib/format'
import { StatisticsAbout } from './about'
import { StatisticsHead } from './head'
import {
  StatisticsEmpty,
  StatisticsFailed,
  StatisticsGapNotice,
  StatisticsPartlyRead,
  statisticsBoardState
} from './states'
import {
  StatisticsLine,
  StatisticsList,
  StatisticsNotRecorded,
  StatisticsOverview,
  StatisticsVibeOverview
} from './views'

/** The line under every Statistics screen: answers describe, they never claim a cause. */
const STATISTICS_DESCRIBE_ONLY = 'Answers describe what the Log recorded; they never say one choice caused another.'

/** What was read, in one line: `281 runs since 0.49.0, 12 December 2026`. */
function summaryOf(picture: StatisticsPicture, shown: StatisticsShown, fixedPeriod?: string): string | null {
  if (picture.kind !== 'answers') return null
  const period = fixedPeriod ?? STATISTICS_PERIOD_LABELS[picture.filters.period]
  const when = period.charAt(0).toLowerCase() + period.slice(1)
  if (shown.kind === 'vibe' && picture.vibe) return `${picture.vibe.coverage.split('.')[0]}, ${when}`
  const used = picture.coverage.used
  return `${countText(used)} ${used === 1 ? 'run' : 'runs'} ${when}`
}

/**
 * The Statistics board: its head with the views and filters, then the view chosen (a panel of cards per topic, the steps
 * of a run on one wire, or every question beside the picked answer), then what the figures rest on; or the state the
 * picture is in. It draws the picture it is passed and never reads one. `onFiltersChange` hears a filter that changes
 * what is read; `shown` and `onShownChange` let a page keep the layout in its address, and without them the board keeps
 * it itself. `onOpenAnswer` opens an answer in place instead of following its link, and `renderPicked` draws what a page
 * reads of the answer picked in the list.
 */
export function StatisticsBoard({
  picture,
  links,
  processChips = true,
  fixedPeriod,
  onFiltersChange,
  shown: given,
  onShownChange,
  onOpenAnswer,
  renderPicked,
  onRetry,
  retrying,
  asPicture
}: {
  picture: StatisticsPicture
  links: StatisticsLinks
  /** Whether the board offers its own process chips; Studio's header picks the process instead. */
  processChips?: boolean
  /** The period in words, for a page that offers no choice of one. */
  fixedPeriod?: string
  onFiltersChange?: (filters: StatisticsFilters) => void
  shown?: StatisticsShown
  onShownChange?: (shown: StatisticsShown) => void
  onOpenAnswer?: (id: StatisticsAnswerId) => void
  renderPicked?: (id: StatisticsAnswerId) => ReactNode
  /** Reads the Log again; offered wherever some or all of it was not read. */
  onRetry?: () => void
  /** It is being read again: what shows stays, with its button busy. */
  retrying?: boolean
  /** Draw the titles as plain text, so a board shown inside a page adds no heading to its outline. */
  asPicture?: boolean
}) {
  const [own, setOwn] = useState<StatisticsShown>(DEFAULT_STATISTICS_SHOWN)
  const vibe = picture.kind === 'answers' ? picture.vibe : undefined
  const asked = given ?? own
  // an address may name a kind this picture holds nothing of
  const shown: StatisticsShown = asked.kind === 'vibe' && !vibe ? { ...asked, kind: 'loop' } : asked
  const change = (next: StatisticsShown) => {
    setOwn(next)
    onShownChange?.(next)
  }
  const state = statisticsBoardState(picture)
  // the runs a picture counted are a figure only when its sources were read
  const processRuns =
    picture.kind === 'answers' || (picture.kind === 'empty' && state === 'empty') ? picture.processRuns : null
  const open = { links, onOpenAnswer, picture: asPicture }
  const onPick = (picked: string) => change({ ...shown, picked })
  // nothing read: no head, tab or filter stands over figures that are not there
  if (picture.kind === 'reading') {
    const { progress } = picture
    return (
      <div data-slot='statistics-board' data-state={state} className='flex flex-1 flex-col'>
        <ReadingLog
          label='Reading the Log'
          detail={progress ? `${countText(progress.read)} of ${countText(progress.total)} runs` : undefined}
        />
      </div>
    )
  }
  return (
    <div data-slot='statistics-board' data-state={state} className='@container flex flex-1 flex-col'>
      <div className='flex flex-1 flex-col gap-2 p-2 @min-[701px]:gap-4 @min-[701px]:px-7 @min-[701px]:pt-5'>
        {state === 'failed' ? null : (
          <StatisticsHead
            filters={picture.filters}
            shown={shown}
            summary={summaryOf(picture, shown, fixedPeriod)}
            processRuns={processRuns}
            projects={picture.projects}
            processChips={processChips}
            fixedPeriod={fixedPeriod}
            hasVibe={vibe !== undefined}
            onFiltersChange={(filters) => onFiltersChange?.(filters)}
            onShownChange={change}
            picture={asPicture}
          />
        )}
        {picture.kind === 'answers' && picture.gap ? (
          <StatisticsGapNotice gap={picture.gap} onRetry={onRetry} retrying={retrying} />
        ) : null}
        {picture.kind !== 'empty' ? null : (
          <FrameSurface className='flex flex-col'>
            {picture.gap === null ? (
              <StatisticsEmpty
                connectHref={links.connectHref}
                filters={picture.filters}
                fixedPeriod={fixedPeriod !== undefined}
                picture={asPicture}
              />
            ) : state === 'failed' ? (
              <StatisticsFailed gap={picture.gap} onRetry={onRetry} retrying={retrying} picture={asPicture} />
            ) : (
              <StatisticsPartlyRead gap={picture.gap} onRetry={onRetry} retrying={retrying} picture={asPicture} />
            )}
          </FrameSurface>
        )}
        {picture.kind !== 'answers' ? null : shown.kind === 'vibe' && picture.vibe ? (
          shown.view === 'list' ? (
            <>
              <StatisticsList
                answers={picture.vibe.cards}
                groups={[{ id: 'vibe', title: 'Vibe issues', answers: picture.vibe.cards.map((card) => card.id) }]}
                picked={shown.picked}
                onPick={onPick}
                open={open}
              />
              <StatisticsNotRecorded vibe={picture.vibe} picture={asPicture} />
            </>
          ) : (
            <StatisticsVibeOverview vibe={picture.vibe} picture={asPicture} />
          )
        ) : shown.view === 'line' ? (
          <StatisticsLine answers={picture.answers} topic={shown.topic} open={open} />
        ) : shown.view === 'list' ? (
          <StatisticsList
            answers={picture.answers}
            groups={STATISTICS_TOPICS.filter((topic) => shown.topic === null || topic.id === shown.topic)}
            picked={shown.picked}
            onPick={onPick}
            detail={renderPicked}
            open={open}
          />
        ) : (
          <StatisticsOverview answers={picture.answers} topic={shown.topic} open={open} />
        )}
        {picture.kind === 'answers' ? (
          <StatisticsAbout
            coverage={picture.coverage}
            ran={picture.ran}
            footLine={picture.footLine}
            picture={asPicture}
          />
        ) : null}
      </div>
      <footer className='mt-auto px-4 pt-2 pb-5 @min-[701px]:px-11'>
        <Text size='md' tone='muted' className='m-0'>
          {STATISTICS_DESCRIBE_ONLY}
        </Text>
      </footer>
    </div>
  )
}
