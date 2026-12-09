'use client'

import { ShowcaseElement, cn } from '@vinaya/ui'
import { ChevronDown, Undo2 } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { iconForName } from '../../icons/registry'
import { type At, BACK, OK, STATIONS, type Station, StationTile, WHY } from './HarnessShot'

/* Shipping, up close: the life cycle's Vinaya box opened across the screen. The stage the work is in (Thinking,
   Executing, Retrospecting) stands in the middle above the line; the agents run across the line, the work handed
   from one to the next. A spark carries the work forward along the line, once per hand-off, and the next agent
   lights when it arrives; a way back is the dashed arc over the agents it joins, never the line. Under the line a
   card follows the agent working: what it works on, and why that step is built the way it is. The frame is given
   (`index`): the life cycle's scroll plays it. */

/** The agents of Shipping, in order: the harness's stations after the product definition, then the Archivist. */
const AGENTS: readonly Station[] = [
  ...STATIONS.slice(1),
  { key: 'archivist', name: 'Archivist', does: 'closes and archives', icons: [iconForName('Archivist')] }
]

/** Why each agent is built the way it is: the harness's own words, then the Archivist's from the life cycle. */
const REASONS = [
  ...WHY.slice(1),
  {
    title: 'Closed and archived on every merge.',
    line: 'The task, then its tranche, closed after merge and kept in the Log.'
  }
]

/** The three stages and the agents each holds, by their place in AGENTS. */
const STAGES = [
  { n: 1, name: 'Thinking', line: 'The plan is drafted, reviewed and approved.', from: 0, to: 1 },
  { n: 2, name: 'Executing', line: 'Each task is developed, reviewed and merged.', from: 2, to: 5 },
  { n: 3, name: 'Retrospecting', line: 'On every merge the work is closed and archived.', from: 6, to: 6 }
] as const

/** The two ways back, each from the agent that sends it to the one it goes back to. */
const LOOPS = [
  { from: 1, to: 0, words: 'plan revised' },
  { from: 4, to: 2, words: 'changes requested' }
] as const

type Frame = { at: readonly At[]; loop?: 0 | 1; card: number; name: string; note: string; tone?: string }

const I: At = 'idle'
const W: At = 'working'
const D: At = 'done'
const B: At = 'back'

/** One run through Shipping: the plan sent back once, the code once, then merged and archived. */
export const SHIPPING_FRAMES: readonly Frame[] = [
  { at: [W, I, I, I, I, I, I], card: 0, name: 'plan.md', note: 'drafting from product.md' },
  { at: [D, W, I, I, I, I, I], card: 1, name: 'plan.md', note: 'version 1, in review' },
  { at: [D, B, I, I, I, I, I], loop: 0, card: 1, name: 'plan.md', note: 'sent back', tone: BACK },
  { at: [W, I, I, I, I, I, I], card: 0, name: 'plan.md', note: 'revising' },
  { at: [D, W, I, I, I, I, I], card: 1, name: 'plan.md', note: 'version 2, approved by you' },
  { at: [D, D, W, I, I, I, I], card: 2, name: 'round 1', note: 'writing the code' },
  { at: [D, D, D, W, I, I, I], card: 3, name: 'round 1', note: 'checks running' },
  { at: [D, D, D, D, W, I, I], card: 4, name: 'round 1', note: 'in review' },
  { at: [D, D, D, D, B, I, I], loop: 1, card: 4, name: 'round 1', note: 'changes requested', tone: BACK },
  { at: [D, D, W, I, I, I, I], card: 2, name: 'round 2', note: 'fixing what was found' },
  { at: [D, D, D, W, I, I, I], card: 3, name: 'round 2', note: 'checks running' },
  { at: [D, D, D, D, W, I, I], card: 4, name: 'round 2', note: 'in review' },
  { at: [D, D, D, D, D, W, I], card: 5, name: 'pull request', note: 'ready for you to merge' },
  { at: [D, D, D, D, D, D, W], card: 6, name: 'task', note: 'merged; closing', tone: OK },
  { at: [D, D, D, D, D, D, D], card: 6, name: 'task', note: 'closed and archived', tone: OK }
]

