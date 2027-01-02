'use client'

/**
 * A task's line: its rounds as stations on one wire (the Developer, then the reviewers), scrolling to the newest, then
 * the rounds left and the pull request at its end.
 */
import type { RoundView, TaskView } from '@vinaya/mission-control'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { ActivityGlyph, Button, PullRequestIcon, type StationAt, StationTile, Text, Wire } from '../components'
import { type AgeDetail, durationText } from '../lib/format'
import { cn } from '../lib/utils'
import { RunningLight } from './running-light'
import { roundLasted } from './task-facts'
import {
  ADVICE_AGENTS,
  adviceGlyphState,
  PULL_REQUEST_WORDS,
  roundBudget,
  roundStatus,
  type Seat,
  seatMark,
  stationOf
} from './task-words'

/** The page's clock and how its ages read: only what shows a time reads it, so a tick never redraws a row. */
export const ClockContext = createContext<{ now: number; ages: AgeDetail }>({ now: 0, ages: 'unit' })

/** Whether the pull request is approved or merged: the wire reaching it is then lit as done. */
const prLanded = (task: TaskView) => task.prState === 'merged' || task.prState === 'approved'

/** The halo round a station that is working or waiting, beside its tile's own edge. */
const HALOS: Partial<Record<StationAt, string>> = {
  working: 'outline-4 outline-solid outline-ring/16',
  waiting: 'outline-4 outline-solid outline-warning/16'
}

function Station({ seats, animated }: { seats: Seat[]; animated: boolean }) {
  const at = stationOf(seats)
  return (
    <StationTile
      at={at}
      size='md'
      double={seats.length > 1}
      pulse={false}
      className={cn(HALOS[at], seats.length === 2 && 'min-w-20 px-0.5')}
    >
      {seats.map((seat) => (
        <ActivityGlyph
          key={seat.seat}
          size={seats.length > 2 ? 'md' : 'lg'}
          mark={seatMark(seat.seat)}
          state={seat.state}
          seat={seat.seat}
          animated={animated}
        />
      ))}
    </StationTile>
  )
}

/** The wire from the Developer to the reviewers. While a seat of the round works, a light runs along it. */
function RoundWire({ done, lit }: { done: boolean; lit: boolean }) {
  return (
    <Wire done={done} className='w-3 shrink-0'>
      {lit ? <RunningLight /> : null}
    </Wire>
  )
}

/** A round's length; one with none to give, such as one waiting on a person, says only its number and state. */
function RoundDuration({ task, round }: { task: TaskView; round: RoundView }) {
  const { now } = useContext(ClockContext)
  const lasted = roundLasted(task, round, now)
  return lasted === null ? null : durationText(lasted)
}

/** The open question takes precedence over the newest earlier question that was asked. */
function adviceForLine(round: RoundView) {
  const asked = round.advice?.filter((entry) => entry.asked)
  return asked?.find((entry) => entry.open) ?? asked?.at(-1)
}

/**
 * One round: the Developer, the wire, the reviewers, and its number, time and outcome. Side by side every round is a
 * column of the same least width, whatever its row holds, so round N stands at the same place in every row; one that
 * also shows the Advisor is wider, and shifts the rounds after it.
 */
