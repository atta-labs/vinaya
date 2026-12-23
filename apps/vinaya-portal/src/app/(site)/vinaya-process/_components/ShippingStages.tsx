'use client'

import { cn, Frame, FrameSurface, Heading, Text } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { toneBg } from '@/process/tone'
import { Check, ChevronDown, GitMerge, Redo2, Undo2 } from 'lucide-react'
import { type At, type Station, StationTile } from '../../_components/hero-canvas/product-showcase/HarnessShot'
import { AGENTS, ASK, SHIPPING_FRAMES } from '../../_components/hero-canvas/product-showcase/ShippingDetail'

/* Shipping on the landing, as two cards, one over the other. Behind, on the left, the three stages, lighting as the
   scroll runs, the last joined back to the first. In front, on the right, the stage under way in a few big words, its
   agents as a flow, the run playing across them, and the one outcome it ends on. `progress` (0 to 1, the stages' own)
   picks the stage and the moment in it; undefined shows the run finished. The detail (the checks, the reviews, the
   pause, the Brain's findings) is the harness page's. */

/** Where each stage starts on `progress`: the stages' steps light at these points (ProcessSteps.tsx fills its line
 * from 0.06 over 0.8, lighting each of the three steps as the fill reaches it). */
const STARTS = [0, 0.46, 0.86] as const
const LAST = STARTS.length - 1

type Moment = { at: readonly At[]; back: boolean }

/** Each stage: its agents, its way back (by place in its agents), and its run, a moment at a time. */
const STAGES: readonly {
  agents: readonly Station[]
  loop?: { from: number; to: number; words: string }
  run: readonly Moment[]
}[] = [
  {
    agents: AGENTS.slice(0, 2),
    loop: { from: 1, to: 0, words: 'plan review loop' },
    run: SHIPPING_FRAMES.slice(0, 5).map((f) => ({ at: f.at.slice(0, 2), back: f.loop === 0 }))
  },
  {
    // built, reviewed and merged: the pause for a question is the harness page's, not the landing's
    agents: AGENTS.slice(2, 6),
    loop: { from: 2, to: 0, words: 'dev review loop' },
    run: SHIPPING_FRAMES.slice(5, 14)
      .filter((f) => f.tone !== ASK)
      .map((f) => ({ at: f.at.slice(2, 6), back: f.loop === 1 }))
  },
  {
    agents: AGENTS.slice(6, 8),
    run: [
      { at: ['working', 'idle'], back: false },
      { at: ['done', 'working'], back: false },
      { at: ['done', 'done'], back: false }
    ]
  }
]

/** The stage under way and how far into it, from the stages' `progress`. */
function place(progress: number | undefined) {
  if (progress === undefined) return { stage: LAST, t: 1 }
  const stage = Math.max(
    0,
    STARTS.findLastIndex((start) => progress >= start)
  )
  const from = STARTS[stage] ?? 0
  const to = stage === LAST ? 1 : (STARTS[stage + 1] ?? 1)
  return { stage, t: Math.min(Math.max((progress - from) / (to - from), 0), 1) }
}

// one agent's column in the flow, narrower on a phone, where four agents share a phone's width
const COL = 'w-[4.75rem] sm:w-28'

