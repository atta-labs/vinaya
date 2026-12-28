'use client'

import type { RanView } from '@vinaya/mission-control'
import { STATISTICS_PROCESS_LABELS, type StatisticsProcess } from '@vinaya/statistics'
import type { CMSTheme } from '@vinaya/cms'
import { BookOpen } from 'lucide-react'
import {
  AppearanceRows,
  DescriptionItem,
  DescriptionList,
  Heading,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Text,
  VinayaBrainIcon
} from '../components'
import { VINAYA_SITE_URL } from '../footer'
import { GithubMark } from '../footer/marks/github-mark'
import { VinayaMark } from '../footer/marks/vinaya-mark'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'

/** What the closed filter reads before any repository is known. */
const NO_REPOSITORY_YET = 'No repository yet'

export type BrainAboutProps = {
  /** The repositories to choose from, each with its number of tasks. */
  repositories: readonly { name: string; tasks: number }[]
  chosen: string | null
  onChoose: (repository: string) => void
  workflows: readonly StatisticsProcess[]
  workflow: StatisticsProcess
  onChooseWorkflow: (workflow: StatisticsProcess) => void
  /** What the newest run recorded it was run with (`latestRan`). */
  ran?: RanView | null
  /** When the picture was last updated, already written; `unknown` in words when it never was. */
  lastUpdate: string
  /** Whether the board's motion is paused; absent, no motion switch shows. */
  paused?: boolean
  onPause?: (paused: boolean) => void
  /** The Vinaya website. */
  website: string
  /** The themes to offer; absent, there is no theme row. */
  themes?: CMSTheme[]
}

const REPOSITORY_URL = 'https://github.com/atta-labs/vinaya'

/** The ways out of the Brain, under its facts. */
const links = (website: string) => [
  { words: 'Vinaya website', href: website, Mark: VinayaMark },
  { words: 'Docs', href: `${VINAYA_SITE_URL}/docs/start`, Mark: BookOpen },
  { words: 'GitHub', href: REPOSITORY_URL, Mark: GithubMark }
]

/** A version the Log recorded. One no run recorded is said in words, never guessed. */
const recorded = (ran: RanView, name: keyof RanView) => ran[name] ?? 'not recorded'

/** One value among several, chosen in place. */
function Choice({
  label,
  value,
  onValueChange,
  options
}: {
  label: string
  value: string
  onValueChange: (value: string) => void
  options: readonly { value: string; words: string }[]
}) {
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger aria-label={label} size='sm' className='max-w-full' data-about-choice={label.toLowerCase()}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent aria-label={label}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.words}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** A group's name over its facts, as the rows of the look name theirs. */
function Eyebrow({ children }: { children: string }) {
  return (
    <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
      {children}
    </Text>
  )
}

/**
 * What Settings holds: how the Brain looks and whether it moves, the facts about this Brain, and the way to the site.
 * In `columns` the look stands left of the facts, as the dialog on a wide screen shows them; otherwise they stack.
 */
export function BrainAbout({
  repositories,
  chosen,
  onChoose,
  workflows,
  workflow,
  onChooseWorkflow,
  ran,
  lastUpdate,
  paused,
  onPause,
  website,
  themes,
  columns = false
}: BrainAboutProps & { columns?: boolean }) {
  const side = columns ? 'px-6' : ''
  const tasks = repositories.find(({ name }) => name === chosen)?.tasks
  return (
    <div className='flex flex-col' data-slot='brain-about'>
      <div className={cn('flex items-center gap-4 border-b border-border py-5', side)}>
        <VinayaBrainIcon size='heading' still={paused} />
        <div className='flex flex-col gap-0.5'>
          <Heading level={2} variant='subtitle'>
            Vinaya Brain
          </Heading>
          <Text size='sm' tone='muted'>
            Reads the Log of one repository
          </Text>
        </div>
      </div>
      <div className={cn('grid', columns && 'grid-cols-2')}>
        <div className={cn('flex min-w-0 flex-col gap-5 py-5', side, columns && 'border-r border-border')}>
          <AppearanceRows themes={themes} />
          {onPause ? (
            <div className='flex min-h-8 items-center justify-between'>
              <Eyebrow>Motion</Eyebrow>
              <Switch
                checked={!paused}
                onCheckedChange={(on) => onPause(!on)}
                aria-label='Motion'
                data-board-control='motion'
              />
            </div>
          ) : null}
        </div>
        <div className={cn('flex min-w-0 flex-col gap-3 py-5', side, !columns && 'border-t border-border')}>
          <Eyebrow>This Brain</Eyebrow>
          <DescriptionList>
            <DescriptionItem term='Repository' termTone='muted' data-about='repository'>
              {repositories.length > 1 ? (
                <Choice
                  label='Repository'
                  value={chosen ?? ''}
                  onValueChange={onChoose}
                  options={repositories.map(({ name, tasks }) => ({ value: name, words: `${name} (${tasks})` }))}
                />
              ) : (
                (chosen ?? NO_REPOSITORY_YET)
              )}
            </DescriptionItem>
            <DescriptionItem term='Workflow' termTone='muted' data-about='workflow'>
              {workflows.length > 1 ? (
                <Choice
                  label='Workflow'
                  value={workflow}
                  onValueChange={(value) => onChooseWorkflow(value as StatisticsProcess)}
                  options={workflows.map((each) => ({ value: each, words: STATISTICS_PROCESS_LABELS[each] }))}
                />
              ) : (
                STATISTICS_PROCESS_LABELS[workflow]
              )}
            </DescriptionItem>
            {tasks === undefined ? null : (
              <DescriptionItem term='Tasks' termTone='muted' data-about='tasks'>
                {tasks}
              </DescriptionItem>
            )}
            {/* what no run or read has told is left out, never listed as unknown */}
            {ran ? (
              <>
                <DescriptionItem term='Vinaya' termTone='muted' data-about='release'>
                  {recorded(ran, 'release')}
                </DescriptionItem>
                <DescriptionItem term='Engine' termTone='muted' data-about='engine'>
                  {recorded(ran, 'engine')}
                </DescriptionItem>
                <DescriptionItem term='Loop' termTone='muted' data-about='loop'>
                  {recorded(ran, 'loop')}
                </DescriptionItem>
                <DescriptionItem term='Loop rules' termTone='muted' data-about='rules'>
                  {recorded(ran, 'rules')}
                </DescriptionItem>
              </>
            ) : null}
            {lastUpdate === 'unknown' ? null : (
              <DescriptionItem term='Last update' termTone='muted' data-about='last-update'>
                {lastUpdate}
              </DescriptionItem>
            )}
          </DescriptionList>
        </div>
      </div>
      <div className={cn('flex min-h-12 flex-wrap items-center gap-x-6 border-t border-border', side)}>
        {links(website).map(({ words, href, Mark }) => (
          <NextLink key={href} href={href} variant='unstyled' className='flex min-h-11 items-center gap-2'>
            <Mark className='size-4 shrink-0' />
            <Text as='span' size='sm'>
              {words}
            </Text>
          </NextLink>
        ))}
      </div>
    </div>
  )
}
