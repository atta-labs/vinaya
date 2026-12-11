'use client'

import { ChromeFrame, CodeBlock, cn } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { FlowLink } from './FlowLink'
import { TileReveal } from './TileReveal'

/* Two of the landing's grid pictures, each a small story told on a loop: the Engine compiling a YAML flow into a
   LangGraph graph and running it, and an agent of your own writing its run to the Log through the Log SDK. Each shows
   its start in the tile and slides on to its end under the pointer. */

/** A step counter that ticks every `ms` and wraps after `steps`; held on `still` under reduced motion. */
function useTick(steps: number, ms: number, still: number) {
  const reduced = useReducedMotion()
  const [tick, setTick] = useState(reduced ? still : 0)
  useEffect(() => {
    if (reduced) return
    const timer = setInterval(() => setTick((t) => (t + 1) % steps), ms)
    return () => clearInterval(timer)
  }, [reduced, steps, ms])
  return tick
}

/** A window's title bar, its name on the left and what it says now on the right. */
function Bar({ name, note }: { name: string; note?: string }) {
  return (
    <div className='flex items-center gap-2.5 border-b border-border px-4 py-3 font-mono text-xs'>
      <span className='text-muted-foreground'>{name}</span>
      <span className='grow' />
      {note && <span className='text-muted-foreground'>{note}</span>}
    </div>
  )
}

/* ---------- Engine ---------- */

const FLOW = `steps:
  - id: plan
    role: planner
  - id: work
    role: worker
  - id: gate
    action: record-gate
    decision:
      if_true: work
      if_false: review
  - id: review
    role: reviewer`

/** The compiled graph's nodes, where they stand in the drawing (the gate a diamond), and the run they play: plan,
 * work, the gate sends it back once, work again, the gate passes, review, done. */
const NODES = [
  { id: 'plan', x: 30, y: 50 },
  { id: 'work', x: 110, y: 50 },
  { id: 'gate', x: 190, y: 50, diamond: true },
  { id: 'review', x: 270, y: 50 }
] as const
const RUN = ['plan', 'work', 'gate', 'work', 'gate', 'review', 'end', 'end'] as const

/** The Engine's tile: the flow file, the compile step, and the graph it becomes, running. The file shows, the graph
 * waits past the tile's edge; under the pointer the strip slides to the graph. */
export function EngineCompileTile() {
  const tick = useTick(RUN.length, 1000, RUN.length - 2)
  const at = RUN[tick]
  const back = tick === 3
  return (
    <TileReveal reveal='group-hover:-translate-x-[25rem]' className='flex w-max items-stretch gap-3'>
      <ChromeFrame variant='window' className='w-[21rem] shrink-0'>
        <Bar name='review-loop.flow.yaml' note='your workflow' />
        <CodeBlock className='m-0 rounded-none border-0 bg-transparent px-5 py-3 text-xs leading-5'>{FLOW}</CodeBlock>
      </ChromeFrame>
      <FlowLink label='compiles to' />
      <ChromeFrame variant='window' className='w-[22rem] shrink-0'>
        <Bar name='LangGraph StateGraph' note={at === 'end' ? 'done' : `running ${at}`} />
        <svg viewBox='0 0 310 95' className='h-24 w-full px-2' aria-hidden>
          {/* the edges in order, then the way back from the gate to work, over them */}
          {NODES.slice(1).map((node, i) => (
            <line
              key={node.id}
              x1={(NODES[i]?.x ?? 0) + 18}
              y1={50}
              x2={node.x - 18}
              y2={50}
              className='stroke-border'
              strokeWidth={1.5}
            />
          ))}
          <path
            d='M190 32 C 180 2, 120 2, 110 32'
            fill='none'
            strokeDasharray='4 3'
            strokeWidth={1.5}
            className={cn('transition-colors duration-500', back ? 'stroke-destructive' : 'stroke-border')}
          />
          <text x={150} y={10} textAnchor='middle' fontSize={8} className='fill-muted-foreground font-mono'>
            a check failed
          </text>
          {NODES.map((node) => {
            const lit = at === node.id
            const tone = lit ? 'stroke-ring fill-ring/15' : 'stroke-border fill-card'
            return (
              <g key={node.id}>
                {'diamond' in node ? (
                  <rect
                    x={node.x - 13}
                    y={37}
                    width={26}
                    height={26}
                    transform={`rotate(45 ${node.x} 50)`}
                    strokeWidth={1.5}
                    className={cn('transition-colors duration-300', tone)}
                  />
                ) : (
                  <rect
                    x={node.x - 18}
                    y={36}
                    width={36}
                    height={28}
                    rx={6}
                    strokeWidth={1.5}
                    className={cn('transition-colors duration-300', tone)}
                  />
                )}
                <text
                  x={node.x}
                  y={84}
                  textAnchor='middle'
                  fontSize={9}
                  className={cn('font-mono', lit ? 'fill-foreground' : 'fill-muted-foreground')}
                >
                  {node.id}
                </text>
              </g>
            )
          })}
          <text
            x={300}
            y={54}
            textAnchor='end'
            fontSize={9}
            className={cn('font-mono', at === 'end' ? 'fill-success' : 'fill-muted-foreground')}
          >
            ✓
          </text>
        </svg>
      </ChromeFrame>
    </TileReveal>
  )
}

