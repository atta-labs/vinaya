'use client'

import type { TaskView } from '@vinaya/mission-control'
import { memo, type ReactNode } from 'react'
import { Listening } from '../brain/listening'
import {
  Badge,
  Button,
  Card,
  FindingsIcon,
  Heading,
  ProposalsIcon,
  TaskStateIcon,
  TelemetryIcon,
  Text
} from '../components'
import { ageText } from '../lib/format'
import { taskSentence } from './task-words'
import { NextLink } from '../lib/next-link'

/** How many merged tasks and waiting tasks the quiet screen lists. */
export const MERGED_SHOWN = 3
export const WAITING_SHOWN = 4

export type MergedEntry = { key: string; task: TaskView; href?: string }

/** A group's name over its rows. */
function Eyebrow({ children }: { children: string }) {
  return (
    <Heading level={3} variant='subtitle'>
      {children}
    </Heading>
  )
}

/** One other screen of the Brain as a centred card; `soon` marks one that is only described so far. */
function Door({
  name,
  line,
  href,
  icon,
  soon = false
}: {
  name: string
  line: string
  href: string
  icon: ReactNode
  soon?: boolean
}) {
  return (
    <NextLink
      href={href}
      variant='unstyled'
      aria-label={soon ? `${name}, soon` : name}
      data-quiet-door={name.toLowerCase()}
      className='min-w-0'
    >
      <Card className='h-full items-center justify-center px-2 py-3 md:px-5'>
        {/* stacked on a phone, one row beside each other on a wide screen, centred in both */}
        <span className='flex flex-col items-center gap-1.5 text-center md:flex-row md:gap-3 md:text-left'>
          <span className='block size-11 shrink-0'>{icon}</span>
          <span className='flex flex-col items-center md:items-start'>
            <span className='flex flex-col items-center gap-1 md:flex-row md:gap-2'>
              <Text as='span' size='md' weight='semibold'>
                {name}
              </Text>
              {soon ? <Badge variant='label'>Soon</Badge> : null}
            </span>
            <Text as='span' size='sm' tone='muted' className='hidden md:block'>
              {line}
            </Text>
          </span>
        </span>
      </Card>
    </NextLink>
  )
}

/** One merged task: its mark, its title in two lines at most, and how long ago it was merged. */
const Merged = memo(function Merged({ entry, now }: { entry: MergedEntry; now: number }) {
  const { task, href } = entry
  const row = (
    <span className='grid grid-cols-[auto_1fr_auto] items-center gap-3 py-1.5'>
      <TaskStateIcon state='merged' size='lg' />
      <Text as='span' size='md' className='line-clamp-2 min-w-0'>
        {task.title ? taskSentence(task.title) : `Task ${task.task}`}
      </Text>
      <Text as='span' size='sm' tone='muted'>
        {task.prStateSince && now ? ageText(now, task.prStateSince) : ''}
      </Text>
    </span>
  )
  return (
    <li className='border-t border-border first:border-t-0'>
      {href ? (
        <NextLink href={href} variant='unstyled' data-quiet-merged={task.task}>
          {row}
        </NextLink>
      ) : (
        <span data-quiet-merged={task.task}>{row}</span>
      )}
    </li>
  )
})

/**
 * The board with nothing at work, on one screen: the Brain listening, the other screens, and what waits on
 * someone beside what was merged last. Everything the full board holds stays one press away.
 */
export function QuietBoard({
  waiting,
  waitingTotal,
  merged,
  now,
  site,
  statisticsHref,
  findingsHref,
  proposalsHref,
  status,
  onShowAll
}: {
  /** The rows of the tasks that wait on someone, already drawn. */
  waiting: ReactNode
  waitingTotal: number
  merged: readonly MergedEntry[]
  now: number
  /** The public site that describes a screen this app does not have yet. */
  site: string
  statisticsHref: string
  /** Where the app's own Findings screen is; without one the card says "Soon" and leads to the public site. */
  findingsHref?: string
  /** The same for Proposals. */
  proposalsHref?: string
  /** What the screen says about the board under the radar. */
  status: string
  onShowAll: () => void
}) {
  return (
    <div
      className='mx-auto flex w-full max-w-7xl flex-1 flex-col justify-evenly gap-6 px-3 py-2 md:px-8'
      data-slot='quiet-board'
    >
      <div role='status' data-board-empty={status}>
        <Listening title='No worker coding now' tight />
      </div>
      <nav aria-label='More of the Brain' className='grid grid-cols-3 gap-2 md:flex md:justify-center md:gap-4'>
        <Door name='Statistics' line='What the runs show' href={statisticsHref} icon={<TelemetryIcon size='fill' />} />
        <Door
          name='Findings'
          line='What keeps costing you'
          href={findingsHref ?? `${site}/brain/findings`}
          icon={<FindingsIcon size='fill' />}
          soon={findingsHref === undefined}
        />
        <Door
          name='Proposals'
          line='It proposes. You decide'
          href={proposalsHref ?? `${site}/brain/proposals`}
          icon={<ProposalsIcon size='fill' />}
          soon={proposalsHref === undefined}
        />
      </nav>
      <div className='grid gap-6 lg:grid-cols-12 lg:gap-10'>
        <section aria-label='Waiting on someone' className='flex min-w-0 flex-col gap-2 lg:col-span-7'>
          <Eyebrow>Waiting on someone</Eyebrow>
          {waitingTotal === 0 ? (
            <Text as='p' size='md' tone='muted'>
              Nothing waits on anyone.
            </Text>
          ) : (
            waiting
          )}
          <Button
            variant='outline'
            size='sm'
            className='self-center lg:self-start'
            onClick={onShowAll}
            data-board-control='all'
          >
            {waitingTotal > WAITING_SHOWN ? `Show all ${waitingTotal} on the board` : 'Show the whole board'}
          </Button>
        </section>
        {merged.length > 0 ? (
          <section aria-label='Last merged' className='flex min-w-0 flex-col gap-2 lg:col-span-5'>
            <Eyebrow>Last merged</Eyebrow>
            <ul aria-label='Last merged tasks' className='flex flex-col'>
              {merged.map((entry) => (
                <Merged key={entry.key} entry={entry} now={now} />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
