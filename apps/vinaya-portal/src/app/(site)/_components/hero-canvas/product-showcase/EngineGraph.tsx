'use client'

import { ChromeFrame, Text, cn } from '@vinaya/ui'
import { Bot, Cog, Save } from 'lucide-react'
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useReducedMotion } from '../../landing/LandingInteractions'

/* The graph Vinaya's own developer review flow (engine-files.ts) compiles to, its main steps drawn down the panel
   and running. An agent step is a Claude Code or Codex process with its own grant file; a mechanical step runs code,
   and a deciding one sends the run back to the Developer or on. Each step is saved as it ends, so a halted run picks
   up from the last saved step. The run here goes back twice: once for red checks, once for changes requested. */

type Kind = 'agent' | 'mechanical'
type Step = { id: string; kind: Kind; what: string }

/** The rows down the panel; the reviewers share a row, as they run side by side. */
const ROWS: readonly (readonly Step[])[] = [
  [{ id: 'develop', kind: 'agent', what: 'developer/grants.yaml' }],
  [{ id: 'run-mechanical-gates', kind: 'mechanical', what: 'local checks · red goes back' }],
  [
    { id: 'code-review', kind: 'agent', what: 'code-reviewer' },
    { id: 'security-review', kind: 'agent', what: 'security-reviewer' }
  ],
  [{ id: 'assess-round', kind: 'mechanical', what: 'verdicts · changes go back' }],
  [{ id: 'open-pull-request', kind: 'mechanical', what: 'CI and mergeability still pending' }]
]

/** The ways back, each from a deciding row up to the Developer's. */
const BACK = [
  { from: 1, words: 'checks red' },
  { from: 3, words: 'changes requested' }
] as const

/** The run, one beat to a frame: the row running, the rows saved, and the way back taken, if any. */
const RUN: readonly { at: number; saved: number; back?: 0 | 1; note: string }[] = [
  { at: 0, saved: 0, note: 'develop running' },
  { at: 1, saved: 1, note: 'local checks running' },
  { at: 0, saved: 0, back: 0, note: 'checks red · back to develop' },
  { at: 1, saved: 1, note: 'local checks running' },
  { at: 2, saved: 2, note: 'both reviewers running' },
  { at: 3, saved: 3, note: 'assessing the verdicts' },
  { at: 0, saved: 0, back: 1, note: 'changes requested · back to develop' },
  { at: 1, saved: 1, note: 'local checks running' },
  { at: 2, saved: 2, note: 'both reviewers running' },
  { at: 3, saved: 3, note: 'both approve' },
  { at: 4, saved: 4, note: 'opening the pull request' },
  { at: -1, saved: 5, note: 'selected steps saved · awaiting CI' },
  { at: -1, saved: 5, note: 'selected steps saved · awaiting CI' }
]

/** A row's pitch down the panel (a 2.5rem tile and the 1rem between rows), and the first row's centre. */
const PITCH = 3.5
const FIRST = 1.25 + 1.25

/**
 * The ways back on a phone, measured: there the steps of a shared row stand one under the other and what a step runs
 * may take more than one line, so the rows' centres are read from the graph as laid out, in px from its box's top.
 */
