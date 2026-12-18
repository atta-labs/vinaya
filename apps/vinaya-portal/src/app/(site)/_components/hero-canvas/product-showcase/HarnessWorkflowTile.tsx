'use client'

import { ChromeFrame, cn } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { StationTile } from './HarnessShot'
import { AGENTS, ASK, SHIPPING_FRAMES as RUN } from './ShippingDetail'

/* The harness's tile on the landing: one task through the harness, in a window. The seven agents stand on one line, wider than the tile, the line following the agent working, and the run plays through them on its own (the same run as Shipping opened on the harness page): the plan
   sent back once, the code sent back once, then merged and archived. The bar names the agent working and what it is on. */

/** How long each frame of the run shows, and how long the finished run holds before it starts again. */
const FRAME_MS = 1400
const HOLD_FRAMES = 3

/** The run without its pause: the landing shows the outcome; the question on your phone is the harness page's. */
const SHIPPING_FRAMES = RUN.filter((frame) => frame.tone !== ASK)

export function HarnessWorkflowTile() {
  const still = useReducedMotion()
  const last = SHIPPING_FRAMES.length - 1
  const [tick, setTick] = useState(still ? last : 0)
  useEffect(() => {
    if (still) return
    const timer = setInterval(() => setTick((t) => (t + 1) % (SHIPPING_FRAMES.length + HOLD_FRAMES)), FRAME_MS)
    return () => clearInterval(timer)
  }, [still])
  const frame = SHIPPING_FRAMES[Math.min(tick, last)] ?? SHIPPING_FRAMES[last]
  if (!frame) return null
  const working = AGENTS[frame.card]
  return (
    <ChromeFrame variant='window' className='h-full'>
      <div className='flex items-center gap-2.5 border-b border-border px-4 py-3 font-mono text-xs'>
        <span className='truncate text-foreground'>{working?.name}</span>
        <span className='grow' />
        <span className={cn('truncate transition-colors duration-500', frame.tone ?? 'text-muted-foreground')}>
          {frame.note}
        </span>
      </div>
      {/* the seven agents on one line, wider than the tile: the line follows the agent working, keeping it in the
          middle, its neighbours either side, so the run is the only thing that moves */}
      <div className='overflow-hidden'>
        <div
          className='relative left-1/2 w-max transition-transform duration-700 ease-in-out motion-reduce:transition-none'
          style={{ transform: `translateX(calc(-${frame.card * 7 + 3.5}rem - 0.5rem))` }}
        >
          <ol className='relative m-0 flex w-max list-none items-end px-2 pt-5 pb-3'>
            {AGENTS.map((agent, i) => (
              <li key={agent.key} className='relative flex w-28 shrink-0 flex-col items-center gap-1.5 text-center'>
                {i > 0 && (
                  <span
                    aria-hidden
                    className={cn(
                      'absolute right-1/2 bottom-[2.6rem] h-px w-full transition-colors duration-700',
                      frame.at[i - 1] === 'done' ? 'bg-success/50' : 'bg-border'
                    )}
                  />
                )}
                <StationTile station={agent} at={frame.at[i] ?? 'idle'} size='sm' />
                <span className='text-xs font-medium whitespace-nowrap text-foreground'>{agent.name}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </ChromeFrame>
  )
}
