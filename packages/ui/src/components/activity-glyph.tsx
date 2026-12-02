import {
  Check,
  CircleCheck,
  CircleQuestionMark,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Hand,
  SignalZero,
  Square
} from 'lucide-react'
import type * as React from 'react'
import { cn } from '../lib/utils'

/** What the glyph's seat is doing, in the order a round moves through them. */
export type ActivityGlyphState = 'not_started' | 'working' | 'done' | 'changes_requested' | 'needs_you' | 'no_word'

/** The mark inside the hexagon: the Developer's code brackets, a tick for code review, a shield for security, or a plain dot. */
export type ActivityGlyphMark = 'developer' | 'review' | 'security' | 'dot'

/** The words that name each state, for hover and for assistive technology. */
export const ACTIVITY_GLYPH_STATE_LABELS: Record<ActivityGlyphState, string> = {
  not_started: 'not started',
  working: 'working',
  done: 'done',
  changes_requested: 'changes requested',
  needs_you: 'needs a person',
  no_word: 'no word back'
}

const HEXAGON = '12,1.5 21.1,6.75 21.1,17.25 12,22.5 2.9,17.25 2.9,6.75'

/**
 * Each state differs from every other in shape alone, so colour is a second cue and never the only one: not started is
 * a thin dim line, working a thick line that pulses, done a filled hexagon, changes requested a dashed line, needs a
 * person a filled hexagon with a raised badge, no word back a dotted line struck through.
 */
const BODY: Record<ActivityGlyphState, { className: string; strokeWidth: number; dash?: string; filled: boolean }> = {
  not_started: { className: 'fill-transparent stroke-muted-foreground/50', strokeWidth: 1, filled: false },
  working: { className: 'fill-transparent stroke-foreground', strokeWidth: 2.4, filled: false },
  done: { className: 'fill-success stroke-success', strokeWidth: 1.5, filled: true },
  changes_requested: {
    className: 'fill-transparent stroke-destructive',
    strokeWidth: 2,
    dash: '4 2.4',
    filled: false
  },
  needs_you: { className: 'fill-warning stroke-warning', strokeWidth: 1.5, filled: true },
  no_word: { className: 'fill-transparent stroke-muted-foreground', strokeWidth: 1.6, dash: '1 3', filled: false }
}

function Mark({ mark, filled, dim }: { mark: ActivityGlyphMark; filled: boolean; dim: boolean }) {
  const ink = filled ? 'stroke-background' : dim ? 'stroke-muted-foreground/60' : 'stroke-foreground'
  const solid = filled ? 'fill-background' : dim ? 'fill-muted-foreground/60' : 'fill-foreground'
  const line = cn('fill-none', ink)
  switch (mark) {
    case 'developer':
      return (
        <g className={line} strokeWidth={1.8} strokeLinecap='round' strokeLinejoin='round'>
          <path d='M8.6 9.6 6 12l2.6 2.4' />
          <path d='M15.4 9.6 18 12l-2.6 2.4' />
          <path d='M13 9.2 11 14.8' />
        </g>
      )
    case 'review':
      return (
        <path
          className={line}
          d='M8 12.4 10.8 15 16.2 9.2'
          strokeWidth={2}
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      )
    case 'security':
      return (
        <path
          className={line}
          d='M12 7 8.2 8.4v3.2c0 2.2 1.5 3.7 3.8 4.7 2.3-1 3.8-2.5 3.8-4.7V8.4Z'
          strokeWidth={1.6}
          strokeLinejoin='round'
        />
      )
    case 'dot':
      return <circle className={solid} cx={12} cy={12} r={2.2} />
  }
}

/** The raised corner badge that only the "needs a person" state carries. */
function Badge() {
  return (
    <g>
      <circle className='fill-destructive stroke-background' cx={19} cy={5} r={4} strokeWidth={1} />
      <path className='stroke-background' d='M19 3.2v2.2M19 6.6v.1' strokeWidth={1.4} strokeLinecap='round' />
    </g>
  )
}

export type ActivityGlyphProps = Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & {
  mark: ActivityGlyphMark
  state: ActivityGlyphState
  /** The seat's recorded name. It is spoken with the state, and written under the hexagon for a plain dot. */
  seat: string
  /** Whether the working glyph may pulse. A page's pause switch passes `false`; a reduced-motion preference stops it either way. */
  animated?: boolean
}

