import type * as React from 'react'
import { cn } from '../lib/utils'

/** A station's state: not reached, working, done, sent back, waiting for a person, silent, or finished with no verdict. */
export type StationAt = 'idle' | 'working' | 'done' | 'back' | 'waiting' | 'quiet' | 'finished'

/** A station's tile and ink in each state. A dashed edge stands beside red and grey, so colour is never the only sign. */
export const STATION_TONES: Record<StationAt, string> = {
  idle: 'border-border text-muted-foreground/45',
  working: 'border-foreground/45 text-foreground',
  done: 'border-success/45 text-success',
  back: 'border-dashed border-destructive/60 text-destructive',
  waiting: 'border-warning/50 text-warning-ink',
  quiet: 'border-dashed border-muted-foreground/45 text-muted-foreground',
  finished: 'border-muted-foreground/30 text-muted-foreground'
}

/** A drawing's accent lines and dots take the station's one ink, as a seat's glyph does. */
export const STATION_ONE_INK = '[&_.stroke-ring]:stroke-current [&_.fill-ring]:fill-current'

export type StationTileProps = Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & {
  at: StationAt
  /** `lg` and `sm` for a line of named stations; `md` for a task's rounds. */
  size: 'lg' | 'md' | 'sm'
  /** Two drawings: stacked in a taller tile (`lg`, `sm`), or side by side in a wider one (`md`). */
  double?: boolean
  /** Drawn faint, outside the stage on show: only the drawing fades, the tile's fill stays solid over the line. */
  dim?: boolean
  /** Whether a working station's drawing pulses as a whole; `false` where a drawing moves by itself. */
  pulse?: boolean
  children?: React.ReactNode
}

/** A station's square tile on a wire, its drawings inside in the state's ink. */
export function StationTile({
  at,
  size,
  double = false,
  dim = false,
  pulse = true,
  className,
  children,
  ...props
}: StationTileProps) {
  // two drawings stand one over the other in a taller tile, growing upward from the same foot as a single one
  const tall = double && size !== 'md'
  return (
    <span
      data-slot='station-tile'
      data-at={at}
      className={cn(
        'relative z-1 inline-flex shrink-0 items-center justify-center rounded-xl border bg-card transition-colors duration-500',
        size === 'lg' && (tall ? '-mt-12 h-28 w-16' : 'size-16'),
        size === 'sm' && (tall ? '-mt-10 h-22 w-12' : 'size-12'),
        size === 'md' && (double ? 'h-13 min-w-22 px-1' : 'size-13'),
        STATION_TONES[at],
        STATION_ONE_INK,
        className
      )}
      {...props}
    >
      <span
        className={cn(
          'flex items-center transition-opacity duration-500',
          tall && 'flex-col gap-1',
          size === 'md' && 'gap-0.5',
          dim && 'opacity-45',
          pulse && at === 'working' && 'motion-safe:animate-pulse'
        )}
      >
        {children}
      </span>
    </span>
  )
}
