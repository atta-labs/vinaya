'use client'

import { GitMerge, GitPullRequest, GitPullRequestClosed, type LucideIcon } from 'lucide-react'
import { motion } from 'motion/react'
import type * as React from 'react'
import { cn } from '../lib/utils'
import { AGENT_ICONS } from './agent-icons'
import { Glyph, LINE } from './glyph'
import { SIGNATURE, useIconStill } from './icon-motion'
import { STATUS_TABLE, statusOf } from './status-table'
import { Text } from './typography/text'

/** What the glyph's seat is doing, in the order a round moves through them. */
export type ActivityGlyphState =
  | 'not_started'
  | 'working'
  | 'done'
  | 'changes_requested'
  | 'needs_you'
  | 'no_word'
  | 'no_verdict'

/** The agent icon a seat is drawn with, by its registry name, or a plain mark for a seat with no icon of its own. */
export type ActivityGlyphMark = 'developer' | 'reviewer' | 'security-reviewer' | 'advisor' | 'advice-check' | 'dot'

/** The words that name each state, for hover and for assistive technology. */
export const ACTIVITY_GLYPH_STATE_LABELS: Record<ActivityGlyphState, string> = {
  not_started: STATUS_TABLE.seat.not_started.word.toLowerCase(),
  working: STATUS_TABLE.seat.working.word.toLowerCase(),
  done: STATUS_TABLE.seat.done.word.toLowerCase(),
  changes_requested: STATUS_TABLE.seat.changes_requested.word.toLowerCase(),
  needs_you: STATUS_TABLE.seat.needs_you.word.toLowerCase(),
  no_word: STATUS_TABLE.seat.no_word.word.toLowerCase(),
  no_verdict: STATUS_TABLE.seat.no_verdict.word.toLowerCase()
}

/** The states whose icon is dashed: the line is a second cue where the colour alone could be confused. */
const DASHED_STATES: ReadonlySet<ActivityGlyphState> = new Set(['changes_requested', 'no_word'])

const DASHED = '[&_path]:[stroke-dasharray:3_2] [&_circle]:[stroke-dasharray:3_2]'

/** The icon's accent lines and dots take the state's one colour too, so the whole icon reads as one ink. */
const ONE_INK = '[&_.stroke-ring]:stroke-current [&_.fill-ring]:fill-current'

export type ActivityGlyphProps = Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & {
  mark: ActivityGlyphMark
  state: ActivityGlyphState
  /** The seat's recorded name. It is spoken with the state, and written under the plain mark for a seat with no icon. */
  seat: string
  /** Whether the working glyph may pulse. A page's pause switch passes `false`; a reduced-motion preference stops it either way. */
  animated?: boolean
  /** `md` in a row of its own, `sm` beside small print, `lg` inside a station tile */
  size?: 'sm' | 'md' | 'lg'
}

/**
 * One seat's agent icon in the state it is given. It draws only what it is told: the state is a prop, never worked out
 * from a record. The whole icon, accent included, takes the state's one colour from `STATUS_TABLE`; not started is dimmed.
 * Only the working state moves, and only while `animated` allows it and the reader has not asked for
 * reduced motion.
 */
export function ActivityGlyph({
  mark,
  state,
  seat,
  animated = true,
  size = 'md',
  className,
  ...props
}: ActivityGlyphProps) {
  const dashed = DASHED_STATES.has(state)
  const description = `${seat}: ${ACTIVITY_GLYPH_STATE_LABELS[state]}`
  const pulses = state === 'working' && animated
  const Icon = mark === 'dot' ? null : AGENT_ICONS[mark]
  return (
    <span
      {...props}
      role='img'
      aria-label={description}
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        size === 'sm' ? 'size-4' : size === 'lg' ? 'size-9' : 'size-7',
        // not started: the same grey as no word back, dimmed
        state === 'not_started' ? 'text-muted-foreground/50' : statusOf('seat', state).ink,
        ONE_INK,
        dashed && DASHED,
        pulses && 'motion-safe:animate-pulse',
        className
      )}
      data-glyph=''
      data-mark={mark}
      data-glyph-state={state}
      data-dashed={dashed ? '' : undefined}
      data-pulse={pulses ? '' : undefined}
      title={description}
    >
      {Icon ? (
        <Icon size={size === 'sm' ? 'sidebar' : size === 'lg' ? 'fill' : 'row'} still />
      ) : (
        <span className='flex flex-col items-center'>
          <svg viewBox='0 0 24 24' aria-hidden className='size-4'>
            <circle className='fill-current' cx={12} cy={12} r={3} />
          </svg>
          <Text as='span' size='2xs' leading='none' tone='muted' className='max-w-16 truncate'>
            {seat}
          </Text>
        </span>
      )}
    </span>
  )
}