/**
 * One seat's hexagon with its mark and its state. It draws only what it is told: the state is a prop, never worked out
 * from a record. Only the working state moves, and only while `animated` allows it and the reader has not asked for
 * reduced motion.
 */
export function ActivityGlyph({ mark, state, seat, animated = true, className, ...props }: ActivityGlyphProps) {
  const body = BODY[state]
  const description = `${seat}: ${ACTIVITY_GLYPH_STATE_LABELS[state]}`
  const pulses = state === 'working' && animated
  return (
    <span
      {...props}
      className={cn('inline-flex flex-col items-center gap-0.5', className)}
      data-glyph=''
      data-mark={mark}
      data-glyph-state={state}
      data-pulse={pulses ? '' : undefined}
      title={description}
    >
      <svg
        viewBox='0 0 24 24'
        className={cn('size-7 shrink-0', pulses && 'motion-safe:animate-pulse')}
        role='img'
        aria-label={description}
      >
        <polygon
          className={body.className}
          points={HEXAGON}
          strokeWidth={body.strokeWidth}
          strokeDasharray={body.dash}
          strokeLinejoin='round'
        />
        <Mark mark={mark} filled={body.filled} dim={state === 'not_started' || state === 'no_word'} />
        {state === 'no_word' ? (
          <path className='stroke-muted-foreground' d='M5 19 19 5' strokeWidth={1.4} strokeLinecap='round' />
        ) : null}
        {state === 'needs_you' ? <Badge /> : null}
      </svg>
      {mark === 'dot' ? <span className='max-w-16 truncate text-xs text-muted-foreground'>{seat}</span> : null}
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

const DOT_DELAYS = ['[animation-delay:0ms]', '[animation-delay:200ms]', '[animation-delay:400ms]'] as const

function StateIconDrawing({ state, animated }: { state: TaskStateIconName; animated: boolean }) {
  switch (state) {
    case 'running':
      return (
        <span aria-hidden className='flex items-center gap-0.5' data-running-dots={animated ? 'moving' : 'still'}>
          {DOT_DELAYS.map((delay) => (
            <span
              key={delay}
              className={cn('size-1.5 rounded-full bg-primary', animated && ['motion-safe:animate-pulse', delay])}
            />
          ))}
        </span>
      )
    case 'needs_you':
      return <Hand aria-hidden className='size-4 text-warning' />
    case 'presumed_dead':
      return <SignalZero aria-hidden className='size-4 text-destructive' />
    case 'stopped_itself':
      return <Square aria-hidden className='size-4 text-destructive' />
    case 'needs_a_look':
      return <CircleQuestionMark aria-hidden className='size-4 text-warning' />
    case 'ready_to_merge':
      return <CircleCheck aria-hidden className='size-4 text-success' />
    case 'merged':
      return <GitMerge aria-hidden className='size-4 text-muted-foreground' />
    case 'closed':
      return <GitPullRequestClosed aria-hidden className='size-4 text-muted-foreground' />
  }
}

/**
 * One line icon naming a task's state on hover and to assistive technology, with no word beside it. The running icon is
 * three dots that move only while `animated` allows it and the reader has not asked for reduced motion.
 */
export function TaskStateIcon({
  state,
  animated = true,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & { state: TaskStateIconName; animated?: boolean }) {
  const label = TASK_STATE_ICON_LABELS[state]
  return (
    <span
      {...props}
      role='img'
      aria-label={label}
      title={label}
      data-state-icon={state}
      className={cn('inline-flex size-6 items-center justify-center', className)}
    >
      <StateIconDrawing state={state} animated={animated} />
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

const PULL_REQUEST_TONES: Record<PullRequestIconState | 'none', string> = {
  in_review: 'text-muted-foreground/50',
  approved: 'text-success',
  merged: 'text-primary',
  closed: 'text-destructive',
  none: 'text-muted-foreground/30'
}

/** The pull request icon: dim in review, lit once approved, ticked when merged, crossed when closed unmerged. */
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
      className={cn('relative inline-flex size-6 items-center justify-center', PULL_REQUEST_TONES[key], className)}
    >
      {state === 'closed' ? (
        <GitPullRequestClosed aria-hidden className='size-4' />
      ) : state === 'merged' ? (
        <GitMerge aria-hidden className='size-4' />
      ) : (
        <GitPullRequest aria-hidden className='size-4' />
      )}
      {state === 'merged' ? <Check aria-hidden className='absolute -right-0.5 -top-0.5 size-3 text-success' /> : null}
    </span>
  )
}
