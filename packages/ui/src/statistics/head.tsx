'use client'

import {
  STATISTICS_KINDS,
  STATISTICS_PERIOD_LABELS,
  STATISTICS_PERIODS,
  STATISTICS_PROCESS_LABELS,
  STATISTICS_PROCESSES,
  STATISTICS_TOPICS,
  STATISTICS_VIEWS,
  type StatisticsFilters,
  type StatisticsKind,
  type StatisticsPeriod,
  type StatisticsProcessRuns,
  type StatisticsShown,
  type StatisticsView
} from '@vinaya/statistics'
import { ScreenBar } from '../brain/screen-bar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Toggle,
  ToggleGroup,
  ToggleGroupItem
} from '../components'
import { countText } from '../lib/format'

const VIEW_LABELS: Record<StatisticsView, string> = { overview: 'Overview', list: 'List' }
const KIND_LABELS: Record<StatisticsKind, string> = { loop: 'Loop tasks', vibe: 'Vibe issues' }

const CHIP = 'flex-none rounded-full px-3.5 text-foreground'

/** The period choice: a list of the periods, the chosen one on its trigger. */
function PeriodMenu({ period, onChange }: { period: StatisticsPeriod; onChange: (period: StatisticsPeriod) => void }) {
  return (
    <Select<string> value={period} onValueChange={(value) => onChange(value as StatisticsPeriod)}>
      <SelectTrigger size='sm' aria-label='Period' data-statistics-control='period'>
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

/** The kind of work as a list, for a narrower window, where the switch would take a row of its own. */
function KindMenu({ kind, onChange }: { kind: StatisticsKind; onChange: (kind: StatisticsKind) => void }) {
  return (
    <Select<string> value={kind} onValueChange={(value) => onChange(value as StatisticsKind)}>
      <SelectTrigger size='sm' aria-label='Kind of work' className='@min-[1201px]:hidden'>
        <SelectValue>{() => KIND_LABELS[kind]}</SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Kind of work'>
        {STATISTICS_KINDS.map((value) => (
          <SelectItem key={value} value={value}>
            {KIND_LABELS[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

type StatisticsTopic = StatisticsShown['topic']

/** The topic choice as a list, for a screen too narrow for the words. */
function TopicMenu({ topic, onChange }: { topic: StatisticsTopic; onChange: (topic: StatisticsTopic) => void }) {
  const options = [{ id: null, title: 'All' }, ...STATISTICS_TOPICS]
  const title = options.find((option) => option.id === topic)?.title ?? 'All'
  return (
    <Select<string>
      value={title}
      onValueChange={(value) => onChange(options.find((o) => o.title === value)?.id ?? null)}
    >
      <SelectTrigger size='sm' aria-label='Topic' className='@min-[1201px]:hidden' data-statistics-control='topic'>
        <SelectValue>{() => (topic === null ? 'All topics' : title)}</SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Topic'>
        {options.map((option) => (
          <SelectItem key={option.title} value={option.title}>
            {option.id === null ? 'All topics' : option.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The value the project menu gives to "All projects": a project may carry any name, so it stands apart from them. */
const ALL_PROJECTS = '\u0000all'

/** The project choice: a list of the projects the period's runs name, with "All projects" the default. */
function ProjectMenu({
  project,
  projects,
  onChange
}: {
  project: string | null
  projects: readonly string[]
  onChange: (project: string | null) => void
}) {
  return (
    <Select<string>
      value={project ?? ALL_PROJECTS}
      onValueChange={(value) => onChange(value === ALL_PROJECTS ? null : value)}
    >
      <SelectTrigger size='sm' aria-label='Project' data-statistics-control='project'>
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
 * The board's bar: its name and what it read, the kind of work, the topics, the filters that change what is read and the
 * view switch. Vibe issues have no line and no topics, so neither is offered there.
 */
export function StatisticsHead({
  filters,
  shown,
  summary,
  processRuns,
  projects,
  processChips,
  fixedPeriod,
  hasVibe,
  onFiltersChange,
  onShownChange,
  picture = false
}: {
  filters: StatisticsFilters
  shown: StatisticsShown
  /** What was read, in one line. */
  summary: string | null
  processRuns?: StatisticsProcessRuns | null
  projects?: readonly string[]
  processChips: boolean
  /** The period in words, for a page that offers no choice of one. */
  fixedPeriod?: string
  /** Whether there are vibe issues to switch to. */
  hasVibe: boolean
  onFiltersChange: (filters: StatisticsFilters) => void
  onShownChange: (shown: StatisticsShown) => void
  picture?: boolean
}) {
  const vibe = shown.kind === 'vibe'
  const topics = !vibe && !picture
  // `365 runs since 0.49.0`: a narrower window has room for the count alone
  const said = (summary ?? fixedPeriod)?.split(',')[0] ?? ''
  const [, count = said, when = ''] = summary ? (/^([\d,]+ \w+) (.*)$/.exec(said) ?? []) : []
  return (
    <ScreenBar
      title='Statistics'
      summary={
        summary || fixedPeriod ? (
          // the bar says it up to the first comma; the foot of the board says all of it
          <span data-statistics-period={fixedPeriod ? 'fixed' : undefined}>
            {count}
            {when ? <span className='@max-[1201px]:hidden'> {when}</span> : null}
          </span>
        ) : undefined
      }
      picture={picture}
      data-slot='statistics-head'
      filters={
        <>
          {hasVibe && !picture ? (
            <KindMenu kind={shown.kind} onChange={(kind) => onShownChange({ ...shown, kind, picked: null })} />
          ) : null}
          {/* no room for the topics' words: one menu holds them, beside the other filters */}
          {topics ? (
            <TopicMenu topic={shown.topic} onChange={(topic) => onShownChange({ ...shown, topic, picked: null })} />
          ) : null}
          {fixedPeriod ? null : (
            <PeriodMenu period={filters.period} onChange={(period) => onFiltersChange({ ...filters, period })} />
          )}
          {!vibe && projects && projects.length > 0 ? (
            <ProjectMenu
              project={filters.project ?? null}
              projects={projects}
              onChange={(project) => {
                const { project: _dropped, ...rest } = filters
                onFiltersChange(project === null ? rest : { ...rest, project })
              }}
            />
          ) : null}
        </>
      }
      // a picture shows one view and offers no other
      view={
        picture ? undefined : (
          <ToggleGroup
            type='single'
            variant='outline'
            size='sm'
            aria-label='View'
            value={shown.view}
            onValueChange={(view) => onShownChange({ ...shown, view: view as StatisticsView })}
          >
            {STATISTICS_VIEWS.map((view) => (
              <ToggleGroupItem key={view} value={view}>
                {VIEW_LABELS[view]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )
      }
    >
      {hasVibe && !picture ? (
        <ToggleGroup
          type='single'
          variant='outline'
          size='sm'
          aria-label='Kind of work'
          className='@max-[1201px]:hidden'
          value={shown.kind}
          onValueChange={(kind) => onShownChange({ ...shown, kind: kind as StatisticsKind, picked: null })}
        >
          {STATISTICS_KINDS.map((kind) => (
            <ToggleGroupItem key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
      {topics ? (
        <div role='group' aria-label='Topic' className='-mx-1.5 hidden items-center gap-2 @min-[1201px]:flex'>
          {[{ id: null, title: 'All' }, ...STATISTICS_TOPICS].map((topic) => (
            <Toggle
              key={topic.title}
              variant='text'
              className='h-13'
              pressed={shown.topic === topic.id}
              onPressedChange={() => onShownChange({ ...shown, topic: topic.id, picked: null })}
            >
              {topic.title}
            </Toggle>
          ))}
        </div>
      ) : null}
      {processChips ? (
        <div role='group' aria-label='Process' className='flex flex-wrap gap-2'>
          {STATISTICS_PROCESSES.map((process) => (
            <Toggle
              key={process}
              variant='chip'
              size='sm'
              className={CHIP}
              pressed={filters.process === process}
              onPressedChange={(pressed) => {
                if (pressed) onFiltersChange({ ...filters, process })
              }}
            >
              {STATISTICS_PROCESS_LABELS[process]}
              {processRuns ? <span>{countText(processRuns[process])}</span> : null}
            </Toggle>
          ))}
        </div>
      ) : null}
    </ScreenBar>
  )
}