/** The eight states a task row's first icon names. */
export type TaskStateIconName =
  | 'needs_you'
  | 'presumed_dead'
  | 'stopped_itself'
  | 'needs_a_look'
  | 'running'
  | 'ready_to_merge'
  | 'merged'
  | 'closed'

/**
 * The task state icons share one 24-unit drawing grid and one line weight, so they sit together in a row. Every icon is
 * drawn in its state's one colour (`currentColor`); only Running's live pulse takes the theme's accent.
 */
const STATE_LINE = { ...LINE, strokeWidth: 1.75 } as const

/** A heartbeat on the line, and the same line flat: Running and Presumed dead are one drawing, alive and not. */
const BEAT = 'M4.5 12H7.5L9 6.5L11 17.5L12.5 12H19.5'
const FLAT = 'M4.5 12H7.5L9 12L11 12L12.5 12H19.5'
/** The beat's length in `pathLength` units, so the pulse's dash is measured along the line. */
const BEAT_LENGTH = 49

/** The merge drawing's tick, in the corner the branch leaves free. Ready to merge and Merged both carry it. */
const MERGE_TICK = 'M13.8 6.2l2.3 2.3 4.5-4.8'

const FOREVER = Number.POSITIVE_INFINITY

function StateIconDrawing({ state, still }: { state: TaskStateIconName; still: boolean }) {
  switch (state) {
    case 'running':
      // Alive: the heartbeat in ink, and a pulse in the accent running along the beat, forever.
      return (
        <>
          <path {...STATE_LINE} d={BEAT} />
          {still ? null : (
            <motion.path
              {...STATE_LINE}
              className='stroke-ring'
              strokeWidth={2.1}
              d={BEAT}
              pathLength={BEAT_LENGTH}
              strokeDasharray={`14 ${BEAT_LENGTH - 14}`}
              initial={{ strokeDashoffset: BEAT_LENGTH }}
              animate={{ strokeDashoffset: 0 }}
              transition={{ duration: 1.8, ease: 'linear', repeat: FOREVER }}
            />
          )}
        </>
      )
    case 'presumed_dead':
      // No sign of life: the frame is broken, one last beat weakens to a flat line, then a monitor's dot runs
      // along the flat line, left to right, forever. Still, it is the flat line alone.
      return (
        <>
          {still ? (
            <path {...STATE_LINE} d={FLAT} />
          ) : (
            <>
              <motion.path
                {...STATE_LINE}
                initial={{ d: BEAT }}
                animate={{ d: [BEAT, BEAT, FLAT] }}
                transition={{ duration: 1.8, times: [0, 0.2, 1], ease: SIGNATURE }}
              />
              <motion.circle
                cx={4.5}
                cy={12}
                r={1.4}
                className='fill-current'
                initial={{ x: 0, opacity: 0 }}
                animate={{ x: [0, 15], opacity: [0, 1, 1, 0] }}
                transition={{
                  x: { duration: 2, ease: 'linear', repeat: FOREVER, delay: 1.8 },
                  opacity: { duration: 2, times: [0, 0.1, 0.88, 1], ease: 'linear', repeat: FOREVER, delay: 1.8 }
                }}
              />
            </>
          )}
        </>
      )
    case 'needs_you':
      // A person in the loop; the frame's slow ping goes out to call them.
      return (
        <>
          <circle {...STATE_LINE} {...WASH} cx={12} cy={7.6} r={3.8} />
          <path {...STATE_LINE} {...WASH} d='M4.6 20.4c.7-4.4 3.5-6.6 7.4-6.6s6.7 2.2 7.4 6.6z' />
        </>
      )
    case 'stopped_itself':
      // The rule sign: the loop halted on one of its own rules.
      return (
        <>
          <path {...STATE_LINE} {...WASH} d='M8.48 3.5h7.04l4.98 4.98v7.04l-4.98 4.98H8.48L3.5 15.52V8.48z' />
          <path {...STATE_LINE} d='M8.6 12h6.8' />
        </>
      )
    case 'needs_a_look':
      // An eye: the loop paused for a reason the Brain cannot name, so a person reads the decision. It glances and blinks.
      return (
        <motion.g
          className='origin-[12px_12px]! [transform-box:view-box]!'
          initial={still ? false : { scaleY: 1 }}
          animate={still ? undefined : { scaleY: [1, 1, 0.1, 0.1, 1, 1] }}
          transition={{ duration: 5, times: [0, 0.8, 0.84, 0.86, 0.9, 1], ease: SIGNATURE, repeat: FOREVER }}
        >
          <path
            {...STATE_LINE}
            {...WASH}
            d='M2.8 12c2.1-3.8 5.3-5.7 9.2-5.7s7.1 1.9 9.2 5.7c-2.1 3.8-5.3 5.7-9.2 5.7S4.9 15.8 2.8 12z'
          />
          <motion.g
            initial={still ? false : { x: 0 }}
            animate={still ? undefined : { x: [0, 0, -1.8, -1.8, 1.8, 1.8, 0, 0] }}
            transition={{
              duration: 5,
              times: [0, 0.24, 0.32, 0.48, 0.56, 0.62, 0.7, 1],
              ease: SIGNATURE,
              repeat: FOREVER
            }}
          >
            <circle {...STATE_LINE} cx={12} cy={12} r={2.9} />
            <circle cx={12} cy={12} r={1.1} className='fill-current' />
          </motion.g>
        </motion.g>
      )
    case 'ready_to_merge':
      // The merge drawing with the branch not joined yet, dashed, and a tick: ready to go in.
      return (
        <>
          <circle {...STATE_LINE} cx={18} cy={18} r={2.6} />
          <circle {...STATE_LINE} cx={6} cy={6} r={2.6} />
          <path {...STATE_LINE} d='M6 21V8.6' />
          <path {...STATE_LINE} d='M6 12.4a5.6 5.6 0 0 0 5.6 5.6h3.8' strokeDasharray='1.2 2.6' />
          <path {...STATE_LINE} d={MERGE_TICK} />
        </>
      )
    case 'merged':
      // The same drawing with the branch joined, solid, and the tick kept.
      return (
        <>
          <circle {...STATE_LINE} cx={18} cy={18} r={2.6} />
          <circle {...STATE_LINE} cx={6} cy={6} r={2.6} />
          <path {...STATE_LINE} d='M6 21V8.6a9.4 9.4 0 0 0 9.4 9.4' />
          <path {...STATE_LINE} d={MERGE_TICK} />
        </>
      )
    case 'closed':
      // Drawn by lucide's closed pull request in `TaskStateIcon`, not on this grid.
      return null
  }
}