/** The stage's agents in a row on a line, the run's moment on them, its way back as a dashed arc over them. */
function Flow({ stage, t }: { stage: number; t: number }) {
  const { agents, loop, run } = STAGES[stage] ?? STAGES[0]!
  const moment = run[Math.min(Math.floor(t * run.length), run.length - 1)] ?? run[0]!
  return (
    // one height for every stage, so the card never moves; a stage with no way back centres its agents in it
    <div className='flex h-36 flex-col items-center justify-center'>
      <div className={cn('relative w-max', loop && 'pt-12')}>
        {loop && (
          <div
            aria-hidden
            className='absolute top-4 h-8'
            style={{
              left: `${((loop.to + 0.5) / agents.length) * 100}%`,
              width: `${((loop.from - loop.to) / agents.length) * 100}%`
            }}
          >
            <div
              className={cn(
                'absolute inset-0 rounded-t-2xl border-x border-t border-dashed transition-colors duration-500',
                moment.back ? 'border-destructive' : 'border-input'
              )}
            />
            <ChevronDown
              className={cn(
                'absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2',
                moment.back ? 'text-destructive' : 'text-input'
              )}
              strokeWidth={2.25}
            />
            <span
              className={cn(
                'absolute -top-5 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap font-mono text-xs transition-colors duration-500',
                moment.back ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              <Undo2 className='size-3.5' strokeWidth={1.75} />
              {loop.words}
            </span>
          </div>
        )}
        {/* the line the work runs along, through the tiles */}
        <div
          aria-hidden
          className='absolute bottom-[4rem] h-px bg-border sm:bottom-[2.75rem]'
          style={{ left: `${50 / agents.length}%`, right: `${50 / agents.length}%` }}
        />
        <div className='relative flex items-end'>
          {agents.map((agent, i) => (
            <div key={agent.key} className={cn('flex shrink-0 flex-col items-center gap-2', COL)}>
              <StationTile station={agent} at={moment.at[i] ?? 'idle'} size='sm' />
              <Text size='xs' tone='muted' className='h-8 text-center font-mono sm:h-auto sm:whitespace-nowrap'>
                {agent.name}
              </Text>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** The one outcome each stage ends on, lit once it is reached; the last one closes the cycle. */
const OUTCOME = [
  { icon: Check, words: 'Approved by you' },
  { icon: GitMerge, words: 'Merged' },
  { icon: Redo2, words: 'every run improves the next' }
] as const

export type Release = { release: string; specs: readonly string[] }

export function ShippingStages({
  steps,
  names,
  progress
}: {
  steps: ReactNode
  /** the stages' names: on a phone the card behind shows only the one under way */
  names: readonly { title: string }[]
  progress?: number
}) {
  const { stage, t } = place(progress)
  const outcome = OUTCOME[stage] ?? OUTCOME[0]
  const reached = t >= 0.8
  const Icon = outcome.icon
  return (
    <div className='relative flex flex-1 flex-col gap-4 sm:flex-row sm:items-center'>
      {/* behind: the stages, centred on the height, in a frame's band (`Frame`), its card borderless */}
      <Frame className='sm:absolute sm:top-1/2 sm:left-0 sm:w-80 sm:-translate-y-1/2'>
        <FrameSurface className='p-4 sm:p-5 sm:pl-8'>
          {/* the steps, and on their left the way back from the last one to the first */}
          <div className='relative max-sm:hidden'>
            <span
              aria-hidden
              className={cn(
                'absolute top-4.5 -left-4 h-48 w-4 rounded-l-xl border-y border-l border-dashed transition-colors duration-500',
                stage === LAST && reached ? 'border-success' : 'border-input'
              )}
            />
            {steps}
          </div>
          {/* a phone has room for one: the stage under way, its number and name */}
          <div className='flex items-center justify-center gap-3 sm:hidden'>
            <span
              className={cn(
                'flex size-8 shrink-0 items-center justify-center rounded-full font-mono text-sm text-background',
                toneBg.log
              )}
            >
              {stage + 1}
            </span>
            <Text size='md' weight='medium'>
              {names[stage]?.title}
            </Text>
          </div>
        </FrameSurface>
      </Frame>
      {/* in front: the stage under way, as tall as what it holds, centred on the height, in the same band, which cuts
          it off from the card behind: its words, its agents, then the one outcome it ends on */}
      <Frame className='relative z-10 sm:ml-72 sm:flex-1'>
        <FrameSurface className='flex flex-col items-center justify-center gap-5 px-5 py-6'>
          <Heading level={3} variant='subtitle' size='xl' className='m-0 text-center'>
            {names[stage]?.title}
          </Heading>
          <Flow stage={stage} t={t} />
          <span
            className={cn(
              'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors duration-500',
              reached ? 'border-success bg-success/10 text-success' : 'border-border text-muted-foreground'
            )}
          >
            <Icon aria-hidden className='size-3.5' />
            {outcome.words}
          </span>
        </FrameSurface>
      </Frame>
    </div>
  )
}
