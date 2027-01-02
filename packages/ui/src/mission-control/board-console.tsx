'use client'

/**
 * The board's Console view, two columns that fill the window and scroll each on its own: the tasks under their
 * states, and the picked one on two tabs: its rounds and facts, and its terminal.
 */
import { type MissionControlLinks, TASK_STATE_NAMES, type TaskView } from '@vinaya/mission-control'
import { ArrowUpRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  ActivityGlyph,
  Button,
  DescriptionItem,
  DescriptionList,
  Frame,
  FrameSurface,
  Heading,
  STATUS_TABLE,
  StatusMark,
  Text,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from '../components'
import { durationText, UNKNOWN_WORD as UNKNOWN } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { ScrollBox } from '../lib/scroll-box'
import { cn } from '../lib/utils'
import type { BoardRow } from './board-clock'
import { RoundCard } from './round-card'
import { countedTo, roundLasted, runningMs, taskTokens, tokenWords, waitedMs } from './task-facts'
import { TaskTerminal } from './task-terminal'
import {
  lastSignClass,
  lastSignText,
  nowClass,
  PULL_REQUEST_WORDS,
  ROW_EDGES,
  type Seat,
  seatMark,
  taskSentence
} from './task-words'
import { useRoomBelow } from '../lib/use-room-below'

type Open = (repository: string, task: number, button: HTMLButtonElement) => void

const keyOf = (row: BoardRow) => `${row.repositoryId}:${row.task.task}`

/** The seats of a task's latest round. */
function latestSeats(task: TaskView): Seat[] {
  return [...task.rounds].sort((a, b) => a.n - b.n).at(-1)?.seats ?? []
}

function TaskList({
  rows,
  picked,
  now,
  onPick
}: {
  rows: BoardRow[]
  picked: string
  now: number
  onPick: (key: string) => void
}) {
  return (
    <Frame className='flex min-h-full min-w-0 flex-col gap-4 p-2'>
      {TASK_STATE_NAMES.map((state) => {
        const held = rows.filter((row) => row.task.state === state)
        if (held.length === 0) return null
        return (
          <div key={state} role='group' aria-label={STATUS_TABLE.task[state].word} className='flex flex-col gap-2'>
            <div className='flex items-center justify-between gap-2 px-3 pt-2 pb-1'>
              <StatusMark kind='task' state={state} animated={false} />
              <Text as='span' size='sm' weight='bold' tone='foreground'>
                {held.length}
              </Text>
            </div>
            {held.map((row) => {
              const on = keyOf(row) === picked
              return (
                <Button
                  key={keyOf(row)}
                  variant='item'
                  size='block'
                  aria-pressed={on}
                  data-task-row=''
                  data-task={row.task.task}
                  data-state={row.task.state}
                  onClick={() => onPick(keyOf(row))}
                  className='flex w-full flex-col gap-1.5'
                >
                  <Text as='span' size='sm' weight='semibold' tone='foreground' leading='snug'>
                    {taskSentence(row.task.title)}
                  </Text>
                  <span className='flex items-center gap-2'>
                    <span className='flex gap-0.5'>
                      {latestSeats(row.task).map((seat) => (
                        <ActivityGlyph
                          key={seat.seat}
                          mark={seatMark(seat.seat)}
                          state={seat.state}
                          seat={seat.seat}
                          animated={false}
                        />
                      ))}
                    </span>
                    <span className='flex-1' />
                    <Text as='span' size='xs' family='mono' tone='muted'>
                      #{row.task.task}
                    </Text>
                    <Text as='span' size='xs' family='mono' className={lastSignClass(row.task)}>
                      {lastSignText(now, row.task)}
                    </Text>
                  </span>
                </Button>
              )
            })}
          </div>
        )
      })}
    </Frame>
  )
}

/** The facts that stand as tiles of their own, beside the now line. */
const TOP_FACTS = ['Checks', 'Pull request']

function facts(row: BoardRow, now: number): [string, string][] {
  const { task } = row
  const tokens = taskTokens(task)
  const checks = [...task.rounds].sort((a, b) => a.n - b.n).at(-1)?.checksGreen ?? null
  const sources = task.sources ?? []
  return [
    ['Task', `${row.repository} #${task.task}`],
    ...(task.group ? ([['Batch', task.group]] as [string, string][]) : []),
    ...(task.milestone ? ([['Milestone', task.milestone]] as [string, string][]) : []),
    ['Model', task.model ?? UNKNOWN],
    ['Machine', task.machine ?? UNKNOWN],
    ['Running for', durationText(runningMs(task, now))],
    ['Waited on you', durationText(waitedMs(task, now))],
    ['Checks', checks === null ? 'not recorded' : checks ? 'passed' : 'failed'],
    [
      'Pull request',
      task.prState === null ? 'none yet' : `PR ${task.pr} ${PULL_REQUEST_WORDS[task.prState].toLowerCase()}`
    ],
    ['Tokens', tokenWords(tokens)],
    ['Sources', `${sources.length} ${sources.length === 1 ? 'document' : 'documents'}`]
  ]
}

function Picked({
  row,
  now,
  links,
  onOpen
}: {
  row: BoardRow
  now: number
  links?: MissionControlLinks
  onOpen: Open
}) {
  const { task, repository, repositoryId } = row
  const href = links?.taskHref?.(repository, task.task) ?? null
  const readFor = links?.readTerminal
  const read = useMemo(() => readFor?.(repository, task.task), [readFor, repository, task.task])
  const rounds = [...task.rounds].sort((a, b) => b.n - a.n)
  const all = facts(row, now)
  const shown = [
    ...all.filter(([term]) => TOP_FACTS.includes(term)),
    ...all.filter(([term]) => !TOP_FACTS.includes(term))
  ]
  const open = (
    <>
      Open task
      <ArrowUpRight aria-hidden />
    </>
  )
  return (
    <div className='flex min-h-full min-w-0 flex-col gap-2' data-console-task={task.task}>
      <Heading level={3} className='sr-only'>
        {taskSentence(task.title)}
      </Heading>
      <Tabs defaultValue='overview' className='flex min-w-0 flex-1 flex-col'>
        <div className='sticky top-0 z-20 flex items-end justify-between gap-3 bg-secondary px-1.5 pt-1.5'>
          <TabsList aria-label='Task detail' className='flex-1'>
            <TabsTrigger value='overview'>Overview</TabsTrigger>
            {read ? <TabsTrigger value='terminal'>Terminal</TabsTrigger> : null}
          </TabsList>
          {href ? (
            <Button asChild variant='outline' size='xs' className='mb-2'>
              <NextLink href={href} variant='unstyled'>
                {open}
              </NextLink>
            </Button>
          ) : (
            <Button
              variant='outline'
              size='xs'
              className='mb-2'
              aria-haspopup='dialog'
              onClick={(event) => onOpen(repositoryId, task.task, event.currentTarget)}
            >
              {open}
            </Button>
          )}
        </div>
        <TabsContent value='overview' className='mt-2 flex flex-col gap-2'>
          <div className='grid grid-cols-2 gap-2 @min-[720px]/picked:grid-cols-4'>
            <FrameSurface className={cn('col-span-2 px-3.5 py-3', ROW_EDGES[task.state])}>
              <Text as='p' size='md' className='m-0'>
                <span className={nowClass(task)}>{task.nowLine || UNKNOWN}</span>{' '}
                <span className={lastSignClass(task)}>{lastSignText(now, task)}</span>
              </Text>
            </FrameSurface>
            {shown.slice(0, 2).map(([term, value]) => (
              <FrameSurface key={term} className='px-3.5 py-3'>
                <DescriptionList>
                  <DescriptionItem term={term} termTone='muted' stacked>
                    {value}
                  </DescriptionItem>
                </DescriptionList>
              </FrameSurface>
            ))}
          </div>
          <div className='grid grid-cols-1 gap-2 @min-[720px]/picked:grid-cols-4'>
            <div
              className='flex min-w-0 flex-col gap-2 @min-[720px]/picked:col-span-3'
              aria-label='Rounds'
              role='group'
            >
              {rounds.length === 0 ? (
                <FrameSurface className='flex-1 px-5 py-4'>
                  <Text size='sm' tone='muted' className='m-0'>
                    No rounds recorded.
                  </Text>
                </FrameSurface>
              ) : (
                rounds.map((round) => (
                  <RoundCard
                    key={round.n}
                    wide
                    round={round}
                    lasted={roundLasted(task, round, now)}
                    now={countedTo(task, now)}
                    runStartedAt={task.startedAt}
                    timeZone={task.timeZone}
                  />
                ))
              )}
            </div>
            <FrameSurface className='px-3.5 py-3'>
              <DescriptionList className='grid grid-cols-2 gap-3 @min-[720px]/picked:grid-cols-1'>
                {shown.slice(2).map(([term, value]) => (
                  <DescriptionItem key={term} term={term} termTone='muted' stacked>
                    {value}
                  </DescriptionItem>
                ))}
              </DescriptionList>
            </FrameSurface>
          </div>
          {read ? (
            // the latest lines take whatever height the tiles above leave, and scroll in their own box
            <FrameSurface className='flex min-h-48 min-w-0 flex-1 basis-0 flex-col p-3'>
              <TaskTerminal
                repository={repository}
                task={task.task}
                read={read}
                embedded
                fill
                timeZone={task.timeZone}
              />
            </FrameSurface>
          ) : null}
        </TabsContent>
        {read ? (
          <TabsContent value='terminal' className='mt-2 [&_[data-test-count]]:top-12'>
            <FrameSurface className='min-w-0 p-3'>
              <TaskTerminal
                repository={repository}
                task={task.task}
                read={read}
                embedded
                flow
                timeZone={task.timeZone}
              />
            </FrameSurface>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  )
}

export function ConsoleView({
  rows,
  now,
  links,
  onOpen
}: {
  rows: BoardRow[]
  now: number
  links?: MissionControlLinks
  /** Taken with the other views; this one draws nothing that moves. */
  animated: boolean
  onOpen: Open
}) {
  const [pick, setPick] = useState<string | null>(null)
  const { box, height } = useRoomBelow()
  const row = rows.find((each) => keyOf(each) === pick) ?? rows[0]
  if (!row) return null
  return (
    <div
      ref={box}
      // in a window too short for the two columns they keep a height to read in, and the page scrolls to the rest
      className='grid min-h-120 grid-cols-[300px_minmax(0,1fr)] grid-rows-1 gap-4'
      style={{ height }}
      data-board-part='console'
    >
      {/* the list and the picked task each stand in a container of their own, with the page between them */}
      <Frame className='flex min-h-0 flex-col' data-console-pane='list'>
        <ScrollBox
          as='section'
          aria-label='Task list'
          className='min-h-0 flex-1 overflow-y-auto rounded-xl -outline-offset-2'
        >
          <TaskList rows={rows} picked={keyOf(row)} now={now} onPick={setPick} />
        </ScrollBox>
      </Frame>
      <Frame className='flex min-h-0 min-w-0 flex-col' data-console-pane='task'>
        {/* a box of its own for each task, so a pick shows it from the top */}
        <ScrollBox
          as='section'
          key={keyOf(row)}
          aria-label='Picked task'
          className='@container/picked min-h-0 min-w-0 flex-1 overflow-y-auto rounded-xl -outline-offset-2'
          data-scroll-box=''
        >
          <Picked row={row} now={now} links={links} onOpen={onOpen} />
        </ScrollBox>
      </Frame>
    </div>
  )
}