function usePhoneWaysBack(graph: RefObject<HTMLDivElement | null>) {
  const [ways, setWays] = useState<readonly { top: number; height: number }[]>([])
  useLayoutEffect(() => {
    const box = graph.current
    if (!box) return
    const measure = () => {
      const top = box.getBoundingClientRect().top
      // each row's centre: its first step's tile, whatever the row's height
      const centres = [...box.querySelectorAll<HTMLElement>('[data-step-tile]')]
        .filter((tile) => tile.dataset.stepTile === '0')
        .map((tile) => {
          const at = tile.getBoundingClientRect()
          return (at.top + at.bottom) / 2 - top
        })
      const first = centres[0] ?? 0
      setWays(BACK.map((way) => ({ top: first, height: (centres[way.from] ?? first) - first })))
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(box)
    return () => resize.disconnect()
  }, [graph])
  return ways
}

function Node({ step, first, running, saved }: { step: Step; first: boolean; running: boolean; saved: boolean }) {
  return (
    <span className='flex min-w-0 items-center gap-3'>
      <span
        data-step-tile={first ? '0' : '1'}
        className={cn(
          'inline-flex size-10 shrink-0 items-center justify-center border transition-colors duration-500',
          step.kind === 'mechanical' ? 'rotate-45 scale-[0.82] rounded-md' : 'rounded-xl',
          running
            ? 'border-ring bg-ring/15 text-ring'
            : saved
              ? 'border-success/50 text-success'
              : 'border-border text-muted-foreground'
        )}
      >
        <span className={cn(step.kind === 'mechanical' && '-rotate-45', running && 'motion-safe:animate-pulse')}>
          {step.kind === 'agent' ? (
            <Bot aria-hidden className='size-5' strokeWidth={1.75} />
          ) : (
            <Cog aria-hidden className='size-5' strokeWidth={1.75} />
          )}
        </span>
      </span>
      <span className='flex min-w-0 flex-col'>
        <Text as='span' size='sm' family='mono' tone='foreground' className='truncate'>
          {step.id}
        </Text>
        {/* on a phone, whole, on as many lines as it takes */}
        <Text as='span' size='xs' family='mono' tone='muted' className='truncate max-md:whitespace-normal'>
          {step.kind} · {step.what}
        </Text>
      </span>
    </span>
  )
}

export function EngineGraph() {
  // known only after the first render, so the server's and the browser's are the same; `motion`'s own reads it at once
  const reduced = useReducedMotion()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (reduced) return
    const timer = setInterval(() => setTick((t) => (t + 1) % RUN.length), 1300)
    return () => clearInterval(timer)
  }, [reduced])
  const graph = useRef<HTMLDivElement>(null)
  const phoneWays = usePhoneWaysBack(graph)
  const frame = RUN[reduced ? RUN.length - 1 : tick]
  if (!frame) return null
  return (
    <ChromeFrame variant='window' className='h-full overflow-y-auto'>
      {/* one line, whatever the run says: the run's note keeps its words and the label gives way, so the rows under it
          never move as the note changes */}
      {/* on a phone the two take a line each, both whole, so the bar keeps one height */}
      <div className='flex items-center gap-2.5 border-b border-border px-4 py-3 max-md:flex-wrap max-md:gap-y-1'>
        <Text as='span' size='xs' family='mono' tone='muted' className='min-w-0 truncate max-md:basis-full'>
          Illustrative flow · selected steps
        </Text>
        <span className='grow' />
        <Text
          as='span'
          size='xs'
          family='mono'
          tone={frame.back === undefined ? 'accent' : 'destructive'}
          className='shrink-0 whitespace-nowrap transition-colors duration-500'
        >
          {frame.note}
        </Text>
      </div>
      {/* on a phone the graph sits nearer the left edge, its ways back with it, so the steps' names fit whole */}
      <div ref={graph} className='relative py-5 pr-6 pl-24 max-md:pr-4 max-md:pl-16'>
        {/* the ways back, nested down the left: each a dashed arc from its deciding row up to develop; on a phone, as
            measured from the rows there */}
        {BACK.flatMap((way, i) => {
          const phone = phoneWays[i]
          const arc = (top: string, height: string, at: string) => (
            <span
              key={`${way.words}-${at}`}
              aria-hidden
              className={cn(
                'absolute rounded-l-xl border-y border-l border-dashed transition-colors duration-500',
                frame.back === i ? 'border-destructive' : 'border-border',
                'max-md:-translate-x-8',
                at
              )}
              style={{
                top,
                height,
                left: `${4.5 - i * 1.5}rem`,
                width: `${1.5 + i * 1.5}rem`
              }}
            />
          )
          return [
            arc(`${FIRST}rem`, `${way.from * PITCH}rem`, 'max-md:hidden'),
            ...(phone ? [arc(`${phone.top}px`, `${phone.height}px`, 'md:hidden')] : [])
          ]
        })}
        <ol className='m-0 flex list-none flex-col gap-4 p-0'>
          {ROWS.map((row, i) => {
            const running = frame.at === i
            const saved = i < frame.saved && !running
            return (
              <li
                key={row[0]?.id}
                className={cn(
                  'relative flex items-center gap-6 max-md:gap-3',
                  // on a phone a shared row's steps stand one under the other, one pitch apart, the line running on
                  row.length > 1 && 'max-md:flex-col max-md:items-start max-md:gap-4'
                )}
              >
                {i < ROWS.length - 1 && (
                  <span
                    aria-hidden
                    className={cn(
                      'absolute top-full left-5 h-4 w-px transition-colors duration-500',
                      saved ? 'bg-success/60' : 'bg-border'
                    )}
                  />
                )}
                {row.length > 1 && (
                  <span
                    aria-hidden
                    className={cn(
                      'absolute top-10 left-5 h-4 w-px transition-colors duration-500 md:hidden',
                      saved ? 'bg-success/60' : 'bg-border'
                    )}
                  />
                )}
                {row.map((step, at) => (
                  <Node key={step.id} step={step} first={at === 0} running={running} saved={saved} />
                ))}
                <Save
                  aria-hidden
                  className={cn(
                    'ml-auto size-4 shrink-0 transition-opacity duration-500',
                    row.length > 1 && 'max-md:absolute max-md:top-3 max-md:right-0',
                    saved ? 'text-success opacity-100' : 'opacity-0'
                  )}
                  strokeWidth={1.75}
                />
              </li>
            )
          })}
        </ol>
      </div>
      <Text as='p' size='sm' tone='muted' className='m-0 border-t border-border px-4 py-3'>
        Halted? Resume from the saved checkpoint. Review loops can revisit earlier steps.
      </Text>
    </ChromeFrame>
  )
}
