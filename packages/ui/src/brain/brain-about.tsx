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
  VinayaBrainIcon,
  VinayaMarkIcon
} from '../components'
import { VINAYA_SITE_URL } from '../footer'
import { GithubMark } from '../footer/marks/github-mark'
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

/** Vinaya's own mark, as large as its box. */
const WebsiteMark = () => <VinayaMarkIcon size='fill' weight='bold' />

/** The ways out of the Brain, beside its name. */
const links = (website: string) => [
  { words: 'Website', href: website, Mark: WebsiteMark },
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
function Name({ children }: { children: string }) {
  return (
    <Text as='span' size='sm' weight='semibold' tone='foreground'>
      {children}
    </Text>
  )
}

/**
 * What Settings holds: its name with the ways to the site, how the Brain looks and whether it moves, and the facts about
 * this Brain.
 * Where it is wide enough the look stands left of the facts; narrower, they stack.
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
  themes
}: BrainAboutProps) {
  const tasks = repositories.find(({ name }) => name === chosen)?.tasks
  return (
    <div className='@container flex flex-col' data-slot='brain-about'>
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-5 pt-3 pb-1',
          // the dialog's own close cross stands at the end of this row
          '@min-[640px]:min-h-16 @min-[640px]:py-0 @min-[640px]:pr-16 @min-[640px]:pl-6'
        )}
      >
        <VinayaBrainIcon size='heading' still={paused} />
        <Heading level={2} variant='subtitle' className='m-0'>
          Settings
        </Heading>
        <div className='flex w-full flex-wrap items-center gap-x-6 @min-[640px]:ml-auto @min-[640px]:w-auto'>
          {links(website).map(({ words, href, Mark }) => (
            <NextLink key={href} href={href} variant='quiet' className='flex min-h-11 items-center gap-1.5'>
              <span className='flex size-4 shrink-0'>
                <Mark className='size-full' />
              </span>
              <Text as='span' size='sm'>
                {words}
              </Text>
            </NextLink>
          ))}
        </div>
      </div>
      <div className='grid @min-[640px]:grid-cols-2'>
        <div className='flex min-w-0 flex-col gap-5 border-border px-5 py-5 @min-[640px]:border-r @min-[640px]:px-6'>
          <AppearanceRows themes={themes} plain />
          {onPause ? (
            <div className='flex min-h-8 items-center justify-between'>
              <Name>Motion</Name>
              <Switch
                checked={!paused}
                onCheckedChange={(on) => onPause(!on)}
                aria-label='Motion'
                data-board-control='motion'
              />
            </div>
          ) : null}
        </div>
        <div className='flex min-w-0 flex-col gap-3 border-t border-border px-5 py-5 @min-[640px]:border-t-0 @min-[640px]:px-6'>
          <Name>This Brain</Name>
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
            {lastUpdate === 'unknown' ? null : (
              <DescriptionItem term='Last update' termTone='muted' data-about='last-update'>
                {lastUpdate}
              </DescriptionItem>
            )}
          </DescriptionList>
          {/* what no run or read has told is left out, never listed as unknown */}
          {ran ? (
            <>
              <div className='pt-2'>
                <Name>Versions</Name>
              </div>
              <DescriptionList>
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
              </DescriptionList>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
