'use client'

import type { RanView } from '@vinaya/mission-control'
import { STATISTICS_PROCESS_LABELS, type StatisticsProcess } from '@vinaya/statistics'
import { ArrowUpRight } from 'lucide-react'
import {
  DescriptionItem,
  DescriptionList,
  Heading,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SURFACES,
  Switch,
  Text,
  ToggleGroup,
  ToggleGroupItem,
  useSurface,
  VinayaBrainIcon
} from '../components'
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
  /** Whether the board's motion is paused; absent, no motion switch shows. */
  paused?: boolean
  onPause?: (paused: boolean) => void
  /** The Vinaya website. */
  website: string
}

/** A version the Log recorded. One no run recorded is said in words, never guessed. */
const recorded = (ran: RanView | null | undefined, name: keyof RanView) =>
  ran ? (ran[name] ?? 'not recorded') : 'unknown'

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

/** The facts about this Brain and its two settings, as About shows them on a wide screen and the menu on a phone. */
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
  website
}: BrainAboutProps) {
  const surface = useSurface()
  return (
    <div className='flex flex-col' data-slot='brain-about'>
      <div className='flex flex-col items-center gap-1.5 pb-4 text-center'>
        <VinayaBrainIcon size='display' still={paused} />
        <Heading level={2} variant='subtitle' className='mt-2'>
          Vinaya Brain
        </Heading>
        <Text size='sm' tone='muted'>
          Reads the Log of one repository
        </Text>
      </div>
      <DescriptionList className='border-y border-border py-3'>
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
        <DescriptionItem term='Last update' termTone='muted' data-about='last-update'>
          {lastUpdate}
        </DescriptionItem>
      </DescriptionList>
      <div className='flex flex-wrap items-center justify-between gap-2 border-b border-border py-2'>
        <Text as='span' size='sm'>
          Surface
        </Text>
        <ToggleGroup
          type='single'
          size='sm'
          variant='outline'
          aria-label='Surface'
          value={surface.picked}
          onValueChange={surface.pick}
        >
          {SURFACES.map(({ id, name, short }) => (
            <ToggleGroupItem key={id} value={id} aria-label={name}>
              {short}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {onPause ? (
        <div className='flex min-h-11 items-center justify-between border-b border-border'>
          <Text as='span' size='sm'>
            Motion
          </Text>
          <Switch
            checked={!paused}
            onCheckedChange={(on) => onPause(!on)}
            aria-label='Motion'
            data-board-control='motion'
          />
        </div>
      ) : null}
      <NextLink href={website} variant='unstyled' className='flex min-h-11 items-center justify-between'>
        <Text as='span' size='sm'>
          Vinaya website
        </Text>
        <ArrowUpRight aria-hidden className='size-4 text-muted-foreground' />
      </NextLink>
    </div>
  )
}
