'use client'

import {
  DEFAULT_STATISTICS_FILTERS,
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
  type StatisticsProcessRuns,
  type StatisticsRan
} from '@vinaya/statistics'
import {
  DescriptionItem,
  DescriptionList,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
  Toggle
} from '../components'
import { countText } from '../lib/format'
import { StatisticsAnswerGrid } from './answer-card'
import { StatisticsCountStrip } from './parts'
import {
  StatisticsEmpty,
  StatisticsFailed,
  StatisticsGapNotice,
  StatisticsPartlyRead,
  StatisticsReading,
  statisticsBoardState
} from './states'
import { StatisticsVibePart } from './vibe-part'

/** The line under every Statistics screen: answers describe, they never claim a cause. */
const STATISTICS_DESCRIBE_ONLY = 'Answers describe what the Log recorded; they never say one choice caused another.'

type StatisticsFiltersChange = (filters: StatisticsFilters) => void

/** The period choice: a list of the periods, the chosen one on its trigger. */
function StatisticsPeriodMenu({
  period,
  onChange
}: {
  period: StatisticsPeriod
  onChange?: (period: StatisticsPeriod) => void
}) {
  return (
    <Select<string> value={period} onValueChange={(value) => onChange?.(value as StatisticsPeriod)}>
      <SelectTrigger
        variant='code'
        size='sm'
        chosen={period !== DEFAULT_STATISTICS_FILTERS.period}
        aria-label='Period'
        data-statistics-control='period'
      >
        <SelectValue>{() => STATISTICS_PERIOD_LABELS[period]}</SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Period'>
        {STATISTICS_PERIODS.map((value) => (
          <SelectItem key={value} value={value}>
            {STATISTICS_PERIOD_LABELS[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The value the project menu gives to "All projects": a project may carry any name, so it stands apart from them. */
const ALL_PROJECTS = '\u0000all'

/** The project choice: a list of the projects the period's runs name, with "All projects" the default. */
function StatisticsProjectMenu({
  project,
  projects,
  onChange
}: {
  project: string | null
  projects: readonly string[]
  onChange?: (project: string | null) => void
}) {
  return (
    <Select<string>
      value={project ?? ALL_PROJECTS}
      onValueChange={(value) => onChange?.(value === ALL_PROJECTS ? null : value)}
    >
      <SelectTrigger
        variant='code'
        size='sm'
        chosen={project !== null}
        aria-label='Project'
        data-statistics-control='project'
      >
        <SelectValue>{() => project ?? 'All projects'}</SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Project'>
        <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
        {projects.map((name) => (
          <SelectItem key={name} value={name}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * The process choice: one chip per process with its run count when known, the chosen one filled; there is no "all"
 * chip, because processes are never mixed. Stays on one line and scrolls sideways.
 */
function StatisticsProcessChips({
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
      // the row cuts at its edges: the room round it, taken back outside, is the chips' focus line's
      className='-m-1 flex max-w-full flex-nowrap gap-1.5 overflow-x-auto p-1 [scrollbar-width:none]'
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
          {processRuns ? <span>{countText(processRuns[process])}</span> : null}
        </Toggle>
      ))}
    </div>
  )
}

/** How many runs were read and used, and which were left out and why. */
function StatisticsCoverageLine({ coverage }: { coverage: StatisticsCoverage }) {
  return (
    <Text as='div' size='xs' tone='muted' className='flex flex-wrap gap-x-4.5 gap-y-1'>
      <span>
        <span className='font-bold text-foreground'>{countText(coverage.read)}</span> runs read
      </span>
      <span>
        <span className='font-bold text-foreground'>{countText(coverage.used)}</span> used
      </span>
      <span title='Their run has not ended yet'>{countText(coverage.unfinished)} unfinished, left out</span>
      <span title='Finished, but named no task, plan task or phase'>
        {countText(coverage.noWorkReference)} with no work reference, left out
      </span>
      {coverage.vibe ? (
        <span title='Work a person and an agent do together in a chat session, reviewed outside the loop'>
          {countText(coverage.vibe)} review {coverage.vibe === 1 ? 'run' : 'runs'} of vibe issues, counted apart
        </span>
      ) : null}
      {coverage.tests ? (
        <span title='Runs a test file wrote into the Log while it was tested'>
          {countText(coverage.tests)} test {coverage.tests === 1 ? 'run' : 'runs'}, left out
        </span>
      ) : null}
      <span>Merged work that recorded no run cannot be counted</span>
    </Text>
  )
}

/** The filter row: period, process, and the coverage of what the answers read. */
function StatisticsFilterRow({
  filters,
  processRuns,
  projects,
  processChips = true,
  fixedPeriod,
  coverage,
  onFiltersChange
}: {
  filters: StatisticsFilters
  processRuns?: StatisticsProcessRuns | null
  /** The projects the period's runs name; the project menu is drawn only when there are some. */
  projects?: readonly string[]
  /** Whether the row offers the process chips; a page whose header picks the process leaves them out. */
  processChips?: boolean
  fixedPeriod?: string
  coverage: StatisticsCoverage | null
  onFiltersChange?: StatisticsFiltersChange
}) {
  return (
    <section
      aria-label='What the answers read'
      data-slot='statistics-filter-row'
      className='flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-border px-4 py-4 font-mono min-[640px]:px-6'
    >
      {fixedPeriod ? (
        <Text size='sm' weight='medium' tone='foreground' family='mono' className='m-0' data-statistics-period='fixed'>
          {fixedPeriod}
        </Text>
      ) : (
        <StatisticsPeriodMenu
          period={filters.period}
          onChange={(period) => onFiltersChange?.({ ...filters, period })}
        />
      )}
      {projects && projects.length > 0 ? (
        <StatisticsProjectMenu
          project={filters.project ?? null}
          projects={projects}
          onChange={(project) => {
            const { project: _dropped, ...rest } = filters
            onFiltersChange?.(project === null ? rest : { ...rest, project })
          }}
        />
      ) : null}
      {processChips ? (
        <StatisticsProcessChips filters={filters} processRuns={processRuns} onFiltersChange={onFiltersChange} />
      ) : null}
      <div className='grow' />
      {coverage ? <StatisticsCoverageLine coverage={coverage} /> : null}
    </section>
  )
}

/** What ran the runs the answers used, each part's versions as the Log recorded them. */
function StatisticsRanStrip({ ran }: { ran: readonly StatisticsRan[] }) {
  return (
    <section
      aria-label='What ran'
      data-slot='statistics-ran'
      className='flex flex-col gap-3 border-b border-border px-4 py-4 min-[640px]:px-6'
    >
      <Text as='div' variant='eyebrow' size='xs' tone='muted'>
        What ran
      </Text>
      <DescriptionList className='grid grid-cols-1 gap-x-8 gap-y-3 min-[480px]:grid-cols-2 min-[1024px]:grid-cols-4'>
        {ran.map(({ what, value, notRecorded }) => (
          <DescriptionItem key={what} term={what} className='flex-col items-start justify-start'>
            {value ?? 'not recorded'}
            {value !== null && notRecorded > 0 ? (
              <Text as='span' size='xs' tone='muted' className='block'>
                not recorded in {countText(notRecorded)} {notRecorded === 1 ? 'run' : 'runs'}
              </Text>
            ) : null}
          </DescriptionItem>
        ))}
      </DescriptionList>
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
  fixedPeriod,
  onFiltersChange,
  onOpenAnswer,
  onRetry,
  retrying,
  asPicture
}: {
  picture: StatisticsPicture
  links: StatisticsLinks
  /** Whether the board offers its own process chips; Studio's header picks the process instead. */
  processChips?: boolean
  /** The period in words, for a page that offers no choice of one: drawn in place of the period menu. */
  fixedPeriod?: string
  onFiltersChange?: StatisticsFiltersChange
  onOpenAnswer?: (id: StatisticsAnswerId) => void
  /** Reads the Log again; offered wherever some or all of it was not read. */
  onRetry?: () => void
  /** It is being read again: what shows stays, with its button busy. */
  retrying?: boolean
  /** Draw the titles as plain text, so a board shown inside a page adds no heading to its outline. */
  asPicture?: boolean
}) {
  const coverage = picture.kind === 'answers' ? picture.coverage : null
  const state = statisticsBoardState(picture)
  // the runs a picture counted are a figure only when its sources were read
  const processRuns =
    picture.kind === 'answers' || (picture.kind === 'empty' && state === 'empty') ? picture.processRuns : null
  return (
    <div data-slot='statistics-board' data-state={state} className='flex flex-1 flex-col'>
      <StatisticsFilterRow
        filters={picture.filters}
        processRuns={processRuns}
        projects={picture.kind === 'reading' ? undefined : picture.projects}
        processChips={processChips}
        fixedPeriod={fixedPeriod}
        coverage={coverage}
        onFiltersChange={onFiltersChange}
      />
      {picture.kind === 'answers' && picture.gap ? (
        <div className='border-b border-border px-4 py-4 min-[640px]:px-6'>
          <StatisticsGapNotice gap={picture.gap} onRetry={onRetry} retrying={retrying} />
        </div>
      ) : null}
      {picture.kind === 'reading' ? <StatisticsReading progress={picture.progress} /> : null}
      {picture.kind !== 'empty' ? null : picture.gap === null ? (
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
      {picture.kind === 'answers' ? (
        <>
          {picture.ran ? <StatisticsRanStrip ran={picture.ran} /> : null}
          <StatisticsCountStrip counts={picture.counts} label='Every answer at a glance' />
          <StatisticsAnswerGrid
            answers={picture.answers}
            answerHref={(answer) => links.answerHref(answer.id)}
            onOpenAnswer={onOpenAnswer}
            asPicture={asPicture}
          />
          {picture.vibe ? <StatisticsVibePart vibe={picture.vibe} asPicture={asPicture} /> : null}
        </>
      ) : null}
      <footer className='mt-auto border-t border-border px-4 pt-3.5 pb-5 min-[640px]:px-6'>
        <Text size='sm' tone='muted' className='m-0'>
          {STATISTICS_DESCRIBE_ONLY}
        </Text>
      </footer>
    </div>
  )
}
