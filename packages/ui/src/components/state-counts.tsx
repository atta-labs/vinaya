'use client'

import { motion } from 'motion/react'
import { useStillPreference } from '../lib/reduced-motion'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import { TaskStateIcon, type TaskStateIconName } from './activity-glyph'
import { Stat } from './stat'
import { statusOf } from './status-table'
import { Toggle } from './toggle'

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
 * One slim line of counts: each counted state's hexagon, its number and its word. States with something in them come
 * first, in their state's colour; the empty ones follow, each group in the product's order, and a tile slides to its
 * new place. A tile is a toggle that picks its
 * state; one with nothing in it cannot be picked and stays in quiet ink, and the state that waits on a person fills its
 * tile with the warning colour. A count that is not known draws a dash, never a zero.
 */
export function StateCounts({
  counts,
  picked = null,
  onPickedChange,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** `null` when nothing was counted: no tile shows a figure. */
  counts: Readonly<Record<CountedState, number>> | null
  picked?: CountedState | null
  onPickedChange?: (state: CountedState | null) => void
}) {
  const still = useStillPreference()
  const held = COUNTED_STATES.filter((name) => (counts?.[name] ?? 0) > 0)
  const order = [...held, ...COUNTED_STATES.filter((name) => !held.includes(name))]
  return (
    <div className={cn('@container/counts', className)} {...props}>
      <div
        data-texture={CONTAINER_MATERIAL}
        className={cn(
          'grid grid-cols-2 gap-1 rounded-2xl border border-border p-1 @min-[560px]/counts:grid-cols-3 @min-[1000px]/counts:flex',
          textureClass(CONTAINER_MATERIAL, CONTAINER_TONE)
        )}
      >
        <div role='group' aria-label='Counts' className='contents' data-board-part='counts'>
          {order.map((name) => {
            const count = counts?.[name] ?? 0
            const { word, role } = statusOf('task', name)
            const on = picked === name
            const bright = name === 'needs_you' && count > 0
            return (
              <motion.div key={name} layout={!still} className='flex min-w-0 flex-col @min-[1000px]/counts:flex-auto'>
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
                  className={cn(
                    'h-auto min-h-11 w-full min-w-0 justify-start gap-2 whitespace-normal px-2.5 py-1',
                    count > 0 && HELD[name]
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
                    className='min-w-0 gap-2 text-left [&_[data-slot=stat-label]]:text-sm [&_[data-slot=stat-value]]:text-lg'
                  />
                </Toggle>
              </motion.div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
