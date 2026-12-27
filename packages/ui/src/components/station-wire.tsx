import type * as React from 'react'
import { cn } from '../lib/utils'

/* What a line of stations on one wire is drawn with: the wire between two of them and the light that runs along it. */

/** Where station `at` stands on a line of `of` stations, across it. */
export const stationCentre = (at: number, of: number) => `${((at + 0.5) / of) * 100}%`

/**
 * The wire to the next station, green once the work has gone past it. With `at` and `of` it spans from station `at` of a
 * line whose stations stand in columns of one width, their tiles centred 32px down; without them it is a segment the
 * caller lays out.
 */
export function Wire({
  at,
  of,
  done,
  className,
  children
}: {
  at?: number
  of?: number
  done: boolean
  className?: string
  children?: React.ReactNode
}) {
  const placed = at !== undefined && of !== undefined
  return (
    <div
      aria-hidden
      data-slot='wire'
      data-done={done ? '' : undefined}
      className={cn(
        'h-px transition-colors duration-700',
        placed ? 'absolute top-8' : 'relative',
        done ? 'bg-success' : 'bg-border',
        className
      )}
      style={placed ? { left: stationCentre(at, of), width: `${100 / of}%` } : undefined}
    >
      {children}
    </div>
  )
}

/** The light that runs along a wire. Its place is the line's own to set. */
export function WireLight({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span aria-hidden className={cn('absolute size-2 -translate-1/2 rounded-full bg-ring', className)} {...props} />
  )
}
