'use client'

import { GitMerge, GitPullRequest, GitPullRequestClosed } from 'lucide-react'
import { motion } from 'motion/react'
import type * as React from 'react'
import { cn } from '../lib/utils'
import { AGENT_ICONS } from './agent-icons'
import { Glyph, LINE } from './glyph'
import { SIGNATURE, useIconStill } from './icon-motion'

/** What the glyph's seat is doing, in the order a round moves through them. */
export type ActivityGlyphState = 'not_started' | 'working' | 'done' | 'changes_requested' | 'needs_you' | 'no_word'

/** The agent icon a seat is drawn with, by its registry name, or a plain mark for a seat with no icon of its own. */
export type ActivityGlyphMark = 'developer' | 'reviewer' | 'security-reviewer' | 'dot'

/** The words that name each state, for hover and for assistive technology. */
export const ACTIVITY_GLYPH_STATE_LABELS: Record<ActivityGlyphState, string> = {
  not_started: 'not started',
  working: 'working',
  done: 'done',
  changes_requested: 'changes requested',
  needs_you: 'needs a person',
  no_word: 'no word back'
}

/**
 * The seat's own agent icon, tinted by its state, with nothing drawn around it. Colour is one cue and the line another,
 * so no two states look alike. The whole icon, accent included, takes the one colour: not started is dim, working is full ink and pulses, done is green, changes requested is
 * red and dashed, needs a person is amber, no word back is grey and dashed.
 */
const TONE: Record<ActivityGlyphState, { className: string; dashed: boolean }> = {
  not_started: { className: 'text-muted-foreground/50', dashed: false },
  working: { className: 'text-foreground', dashed: false },
  done: { className: 'text-success', dashed: false },
  changes_requested: { className: 'text-destructive', dashed: true },
  needs_you: { className: 'text-warning', dashed: false },
  no_word: { className: 'text-muted-foreground', dashed: true }
}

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
}

/**
 * One seat's agent icon in the state it is given. It draws only what it is told: the state is a prop, never worked out
 * from a record. Only the working state moves, and only while `animated` allows it and the reader has not asked for
 * reduced motion.
 */
