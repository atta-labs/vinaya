'use client'

import type { RanView } from '@vinaya/mission-control'
import { STATISTICS_PROCESS_LABELS, type StatisticsProcess } from '@vinaya/statistics'
import { BookOpen, type LucideIcon } from 'lucide-react'
import {
  DescriptionItem,
  DescriptionList,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
  VinayaMarkIcon
} from '../components'
import { VINAYA_SITE_URL } from '../footer'
import { GithubMark } from '../footer/marks/github-mark'
import { NextLink } from '../lib/next-link'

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
  /** Whether the board's motion is paused, which holds the bar's Brain mark still. */
  paused?: boolean
  /** The Vinaya website. */
  website: string
  /** Where this Brain is served from, in words and a mark; absent, nothing is said. */
  servedFrom?: { words: string; Mark: LucideIcon }
}

const REPOSITORY_URL = 'https://github.com/atta-labs/vinaya'

/** Vinaya's own mark, as large as its box. */
const WebsiteMark = () => <VinayaMarkIcon size='fill' weight='bold' />

/** The ways out of the Brain. */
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
 * What About holds: the facts about this Brain, the repository's over the versions, and under them the ways to the
 * site.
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
  website,
  servedFrom
}: BrainAboutProps) {
  const tasks = repositories.find(({ name }) => name === chosen)?.tasks
  // a Brain is about one repository: its name, as written, without its owner's
  const title = chosen ? `${chosen.slice(chosen.indexOf('/') + 1)} Brain` : 'This Brain'
  return (
    <div className='flex flex-col' data-slot='brain-about'>
      <div className='flex flex-col'>
        <div className='flex min-w-0 flex-col gap-3 px-5 py-4'>
          <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5' data-about='brain'>
            <Name>{title}</Name>
            {servedFrom ? (
              <span className='flex items-center gap-1.5 text-muted-foreground'>
                <servedFrom.Mark aria-hidden className='size-4 shrink-0' />
                <Text as='span' size='sm' tone='muted'>
                  {servedFrom.words}
                </Text>
              </span>
            ) : null}
          </div>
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
        </div>
        {/* what no run or read has told is left out, never listed as unknown */}
        {ran ? (
          <div className='flex min-w-0 flex-col gap-3 border-t border-border px-5 py-4'>
            {/* what ran the newest run, not what this Brain runs now */}
            <Name>Last run</Name>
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
          </div>
        ) : null}
      </div>
      <div className='flex flex-wrap items-center gap-x-6 border-t border-border px-5'>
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
  )
}
