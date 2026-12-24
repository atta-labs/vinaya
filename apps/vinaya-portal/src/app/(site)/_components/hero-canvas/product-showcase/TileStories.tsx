'use client'

import { ChromeFrame, CodeBlock, cn, useLive } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { FlowLink } from './FlowLink'
import { TileReveal } from './TileReveal'

/* Two of the landing's grid pictures, each a small story: the Engine compiling a YAML flow into a
   LangGraph graph and running it, and an agent of your own writing its run to the Log through the Log SDK. Each shows
   its start in the tile and slides on to its end under the pointer. Each picture is its first window and the line
   that leaves it, as wide as the tile; the second window waits whole past the tile's edge, and under the pointer the
   strip slides exactly one tile's width, so the second window fills the tile. Where the tile is too narrow for the
   line beside the first window, the first window fills the tile alone. Nothing is ever cut at the tile's edge. */

/** The strip's columns, measured on the tile (its `@container`): the first window and its line one tile wide, the
 * second window one tile wide past it; narrow, the line is not drawn. */
const STRIP = 'grid w-max grid-cols-[calc(100cqw-6rem)_6rem_100cqw] @max-sm:grid-cols-[100cqw_100cqw]'
const SLIDE = 'group-hover:-translate-x-[100cqw]'
const LINK = 'px-2 @max-sm:hidden'
/** The two first windows' text: the same size, the same leading and the same room, so twelve lines are one height. */
const CODE = 'm-0 flex-1 rounded-none border-0 bg-transparent px-5 py-3 text-xs leading-4.5'

/** A step counter that ticks every `ms` and wraps after `steps`, or, with `once`, stops on its last step; held on
 * `still` under reduced motion. */
function useTick(steps: number, ms: number, still: number, once = false) {
  const reduced = useReducedMotion()
  const live = useLive()
  const [tick, setTick] = useState(reduced ? still : 0)
  useEffect(() => {
    if (reduced || !live) return
    const timer = setInterval(() => setTick((t) => (once ? Math.min(t + 1, steps - 1) : (t + 1) % steps)), ms)
    return () => clearInterval(timer)
  }, [reduced, live, steps, ms, once])
  return tick
}

/** A window's title bar, its name on the left and what it says now on the right. The bar is one line tall and wraps:
 * a note with no room beside the name drops to a second line, out of sight, so it shows whole or not at all. */
function Bar({ name, note, tone }: { name: string; note?: string; tone?: string }) {
  return (
    <div className='border-b border-border px-4 py-3 font-mono text-xs'>
      <div className='flex h-4 flex-wrap items-center justify-between gap-x-2.5 overflow-hidden leading-4'>
        <span className='whitespace-nowrap text-muted-foreground'>{name}</span>
        {note && (
          <span className={cn('whitespace-nowrap transition-colors duration-500', tone ?? 'text-muted-foreground')}>
            {note}
          </span>
        )}
      </div>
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
    <div className='@container h-full'>
      <TileReveal reveal={SLIDE} className={STRIP}>
        <ChromeFrame variant='window' className='flex flex-col'>
          <Bar name='review-loop.flow.yaml' note='your workflow' />
          <CodeBlock className={CODE}>{FLOW}</CodeBlock>
        </ChromeFrame>
        <FlowLink label='compiles to' className={LINK} />
        <ChromeFrame variant='window' className='flex flex-col'>
          <Bar
            name='LangGraph'
            note={at === 'end' ? 'done' : `running ${at}`}
            tone={at === 'end' ? 'text-success' : undefined}
          />
          {/* the graph as wide as the window, in the middle of its height */}
          <div className='flex flex-1 items-center px-3'>
            <svg viewBox='0 0 310 95' className='w-full' aria-hidden>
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
          </div>
        </ChromeFrame>
      </TileReveal>
    </div>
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

/** The agent's file, line by line: the handle it opens, the calls it makes (each pointing at its step in `CALLS`), the
 * one piece of its own work, and the handle closed. Twelve lines, as many as the Engine's flow file beside it. */
const FILE: readonly { text: string; call?: number }[] = [
  { text: 'const log = connect({ runId })' },
  { text: '' },
  { text: 'log.run.started()', call: 0 },
  { text: 'log.agent.sent()', call: 1 },
  { text: 'log.agent.stepStarted()', call: 2 },
  { text: 'const issue = await read(id)' },
  { text: 'log.agent.stepEnded()', call: 3 },
  { text: 'log.checks.ran()', call: 4 },
  { text: 'log.agent.returned()', call: 5 },
  { text: 'log.run.ended()', call: 6 },
  { text: '' },
  { text: 'await log.shutdown()' }
]

/** The Log SDK's tile: an agent of your own runs, each step a call to the SDK, and each call lands in the Log as a
 * record. The agent's file shows whole, each call lighting as it is made; the Log waits past the tile's edge, and under
 * the pointer the strip slides to it. The run plays once, quickly, and stays: every call made. */
export function SdkAgentTile() {
  const tick = useTick(CALLS.length + 1, 450, CALLS.length, true)
  const made = Math.min(tick, CALLS.length)
  return (
    <div className='@container h-full'>
      <TileReveal reveal={SLIDE} className={STRIP}>
        <ChromeFrame variant='window' className='flex flex-col'>
          <Bar name='triage-bot.ts' note='your agent' />
          <CodeBlock className={CODE}>
            {FILE.map((line, i) => (
              <span
                key={`${i}:${line.text}`}
                className={cn(
                  'block min-h-4.5 transition-colors duration-300',
                  line.call === undefined || line.call >= made
                    ? 'text-muted-foreground/60'
                    : line.call === made - 1
                      ? 'text-ring'
                      : 'text-foreground'
                )}
              >
                {line.text}
              </span>
            ))}
          </CodeBlock>
        </ChromeFrame>
        <FlowLink label='Log SDK' className={LINK} />
        <ChromeFrame variant='window' className='flex flex-col'>
          <Bar name='Vinaya Log' note='triage-42' />
          {/* the run's records under its name, and what the run wrote once it has ended */}
          <ol className='m-0 flex flex-1 list-none flex-col px-5 py-3 font-mono text-xs leading-4.5'>
            <li className='min-h-9 text-muted-foreground/60'>run triage-42</li>
            {CALLS.slice(0, made).map((row) => (
              <li key={row.record} className={cn('whitespace-nowrap', row.tone)}>
                {row.record}
              </li>
            ))}
            {made === CALLS.length && (
              <li className='mt-4.5 whitespace-nowrap text-muted-foreground/60'>{CALLS.length} records, 0 refused</li>
            )}
          </ol>
        </ChromeFrame>
      </TileReveal>
    </div>
  )
}