/* ---------- Log SDK ---------- */

/** One run of an agent of your own, step by step: the SDK call it makes, and the line the Log shows for it. */
const CALLS = [
  { call: 'log.run.started()', record: 'run started', tone: 'text-foreground' },
  { call: 'log.agent.sent()', record: 'agent sent: triage-bot', tone: 'text-foreground' },
  { call: 'log.agent.stepStarted()', record: 'step started: read the issue', tone: 'text-muted-foreground' },
  { call: 'log.agent.stepEnded()', record: 'step ended: read the issue', tone: 'text-muted-foreground' },
  { call: 'log.checks.ran()', record: 'checks ran: 12 passed', tone: 'text-success' },
  { call: 'log.agent.returned()', record: 'agent returned: labelled bug', tone: 'text-foreground' },
  { call: 'log.run.ended()', record: 'run ended', tone: 'text-success' }
] as const

/** The Log SDK's tile: an agent of your own runs, each step a call to the SDK, and each call lands in the Log as a
 * record. The agent shows, the Log waits past the tile's edge; under the pointer the strip slides to the Log. */
export function SdkAgentTile() {
  const tick = useTick(CALLS.length + 3, 1000, CALLS.length)
  const made = Math.min(tick, CALLS.length)
  return (
    <TileReveal reveal='group-hover:-translate-x-[21rem]' className='flex w-max items-stretch gap-3'>
      <ChromeFrame variant='window' className='w-[21rem] shrink-0'>
        <Bar name='triage-bot.ts' note='your agent' />
        <ol className='flex h-[4.75rem] flex-col justify-end overflow-hidden px-4 py-2 font-mono text-xs leading-5'>
          {CALLS.slice(0, made).map((row, i) => (
            <li
              key={row.call}
              className={cn('whitespace-nowrap', i === made - 1 ? 'text-ring' : 'text-muted-foreground')}
            >
              {row.call}
            </li>
          ))}
        </ol>
      </ChromeFrame>
      <FlowLink label='Log SDK' />
      <ChromeFrame variant='window' className='w-[19rem] shrink-0'>
        <Bar name='Vinaya Log' note='triage-42' />
        <ol className='flex h-[4.75rem] flex-col justify-end overflow-hidden px-4 py-2 font-mono text-xs leading-5'>
          {CALLS.slice(0, made).map((row) => (
            <li key={row.record} className={cn('whitespace-nowrap', row.tone)}>
              {row.record}
            </li>
          ))}
        </ol>
      </ChromeFrame>
    </TileReveal>
  )
}