/** How long each frame shows; how long the spark takes to carry the work to the next agent before it lights. */
export const SHIPPING_FRAME_MS = 1300
const TRAVEL_MS = 600

/** An agent's centre across the line, as a share of its width. */
const centre = (at: number) => `${((at + 0.5) / AGENTS.length) * 100}%`

/** The frame to draw and the hand-off under way: a forward move of one agent plays the spark first, the agent left
 * shown done and the next not lit yet; going back, starting again and reduced motion draw the frame at once. */
function useHandOff(index: number) {
  const still = useReducedMotion()
  const last = useRef(index)
  const [travel, setTravel] = useState<{ from: number; key: number } | null>(null)
  useLayoutEffect(() => {
    const before = SHIPPING_FRAMES[last.current]
    const now = SHIPPING_FRAMES[index]
    last.current = index
    if (still || !before || !now || now.loop !== undefined || now.card !== before.card + 1) return
    setTravel({ from: before.card, key: index })
    const done = setTimeout(() => setTravel(null), TRAVEL_MS)
    return () => {
      clearTimeout(done)
      setTravel(null)
    }
  }, [index, still])
  const now = SHIPPING_FRAMES[index]
  const before = SHIPPING_FRAMES[index - 1]
  if (!travel || travel.key !== index || !now || !before) return { frame: now, travel: null }
  const at = before.at.map((state, i) => (i === travel.from ? (now.at[i] ?? state) : state))
  return { frame: { ...before, at }, travel }
}

/** A way back, over the agents it joins: a dashed arc from the one that sends it to the one it returns to, its head
 * pointing down into that one, its words over it; lit while it is being taken. */
function LoopArc({ loop, taking }: { loop: (typeof LOOPS)[number]; taking: boolean }) {
  return (
    <div
      aria-hidden
      className='absolute -top-9 h-9'
      style={{ left: centre(loop.to), width: `${((loop.from - loop.to) / AGENTS.length) * 100}%` }}
    >
      <div
        className={cn(
          'absolute inset-0 rounded-t-2xl border-x border-t border-dashed transition-colors duration-500',
          taking ? 'border-ring' : 'border-input'
        )}
      />
      <ChevronDown
        className={cn(
          'absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2 transition-colors duration-500',
          taking ? 'text-ring' : 'text-input'
        )}
        strokeWidth={2.25}
      />
      <span
        className={cn(
          'absolute -top-6 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap font-mono text-xs transition-colors duration-500',
          taking ? 'text-ring' : 'text-muted-foreground'
        )}
      >
        <Undo2 className='size-3.5' strokeWidth={1.75} />
        {loop.words}
      </span>
    </div>
  )
}

/** Shipping, opened: the stage in the middle, the agents across the line, the ways back over it, and the card on the
 * agent working under it. */
