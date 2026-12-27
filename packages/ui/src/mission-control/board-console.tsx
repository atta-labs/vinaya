'use client'

/**
 * The board's Console view, two columns that fill the window and scroll each on its own: the tasks under their
 * states, and the picked one in full with its stations, rounds, facts and terminal.
 */
import { type MissionControlLinks, TASK_STATE_NAMES, type TaskStateName, type TaskView } from '@vinaya/mission-control'
import { ArrowUpRight, ListChecks } from 'lucide-react'
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityGlyph,
  Button,
  DescriptionItem,
  DescriptionList,
  FrameSurface,
  Heading,
  PullRequestIcon,
  STATUS_TABLE,
  StationTile,
  StatusMark,
  TaskStateIcon,
  Text,
  Wire
} from '../components'
import { durationText, elapsedBetween, tokenText, UNKNOWN_WORD as UNKNOWN } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { ScrollBox } from '../lib/scroll-box'
import { cn } from '../lib/utils'
import type { BoardRow } from './board-clock'
import { RoundCard } from './round-card'
import { roundLasted, runningMs, taskTokens, waitedMs } from './task-facts'
import { TaskTerminal } from './task-terminal'
import {
  lastSignClass,
  lastSignText,
  nowClass,
  PULL_REQUEST_WORDS,
  ROW_EDGES,
  type Seat,
  seatMark,
  stationOf,
  taskSentence
} from './task-words'

type Open = (repository: string, task: number, button: HTMLButtonElement) => void

const keyOf = (row: BoardRow) => `${row.repositoryId}:${row.task.task}`

/** The seats of a task's latest round. */
function latestSeats(task: TaskView): Seat[] {
  return [...task.rounds].sort((a, b) => a.n - b.n).at(-1)?.seats ?? []
}

