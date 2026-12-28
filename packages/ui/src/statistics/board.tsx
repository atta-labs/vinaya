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
import { Frame, FrameSurface, Text } from '../components'
import { countText } from '../lib/format'
import { cn } from '../lib/utils'
import { StatisticsAbout } from './about'
import { StatisticsHead } from './head'
import {
  StatisticsEmpty,
  StatisticsFailed,
  StatisticsGapNotice,
  StatisticsPartlyRead,
  statisticsBoardState
} from './states'
import { StatisticsList, StatisticsNotRecorded, StatisticsOverview, StatisticsVibeOverview } from './views'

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
 * The Statistics board: its head with the views and filters, then the view chosen (a panel of cards per topic, or
 * every question beside the picked answer), then what the figures rest on; or the state the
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
  /** Whether the board offers its own process chips; the Brain's header picks the process instead. */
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
    const { progress, log } = picture
    const facts = [
      log ? `${countText(log.read)} of ${countText(log.total)} records` : null,
      log?.since
        ? `from ${new Date(log.since).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })}`
        : null,
      progress ? `${countText(progress.read)} of ${countText(progress.total)} runs` : null
    ].filter(Boolean)
    return (
      <div data-slot='statistics-board' data-state={state} className='flex flex-1 flex-col'>
        <ReadingLog label='Reading the Log' detail={facts.length > 0 ? facts.join(' · ') : undefined} />
      </div>
    )
  }
  const describeOnly = (
    <Text size='md' tone='muted' className='m-0'>
      {STATISTICS_DESCRIBE_ONLY}
    </Text>
  )
  // the list ends its own column with what the figures rest on, so the page has nothing under it to scroll to
  const inList = picture.kind === 'answers' && shown.view === 'list'
  const about =
    picture.kind === 'answers' ? (
      <>
        <StatisticsAbout
          coverage={picture.coverage}
          ran={picture.ran}
          footLine={picture.footLine}
          picture={asPicture}
        />
        {inList ? <div className='px-4 pb-2'>{describeOnly}</div> : null}
      </>
    ) : null
  return (
    <div data-slot='statistics-board' data-state={state} className='@container flex flex-1 flex-col'>
      <div
        className={cn(
          'mx-auto flex w-full max-w-7xl flex-1 flex-col gap-2 p-2 @min-[701px]:gap-4 @min-[701px]:px-7 @min-[701px]:pt-5',
          inList && '@min-[701px]:pb-5'
        )}
      >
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
        {state !== 'failed' || picture.kind !== 'empty' || picture.gap === null ? null : (
          <StatisticsFailed gap={picture.gap} onRetry={onRetry} retrying={retrying} picture={asPicture} />
        )}
        {picture.kind !== 'empty' || state === 'failed' ? null : (
          <FrameSurface className='flex flex-col'>
            {picture.gap === null ? (
              <StatisticsEmpty
                connectHref={links.connectHref}
                filters={picture.filters}
                fixedPeriod={fixedPeriod !== undefined}
                picture={asPicture}
              />
            ) : (
              <StatisticsPartlyRead gap={picture.gap} onRetry={onRetry} retrying={retrying} picture={asPicture} />
            )}
          </FrameSurface>
        )}
        {picture.kind !== 'answers' ? null : shown.kind === 'vibe' && picture.vibe ? (
          shown.view === 'list' ? (
            <StatisticsList
              answers={picture.vibe.cards}
              groups={[{ id: 'vibe', title: 'Vibe issues', answers: picture.vibe.cards.map((card) => card.id) }]}
              picked={shown.picked}
              onPick={onPick}
              open={open}
            >
              <Frame>
                <StatisticsNotRecorded vibe={picture.vibe} picture={asPicture} />
              </Frame>
              {about}
            </StatisticsList>
          ) : (
            <StatisticsVibeOverview vibe={picture.vibe} picture={asPicture} />
          )
        ) : shown.view === 'list' ? (
          <StatisticsList
            answers={picture.answers}
            groups={STATISTICS_TOPICS.filter((topic) => shown.topic === null || topic.id === shown.topic)}
            picked={shown.picked}
            onPick={onPick}
            detail={renderPicked}
            open={open}
          >
            {about}
          </StatisticsList>
        ) : (
          <StatisticsOverview answers={picture.answers} topic={shown.topic} open={open} />
        )}
        {inList ? null : about}
      </div>
      {inList || state === 'failed' ? null : (
        <footer className='mt-auto px-4 pt-2 pb-5 @min-[701px]:px-11'>{describeOnly}</footer>
      )}
    </div>
  )
}
