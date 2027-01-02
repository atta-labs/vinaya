'use client'

/**
 * The board's Clock view: every task on one time axis. A box is a round and a bar in it is one seat's turn, each at its
 * recorded time, so the gap between two bars is a wait.
 */
import { Fragment } from 'react'
import { seatTitle, type TaskView } from '@vinaya/mission-control'
import { ACTIVITY_GLYPH_STATE_LABELS, ActivityGlyph, Button, FrameSurface, StatusMark, Text } from '../components'
import { clockText, UNKNOWN_WORD as UNKNOWN } from '../lib/format'
import { cn } from '../lib/utils'
import { AdviceMark, askedAdvice } from './advice-trail'
import {
  type ClockWindow,
  clockWindow,
  isLive,
  placeOf,
  roundEnd,
  boxPlaces,
  roundStart,
  turnReach,
  turnsOf
} from './clock-window'
import { RunningLight } from './running-light'
import {
  clockRound,
  lastSignClass,
  lastSignText,
  notBegun,
  nowClass,
  ROW_EDGES,
  roundStatus,
  type Seat,
  seatMark,
  taskSentence
} from './task-words'

export type BoardRow = { repositoryId: string; repository: string; task: TaskView }

const BAR_FILL: Record<Seat['state'], string> = {
  not_started: 'bg-muted-foreground/30',
  working: 'bg-foreground',
  done: 'bg-success',
  // hollow and dashed, so it differs from an approval by more than colour
  changes_requested: 'border border-dashed border-destructive bg-destructive/20',
  needs_you: 'bg-warning-ink',
  no_word: 'bg-muted-foreground/60',
  no_verdict: 'bg-muted-foreground/60'
}

/** A box's tint by how its round stands, and the one short word that fits in it. */
function boxOf(task: TaskView, round: TaskView['rounds'][number], latest: boolean, word: string) {
  if (latest && task.state === 'needs_you') return { tint: 'border-warning/50 bg-warning/10', short: 'Waiting' }
  if (round.outcome === 'green') return { tint: 'border-success/50 bg-success/10', short: word }
  if (round.outcome === 'changes_requested')
    return { tint: 'border-destructive/50 bg-destructive/10', short: 'Changes' }
  if (round.outcome === 'escalated') return { tint: 'border-warning/50 bg-warning/10', short: word }
  return { tint: 'border-border bg-muted/40', short: word }
}

const COLUMNS =
  '@min-[1100px]/board:grid-cols-[minmax(0,300px)_minmax(0,1fr)_minmax(0,280px)] @min-[1100px]/board:items-center @min-[1100px]/board:gap-x-4 @min-[1100px]/board:gap-y-0'

/** A seat's lane, as high as its mark: the marks beside the track and the bars in its boxes stand on the same lines. */
const LANES = 'flex flex-col justify-center gap-0.5'
const LANE = 'h-7 shrink-0'

/** The axis stops a little before the now line, so a round still going is seen to run towards it, not to touch it. */
const AXIS = 'absolute inset-y-0 left-0 right-2'

// a share of the track, never rounded: a whole percent is several pixels, which spaces the hours unevenly
const exactPercent = (share: number) => `${(share * 100).toFixed(3)}%`
const at = (window: ClockWindow, time: number) => exactPercent(placeOf(window, time))

/** How long the light takes along a bar: slower than on a wire, since a bar can be most of the track. */
const LIGHT_SECONDS = 2.6

