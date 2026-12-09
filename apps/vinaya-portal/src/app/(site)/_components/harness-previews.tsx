'use client'

import { motion, useReducedMotion } from 'motion/react'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { Flex, Text } from '@vinaya/ui'
import { EngineReactor, POWER } from './engine-reactor'
import { ELEMENT_ICONS } from './icons'
import { LoopMark } from './LoopPanel'
import type { LoopKind } from './loop-page/accent'

// The Harness menu's right-hand scenes for its overview and its Engine. The two loops' scenes are the loops themselves
// (LoopPreview in LoopPanel.tsx), and the Engine draws them as the loop pages do (LoopMark). Each is drawn 140 pixels
// tall across the panel's width; the panel scales it down when it has less room. Under reduced motion each draws its
// last frame.

const HarnessIcon = ELEMENT_ICONS['vinaya-harness']

/** One of the harness's four parts: its name and its line. */
type HarnessPart = { name: string; line: string }
type PartPair = readonly [top: HarnessPart, bottom: HarnessPart]

// Each part is named at the corner of the logo whose nut stands for it.
const LEFT_PARTS: PartPair = [
  { name: 'Ways of work', line: 'Issue to milestone' },
  { name: 'Agents', line: 'Who does what' }
]
const RIGHT_PARTS: PartPair = [
  { name: 'Life cycle', line: 'Plan, execute, close' },
  { name: 'Capabilities', line: 'Sandboxes and gates' }
]

/** One part's name and line, appearing a beat after the one before it. */
function Part({ part, order, side }: { part: HarnessPart; order: number; side: 'start' | 'end' }) {
  const reduced = useReducedMotion()
  return (
    <motion.span
      initial={reduced ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: reduced ? 0 : 0.2 + order * 0.12, ease: 'easeOut' }}
    >
      <Flex as='span' direction='column' align={side} gap={1} className='whitespace-nowrap'>
        <Text as='span' size='xs' family='mono' tracking='widest' caps tone='accent' leading='none'>
          {part.name}
        </Text>
        <Text as='span' size='xs' tone='muted' leading='none'>
          {part.line}
        </Text>
      </Flex>
    </motion.span>
  )
}

/** Two parts on one side of the logo: one at its top corner, one at its bottom corner. */
function PartColumn({ parts, side, first }: { parts: PartPair; side: 'start' | 'end'; first: number }) {
  return (
    <Flex as='span' direction='column' justify='between' align={side} className='h-full flex-1 py-4'>
      <Part part={parts[0]} order={first} side={side} />
      <Part part={parts[1]} order={first + 2} side={side} />
    </Flex>
  )
}

/** The overview's scene: the harness's logo, large, with its four parts named at its four corners. */
export function HarnessScene() {
  return (
    <Flex as='span' aria-hidden='true' align='center' gap={4} className='h-35 w-full'>
      <PartColumn parts={LEFT_PARTS} side='end' first={0} />
      <Flex as='span' align='center' justify='center' className='size-32 shrink-0 text-foreground'>
        <HarnessIcon size='fill' />
      </Flex>
      <PartColumn parts={RIGHT_PARTS} side='start' first={1} />
    </Flex>
  )
}

/** How the Engine runs its loops: seconds after it is on that each side's first particle leaves (the plan loop first),
 * the seconds a loop runs once built before it dissipates, and the shortest and longest pause before the next. */
const LAUNCH = { first: { plan: 0, dev: 1.4 }, life: 6.5, pause: [0.4, 1.8] } as const

/** One side of the Engine: again and again, a particle leaves the core, draws its loop there as on the loop's own page,
 * the loop runs, dissipates, and after a pause of its own the next particle leaves. */
function LaunchSide({ kind, core }: { kind: LoopKind; core: RefObject<HTMLSpanElement | null> }) {
  const [turn, setTurn] = useState(0)
  const [live, setLive] = useState(false)
  useEffect(() => {
    if (live) return
    const [shortest, longest] = LAUNCH.pause
    const wait = turn === 0 ? POWER.on + LAUNCH.first[kind] : shortest + Math.random() * (longest - shortest)
    const timer = window.setTimeout(() => setLive(true), wait * 1000)
    return () => window.clearTimeout(timer)
  }, [live, turn, kind])
  const gone = useCallback(() => {
    setLive(false)
    setTurn((n) => n + 1)
  }, [])
  return (
    <span className='block min-w-0 flex-1'>
      {live && <LoopMark key={turn} kind={kind} arrive source={core} life={LAUNCH.life} onGone={gone} size='fill' />}
    </span>
  )
}

/** The Engine's scene: the Engine powers on, and then particle after particle leaves its core to draw a loop either
 * side of it, run it and let it go: the plan loop on its left, the dev loop on its right. Under reduced motion both
 * loops are shown drawn and still. */
export function EngineScene() {
  const core = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion()
  return (
    <Flex as='span' aria-hidden='true' align='center' justify='center' className='relative h-35 w-full'>
      {reduced ? (
        <span className='block min-w-0 flex-1'>
          <LoopMark kind='plan' size='fill' />
        </span>
      ) : (
        <LaunchSide kind='plan' core={core} />
      )}
      <span ref={core} className='block size-24 shrink-0'>
        <EngineReactor size='fill' stroke='light' />
      </span>
      {reduced ? (
        <span className='block min-w-0 flex-1'>
          <LoopMark kind='dev' size='fill' />
        </span>
      ) : (
        <LaunchSide kind='dev' core={core} />
      )}
    </Flex>
  )
}