export function ShippingDetail({ index }: { index: number }) {
  const { frame, travel } = useHandOff(Math.min(Math.max(index, 0), SHIPPING_FRAMES.length - 1))
  if (!frame) return null
  const why = REASONS[frame.card]
  const stage = STAGES.find((each) => frame.card >= each.from && frame.card <= each.to) ?? STAGES[0]
  return (
    // Only the tiles take room, so the line through them sits exactly where the box was: on the life cycle's own line.
    // The stage is above it, the names and the card below.
    <div className='relative w-full'>
      {/* the stage the work is in, in the middle */}
      <AnimatePresence mode='wait' initial={false}>
        <motion.div
          key={stage.name}
          className='absolute inset-x-0 bottom-full mb-24 flex flex-col items-center gap-3 text-center'
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.35, ease: 'easeOut' }}
        >
          <span className='inline-flex items-center gap-3 text-3xl font-semibold tracking-tight text-foreground'>
            <span className='inline-flex size-8 items-center justify-center rounded-full border border-foreground/50 font-mono text-base'>
              {stage.n}
            </span>
            {stage.name}
          </span>
          <span className='text-base text-muted-foreground'>{stage.line}</span>
        </motion.div>
      </AnimatePresence>
      {/* the agents across the line */}
      <div className='relative w-full'>
        {AGENTS.slice(1).map((agent, i) => (
          <div
            key={agent.key}
            aria-hidden
            className={cn(
              'absolute top-8 h-px transition-colors duration-700',
              frame.at[i] === 'done' ? 'bg-success/50' : 'bg-border'
            )}
            style={{ left: centre(i), width: `${100 / AGENTS.length}%` }}
          />
        ))}
        {travel && (
          <div
            aria-hidden
            className='absolute top-8 h-px'
            style={{ left: centre(travel.from), width: `${100 / AGENTS.length}%` }}
          >
            <motion.span
              key={travel.key}
              className='absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-success shadow-[0_0_12px_3px] shadow-success/60'
              initial={{ left: '12%', opacity: 0 }}
              animate={{ left: '88%', opacity: [0, 1, 1, 0] }}
              transition={{ duration: TRAVEL_MS / 1000, ease: 'easeInOut', times: [0, 0.15, 0.85, 1] }}
            />
          </div>
        )}
        {LOOPS.map((loop, i) => (
          <LoopArc key={loop.words} loop={loop} taking={frame.loop === i} />
        ))}
        <ol className='relative m-0 grid list-none grid-cols-7 p-0'>
          {AGENTS.map((agent, i) => {
            const at = frame.at[i] ?? 'idle'
            const inStage = i >= stage.from && i <= stage.to
            return (
              <li
                key={agent.key}
                className={cn(
                  'relative flex justify-center px-1 text-center transition-opacity duration-500',
                  !inStage && 'opacity-45'
                )}
              >
                <StationTile station={agent} at={at} size='lg' />
                <span className='absolute inset-x-0 top-full mt-2.5 flex flex-col items-center gap-1'>
                  <span
                    className={cn(
                      'text-[15px] font-semibold leading-tight whitespace-nowrap transition-colors duration-500',
                      at === 'idle' ? 'text-muted-foreground' : 'text-foreground'
                    )}
                  >
                    {agent.name}
                  </span>
                  <span className='text-xs text-muted-foreground'>{agent.does}</span>
                </span>
              </li>
            )
          })}
        </ol>
      </div>
      {/* the card on the agent working, under the line */}
      {why && (
        <div className='absolute inset-x-0 top-full mt-24 h-40'>
          <span
            aria-hidden
            className={cn(
              'absolute -top-8 h-8 w-px transition-[left,background-color] duration-700 ease-out',
              frame.tone === BACK ? 'bg-destructive' : frame.tone === OK ? 'bg-success' : 'bg-foreground/40'
            )}
            style={{ left: centre(frame.card) }}
          />
          <div
            className='absolute top-0 w-lg transition-[left] duration-700 ease-out motion-reduce:transition-none'
            style={{ left: `clamp(0px, calc(${centre(frame.card)} - 16rem), calc(100% - 32rem))` }}
          >
            <ShowcaseElement className='shadow-lg'>
              <div aria-live='polite' className='flex flex-col gap-2.5 p-6'>
                <span className={cn('font-mono text-xs', frame.tone ?? 'text-muted-foreground')}>
                  {frame.name}: {frame.note}
                </span>
                <span className='text-xl font-semibold leading-snug text-foreground text-balance'>{why.title}</span>
                <span className='text-base leading-relaxed text-muted-foreground'>{why.line}</span>
              </div>
            </ShowcaseElement>
          </div>
        </div>
      )}
    </div>
  )
}