export type IconRingSize = 'sm' | 'md' | 'lg'
/** The hexagon's size and its drawing's. `xl` is the mark of a count tile; the three others stand in rows and beside words. */
export type TaskIconSize = IconRingSize | 'xl'
export const STATUS_FRAME: Record<TaskIconSize, string> = { sm: 'size-6', md: 'size-8', lg: 'size-10', xl: 'size-14' }
export const STATUS_DRAWING: Record<TaskIconSize, string> = {
  sm: 'size-3.5',
  md: 'size-4.5',
  lg: 'size-6',
  xl: 'size-8'
}

/**
 * The frame of a status that belongs to a thing — a task, a pull request, a run: the hexagon the agents' glyphs stand in,
 * in the state's ink with a wash of it inside. It fills the box around it.
 */
const HEXAGON = 'M28 2.5L50.5 15.25v25.5L28 53.5 5.5 40.75v-25.5z'
export function StatusHexagon({ dashed = false, wash = true }: { dashed?: boolean; wash?: boolean }) {
  return (
    <svg aria-hidden viewBox='0 0 56 56' fill='none' className='absolute inset-0 size-full'>
      <path
        d={HEXAGON}
        stroke='currentColor'
        strokeOpacity={0.6}
        strokeWidth={1.5}
        strokeLinejoin='round'
        strokeDasharray={dashed ? '5 4' : undefined}
        fill={wash ? 'currentColor' : 'none'}
        fillOpacity={0.12}
        vectorEffect='non-scaling-stroke'
      />
    </svg>
  )
}

