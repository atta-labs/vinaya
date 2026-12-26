'use client'

import { ChromeFrame, cn, Text, useLive } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { StationTile } from './HarnessShot'
import { AGENTS, SHIPPING_FRAMES as RUN } from './ShippingDetail'

/* The harness's tile on the landing: one task through the harness, in a window. The seven agents stand on one line, wider than the tile; the window shows as many of them whole as its width holds, evenly across it, the line following the agent working, and the run plays through them on its own (the same run as Shipping opened on the harness page): the plan
   sent back once, the code sent back once, then merged and archived. The bar names the agent working and what it is on. */

/** How long each frame of the run shows, and how long the finished run holds before it starts again. */
const FRAME_MS = 1400
const HOLD_FRAMES = 3

/** The run without its pause: the landing shows the outcome; the question on your phone is the harness page's. */
const SHIPPING_FRAMES = RUN.filter((frame) => frame.tone !== 'warning')

/** The room one agent's station and name need across. */
const STATION_PX = 112

/** How many agents the window shows whole, three at least, by its width: measured, so each takes an equal share of it
 * and none is ever cut at the window's edge. */
function useShown(max: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(3)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      setShown(Math.min(max, Math.max(3, Math.floor(width / STATION_PX))))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [max])
  return { ref, shown }
}

export function HarnessWorkflowTile() {
  const still = useReducedMotion()
  const live = useLive()
  const last = SHIPPING_FRAMES.length - 1
  const [tick, setTick] = useState(still ? last : 0)
  useEffect(() => {
    if (still || !live) return
    const timer = setInterval(() => setTick((t) => (t + 1) % (SHIPPING_FRAMES.length + HOLD_FRAMES)), FRAME_MS)
    return () => clearInterval(timer)
  }, [still, live])
  const { ref, shown } = useShown(AGENTS.length)
  const frame = SHIPPING_FRAMES[Math.min(tick, last)] ?? SHIPPING_FRAMES[last]
  if (!frame) return null
  const working = AGENTS[frame.card]
  // the first agent in view: the one working in the middle, its neighbours either side, until the line's ends
  const first = Math.min(AGENTS.length - shown, Math.max(0, frame.card - Math.floor((shown - 1) / 2)))
  return (
    <ChromeFrame variant='window' className='flex h-full flex-col'>
      {/* one line tall and wrapping: a note with no room beside the name drops out of sight, whole */}
      <div className='border-b border-border px-4 py-3 font-mono text-xs'>
        <div className='flex h-4 flex-wrap items-center justify-between gap-x-2.5 overflow-hidden leading-4'>
          <span className='whitespace-nowrap text-foreground'>{working?.name}</span>
          <Text
            as='span'
            size='xs'
            family='mono'
            tone={frame.tone ?? 'muted'}
            className='whitespace-nowrap transition-colors duration-500'
          >
            {frame.note}
          </Text>
        </div>
      </div>
      {/* the seven agents on one line, wider than the tile: the window shows a few of them whole, each an equal share of
          its width, and the line follows the agent working, so the run is the only thing that moves; the line stands
          in the middle of the window's height */}
      <div ref={ref} className='@container flex flex-1 items-center overflow-hidden'>
        <div
          className='w-max transition-transform duration-700 ease-in-out motion-reduce:transition-none'
          style={{ transform: `translateX(-${(first * 100) / shown}cqw)` }}
        >
          <ol className='relative m-0 flex w-max list-none items-end p-0 pt-5 pb-3'>
            {AGENTS.map((agent, i) => (
              <li
                key={agent.key}
                className='relative flex shrink-0 flex-col items-center gap-1.5 text-center'
                style={{ width: `${100 / shown}cqw` }}
              >
                {i > 0 && (
                  <span
                    aria-hidden
                    className={cn(
                      'absolute right-1/2 bottom-[3.35rem] h-px w-full transition-colors duration-700',
                      frame.at[i - 1] === 'done' ? 'bg-success/50' : 'bg-border'
                    )}
                  />
                )}
                <StationTile station={agent} at={frame.at[i] ?? 'idle'} size='lg' />
                <span className='text-xs font-medium whitespace-nowrap text-foreground @sm:text-sm'>{agent.name}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </ChromeFrame>
  )
}
