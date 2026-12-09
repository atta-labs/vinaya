'use client'

import { cn } from '@vinaya/ui'
import { SquareTerminal } from 'lucide-react'
import { motion } from 'motion/react'
import { ArtCard, ArtFrame, Chip, Label, Meta, type Mood, Threads, Tick, useLoopClock } from '../loop-page/loop-kit'
import { CodeCard } from './CodeCard'

/* A run you can stop and pick up later. The run starts; the develop step finishes and is saved. The run is halted
   while the gates are running, and inspected: it stands at run-gates, one step done. Later it is resumed from that
   saved step: develop is never run again, the gates run, then the review, then the publish, and the run finishes.

   The run's log fills the stage's left 224px, a line at a time; the four steps, 48px tall and 248px wide, stand on
   the right from 272px, 80px apart, joined top to bottom. */

/** the log, a line at a time: what is written and the tick it appears */
const LOG = [
  ['$ start', 1],
  ['  saved: develop', 5],
  ['$ halt', 8],
  ['  stopped at run-gates', 9],
  ['$ inspect', 12],
  ['  at run-gates, 1 done', 13],
  ['$ resume', 17],
  ['  develop: not run again', 18],
  ['  finished', 29]
] as const

type Step = 'waiting' | 'running' | 'halted' | 'done'

/** each step: its place, and from which tick it is in which state */
const STEPS = [
  {
    name: 'develop',
    top: 'top-0',
    y: 24,
    from: [
      [2, 'running'],
      [5, 'done']
    ]
  },
  {
    name: 'run-gates',
    top: 'top-20',
    y: 104,
    from: [
      [6, 'running'],
      [8, 'halted'],
      [18, 'running'],
      [21, 'done']
    ]
  },
  {
    name: 'review',
    top: 'top-40',
    y: 184,
    from: [
      [22, 'running'],
      [25, 'done']
    ]
  },
  {
    name: 'publish',
    top: 'top-60',
    y: 264,
    from: [
      [26, 'running'],
      [28, 'done']
    ]
  }
] as const satisfies readonly { name: string; top: string; y: number; from: readonly (readonly [number, Step])[] }[]

const CYCLE = 44
/** ticks: halted, resumed, finished, the fade */
const AT = { halt: 8, resume: 17, finish: 29, fade: 38 } as const
const STEP_X = 272 + 124

function stepState(t: number, from: readonly (readonly [number, Step])[]): Step {
  let state: Step = 'waiting'
  for (const [at, s] of from) if (t >= at) state = s
  return state
}

export function RunArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.finish + 1)
  const status: [string, Mood] =
    t >= AT.finish
      ? ['finished', 'success']
      : t >= AT.resume
        ? ['resumed', 'accent']
        : t >= AT.halt
          ? ['halted · saved', 'warning']
          : t >= 1
            ? ['running', 'accent']
            : ['ready', 'muted']

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      <Threads>
        {STEPS.slice(1).map((step, i) => (
          <path
            key={step.name}
            d={`M${STEP_X} ${(STEPS[i]?.y ?? 0) + 24} L${STEP_X} ${step.y - 24}`}
            className='stroke-border'
            strokeWidth={1.5}
          />
        ))}
      </Threads>

      {/* the run's log, written as it goes */}
      <CodeCard
        icon={<SquareTerminal />}
        name='run 12'
        kind='log'
        lines={LOG.map(([text]) => text)}
        tone={(i) => {
          const [text, at] = LOG[i] ?? ['', 0]
          if (t < at) return 'opacity-0'
          return text.startsWith('$') ? 'text-foreground' : 'text-muted-foreground'
        }}
      >
        <Chip mood={status[1]}>{status[0]}</Chip>
      </CodeCard>

      {/* the run's steps */}
      {STEPS.map((step) => {
        const s = stepState(t, step.from)
        const kept = step.name === 'develop' && t >= AT.resume && t < AT.finish
        return (
          <ArtCard
            key={step.name}
            className={cn(
              'left-68 flex h-12 w-62 items-center gap-3 px-4 transition-colors duration-300',
              step.top,
              s === 'running' && 'border-ring/55',
              s === 'halted' && 'border-warning/55',
              kept && 'border-success/50'
            )}
          >
            <Label className={cn(s === 'waiting' && 'text-muted-foreground')}>{step.name}</Label>
            <span className='ml-auto flex items-center gap-2'>
              {kept && (
                <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} className='flex text-success'>
                  <Meta>not run again</Meta>
                </motion.span>
              )}
              {s === 'running' && <Chip mood='accent'>running</Chip>}
              {s === 'halted' && <Chip mood='warning'>halted</Chip>}
              {s === 'done' && <Tick />}
            </span>
          </ArtCard>
        )
      })}
    </ArtFrame>
  )
}
