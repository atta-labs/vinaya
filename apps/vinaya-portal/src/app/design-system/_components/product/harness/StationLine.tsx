'use client'

import { Frame, Text } from '@vinaya/ui'
import { useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { type At, StationTile, STATIONS } from '../../../../(site)/_components/hero-canvas/product-showcase/HarnessShot'
import { LoopArc, Wire } from '../../../../(site)/_components/hero-canvas/product-showcase/line-parts'
import { Replay } from '../../sheet'
import { STATION_WORDS } from './StationStates'

const LINE = STATIONS.filter(({ key }) => ['developer', 'gates', 'reviewers', 'pr'].includes(key))

/** One task's two rounds: sent back once, then approved. */
const FRAMES: readonly { at: readonly At[]; words: string }[] = [
  { at: ['working', 'idle', 'idle', 'idle'], words: 'Round 1: writing the code' },
  { at: ['done', 'working', 'idle', 'idle'], words: 'Round 1: checks running' },
  { at: ['done', 'done', 'working', 'idle'], words: 'Round 1: in review' },
  { at: ['done', 'done', 'back', 'idle'], words: 'Round 1: changes requested' },
  { at: ['working', 'idle', 'idle', 'idle'], words: 'Round 2: fixing what was found' },
  { at: ['done', 'working', 'idle', 'idle'], words: 'Round 2: checks running' },
  { at: ['done', 'done', 'working', 'idle'], words: 'Round 2: in review' },
  { at: ['done', 'done', 'done', 'done'], words: 'Round 2: approved and merged' }
]
const FRAME_MS = 1_100

/** The line played through once when it is seen, then left at its end; with less motion it stands at its end. */
function Line() {
  const box = useRef<HTMLDivElement>(null)
  const seen = useInView(box, { once: true, amount: 0.5 })
  const still = useReducedMotion() === true
  const [step, setStep] = useState(0)
  const last = FRAMES.length - 1
  useEffect(() => {
    if (!seen || still || step >= last) return
    const timer = setTimeout(() => setStep(step + 1), FRAME_MS)
    return () => clearTimeout(timer)
  }, [seen, still, step, last])
  const frame = FRAMES[still ? last : step]
  return (
    <div ref={box} className='w-full'>
      <Frame className='flex w-full flex-col items-center gap-8 px-2 pt-30 pb-8 sm:px-6'>
        <div className='relative w-full max-w-160'>
          <LoopArc from={2} to={0} of={LINE.length} words='changes requested' />
          {LINE.slice(1).map(({ key }, at) => (
            <Wire key={key} at={at} of={LINE.length} done={frame?.at[at] === 'done'} />
          ))}
          <ol className='relative grid grid-cols-4'>
            {LINE.map((station, i) => {
              const at = frame?.at[i] ?? 'idle'
              return (
                <li key={station.key} className='flex flex-col items-center gap-3 text-center'>
                  <StationTile station={station} at={at} size='lg' />
                  <span className='flex flex-col gap-0.5'>
                    <Text as='span' size='sm' weight='medium' tone='foreground' leading='snug'>
                      {station.name}
                    </Text>
                    <Text as='span' size='xs' tone='muted'>
                      {STATION_WORDS[at]}
                    </Text>
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
        <Text as='span' size='xs' family='mono' tone='muted'>
          {frame?.words}
        </Text>
      </Frame>
    </div>
  )
}

export function StationLine() {
  return <Replay what='station line'>{(run) => <Line key={run} />}</Replay>
}
