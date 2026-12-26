'use client'

import { Badge, type BadgeTone, Text, cn, textureClass } from '@vinaya/ui'
import { Check } from 'lucide-react'
import { type HTMLMotionProps, motion, useInView, useReducedMotion } from 'motion/react'
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'

/* What every loop picture is built from, so they all read alike: one clock that ticks while the picture is on screen
   and goes round forever, a stage of one fixed size, and the parts drawn on it (a card, a card's head, a status chip,
   a tick, an empty slot). The stage is 520 by 304 on an 8px grid; the two columns of a picture always share its top
   and bottom edge, and everything inside a card starts 16px in from its border. A visitor who asked for less motion
   sees the picture stand still at its most telling moment. */

/** How long one tick lasts, in ms. */
export const TICK = 280

// every card in a picture is the site's titanium on the card colour, as a library Card is
const CARD = cn('absolute rounded-lg border border-border text-card-foreground', textureClass('titanium', 'card'))

/**
 * A card in a picture: the one surface every part of every picture is drawn on, placed by its caller (a position and
 * a size). Its contents are placed by the caller too, always 16px in from the border (`inset-x-4`, `px-4`, `p-4`).
 */
export function ArtCard({ className, ...props }: HTMLMotionProps<'span'>) {
  return <motion.span data-texture='titanium' className={cn(CARD, className)} {...props} />
}

/** A place a card will take, still empty: a dashed outline of the same size. */
export function Slot({ className, children }: { className: string; children?: ReactNode }) {
  return (
    <span
      className={cn(
        'absolute flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border text-center',
        className
      )}
    >
      {children}
    </span>
  )
}

/** Where a moment of the story stands: going, needs a look, done, failed. */
export type Mood = 'muted' | 'accent' | 'warning' | 'success' | 'destructive'
export const MOOD_TEXT: Record<Mood, string> = {
  muted: 'text-muted-foreground',
  accent: 'text-ring-ink',
  warning: 'text-warning-ink',
  success: 'text-success',
  destructive: 'text-destructive'
}
/** A mood as the library badge's tone; `muted` is the badge's own quiet dot. */
const MOOD_TONE: Record<Mood, BadgeTone | undefined> = {
  muted: undefined,
  accent: 'accent',
  warning: 'warning',
  success: 'success',
  destructive: 'destructive'
}

/**
 * The clock: `t` counts ticks from 0 to `cycle - 1` and starts again, only while the picture is in view. With reduced
 * motion it holds at `still`.
 */
export function useLoopClock(cycle: number, still: number): { ref: RefObject<HTMLSpanElement | null>; t: number } {
  const ref = useRef<HTMLSpanElement>(null)
  const inView = useInView(ref, { amount: 0.4 })
  const reduced = useReducedMotion()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (reduced || !inView) return
    const id = setInterval(() => setTick((n) => (n + 1) % cycle), TICK)
    return () => clearInterval(id)
  }, [reduced, inView, cycle])
  return { ref, t: reduced ? still : tick }
}

/** The picture's stage: 520 by 304, fading out at the end of a round. */
export function ArtFrame({
  frameRef,
  fading,
  children
}: {
  frameRef: RefObject<HTMLSpanElement | null>
  fading: boolean
  children: ReactNode
}) {
  return (
    <motion.span
      ref={frameRef}
      aria-hidden='true'
      className='relative block h-76 w-130'
      animate={{ opacity: fading ? 0 : 1 }}
      transition={{ duration: 0.5 }}
    >
      {children}
    </motion.span>
  )
}

/** The threads layer: an SVG over the whole stage, in the stage's own pixels. */
export function Threads({ children }: { children: ReactNode }) {
  return (
    <svg className='pointer-events-none absolute inset-0 size-full overflow-visible' viewBox='0 0 520 304' fill='none'>
      {children}
    </svg>
  )
}

/** A status chip — the library's status badge in the mood's tone — that pops in when `show` turns true. */
export function Chip({ show = true, mood, children }: { show?: boolean; mood: Mood; children: ReactNode }) {
  return (
    <motion.span
      initial={false}
      animate={{ opacity: show ? 1 : 0, scale: show ? 1 : 0.6 }}
      transition={{ type: 'spring', stiffness: 380, damping: 20 }}
      className='inline-flex'
    >
      <Badge variant='status' size='sm' tone={MOOD_TONE[mood]} className='whitespace-nowrap'>
        {children}
      </Badge>
    </motion.span>
  )
}

/**
 * A card's head: its icon and name 16px from the top, an optional note on the right, and the rule under it at 48px.
 * Place it inside an `ArtCard` (or any `relative` box of a card's width).
 */
export function ArtHead({
  icon,
  mood = 'accent',
  aside,
  children
}: {
  icon: ReactNode
  mood?: Mood
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <>
      <span
        className={cn(
          'absolute inset-x-4 top-4 flex h-5 min-w-0 items-center gap-2 transition-colors [&_svg]:size-4 [&_svg]:shrink-0',
          MOOD_TEXT[mood]
        )}
      >
        {icon}
        <Text as='span' size='sm' family='mono' weight='medium' leading='none' className='truncate'>
          {children}
        </Text>
        {aside && <span className='ml-auto flex items-center text-muted-foreground'>{aside}</span>}
      </span>
      <span className='absolute inset-x-4 top-12 h-px bg-border' />
    </>
  )
}

/** A quiet note in mono, the size every picture's metadata is set in. */
export function Meta({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <Text as='span' size='xs' family='mono' leading='none' className={cn('whitespace-nowrap', className)}>
      {children}
    </Text>
  )
}

/** A label in mono, the size every row's name is set in. */
export function Label({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <Text as='span' size='sm' family='mono' leading='none' className={cn('whitespace-nowrap', className)}>
      {children}
    </Text>
  )
}

/** A green tick in a soft circle, popping in when `show` turns true: a thing checked and found good. */
export function Tick({ show = true }: { show?: boolean }) {
  return (
    <motion.span
      initial={false}
      animate={{ scale: show ? 1 : 0 }}
      transition={{ type: 'spring', stiffness: 400, damping: 18 }}
      className='grid size-5 shrink-0 place-items-center rounded-full bg-success/15 text-success'
    >
      <Check className='size-3' strokeWidth={3} />
    </motion.span>
  )
}
