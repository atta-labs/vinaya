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
import {
  Frame,
  FrameSurface,
  Heading,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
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
      <SelectTrigger
        size='sm'
        aria-label='Period'
        className='w-full @min-[701px]:w-auto'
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

type StatisticsTopic = StatisticsShown['topic']

/** The topic choice as a list, for a screen too narrow for the chips. */
function TopicMenu({ topic, onChange }: { topic: StatisticsTopic; onChange: (topic: StatisticsTopic) => void }) {
  const options = [{ id: null, title: 'All' }, ...STATISTICS_TOPICS]
  const title = options.find((option) => option.id === topic)?.title ?? 'All'
  return (
    <Select<string>
      value={title}
      onValueChange={(value) => onChange(options.find((o) => o.title === value)?.id ?? null)}
    >
      <SelectTrigger
        size='sm'
        aria-label='Topic'
        className='w-full @min-[701px]:hidden'
        data-statistics-control='topic'
      >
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
      <SelectTrigger
        size='sm'
        aria-label='Project'
        className='w-full @min-[701px]:w-auto'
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
 * The head of the board: its name and what it read, the view switch, then the kind of work, the topics and the filters
 * that change what is read. Vibe issues have no line and no topics, so neither is offered there.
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
  return (
    <section aria-label='Views and filters' data-slot='statistics-head'>
      <Frame>
        <FrameSurface className='flex flex-col gap-3.5 py-3 pr-3 pl-5'>
          <div className='flex flex-wrap items-center gap-3'>
            <div className='min-w-0 flex-1 basis-64'>
              <Heading level={1} plain={picture} size='xl' weight='semibold' tone='foreground' className='m-0'>
                Statistics
              </Heading>
              {summary ? (
                <Text size='md' tone='muted' className='m-0'>
                  {summary}
                </Text>
              ) : null}
              {fixedPeriod && !summary ? (
                <Text size='md' tone='muted' className='m-0' data-statistics-period='fixed'>
                  {fixedPeriod}
                </Text>
              ) : null}
            </div>
            <ToggleGroup
              type='single'
              variant='outline'
              size='sm'
              // a picture shows one view and offers no other
              className={picture ? 'hidden' : 'w-full @min-[701px]:w-auto [&>*]:flex-1'}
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
          </div>
          {/* a picture keeps one row of filters: the process chips, and the period at its end */}
          <div className={picture ? 'flex flex-row-reverse flex-wrap items-center justify-between gap-3' : 'contents'}>
            <div className='flex flex-wrap items-center gap-3'>
              {hasVibe && !picture ? (
                <ToggleGroup
                  type='single'
                  variant='outline'
                  size='sm'
                  aria-label='Kind of work'
                  // on a phone the two kinds share the row in halves
                  className='w-full @min-[701px]:w-auto [&>*]:flex-1'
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
              {vibe || picture ? null : (
                <div role='group' aria-label='Topic' className='hidden flex-wrap gap-2 @min-[701px]:flex'>
                  {[{ id: null, title: 'All' }, ...STATISTICS_TOPICS].map((topic) => (
                    <Toggle
                      key={topic.title}
                      variant='chip'
                      size='sm'
                      className={CHIP}
                      pressed={shown.topic === topic.id}
                      onPressedChange={() => onShownChange({ ...shown, topic: topic.id, picked: null })}
                    >
                      {topic.title}
                    </Toggle>
                  ))}
                </div>
              )}
              <div className='grid w-full auto-cols-fr grid-flow-col gap-2 @min-[701px]:ml-auto @min-[701px]:flex @min-[701px]:w-auto @min-[701px]:flex-wrap @min-[701px]:items-center'>
                {/* a phone has no room for the topic chips: one menu holds them, beside the other filters */}
                {vibe || picture ? null : (
                  <TopicMenu
                    topic={shown.topic}
                    onChange={(topic) => onShownChange({ ...shown, topic, picked: null })}
                  />
                )}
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
              </div>
            </div>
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
          </div>
        </FrameSurface>
      </Frame>
    </section>
  )
}
