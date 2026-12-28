'use client'

import { motion } from 'motion/react'
import { useStillPreference } from '../lib/reduced-motion'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import { TaskStateIcon, type TaskStateIconName } from './activity-glyph'
import { Frame } from './frame'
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

/**
 * The row of count tiles: each counted state's hexagon, its number and its word. States with something in them come
 * first, in their state's colour; the empty ones follow, each group in the product's order, and a tile slides to its
 * new place. A tile is a toggle that picks its
 * state; one with nothing in it cannot be picked and stays in quiet ink, and the state that waits on a person fills its
 * tile with the warning colour. A count that is not known draws a dash, never a zero.
 */
export function StateCounts({
  counts,
  picked = null,
  onPickedChange,
  compact = false,
  variant = 'tiles',
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** `null` when nothing was counted: no tile shows a figure. */
  counts: Readonly<Record<CountedState, number>> | null
  picked?: CountedState | null
  onPickedChange?: (state: CountedState | null) => void
  /** Smaller marks and figures, for a narrow screen or a picture inside a page. */
  compact?: boolean
  /** `line` draws every count as one quiet row, for a screen where nothing is at work. */
  variant?: 'tiles' | 'line'
}) {
  const still = useStillPreference()
  const held = COUNTED_STATES.filter((name) => (counts?.[name] ?? 0) > 0)
  const order = [...held, ...COUNTED_STATES.filter((name) => !held.includes(name))]
  if (variant === 'line')
    return (
      <div
        role='group'
        aria-label='Counts'
        className={cn(
          'mx-auto grid w-full max-w-sm grid-cols-3 md:flex md:max-w-none md:flex-wrap md:justify-center md:gap-3',
          className
        )}
        data-board-part='counts'
        {...props}
      >
        {order.map((name) => {
          const count = counts?.[name] ?? 0
          const { word } = statusOf('task', name)
          return (
            <Toggle
              key={name}
              pressed={picked === name}
              disabled={count === 0}
              onPressedChange={(next) => onPickedChange?.(next ? name : null)}
              aria-label={count === 0 ? `0 ${word.toLowerCase()}` : `${count} ${word.toLowerCase()}: show only these`}
              data-count={name}
              className='h-auto flex-col justify-center gap-0.5 whitespace-normal px-0 py-1 md:flex-row md:gap-2 md:px-3 md:py-2'
            >
              <TaskStateIcon state={name} size='md' className={count === 0 ? 'text-muted-foreground' : undefined} />
              <span className='flex flex-col items-center md:flex-row md:gap-2'>
                <Text
                  as='span'
                  size='md'
                  weight='semibold'
                  tone={count === 0 ? 'muted' : 'foreground'}
                  data-slot='stat-value'
                >
                  {counts === null ? '–' : count}
                </Text>
                <Text as='span' size='sm' tone={count === 0 ? 'muted' : 'foreground'}>
                  {word}
                </Text>
              </span>
            </Toggle>
          )
        })}
      </div>
    )
  return (
    <div className={cn('@container/counts', className)} {...props}>
      <Frame
        className={
          compact
            ? 'grid grid-cols-2 @min-[600px]/counts:flex'
            : 'grid grid-cols-2 @min-[500px]/counts:grid-cols-3 @min-[1180px]/counts:flex'
        }
      >
        <div role='group' aria-label='Counts' className='contents' data-board-part='counts'>
          {order.map((name) => {
            const count = counts?.[name] ?? 0
            const { word, role } = statusOf('task', name)
            const on = picked === name
            const bright = name === 'needs_you' && count > 0
            return (
              <motion.div
                key={name}
                layout={!still}
                className={cn('flex min-w-0 flex-col', compact ? 'flex-auto' : '@min-[1180px]/counts:flex-1')}
              >
                <Toggle
                  variant={bright ? 'tile-alert' : 'tile'}
                  pressed={on}
                  disabled={count === 0}
                  onPressedChange={(next) => onPickedChange?.(next ? name : null)}
                  aria-label={
                    counts === null
                      ? `${word.toLowerCase()}: not known`
                      : count === 0
                        ? `0 ${word.toLowerCase()}`
                        : `${count} ${word.toLowerCase()}: ${on ? 'show every task' : 'show only these'}`
                  }
                  data-count={name}
                  data-bright={bright ? '' : undefined}
                  data-texture={bright ? undefined : CONTAINER_MATERIAL}
                  className={cn(
                    'h-auto min-h-16 w-full min-w-0 justify-start gap-2.5 whitespace-normal px-2.5 py-2',
                    compact
                      ? 'flex-auto gap-2 px-2'
                      : '@min-[1180px]/counts:min-h-23 @min-[1180px]/counts:flex-1 @min-[1180px]/counts:px-3',
                    !bright && textureClass(CONTAINER_MATERIAL, CONTAINER_TONE),
                    count > 0 && HELD[name]
                  )}
                >
                  <TaskStateIcon
                    state={name}
                    size={compact ? 'lg' : 'xl'}
                    // only a state with work going on moves; on the filled tile and on a zero the mark is the tile's ink
                    animated={name === 'running' && count > 0}
                    className={bright ? 'text-current' : count === 0 ? 'text-muted-foreground' : undefined}
                  />
                  <Stat
                    size={compact ? 'md' : 'lg'}
                    emphasis={bright}
                    tone={count === 0 ? 'muted-foreground' : role}
                    value={counts === null ? null : count}
                    label={word}
                    className='min-w-0 text-left [&_[data-slot=stat-label]]:text-sm'
                  />
                </Toggle>
              </motion.div>
            )
          })}
        </div>
      </Frame>
    </div>
  )
}