/** One task's rounds on the axis. */
function Track({ row, window, now, animated }: { row: BoardRow; window: ClockWindow; now: number; animated: boolean }) {
  const { task } = row
  const rounds = [...task.rounds].sort((a, b) => a.n - b.n)
  const latest = rounds.at(-1)?.n
  // every round's seats on the lanes of the newest round's, whose marks stand beside the track
  const order = rounds.at(-1)?.seats.map(({ seat }) => seat) ?? []
  const lanesOf = (seats: Seat[]) => [
    ...order.map((name) => ({ name, seat: seats.find(({ seat }) => seat === name) })),
    ...seats.filter(({ seat }) => !order.includes(seat)).map((seat) => ({ name: seat.seat, seat }))
  ]
  const timed = rounds.flatMap((round) => {
    const start = roundStart(round)
    const end = roundEnd(task, round, now)
    return start === null || end === null ? [] : [{ round, start, end }]
  })
  const shown = timed.filter(({ end }) => end > window.from)
  const places = boxPlaces(
    shown.map(({ start, end }) => ({ from: placeOf(window, start), to: placeOf(window, end) })),
    'var(--spacing) * 8'
  )
  const note =
    rounds.length === 0
      ? 'No round yet'
      : timed.length === 0
        ? 'Round times unknown'
        : shown.length === 0
          ? 'Its rounds ended before this stretch'
          : null
  // every box holds as many question lanes as the round with the most, so the seats' lanes stay level
  const questions = Math.max(0, ...rounds.map((round) => askedAdvice(round).length))
  return (
    <div className='flex min-w-0 flex-col self-stretch'>
      <div className='relative flex min-w-0 flex-1 flex-col' data-cell='track'>
        <span aria-hidden className={AXIS}>
          {window.ticks.map((tick) => (
            <span key={tick} className='absolute inset-y-0 w-px bg-border' style={{ left: at(window, tick) }} />
          ))}
        </span>
        <span aria-hidden className='absolute inset-y-0 right-0 w-px bg-ring' />
        <div
          className='relative min-h-30 flex-1'
          // one more lane's height for each question, so no lane of a crowded round is cut
          style={questions > 0 ? { minHeight: `calc(var(--spacing) * ${30 + 7.5 * questions})` } : undefined}
        >
          {note ? (
            <Text as='span' size='xs' tone='muted' className='absolute inset-y-0 left-2 flex items-center'>
              {note}
            </Text>
          ) : null}
          <ul aria-label={`Rounds of task ${task.task}`} className={cn('m-0 list-none p-0', AXIS)}>
            {shown.map(({ round, start, end }, place) => {
              const status = roundStatus(task, round, round.n === latest)
              const from = Math.max(start, window.from)
              const box = boxOf(task, round, round.n === latest, status.word)
              const live = isLive(task, round)
              return (
                <li
                  key={round.n}
                  className={cn(
                    'absolute inset-y-1 overflow-hidden rounded-md border px-1',
                    box.tint,
                    // still going: open towards now, with no edge and no corners on that side
                    live && 'rounded-r-none border-r-0 pr-0'
                  )}
                  style={places[place]}
                  title={`Round ${round.n}: ${status.word}`}
                  data-clock-round={round.n}
                  data-live={live ? '' : undefined}
                >
                  {/* one line high: a word that does not fit wraps below it and is cut whole, never in half */}
                  <Text
                    as='span'
                    aria-hidden
                    size='xs'
                    weight='semibold'
                    tone='foreground'
                    className='absolute inset-x-1 top-1 flex h-4 flex-wrap gap-x-1 overflow-hidden'
                  >
                    <span>R{round.n}</span>
                    <span className='whitespace-nowrap font-normal'>{box.short}</span>
                  </Text>
                  <span className='sr-only'>
                    Round {round.n}: {status.word}
                  </span>
                  <span className={cn('h-full', LANES)}>
                    {lanesOf(round.seats).map(({ name, seat }) => {
                      const turns = seat ? turnsOf(seat) : []
                      return (
                        <span key={name} className={cn('flex items-center', LANE)}>
                          <span className='relative h-2 flex-1'>
                            {seat
                              ? turns.map((turn, index) => {
                                  const began = turn.startedAt
                                  const ended = turnReach(task, round, seat, index, now)
                                  const which = turns.length > 1 ? `, turn ${index + 1} of ${turns.length}` : ''
                                  const words = `${seatTitle(seat.seat)}${which}: ${ACTIVITY_GLYPH_STATE_LABELS[turn.state]}, ${clockText(began, task.timeZone)} to ${turn.endedAt === null ? (ended === null ? 'end unknown' : 'now') : clockText(turn.endedAt, task.timeZone)}`
                                  const left = began === null ? null : Math.max(began, from)
                                  const drawn = left !== null && ended !== null && ended > from && end > from
                                  // a start whose end nobody recorded is an open mark, never a bar
                                  const unended = ended === null && began !== null && began >= from && end > from
                                  return (
                                    <Fragment key={`${began}-${turn.endedAt}-${turn.state}`}>
                                      <span className='sr-only'>{words}</span>
                                      {drawn ? (
                                        <span
                                          aria-hidden
                                          title={words}
                                          className={cn(
                                            'absolute inset-y-0 min-w-2 overflow-hidden rounded-full',
                                            BAR_FILL[turn.state],
                                            live && turn.endedAt === null && 'rounded-r-none'
                                          )}
                                          style={{
                                            left: exactPercent((left - from) / (end - from)),
                                            width: exactPercent(Math.max(0, Math.min(ended, end) - left) / (end - from))
                                          }}
                                        >
                                          {animated && turn.state === 'working' ? (
                                            <RunningLight seconds={LIGHT_SECONDS} />
                                          ) : null}
                                        </span>
                                      ) : null}
                                      {unended ? (
                                        <span
                                          aria-hidden
                                          title={words}
                                          className='absolute inset-y-0 w-1.5 rounded-l-full border-y border-l border-foreground'
                                          style={{
                                            left: `min(${exactPercent((began - from) / (end - from))}, 100% - var(--spacing) * 1.5)`
                                          }}
                                          data-turn-end='unknown'
                                        />
                                      ) : null}
                                    </Fragment>
                                  )
                                })
                              : null}
                          </span>
                        </span>
                      )
                    })}
                    {Array.from({ length: questions }, (_, index) => {
                      const entry = askedAdvice(round)[index]
                      return (
                        <span
                          key={`question-${index}`}
                          className={cn('flex min-w-0 items-center overflow-hidden', LANE)}
                        >
                          {entry ? <AdviceMark advice={entry} animated={animated} timeZone={task.timeZone} /> : null}
                        </span>
                      )
                    })}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </div>
  )
}

/** The facts of one task beside its track: what the Line view's row says. */
function Facts({ row, animated, onOpen }: { row: BoardRow; animated: boolean; onOpen: Open }) {
  const { task, repository, repositoryId } = row
  const title = taskSentence(task.title, task.task)
  const sources = task.sources ?? []
  const beforeRun = notBegun(task)
  const model = task.model ?? (beforeRun ? null : 'model unknown')
  const machine = task.machine ?? (beforeRun ? null : 'machine unknown')
  return (
    <div className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3'>
      <StatusMark kind='task' state={task.state} size='lg' iconOnly animated={animated} />
      <div className='flex min-w-0 flex-col gap-1'>
        <Button
          variant='link'
          size='block'
          title={task.title ?? title}
          aria-haspopup='dialog'
          className='min-w-0'
          onClick={(event) => onOpen(repositoryId, task.task, event.currentTarget)}
        >
          <Text as='span' size='md' weight='semibold' tone='foreground' leading='snug' className='wrap-anywhere'>
            {title}
          </Text>
        </Button>
        <Text as='div' size='xs' family='mono' tone='muted' className='flex flex-wrap gap-x-2 wrap-anywhere'>
          <span className='text-foreground'>{repository}</span>
          <span>#{task.task}</span>
          {model !== null ? <span>{model}</span> : null}
          {machine !== null ? <span>{machine}</span> : null}
          {task.group ? <span>{task.group}</span> : null}
          {task.milestone ? <span>{task.milestone}</span> : null}
          {sources.length > 0 ? (
            <span className='underline decoration-dotted' title={sources.join('\n')}>
              {sources.length} {sources.length === 1 ? 'source' : 'sources'}
            </span>
          ) : null}
        </Text>
      </div>
    </div>
  )
}

/** The newest round's agents, each level with its bars, then what is happening now, how old the last sign is, and where the task stands against its limit. */
function Now({ row, now, animated, onOpen }: { row: BoardRow; now: number; animated: boolean; onOpen: Open }) {
  const { task, repositoryId } = row
  const round = [...task.rounds].sort((a, b) => a.n - b.n).at(-1)
  const seats = round?.seats ?? []
  return (
    <div className='flex min-w-0 items-center gap-3 @min-[1100px]/board:col-start-3 @min-[1100px]/board:row-start-1'>
      <span className={LANES} data-cell='seats'>
        {seats.map((seat) => (
          <span key={seat.seat} className={cn('flex items-center justify-center', LANE)}>
            <ActivityGlyph mark={seatMark(seat.seat)} state={seat.state} seat={seat.seat} animated={animated} />
          </span>
        ))}
        {Array.from({ length: Math.max(0, ...task.rounds.map((each) => askedAdvice(each).length)) }, (_, index) => (
          <span key={`question-${index}`} aria-hidden className={LANE} />
        ))}
      </span>
      <div className='flex min-w-0 flex-1 flex-col gap-1'>
        <Text as='p' size='sm' leading='snug' className={cn('m-0', nowClass(task))}>
          {task.nowLine || UNKNOWN}
        </Text>
        <Text as='span' size='xs' family='mono' className={lastSignClass(task)}>
          {lastSignText(now, task)}
        </Text>
        {notBegun(task) ? null : (
          <Text as='span' size='xs' tone='muted'>
            {clockRound(task)}, {task.pr === null ? 'no pull request yet' : `PR ${task.pr}`}
          </Text>
        )}
        {task.state === 'needs_you' ? (
          <Button
            size='sm'
            aria-haspopup='dialog'
            className='self-start'
            data-board-control='decision'
            onClick={(event) => onOpen(repositoryId, task.task, event.currentTarget)}
          >
            See the decision
          </Button>
        ) : null}
      </div>
    </div>
  )
}

type Open = (repository: string, task: number, button: HTMLButtonElement) => void

/** `animated` false holds the light and the icons still; the clock and the axis go on, since they are the time itself. */
export function ClockView({
  rows,
  now,
  animated,
  onOpen
}: {
  rows: BoardRow[]
  now: number
  animated: boolean
  onOpen: Open
}) {
  const window = clockWindow(
    rows.map((row) => row.task),
    now
  )
  const zone = rows[0]?.task.timeZone
  const time = (value: number) => clockText(value, zone).slice(0, 5)
  return (
    <div className='flex flex-col gap-2' data-board-part='clock'>
      <FrameSurface className={cn('grid px-4 py-2', COLUMNS)}>
        <Text as='span' size='sm' tone='muted' className='hidden @min-[1100px]/board:block'>
          Task
        </Text>
        <div aria-hidden className='relative flex min-h-6 items-center'>
          <span className={cn('flex items-center', AXIS)}>
            {window.ticks.map((tick) => (
              <Text
                key={tick}
                as='span'
                size='xs'
                family='mono'
                tone='muted'
                className='absolute -translate-x-1/2 whitespace-nowrap'
                style={{ left: at(window, tick) }}
              >
                {time(tick)}
              </Text>
            ))}
          </span>
          <Text as='span' size='xs' family='mono' weight='bold' tone='accent' className='absolute right-0'>
            {clockText(now, zone)}
          </Text>
        </div>
        <Text as='span' size='sm' tone='muted' className='hidden @min-[1100px]/board:block'>
          Now
        </Text>
      </FrameSurface>
      <ul aria-label='Tasks' className='m-0 flex list-none flex-col gap-2 p-0' data-board-part='list'>
        {rows.map((row) => (
          <li
            key={`${row.repositoryId}:${row.task.task}`}
            data-task-row=''
            data-task={row.task.task}
            data-state={row.task.state}
            className='flex flex-col'
          >
            <FrameSurface className={cn('grid grid-cols-1 gap-3 px-4 py-3', COLUMNS, ROW_EDGES[row.task.state])}>
              <Facts row={row} animated={animated} onOpen={onOpen} />
              <Track row={row} window={window} now={now} animated={animated} />
              <Now row={row} now={now} animated={animated} onOpen={onOpen} />
            </FrameSurface>
          </li>
        ))}
      </ul>
      <Text as='p' size='xs' tone='muted' className='m-0 px-4 pb-1'>
        Each box is a round and each bar one seat's turn, at its recorded time ({zone ?? 'UTC'}), from{' '}
        {time(window.from)}. The gap between two bars is a wait.
      </Text>
    </div>
  )
}