function Round({
  task,
  round,
  latest,
  animated,
  tailDone
}: {
  task: TaskView
  round: RoundView
  latest: boolean
  animated: boolean
  /** Whether the wire leaving the round is lit as done. */
  tailDone: boolean
}) {
  const developers = round.seats.filter((seat) => seatMark(seat.seat) === 'developer')
  const reviewers = round.seats.filter((seat) => seatMark(seat.seat) !== 'developer')
  const advice = adviceForLine(round)
  const agents = advice
    ? ADVICE_AGENTS.map(({ role, title, mark }) => ({
        seat: title,
        mark,
        state: adviceGlyphState(advice[role])
      }))
    : []
  const adviceAt = stationOf(agents)
  const status = roundStatus(task, round, latest)
  return (
    <div
      className='flex shrink-0 items-center gap-3 @min-[700px]/board:min-w-48 @min-[700px]/board:flex-col @min-[700px]/board:items-stretch @min-[700px]/board:gap-2.5'
      data-round-cell={round.seats.length > 0 || advice ? round.n : ''}
    >
      <div className='flex items-center'>
        {developers.length > 0 ? <Station seats={developers} animated={animated} /> : null}
        {developers.length > 0 && reviewers.length > 0 ? (
          <RoundWire
            done={developers.every((seat) => seat.state === 'done')}
            lit={animated && round.seats.some((seat) => seat.state === 'working')}
          />
        ) : null}
        {reviewers.length > 0 ? (
          <span className='flex' data-round-reviewers=''>
            <Station seats={reviewers} animated={animated} />
          </span>
        ) : null}
        {/* a round with no seat recorded: an empty station, dashed */}
        {round.seats.length === 0 && !advice ? <StationTile at='idle' size='md' className='border-dashed' /> : null}
        {advice ? (
          <>
            {round.seats.length > 0 ? (
              <RoundWire done={round.seats.every((seat) => seat.state === 'done')} lit={false} />
            ) : null}
            <StationTile at={adviceAt} size='md' double pulse={false} className={HALOS[adviceAt]}>
              {agents.map(({ seat, mark, state }) => (
                <ActivityGlyph key={mark} mark={mark} state={state} seat={seat} animated={animated} size='lg' />
              ))}
            </StationTile>
          </>
        ) : null}
        {/* the wire to the next round; after the last, to the pull request on a wide board */}
        <Wire
          done={tailDone}
          className={cn('hidden flex-1', latest ? '@min-[1100px]/board:block' : '@min-[700px]/board:block')}
        />
      </div>
      {/* side by side, a round no wider than its words still keeps them clear of the next round's */}
      <div className={cn('flex min-w-0 flex-col', !latest && '@min-[700px]/board:pr-3')}>
        <span className='flex items-baseline gap-2 whitespace-nowrap'>
          <Text as='span' size='xs' weight='medium' tone='foreground' data-round-label={round.n}>
            Round {round.n}
          </Text>
          <Text as='span' size='xs' family='mono' tone='muted'>
            <RoundDuration task={task} round={round} />
          </Text>
        </span>
        <Text as='span' size='xs' className={status.ink}>
          {status.word}
        </Text>
      </div>
    </div>
  )
}

/** The rounds, newest in view: side by side they scroll sideways when they outgrow their room, stacked they do not. */
export function Rounds({ task, animated }: { task: TaskView; animated: boolean }) {
  const strip = useRef<HTMLDivElement>(null)
  const atNewest = useRef(true)
  const settledWidth = useRef(0)
  const [edges, setEdges] = useState({ earlier: false, later: false })
  const rounds = [...task.rounds].sort((a, b) => a.n - b.n)
  const measure = useCallback(() => {
    const el = strip.current
    if (!el) return
    const earlier = el.scrollLeft > 1
    const later = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    // a strip that has just changed width, as when its arrows appear, was not scrolled by the reader
    if (el.clientWidth === settledWidth.current) atNewest.current = !later
    setEdges((prev) => (prev.earlier === earlier && prev.later === later ? prev : { earlier, later }))
  }, [])
  const count = rounds.length
  const adviceStations = rounds.filter(adviceForLine).length
  useEffect(() => {
    const el = strip.current
    if (!el || count === 0) return
    // the newest stays in view until the reader goes back to an earlier one
    const settle = () => {
      settledWidth.current = el.clientWidth
      if (atNewest.current) el.scrollLeft = el.scrollWidth
      measure()
    }
    settle()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(settle)
    observer.observe(el)
    return () => observer.disconnect()
  }, [adviceStations, count, measure])
  const step = (direction: 1 | -1) => strip.current?.scrollBy({ left: direction * 184, behavior: 'smooth' })
  const place =
    'col-span-3 col-start-1 row-start-3 flex min-w-0 items-start gap-1 @min-[1100px]/board:col-auto @min-[1100px]/board:row-auto @min-[1100px]/board:shrink @min-[1100px]/board:grow-0'
  if (count === 0)
    return (
      <div className={place}>
        <Text as='span' size='xs' family='mono' tone='muted' className='self-center'>
          No round yet
        </Text>
      </div>
    )
  // both arrows stand while there is anywhere to go, so a step never changes the strip's width under the reader
  const scrolls = edges.earlier || edges.later
  return (
    <div className={place}>
      {scrolls ? (
        <Button
          variant='ghost'
          size='icon-xs'
          className='mt-3.5'
          aria-label='Earlier rounds'
          disabled={!edges.earlier}
          accessibleWhenDisabled
          onClick={() => step(-1)}
        >
          <ChevronLeft aria-hidden />
        </Button>
      ) : null}
      <div
        ref={strip}
        onScroll={measure}
        className='-m-1.5 flex min-w-0 flex-col gap-2 overflow-x-auto p-1.5 [scrollbar-width:none]! @min-[700px]/board:flex-row @min-[700px]/board:gap-0 [&::-webkit-scrollbar]:hidden'
        data-round-strip=''
      >
        {rounds.map((round, at) => {
          const latest = at === rounds.length - 1
          return (
            <Round
              key={round.n}
              task={task}
              round={round}
              latest={latest}
              animated={animated}
              tailDone={latest ? prLanded(task) : round.seats.every((seat) => seat.state === 'done')}
            />
          )
        })}
      </div>
      {scrolls ? (
        <Button
          variant='ghost'
          size='icon-xs'
          className='mt-3.5'
          aria-label='Later rounds'
          disabled={!edges.later}
          accessibleWhenDisabled
          onClick={() => step(1)}
        >
          <ChevronRight aria-hidden />
        </Button>
      ) : null}
    </div>
  )
}