function TaskList({
  rows,
  zeroStates,
  picked,
  now,
  onPick
}: {
  rows: BoardRow[]
  zeroStates: readonly TaskStateName[]
  picked: string
  now: number
  onPick: (key: string) => void
}) {
  return (
    <FrameSurface className='flex min-h-full min-w-0 flex-col gap-1 p-2'>
      {TASK_STATE_NAMES.map((state) => {
        const held = rows.filter((row) => row.task.state === state)
        if (held.length === 0) return null
        return (
          <div key={state} role='group' aria-label={STATUS_TABLE.task[state].word} className='flex flex-col'>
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
                  variant='ghost'
                  size='block'
                  aria-pressed={on}
                  data-task-row=''
                  data-task={row.task.task}
                  data-state={row.task.state}
                  onClick={() => onPick(keyOf(row))}
                  className={cn(
                    'flex w-full flex-col items-stretch gap-1.5 whitespace-normal rounded-lg border border-transparent px-3 py-2 text-left -outline-offset-2',
                    on && 'border-input bg-accent'
                  )}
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
      {zeroStates.length > 0 ? (
        <ul aria-label='States with no task' className='m-0 mt-1 list-none border-t border-border p-0 pt-2'>
          {zeroStates.map((state) => (
            <li key={state} className='flex items-center gap-2 px-3 py-1 text-muted-foreground'>
              <TaskStateIcon state={state} animated={false} className='border-transparent text-current' />
              <Text as='span' size='sm' tone='muted' className='flex-1'>
                {STATUS_TABLE.task[state].word}
              </Text>
              <Text as='span' size='sm' tone='muted'>
                0
              </Text>
            </li>
          ))}
        </ul>
      ) : null}
    </FrameSurface>
  )
}

/** One step of the line: its tile, the wire to the next, its name and where it stands. */
function Step({
  name,
  words,
  last = false,
  done = false,
  children
}: {
  name: string
  words: string
  last?: boolean
  done?: boolean
  children: ReactNode
}) {
  return (
    <li className='relative flex min-w-0 flex-col items-center gap-1.5 text-center'>
      {last ? null : <Wire done={done} className='absolute top-8 left-1/2 w-full' />}
      {children}
      <Text as='span' size='sm' weight='semibold' tone='foreground'>
        {name}
      </Text>
      <Text as='span' size='xs' tone='muted'>
        {words}
      </Text>
    </li>
  )
}

const SEAT_WORDS: Record<Seat['state'], string> = {
  not_started: 'not started',
  working: 'working',
  done: 'done',
  changes_requested: 'changes requested',
  needs_you: 'waiting on you',
  no_word: 'no word',
  no_verdict: 'no verdict'
}

/** The latest round as a line: the Developer, the checks, the reviewers and the pull request. */
function Stations({ task, now, animated }: { task: TaskView; now: number; animated: boolean }) {
  const round = [...task.rounds].sort((a, b) => a.n - b.n).at(-1)
  const seats = round?.seats ?? []
  const developer = seats.find((seat) => seatMark(seat.seat) === 'developer')
  const reviewers = seats.filter((seat) => seatMark(seat.seat) !== 'developer')
  const spent = developer
    ? elapsedBetween(developer.startedAt, developer.endedAt ?? (developer.state === 'working' ? now : null))
    : null
  const checks = round?.checksGreen ?? null
  const reviewersAt = reviewers.length > 0 ? stationOf(reviewers) : 'idle'
  const glyphs = (held: Seat[]) =>
    held.map((seat) => (
      <ActivityGlyph
        key={seat.seat}
        size='lg'
        mark={seatMark(seat.seat)}
        state={seat.state}
        seat={seat.seat}
        animated={animated}
      />
    ))
  return (
    <ol className='m-0 grid list-none grid-cols-4 gap-x-2 p-0'>
      <Step
        name='Developer'
        words={developer ? `${SEAT_WORDS[developer.state]}, ${durationText(spent)}` : 'not started'}
        done={developer?.state === 'done'}
      >
        <StationTile at={developer ? stationOf([developer]) : 'idle'} size='lg' pulse={false}>
          {developer ? glyphs([developer]) : null}
        </StationTile>
      </Step>
      <Step
        name='Checks'
        words={checks === null ? 'not recorded' : checks ? 'passed' : 'failed'}
        done={checks === true}
      >
        <StationTile at={checks === null ? 'idle' : checks ? 'done' : 'back'} size='lg' pulse={false}>
          <ListChecks aria-hidden className='size-6' />
        </StationTile>
      </Step>
      <Step
        name='Reviewers'
        words={
          reviewers.length === 0
            ? 'not started'
            : [...new Set(reviewers.map((seat) => SEAT_WORDS[seat.state]))].join(' and ')
        }
        done={reviewersAt === 'done'}
      >
        <StationTile at={reviewersAt} size='lg' pulse={false} className='w-28 max-w-full'>
          {glyphs(reviewers)}
        </StationTile>
      </Step>
      <Step
        name={task.pr === null ? 'Pull request' : `PR ${task.pr}`}
        words={task.prState === null ? 'none yet' : PULL_REQUEST_WORDS[task.prState].toLowerCase()}
        last
      >
        <StationTile
          at={task.prState === 'merged' || task.prState === 'approved' ? 'done' : 'idle'}
          size='lg'
          pulse={false}
        >
          <PullRequestIcon state={task.prState} className='border-transparent [&>svg]:size-6' />
        </StationTile>
      </Step>
    </ol>
  )
}

function facts(row: BoardRow, now: number): [string, string][] {
  const { task } = row
  const tokens = taskTokens(task)
  const sources = task.sources ?? []
  return [
    ['Task', `${row.repository} #${task.task}`],
    ...(task.group ? ([['Batch', task.group]] as [string, string][]) : []),
    ...(task.milestone ? ([['Milestone', task.milestone]] as [string, string][]) : []),
    ['Model', task.model ?? UNKNOWN],
    ['Machine', task.machine ?? UNKNOWN],
    ['Running for', durationText(runningMs(task, now))],
    ['Waited on you', durationText(waitedMs(task, now))],
    ['Tokens', tokenText(tokens.known, { partial: tokens.partial ? ' + unknown' : '' })],
    ['Sources', `${sources.length} ${sources.length === 1 ? 'document' : 'documents'}`]
  ]
}

function Picked({
  row,
  now,
  links,
  animated,
  onOpen
}: {
  row: BoardRow
  now: number
  links?: MissionControlLinks
  animated: boolean
  onOpen: Open
}) {
  const { task, repository, repositoryId } = row
  const href = links?.taskHref?.(repository, task.task) ?? null
  const readFor = links?.readTerminal
  const read = useMemo(() => readFor?.(repository, task.task), [readFor, repository, task.task])
  const rounds = [...task.rounds].sort((a, b) => b.n - a.n)
  const open = (
    <>
      Open task
      <ArrowUpRight aria-hidden />
    </>
  )
  return (
    <div className='flex min-w-0 flex-col gap-2' data-console-task={task.task}>
      <FrameSurface className={cn('flex flex-col gap-4 px-5 py-4', ROW_EDGES[task.state])}>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <Heading level={3} size='xl' weight='semibold' tone='foreground' className='m-0 min-w-0 flex-1 wrap-anywhere'>
            {taskSentence(task.title)}
          </Heading>
          {href ? (
            <Button asChild variant='outline' size='sm'>
              <NextLink href={href} variant='unstyled'>
                {open}
              </NextLink>
            </Button>
          ) : (
            <Button
              variant='outline'
              size='sm'
              aria-haspopup='dialog'
              onClick={(event) => onOpen(repositoryId, task.task, event.currentTarget)}
            >
              {open}
            </Button>
          )}
        </div>
        <Text as='p' size='md' className='m-0'>
          <span className={nowClass(task)}>{task.nowLine || UNKNOWN}</span>{' '}
          <span className={lastSignClass(task)}>{lastSignText(now, task)}</span>
        </Text>
        <Stations task={task} now={now} animated={animated} />
      </FrameSurface>
      <div className='grid grid-cols-1 items-start gap-2 @min-[720px]/picked:grid-cols-2'>
        <div className='flex min-w-0 flex-col gap-2' aria-label='Rounds' role='group'>
          {rounds.length === 0 ? (
            <FrameSurface className='px-5 py-4'>
              <Text size='sm' tone='muted' className='m-0'>
                No rounds recorded.
              </Text>
            </FrameSurface>
          ) : (
            rounds.map((round) => (
              <RoundCard
                key={round.n}
                className='shrink-0'
                round={round}
                lasted={roundLasted(task, round, now)}
                runStartedAt={task.startedAt}
                timeZone={task.timeZone}
              />
            ))
          )}
        </div>
        <FrameSurface className='px-5 py-4'>
          <DescriptionList>
            {facts(row, now).map(([term, value]) => (
              <DescriptionItem key={term} term={term} termTone='muted'>
                {value}
              </DescriptionItem>
            ))}
          </DescriptionList>
        </FrameSurface>
      </div>
      {read ? (
        <FrameSurface className='min-w-0 p-3'>
          <TaskTerminal repository={repository} task={task.task} read={read} embedded flow timeZone={task.timeZone} />
        </FrameSurface>
      ) : null}
    </div>
  )
}

/**
 * The height from the element's top to the foot of the window, less the room the page keeps under it, so the page has
 * nothing to scroll. A runtime measure: what stands above differs from page to page.
 */
function useRoomBelow() {
  const box = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      let under = 0
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        under += Number.parseFloat(style.paddingBottom) || 0
        under += Number.parseFloat(style.borderBottomWidth) || 0
      }
      setHeight(window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - under)
    }
    measure()
    window.addEventListener('resize', measure)
    // what stands above can change height after the first draw
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(document.body)
    return () => {
      window.removeEventListener('resize', measure)
      watch?.disconnect()
    }
  }, [])
  return { box, height }
}

export function ConsoleView({
  rows,
  zeroStates,
  now,
  links,
  animated,
  onOpen
}: {
  rows: BoardRow[]
  zeroStates: readonly TaskStateName[]
  now: number
  links?: MissionControlLinks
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
      className='grid min-h-120 grid-cols-[300px_minmax(0,1fr)] grid-rows-1 gap-2'
      style={{ height }}
      data-board-part='console'
    >
      <ScrollBox as='section' aria-label='Task list' className='min-h-0 overflow-y-auto rounded-xl -outline-offset-2'>
        <TaskList rows={rows} zeroStates={zeroStates} picked={keyOf(row)} now={now} onPick={setPick} />
      </ScrollBox>
      {/* a box of its own for each task, so a pick shows it from the top */}
      <ScrollBox
        as='section'
        key={keyOf(row)}
        aria-label='Picked task'
        className='@container/picked min-h-0 min-w-0 overflow-y-auto rounded-xl -outline-offset-2'
        data-scroll-box=''
      >
        <Picked row={row} now={now} links={links} animated={animated} onOpen={onOpen} />
      </ScrollBox>
    </div>
  )
}
