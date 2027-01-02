'use client'

import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { useStillPreference } from '../lib/reduced-motion'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import { TaskStateIcon, type TaskStateIconName } from './activity-glyph'
import { Stat } from './stat'
import { statusOf } from './status-table'
import { Toggle } from './toggle'
import { Text } from './typography/text'

/** The six task states that are counted, in the product's order. Merged and closed have no count. */
export const COUNTED_STATES = [
  'needs_you',
  'running',
  'stopped_itself',
  'presumed_dead',
  'needs_a_look',
  'ready_to_merge'
] as const satisfies readonly TaskStateIconName[]

export type CountedState = (typeof COUNTED_STATES)[number]

/** A tile with something in it takes a faint wash and edge of its state's colour. */
const HELD: Record<CountedState, string> = {
  needs_you: '',
  // its ink is white, and a white edge reads as a picked tile: the mark's moving pulse says it instead
  running: '',
  stopped_itself: 'inset-ring-1 inset-ring-destructive/50',
  presumed_dead: 'inset-ring-1 inset-ring-destructive/50',
  needs_a_look: 'inset-ring-1 inset-ring-warning/50',
  ready_to_merge: 'inset-ring-1 inset-ring-success/50'
}

/** Where the words do not fit, a count with something in it also takes a soft wash, so it reads at a glance. */
const WASHED: Record<CountedState, string> = {
  needs_you: '',
  running: '@max-[1080px]/counts:bg-accent',
  stopped_itself: '@max-[1080px]/counts:bg-destructive/12',
  presumed_dead: '@max-[1080px]/counts:bg-destructive/12',
  needs_a_look: '@max-[1080px]/counts:bg-warning/12',
  ready_to_merge: '@max-[1080px]/counts:bg-success/12'
}

/** How long a touched count's name stays up, in ms. */
const NAMED_MS = 2000

/**
 * One slim bar of counts: each counted state's hexagon, its number and its word, with room for a board's controls at
 * its right end. States with at least one task stand first, the empty ones after them, each side in the product's order, and a
 * count slides to its new place. Where the words do not fit, the
 * figure stands under its mark and the word is read and hovered, not shown. A count is a toggle that picks its state;
 * one with nothing in it cannot be picked and stays in quiet ink, and the state that waits on a person fills its place
 * with the warning colour. A count that is not known draws a dash, never a zero.
 */
export function StateCounts({
  counts,
  picked = null,
  onPickedChange,
  readOnly = false,
  tools,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** `null` when nothing was counted: no tile shows a figure. */
  counts: Readonly<Record<CountedState, number>> | null
  picked?: CountedState | null
  onPickedChange?: (state: CountedState | null) => void
  /** The figures alone: no count can be pressed. */
  readOnly?: boolean
  /** The board's own controls, at the bar's right end behind a line. */
  tools?: React.ReactNode
}) {
  const still = useStillPreference()
  const held = COUNTED_STATES.filter((name) => (counts?.[name] ?? 0) > 0)
  const order = [...held, ...COUNTED_STATES.filter((name) => !held.includes(name))]
  // a finger has no hover: a touched count, empty ones too, shows its name for a moment where the words do not fit
  const [named, setNamed] = useState<CountedState | null>(null)
  useEffect(() => {
    if (named === null) return
    const timer = window.setTimeout(() => setNamed(null), NAMED_MS)
    return () => window.clearTimeout(timer)
  }, [named])
  return (
    <div className={cn('@container/counts', className)} {...props}>
      <div
        data-texture={CONTAINER_MATERIAL}
        className={cn(
          'flex items-center gap-1 rounded-2xl border border-border p-1',
          textureClass(CONTAINER_MATERIAL, CONTAINER_TONE)
        )}
      >
        <div role='group' aria-label='Counts' className='flex min-w-0 flex-1 items-stretch' data-board-part='counts'>
          {order.map((name) => {
            const count = counts?.[name] ?? 0
            const { word, role } = statusOf('task', name)
            const on = picked === name
            const bright = name === 'needs_you' && count > 0
            return (
              <motion.div
                key={name}
                layout={!still}
                className='relative flex min-w-0 flex-1 flex-col @min-[1080px]/counts:flex-auto'
                onPointerDown={(event) => {
                  if (event.pointerType !== 'mouse') setNamed(name)
                }}
              >
                {named === name ? (
                  <Text
                    as='span'
                    size='xs'
                    aria-hidden
                    className={cn(
                      'pointer-events-none absolute top-full z-10 mt-2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-popover-foreground @min-[1080px]/counts:hidden',
                      // the ends hang inwards, so a name never leaves the screen
                      name === order[0] ? 'left-0' : name === order.at(-1) ? 'right-0' : 'left-1/2 -translate-x-1/2'
                    )}
                  >
                    {word}
                  </Text>
                ) : null}
                <Toggle
                  variant={bright ? 'tile-alert' : 'tile'}
                  pressed={on}
                  disabled={readOnly || count === 0}
                  onPressedChange={(next) => onPickedChange?.(next ? name : null)}
                  aria-label={
                    counts === null
                      ? `${word.toLowerCase()}: not known`
                      : count === 0
                        ? `0 ${word.toLowerCase()}`
                        : `${count} ${word.toLowerCase()}: ${on ? 'show every task' : 'show only these'}`
                  }
                  data-count={name}
                  title={word}
                  data-bright={bright ? '' : undefined}
                  className={cn(
                    'h-auto min-h-11 w-full min-w-0 flex-col justify-center gap-0.5 whitespace-nowrap px-1 py-1',
                    '@min-[1080px]/counts:flex-row @min-[1080px]/counts:justify-start @min-[1080px]/counts:gap-2 @min-[1080px]/counts:px-2.5',
                    readOnly && count > 0 && 'disabled:text-foreground',
                    count > 0 && HELD[name],
                    count > 0 && WASHED[name]
                  )}
                >
                  <TaskStateIcon
                    state={name}
                    size='md'
                    // only a state with work going on moves; on the filled tile and on a zero the mark is the tile's ink
                    animated={name === 'running' && count > 0}
                    className={bright ? 'text-current' : count === 0 ? 'text-muted-foreground' : undefined}
                  />
                  <Stat
                    size='md'
                    layout='row'
                    emphasis={bright}
                    tone={count === 0 ? 'muted-foreground' : role}
                    value={counts === null ? null : count}
                    label={word}
                    className='min-w-0 justify-center gap-2 text-left [&_[data-slot=stat-label]]:sr-only [&_[data-slot=stat-label]]:text-sm [&_[data-slot=stat-value]]:text-sm @min-[1080px]/counts:[&_[data-slot=stat-label]]:not-sr-only @min-[1080px]/counts:[&_[data-slot=stat-value]]:text-lg'
                  />
                </Toggle>
              </motion.div>
            )
          })}
        </div>
        {tools ? <div className='flex shrink-0 items-center gap-1 border-border border-l pl-1'>{tools}</div> : null}
      </div>
    </div>
  )
}
