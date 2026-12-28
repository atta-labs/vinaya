'use client'

import type { TaskView } from '@vinaya/mission-control'
import { memo, type ReactNode } from 'react'
import { Listening } from '../brain/listening'
import {
  Badge,
  Button,
  Card,
  type CountedState,
  FindingsIcon,
  Heading,
  ProposalsIcon,
  StateCounts,
  TaskStateIcon,
  Text
} from '../components'
import { ageText } from '../lib/format'
import { taskSentence } from './task-words'
import { NextLink } from '../lib/next-link'

/** How many merged tasks and waiting tasks the quiet screen lists. */
export const MERGED_SHOWN = 5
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

/** A step of the Brain that is not built yet, as one card that leads to what it will be. */
function Door({ name, line, href, icon }: { name: string; line: string; href: string; icon: ReactNode }) {
  return (
    <NextLink href={href} variant='unstyled' aria-label={`${name}, soon`} data-quiet-door={name.toLowerCase()}>
      <Card className='h-full px-5 py-3'>
        <span className='flex items-center gap-4 md:gap-6'>
          <span className='block size-12 shrink-0 md:size-16'>{icon}</span>
          <span className='flex min-w-0 flex-col items-start gap-1'>
            <span className='flex flex-wrap items-center gap-2'>
              <Text as='span' size='lg' weight='semibold'>
                {name}
              </Text>
              <Badge variant='label'>Soon</Badge>
            </span>
            <Text as='span' size='md' tone='muted'>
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
 * The board with nothing at work, on one screen: the Brain listening, the counts as one line, what waits on someone
 * beside what was merged last, and the two steps to come. Everything the full board holds stays one press away.
 */
export function QuietBoard({
  counts,
  waiting,
  waitingTotal,
  merged,
  now,
  site,
  status,
  onPick,
  onShowAll
}: {
  counts: Readonly<Record<CountedState, number>> | null
  /** The rows of the tasks that wait on someone, already drawn. */
  waiting: ReactNode
  waitingTotal: number
  merged: readonly MergedEntry[]
  now: number
  /** The public site that says what Findings and Proposals will be. */
  site: string
  /** What the screen says about the board under the radar. */
  status: string
  onPick: (state: CountedState | null) => void
  onShowAll: () => void
}) {
  return (
    <div className='mx-auto flex w-full max-w-7xl flex-1 flex-col justify-between gap-3' data-slot='quiet-board'>
      <div role='status' data-board-empty={status}>
        <Listening title='No worker coding now' tight />
      </div>
      <StateCounts variant='line' counts={counts} onPickedChange={onPick} />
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
      <nav aria-label='Coming next' className='grid grid-cols-2 gap-3 lg:gap-6'>
        <Door
          name='Findings'
          line='What keeps costing you'
          href={`${site}/brain/findings`}
          icon={<FindingsIcon size='fill' />}
        />
        <Door
          name='Proposals'
          line='It proposes. You decide'
          href={`${site}/brain/proposals`}
          icon={<ProposalsIcon size='fill' />}
        />
      </nav>
    </div>
  )
}
