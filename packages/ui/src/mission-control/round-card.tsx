'use client'

/** One round's card: its start, length and outcome, and a row for each seat. The task page and the Console show it. */
import { adviceWithWords } from './advice-trail'
import { UserRound } from 'lucide-react'
import { type ReviewerView, type RoundView, seatTitle, type TaskView } from '@vinaya/mission-control'
import {
  ACTIVITY_GLYPH_STATE_LABELS,
  ActivityGlyph,
  Button,
  FrameSurface,
  Heading,
  StatusMark,
  Text
} from '../components'
import {
  clockText,
  durationText,
  elapsedBetween,
  elapsedSince,
  percentText,
  UNKNOWN_WORD as UNKNOWN,
  updateTimeText
} from '../lib/format'
import { cn } from '../lib/utils'
import { useMotion } from './motion'
import {
  adviceAgents,
  adviceDecision,
  adviceDecisionShort,
  adviceGlyphState,
  adviceVerdict,
  seatMark
} from './task-words'
import type { TerminalTurn } from './task-terminal'

export function confidenceText(round: RoundView): string {
  if (round.confidence != null) return percentText(round.confidence / 100)
  if (round.n === 1) return 'not asked in round one'
  const developer = round.seats.find(({ seat }) => seat === 'developer')?.state
  return developer === 'working' || developer === 'not_started' ? 'not stated yet' : UNKNOWN
}

/** A turn's start, end and length, or in words what there is instead: a turn to come, one at work, a time not recorded. */
function turnTimes(
  { state, startedAt, endedAt }: RoundView['seats'][number],
  now: number | null,
  timeZone: TaskView['timeZone']
): string {
  if (startedAt == null && endedAt == null) {
    if (state === 'not_started') return 'not started yet'
    return state === 'working' && now !== null ? 'working, start not recorded' : 'times not recorded'
  }
  const start = startedAt == null ? 'start not recorded' : clockText(startedAt, timeZone)
  if (endedAt == null) {
    const working = state === 'working' && now !== null
    return `${start} → ${working ? `working, ${durationText(elapsedSince(now, startedAt))}` : 'end not recorded'}`
  }
  const length = elapsedBetween(startedAt, endedAt)
  return `${start} → ${clockText(endedAt, timeZone)}${length === null ? '' : ` · ${durationText(length)}`}`
}

/** A reviewer's blocking count and findings by severity, as one line; `null` when neither was recorded. */
function verdictCounts(reviewer: ReviewerView): string | null {
  const blocking = reviewer.blocking ?? (reviewer.shared ? null : reviewer.findings?.blocking)
  const severities = reviewer.shared ? undefined : reviewer.findings?.severities
  const findings = Object.entries(severities ?? {})
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ')
  const parts = [blocking != null ? `Blocking: ${blocking}` : null, findings ? `Findings: ${findings}` : null]
  const line = parts.filter(Boolean).join(' · ')
  return line === '' ? null : line
}

/** One seat's row in a round, pressed or not. */
const SEAT_ROW = 'grid w-full grid-cols-[28px_minmax(0,1fr)_auto] items-baseline gap-x-2.5 gap-y-1 px-2 py-1.5'

const ADVICE_TONES: Partial<Record<ReturnType<typeof adviceGlyphState>, 'success' | 'warning' | 'destructive'>> = {
  done: 'success',
  needs_you: 'warning',
  changes_requested: 'destructive'
}