export function ActivityGlyph({ mark, state, seat, animated = true, className, ...props }: ActivityGlyphProps) {
  const tone = TONE[state]
  const description = `${seat}: ${ACTIVITY_GLYPH_STATE_LABELS[state]}`
  const pulses = state === 'working' && animated
  const Icon = mark === 'dot' ? null : AGENT_ICONS[mark]
  return (
    <span
      {...props}
      role='img'
      aria-label={description}
      className={cn(
        'inline-flex size-7 shrink-0 items-center justify-center',
        tone.className,
        ONE_INK,
        tone.dashed && DASHED,
        pulses && 'motion-safe:animate-pulse',
        className
      )}
      data-glyph=''
      data-mark={mark}
      data-glyph-state={state}
      data-dashed={tone.dashed ? '' : undefined}
      data-pulse={pulses ? '' : undefined}
      title={description}
    >
      {Icon ? (
        <Icon size='row' still />
      ) : (
        <span className='flex flex-col items-center'>
          <svg viewBox='0 0 24 24' aria-hidden className='size-4'>
            <circle className='fill-current' cx={12} cy={12} r={3} />
          </svg>
          <span className='max-w-16 truncate text-[10px] leading-none text-muted-foreground'>{seat}</span>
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

const TASK_STATE_ICON_LABELS: Record<TaskStateIconName, string> = {
  needs_you: 'Needs you',
  presumed_dead: 'Presumed dead',
  stopped_itself: 'Stopped itself',
  needs_a_look: 'Needs a look',
  running: 'Running',
  ready_to_merge: 'Ready to merge',
  merged: 'Merged',
  closed: 'Closed'
}

/**
 * The task state icons share one 24-unit drawing grid and one line weight, so they sit together in a row. Every icon is
 * drawn in its state's one colour (`currentColor`); only Running's live pulse takes the theme's accent.
 */
const STATE_LINE = { ...LINE, strokeWidth: 1.75 } as const

/** Amber that still reads on a light surface: the theme's warning, pulled a little toward the ink. */
const WARNING_INK = 'text-[color-mix(in_oklch,var(--warning)_80%,var(--foreground))]'

const STATE_TONE: Record<TaskStateIconName, string> = {
  needs_you: WARNING_INK,
  presumed_dead: 'text-destructive',
  stopped_itself: 'text-destructive',
  needs_a_look: WARNING_INK,
  running: 'text-foreground',
  ready_to_merge: 'text-success',
  merged: 'text-chart-5',
  closed: 'text-muted-foreground'
}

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
      // No sign of life: the frame's ring is broken, one last beat weakens to a flat line, then a monitor's dot runs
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
          <circle {...STATE_LINE} cx={12} cy={9.9} r={2.6} />
          <path {...STATE_LINE} d='M7.7 17.3c.9-2.2 2.4-3.3 4.3-3.3s3.4 1.1 4.3 3.3' />
        </>
      )
    case 'stopped_itself':
      // The rule sign: the loop halted on one of its own rules.
      return (
        <>
          <path {...STATE_LINE} d='M8.48 3.5h7.04l4.98 4.98v7.04l-4.98 4.98H8.48L3.5 15.52V8.48z' />
          <path {...STATE_LINE} d='M8.6 12h6.8' />
        </>
      )
    case 'needs_a_look':
      // An eye: the loop paused for a reason Studio cannot name, so a person reads the decision. It glances and blinks.
      return (
        <motion.g
          className='origin-[12px_12px]! [transform-box:view-box]!'
          initial={still ? false : { scaleY: 1 }}
          animate={still ? undefined : { scaleY: [1, 1, 0.1, 0.1, 1, 1] }}
          transition={{ duration: 5, times: [0, 0.8, 0.84, 0.86, 0.9, 1], ease: SIGNATURE, repeat: FOREVER }}
        >
          <path
            {...STATE_LINE}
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

/** The states whose icon moves: Running's pulse, Presumed dead's flat line, Needs you's ping and Needs a look's eye. */
const MOVING_STATES: ReadonlySet<TaskStateIconName> = new Set(['running', 'presumed_dead', 'needs_you', 'needs_a_look'])

/**
 * One line icon naming a task's state on hover and to assistive technology, with no word beside it. Every state sits in
 * the same round frame in its state's colour — dashed for Presumed dead — as a seat's glyph always sits in its hexagon,
 * so the board's state column reads as one set. Four states move —
 * Running, Presumed dead, Needs you and Needs a look — and only while `animated` allows it and the reader has not asked
 * for reduced motion; still, each shows its resting drawing.
 */
export function TaskStateIcon({
  state,
  animated = true,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & { state: TaskStateIconName; animated?: boolean }) {
  const label = TASK_STATE_ICON_LABELS[state]
  const still = useIconStill(!animated)
  return (
    <span
      {...props}
      role='img'
      aria-label={label}
      title={label}
      data-state-icon={state}
      data-state-motion={MOVING_STATES.has(state) ? (still ? 'still' : 'moving') : undefined}
      className={cn(
        'relative inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-current/35',
        state === 'presumed_dead' && 'border-dashed',
        STATE_TONE[state],
        className
      )}
    >
      {state === 'needs_you' && !still ? (
        <motion.span
          aria-hidden
          className='absolute -inset-px rounded-full border border-current/35'
          initial={{ scale: 1, opacity: 0.55 }}
          animate={{ scale: [1, 1, 1.45, 1.45], opacity: [0.55, 0.55, 0, 0] }}
          transition={{ duration: 2.4, times: [0, 0.2, 0.8, 1], ease: SIGNATURE, repeat: FOREVER }}
        />
      ) : null}
      {state === 'closed' ? (
        <GitPullRequestClosed aria-hidden className='size-4' strokeWidth={1.75} />
      ) : (
        <span className='inline-flex size-5'>
          <Glyph size='fill' viewBox='0 0 24 24'>
            <StateIconDrawing state={state} still={still} />
          </Glyph>
        </span>
      )}
    </span>
  )
}

export type PullRequestIconState = 'in_review' | 'approved' | 'merged' | 'closed'

const PULL_REQUEST_LABELS: Record<PullRequestIconState | 'none', string> = {
  in_review: 'Pull request in review',
  approved: 'Pull request approved by every reviewer',
  merged: 'Pull request merged',
  closed: 'Pull request closed without merging',
  none: 'No pull request'
}

/** The ring around the pull request mark: dashed while there is none, green once approved, purple when merged; a thin, soft border and no fill. */
const PULL_REQUEST_TONES: Record<PullRequestIconState | 'none', string> = {
  in_review: 'border-muted-foreground/30 text-muted-foreground',
  approved: 'border-success/40 text-success',
  merged: 'border-chart-5/40 text-chart-5',
  closed: 'border-muted-foreground/40 text-muted-foreground',
  none: 'border-dashed border-input text-input'
}

/** The pull request icon in its ring: dashed with none, dim in review, green once approved, purple when merged, grey when closed unmerged. */
export function PullRequestIcon({
  state,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & { state: PullRequestIconState | null }) {
  const key = state ?? 'none'
  const label = PULL_REQUEST_LABELS[key]
  return (
    <span
      {...props}
      role='img'
      aria-label={label}
      title={label}
      data-pr-icon={key}
      className={cn(
        'inline-flex size-7 items-center justify-center rounded-full border',
        PULL_REQUEST_TONES[key],
        className
      )}
    >
      {state === 'closed' ? (
        <GitPullRequestClosed aria-hidden className='size-3.5' />
      ) : state === 'merged' ? (
        <GitMerge aria-hidden className='size-3.5' />
      ) : (
        <GitPullRequest aria-hidden className='size-3.5' />
      )}
    </span>
  )
}