/** The part of a drawing that is filled: a light wash of the ink its line is drawn in. */
const WASH = { fill: 'currentColor', fillOpacity: 0.22 } as const

/** The states whose icon moves: Running's pulse, Presumed dead's flat line, Needs you's ping and Needs a look's eye. */
const MOVING_STATES: ReadonlySet<TaskStateIconName> = new Set(['running', 'presumed_dead', 'needs_you', 'needs_a_look'])

/**
 * One line icon naming a task's state on hover and to assistive technology, with no word beside it. Every state sits in
 * the same hexagon in its state's colour — dashed for Presumed dead — as a seat's glyph does, so the board's counts,
 * state column and agents read as one set. Four states move —
 * Running, Presumed dead, Needs you and Needs a look — and only while `animated` allows it and the reader has not asked
 * for reduced motion; still, each shows its resting drawing.
 */
export function TaskStateIcon({
  state,
  animated = true,
  size = 'lg',
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & {
  state: TaskStateIconName
  animated?: boolean
  /** The hexagon's size: `xl` in a count tile, `lg` in a table's own column, `md` and `sm` beside words. */
  size?: TaskIconSize
}) {
  const { name: label, ink } = statusOf('task', state)
  const still = useIconStill(!animated)
  return (
    <span
      {...props}
      role='img'
      aria-label={label}
      title={label}
      data-state-icon={state}
      data-state-motion={MOVING_STATES.has(state) ? (still ? 'still' : 'moving') : undefined}
      className={cn('relative inline-flex shrink-0 items-center justify-center', STATUS_FRAME[size], ink, className)}
    >
      {state === 'needs_you' && !still ? (
        <motion.span
          aria-hidden
          className='absolute inset-0'
          initial={{ scale: 1, opacity: 0.55 }}
          animate={{ scale: [1, 1, 1.45, 1.45], opacity: [0.55, 0.55, 0, 0] }}
          transition={{ duration: 2.4, times: [0, 0.2, 0.8, 1], ease: SIGNATURE, repeat: FOREVER }}
        >
          <StatusHexagon wash={false} />
        </motion.span>
      ) : null}
      <StatusHexagon dashed={state === 'presumed_dead'} />
      {state === 'closed' ? (
        <GitPullRequestClosed aria-hidden className={cn('relative', STATUS_DRAWING[size])} strokeWidth={1.75} />
      ) : (
        <span className={cn('relative inline-flex', STATUS_DRAWING[size])}>
          <Glyph size='fill' viewBox='0 0 24 24'>
            <StateIconDrawing state={state} still={still} />
          </Glyph>
        </span>
      )}
    </span>
  )
}

export type PullRequestIconState = 'in_review' | 'approved' | 'merged' | 'closed'

/** What a pull request's hexagon holds, drawn at the size a task's is. */
const PULL_REQUEST_DRAWINGS: Record<PullRequestIconState | 'none', LucideIcon> = {
  none: GitPullRequest,
  in_review: GitPullRequest,
  approved: GitPullRequest,
  merged: GitMerge,
  closed: GitPullRequestClosed
}

/**
 * The pull request icon in the hexagon a task stands in, in its state's colour: dashed and empty with none, grey in
 * review, green once approved, purple when merged, grey when closed unmerged.
 */
export function PullRequestIcon({
  state,
  size = 'lg',
  framed = true,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & {
  state: PullRequestIconState | null
  size?: IconRingSize
  /** `false` draws the sign alone, for a place that has a frame of its own. */
  framed?: boolean
}) {
  const key = state ?? 'none'
  const { name: label, ink } = statusOf('pull-request', key)
  const Drawing = PULL_REQUEST_DRAWINGS[key]
  return (
    <span
      {...props}
      role='img'
      aria-label={label}
      title={label}
      data-pr-icon={key}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center',
        framed && STATUS_FRAME[size],
        ink,
        className
      )}
    >
      {framed ? <StatusHexagon dashed={state === null} wash={state !== null} /> : null}
      <Drawing aria-hidden className={cn('relative', STATUS_DRAWING[size])} strokeWidth={1.75} />
    </span>
  )
}