export function RoundCard({
  round,
  lasted,
  now,
  runStartedAt,
  timeZone,
  onChoose,
  picture = false,
  wide = false,
  statesConfidence = true,
  plain = false,
  className
}: {
  /** No material on the card, where its container wears it. */
  plain?: boolean
  round: RoundView
  /** The round's length so far (`roundLasted`); `null` when there is none to give. */
  lasted: number | null
  /** The moment a turn at work is counted up to (`countedTo`); `null` when the task no longer runs. */
  now: number | null
  runStartedAt: TaskView['startedAt']
  timeZone: TaskView['timeZone']
  onChoose?: (turn: TerminalTurn) => void
  picture?: boolean
  /** The seats stand side by side where the `picked` container has the room; otherwise one under the other. */
  wide?: boolean
  /** `false` for a task whose Developer states no confidence: its row's detail line is left empty. */
  statesConfidence?: boolean
  className?: string
}) {
  const { paused } = useMotion()
  return (
    <FrameSurface plain={plain} className={cn('flex flex-col overflow-hidden', className)}>
      <div className='flex flex-col gap-0.5 border-b border-border px-3.5 py-3'>
        <div className='flex items-center justify-between gap-2.5'>
          <Heading level={3} plain={picture} size='lg' weight='semibold' tone='foreground' className='m-0'>
            Round {round.n}
          </Heading>
          {round.outcome ? <StatusMark kind='round' state={round.outcome} size='sm' className='shrink-0' /> : null}
        </div>
        {round.startedAt === null && lasted === null ? null : (
          <Text as='span' size='xs' tone='muted'>
            {[
              round.startedAt === null ? null : `started ${updateTimeText(round.startedAt, timeZone)}`,
              lasted === null ? null : durationText(lasted)
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        )}
      </div>
      <div
        className={cn(
          wide && '@min-[1060px]/picked:grid @min-[1060px]/picked:auto-cols-fr @min-[1060px]/picked:grid-flow-col'
        )}
      >
        {round.seats.map((turn) => {
          const { seat, state, startedAt, endedAt } = turn
          const title = seatTitle(seat)
          const reviewer = round.reviewers.find((reviewer) => reviewer.role === seat)
          const counts = reviewer ? verdictCounts(reviewer) : null
          const facts = (
            <>
              <span className='row-span-3 self-start'>
                <ActivityGlyph mark={seatMark(seat)} state={state} seat={title} animated={!paused} />
              </span>
              <Text as='span' size='sm' className='truncate'>
                {title}
              </Text>
              {reviewer ? (
                <StatusMark
                  kind='verdict'
                  state={reviewer.outcome}
                  size='sm'
                  className='self-center font-mono whitespace-nowrap'
                  data-verdict={reviewer.outcome}
                />
              ) : (
                <span />
              )}
              <Text as='span' size='xs' family='mono' tone='muted' className='col-span-2 truncate'>
                {turnTimes(turn, now, timeZone)}
              </Text>
              <Text
                as='span'
                size='xs'
                family='mono'
                tone='muted'
                className={cn('col-span-2 min-h-lh', !wide && 'truncate')}
                title={wide ? undefined : (counts ?? undefined)}
                data-seat-detail
                {...(reviewer ? { 'data-verdict-counts': '' } : {})}
              >
                {seat !== 'developer' ? (counts ?? '') : statesConfidence ? `confidence ${confidenceText(round)}` : ''}
              </Text>
            </>
          )
          // Every seat row is one fixed grid of three lines: the name and the verdict, the times at the row's full width,
          // and the seat's detail (the developer's confidence, a reviewer's counts), kept even when empty, so every row has
          // one height and the rows of every round card line up with each other.
          return (
            <div
              key={seat}
              className={cn(
                'min-w-0 border-border px-1.5 py-1',
                'border-b last:border-b-0',
                wide &&
                  '@min-[1060px]/picked:border-r @min-[1060px]/picked:border-b-0 @min-[1060px]/picked:last:border-r-0'
              )}
              data-seat-row={seat}
            >
              {onChoose ? (
                <Button
                  variant='ghost'
                  size='block'
                  className={SEAT_ROW}
                  aria-label={`Show ${title} in round ${round.n} in the terminal (${ACTIVITY_GLYPH_STATE_LABELS[state]})`}
                  onClick={() => {
                    onChoose({
                      seat: title,
                      round: round.n,
                      startedAt: startedAt ?? runStartedAt ?? null,
                      endedAt: endedAt ?? null,
                      timed: startedAt != null
                    })
                  }}
                >
                  {facts}
                </Button>
              ) : (
                <div className={SEAT_ROW}>{facts}</div>
              )}
            </div>
          )
        })}
      </div>
      {adviceWithWords(round).map((entry, index) => (
        // the same rows as the seats above: name left, result right, then the times and the detail
        <div key={index} className='border-t border-border' data-round-advice=''>
          {adviceAgents(entry).map(({ role, title, mark }) => {
            const session = entry[role]
            const state = adviceGlyphState(session)
            return (
              <div key={role} className='border-b border-border px-1.5 py-1 last:border-b-0' data-advice-agent={role}>
                <div className={SEAT_ROW}>
                  <span className='row-span-3 self-start'>
                    <ActivityGlyph mark={mark} state={state} seat={title} animated={!paused} />
                  </span>
                  <Text as='span' size='sm' className='truncate'>
                    {title}
                  </Text>
                  <Text
                    as='span'
                    size='sm'
                    family='mono'
                    tone={ADVICE_TONES[state] ?? 'muted'}
                    className='self-center whitespace-nowrap'
                  >
                    {adviceVerdict(session)}
                  </Text>
                  <Text as='span' size='xs' family='mono' tone='muted' className='col-span-2 truncate'>
                    {clockText(session.startedAt, timeZone)} → {clockText(session.endedAt, timeZone)} ·{' '}
                    {durationText(session.durationMs)}
                  </Text>
                  <Text as='span' size='xs' family='mono' tone='muted' className='col-span-2 min-h-lh truncate'>
                    {session.agent ?? UNKNOWN} · {session.model ?? UNKNOWN}
                  </Text>
                </div>
              </div>
            )
          })}
          {entry.decision ? (
            <div className='px-1.5 py-1' data-advice-decision=''>
              <div className={SEAT_ROW}>
                <UserRound className='row-span-3 size-6 self-start text-muted-foreground' aria-hidden='true' />
                <Text as='span' size='sm' className='truncate'>
                  Decision
                </Text>
                <Text as='span' size='sm' family='mono' tone='foreground' className='self-center whitespace-nowrap'>
                  {adviceDecisionShort(entry)}
                </Text>
                <Text as='span' size='xs' family='mono' tone='muted' className='col-span-2 truncate'>
                  {clockText(entry.decision.at, timeZone)}
                </Text>
                <Text as='span' size='xs' family='mono' tone='muted' className='col-span-2 min-h-lh truncate'>
                  {adviceDecision(entry)}
                </Text>
              </div>
            </div>
          ) : null}
        </div>
      ))}
    </FrameSurface>
  )
}
