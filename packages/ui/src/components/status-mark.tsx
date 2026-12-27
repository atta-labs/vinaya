import { Check, Hand, type LucideIcon, Minus, Pause, X } from 'lucide-react'
import type * as React from 'react'
import { cn } from '../lib/utils'
import {
  ActivityGlyph,
  type ActivityGlyphMark,
  PullRequestIcon,
  STATUS_DRAWING,
  STATUS_FRAME,
  StatusHexagon,
  TaskStateIcon
} from './activity-glyph'
import { type StatusKind, type StatusStates, statusOf } from './status-table'

export type StatusMarkSize = 'sm' | 'md' | 'lg'

/**
 * The kinds drawn with a plain sign. A thing stands in the hexagon: a task, a pull request, a run, an agent. A result is
 * its sign alone: how a round ended, what a reviewer decided.
 */
const SIGNS: { [K in 'round' | 'run' | 'verdict']: Record<StatusStates[K], LucideIcon> } = {
  round: { green: Check, changes_requested: X, escalated: Hand },
  run: { green: Check, escalated: Hand, paused: Pause, stopped: X },
  verdict: { approve: Check, changes_requested: X, not_reviewed: Minus }
}

const SIGN_SIZE: Record<StatusMarkSize, string> = { sm: 'size-4', md: 'size-4.5', lg: 'size-5' }
const WORD_SIZE: Record<StatusMarkSize, string> = {
  sm: 'gap-1.5 text-xs',
  md: 'gap-2 text-sm',
  lg: 'gap-2.5 text-base'
}

type Status = {
  [K in StatusKind]: { kind: K; state: StatusStates[K] } & (K extends 'seat'
    ? {
        /** The seat's name, spoken with its state. */
        seat: string
        /** The agent icon the seat is drawn with. */
        mark: ActivityGlyphMark
      }
    : { seat?: never; mark?: never })
}[StatusKind]

export type StatusMarkProps = Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> &
  Status & {
    /** `sm` beside small print, `md` beside body text, `lg` on its own in a table */
    size?: StatusMarkSize
    /** Draws the icon alone. It then carries the status's name itself, on hover and in speech. */
    iconOnly?: boolean
    /** The word is never cut: for a place that wraps rather than squeezes it. */
    whole?: boolean
    /** Whether an icon that moves may move; a page's pause switch passes `false`. */
    animated?: boolean
    /** Words in place of the status's own, such as a count: the icon then keeps the status's name. */
    children?: React.ReactNode
  }

/**
 * A status: its one icon, its one colour and its one word, from `STATUS_TABLE`. The word stands beside the icon, or the
 * icon carries it as its name, so the colour is never the only sign.
 */
export function StatusMark({
  kind,
  state,
  seat,
  mark,
  size = 'md',
  iconOnly = false,
  whole = false,
  animated,
  children,
  className,
  ...props
}: StatusMarkProps) {
  const status = { kind, state, seat, mark } as Status
  const { word, name, ink } = statusOf(kind, state)
  // the icon is silent only where the status's own word is written beside it
  const silent = !iconOnly && children === undefined
  return (
    <span
      data-slot='status-mark'
      data-kind={kind}
      data-status={state}
      className={cn('inline-flex min-w-0 max-w-full items-center', ink, WORD_SIZE[size], className)}
      {...props}
    >
      <span aria-hidden={silent || undefined} className='inline-flex shrink-0'>
        {status.kind === 'task' ? (
          <TaskStateIcon state={status.state} size={size} animated={animated} />
        ) : status.kind === 'pull-request' ? (
          <PullRequestIcon state={status.state === 'none' ? null : status.state} size={size} />
        ) : status.kind === 'seat' ? (
          <ActivityGlyph
            mark={status.mark}
            seat={status.seat}
            state={status.state}
            animated={animated}
            size={size === 'sm' ? 'sm' : 'md'}
          />
        ) : (
          <Sign status={status} size={size} name={name} />
        )}
      </span>
      {iconOnly ? null : <span className={whole ? 'whitespace-nowrap' : 'truncate'}>{children ?? word}</span>}
    </span>
  )
}

function Sign({
  status,
  size,
  name
}: {
  status: Extract<Status, { kind: 'round' | 'run' | 'verdict' }>
  size: StatusMarkSize
  name: string
}) {
  const Icon =
    status.kind === 'round'
      ? SIGNS.round[status.state]
      : status.kind === 'run'
        ? SIGNS.run[status.state]
        : SIGNS.verdict[status.state]
  const framed = status.kind === 'run'
  return (
    <span
      role='img'
      aria-label={name}
      title={name}
      className={cn('relative inline-flex items-center justify-center', framed && STATUS_FRAME[size])}
    >
      {framed ? <StatusHexagon /> : null}
      <Icon aria-hidden className={cn('relative', framed ? STATUS_DRAWING[size] : SIGN_SIZE[size])} />
    </span>
  )
}
