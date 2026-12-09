'use client'

import {
  type StatisticsAnswerId,
  STATISTICS_PERIOD_LABELS,
  STATISTICS_PERIODS,
  STATISTICS_PROCESS_LABELS,
  STATISTICS_PROCESSES,
  type StatisticsCoverage,
  type StatisticsFilters,
  type StatisticsLinks,
  type StatisticsPeriod,
  type StatisticsPicture,
  type StatisticsProcessRuns
} from '@vinaya/statistics'
import { ChevronDown } from 'lucide-react'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Toggle
} from '../components'
import { StatisticsAnswerGrid } from './answer-card'
import { StatisticsCountStrip } from './parts'
import { StatisticsEmpty, StatisticsGapNotice, StatisticsReading } from './states'

/** The line under every Statistics screen: answers describe, they never claim a cause. */
export const STATISTICS_DESCRIBE_ONLY =
  'Answers describe what the Log recorded; they never say one choice caused another.'

export type StatisticsFiltersChange = (filters: StatisticsFilters) => void

/** The period choice: a menu of the periods, the chosen one on its trigger. */
export function StatisticsPeriodMenu({
  period,
  onChange
}: {
  period: StatisticsPeriod
  onChange?: (period: StatisticsPeriod) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='subtle' size='sm' className='font-mono' data-statistics-control='period'>
          {STATISTICS_PERIOD_LABELS[period]}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label='Period'>
        <DropdownMenuRadioGroup value={period} onValueChange={(value) => onChange?.(value as StatisticsPeriod)}>
          {STATISTICS_PERIODS.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {STATISTICS_PERIOD_LABELS[value]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The process choice: one chip per process with its run count when known, the chosen one filled; there is no "all"
 * chip, because processes are never mixed. Stays on one line and scrolls sideways.
 */
export function StatisticsProcessChips({
  filters,
  processRuns,
  onFiltersChange
}: {
  filters: StatisticsFilters
  processRuns?: StatisticsProcessRuns | null
  onFiltersChange?: StatisticsFiltersChange
}) {
  return (
    <div
      role='group'
      aria-label='Process'
      className='flex max-w-full flex-nowrap gap-1.5 overflow-x-auto [scrollbar-width:none]'
    >
      {STATISTICS_PROCESSES.map((process) => (
        <Toggle
          key={process}
          variant='chip'
          size='sm'
          className='flex-none px-3 font-mono text-xs'
          pressed={filters.process === process}
          onPressedChange={(pressed) => {
            if (pressed) onFiltersChange?.({ ...filters, process })
          }}
        >
          {STATISTICS_PROCESS_LABELS[process]}
          {processRuns ? <span className='text-muted-foreground'>{processRuns[process]}</span> : null}
        </Toggle>
      ))}
    </div>
  )
}

/** How many runs were read and used, and which were left out and why. */
export function StatisticsCoverageLine({ coverage }: { coverage: StatisticsCoverage }) {
  return (
    <div className='flex flex-wrap gap-x-4.5 gap-y-1 text-xs text-muted-foreground'>
      <span>
        <span className='font-bold text-foreground'>{coverage.read}</span> runs read
      </span>
      <span>
        <span className='font-bold text-foreground'>{coverage.used}</span> used
      </span>
      <span title='Their run has not ended yet'>{coverage.unfinished} unfinished, left out</span>
      <span title='Finished, but named no task, plan task or phase'>
        {coverage.noWorkReference} with no work reference, left out
      </span>
    </div>
  )
}

/** The filter row: period, process, and the coverage of what the answers read. */
export function StatisticsFilterRow({
  filters,
  processRuns,
  processChips = true,
  coverage,
  onFiltersChange
}: {
  filters: StatisticsFilters
  processRuns?: StatisticsProcessRuns | null
  /** Whether the row offers the process chips; a page whose header picks the process leaves them out. */
  processChips?: boolean
  coverage: StatisticsCoverage | null
  onFiltersChange?: StatisticsFiltersChange
}) {
  return (
    <section
      aria-label='What the answers read'
      data-slot='statistics-filter-row'
      className='flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-border px-4 py-4 font-mono min-[640px]:px-6'
    >
      <StatisticsPeriodMenu period={filters.period} onChange={(period) => onFiltersChange?.({ ...filters, period })} />
      {processChips ? (
        <StatisticsProcessChips filters={filters} processRuns={processRuns} onFiltersChange={onFiltersChange} />
      ) : null}
      <div className='grow' />
      {coverage ? <StatisticsCoverageLine coverage={coverage} /> : null}
    </section>
  )
}

/**
 * The Statistics board: the filter row, the strip of every answer at a glance and the answer cards, or the state the
 * picture is in. It draws the picture it is passed and never reads one; `onFiltersChange` hears a new period or
 * process, and without it the filters do nothing. `onOpenAnswer` opens an answer in place instead of following its link.
 */
export function StatisticsBoard({
  picture,
  links,
  processChips = true,
  onFiltersChange,
  onOpenAnswer,
  asPicture
}: {
  picture: StatisticsPicture
  links: StatisticsLinks
  /** Whether the board offers its own process chips; Studio's header picks the process instead. */
  processChips?: boolean
  onFiltersChange?: StatisticsFiltersChange
  onOpenAnswer?: (id: StatisticsAnswerId) => void
  /** Draw the titles as plain text, so a board shown inside a page adds no heading to its outline. */
  asPicture?: boolean
}) {
  const coverage = picture.kind === 'answers' ? picture.coverage : null
  const gap = picture.kind === 'reading' ? null : picture.gap
  return (
    <div data-slot='statistics-board' data-state={picture.kind} className='flex flex-1 flex-col'>
      <StatisticsFilterRow
        filters={picture.filters}
        processRuns={picture.kind === 'reading' ? null : picture.processRuns}
        processChips={processChips}
        coverage={coverage}
        onFiltersChange={onFiltersChange}
      />
      {gap ? (
        <div className='border-b border-border px-4 py-4 min-[640px]:px-6'>
          <StatisticsGapNotice gap={gap} />
        </div>
      ) : null}
      {picture.kind === 'reading' ? <StatisticsReading progress={picture.progress} /> : null}
      {picture.kind === 'empty' ? (
        <StatisticsEmpty connectHref={links.connectHref} filters={picture.filters} picture={asPicture} />
      ) : null}
      {picture.kind === 'answers' ? (
        <>
          <StatisticsCountStrip counts={picture.counts} label='Every answer at a glance' />
          <StatisticsAnswerGrid
            answers={picture.answers}
            answerHref={(answer) => links.answerHref(answer.id)}
            onOpenAnswer={onOpenAnswer}
            asPicture={asPicture}
          />
        </>
      ) : null}
      <footer className='mt-auto border-t border-border px-4 pt-3.5 pb-5 text-[0.8125rem] text-muted-foreground min-[640px]:px-6'>
        {STATISTICS_DESCRIBE_ONLY}
      </footer>
    </div>
  )
}