/** The pull request as the last station on the wire: its sign in its state's colour, the tile's edge in the same one. */
export function PullRequestTile({ state, size }: { state: TaskView['prState']; size: 'lg' | 'md' }) {
  return (
    <StationTile
      at={state === 'approved' ? 'done' : 'idle'}
      size={size}
      className={cn(!state && 'border-dashed border-muted-foreground/45', state === 'merged' && 'border-chart-5/45')}
    >
      <PullRequestIcon state={state ?? null} framed={false} />
    </StationTile>
  )
}

/** The rest of the wire, with the rounds left under it, and the pull request at its end. */
export function LineEnd({ task }: { task: TaskView }) {
  const budget = roundBudget(task)
  const state = task.prState ?? null
  return (
    <div className='col-span-2 col-start-1 row-start-4 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @min-[1100px]/board:col-auto @min-[1100px]/board:row-auto @min-[1100px]/board:min-w-34 @min-[1100px]/board:flex-1 @min-[1100px]/board:flex-nowrap @min-[1100px]/board:items-start @min-[1100px]/board:gap-0'>
      <div className='flex min-w-0 flex-col items-center @min-[1100px]/board:min-w-16 @min-[1100px]/board:flex-1'>
        <Wire
          done={prLanded(task)}
          // reaches over the pull request column's margin, to touch its tile
          className='-mr-2.5 mt-6.5 hidden self-stretch @min-[1100px]/board:block'
        />
        {budget ? (
          <Text
            as='span'
            size='xs'
            tone='muted'
            className='mt-1.5 @min-[1100px]/board:mr-2 @min-[1100px]/board:self-end @min-[1100px]/board:text-right'
            data-rounds-left=''
          >
            <span className='@min-[1100px]/board:hidden'>
              {task.rounds.length > 0
                ? `${budget.of}${task.pr === null ? ', no pull request yet' : ','}`
                : task.pr === null && 'No pull request yet'}
            </span>
            <span className='hidden @min-[1100px]/board:inline'>{budget.left}</span>
          </Text>
        ) : null}
      </div>
      <div
        className={cn(
          'flex items-center gap-2 @min-[1100px]/board:w-18 @min-[1100px]/board:shrink-0 @min-[1100px]/board:flex-col @min-[1100px]/board:gap-2.5',
          // a narrow board has said there is none in its one line
          task.pr === null && budget && 'hidden @min-[1100px]/board:flex'
        )}
        data-cell='pr'
        data-pr={task.pr ?? undefined}
      >
        <PullRequestIcon state={state} size='md' className='@min-[1100px]/board:hidden' />
        <span className='hidden @min-[1100px]/board:inline-flex'>
          <PullRequestTile state={state} size='md' />
        </span>
        <span className='flex gap-1.5 @min-[1100px]/board:flex-col @min-[1100px]/board:items-center @min-[1100px]/board:gap-0'>
          <Text as='span' size='xs' weight='medium' tone='foreground'>
            {task.pr === null ? 'Pull request' : `PR ${task.pr}`}
          </Text>
          <Text as='span' size='xs' tone='muted'>
            {state === null ? 'None yet' : PULL_REQUEST_WORDS[state]}
          </Text>
        </span>
      </div>
    </div>
  )
}
