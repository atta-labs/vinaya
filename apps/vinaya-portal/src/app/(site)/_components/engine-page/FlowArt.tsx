'use client'

import { cn } from '@vinaya/ui'
import { Cog, FileCode } from 'lucide-react'
import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import { NamedIcon } from '../icons'
import { ArtCard, ArtFrame, Chip, Label, Meta, type Mood, Threads, Tick, useLoopClock } from '../loop-page/loop-kit'
import { CodeCard } from './CodeCard'

/* A flow file, run as a graph. The YAML on the left names three steps: the Developer's, the gates', the Reviewer's,
   and a decision that sends a rejected round back to the Developer, at most eight times, the loop's default. The Engine compiles it: the
   three steps appear as the graph's nodes, one by one. Then it runs: each node runs in turn, its lines lit in the
   file; the Reviewer asks for changes, the loop back carries the run to round two, and round two is approved.

   The file card fills the stage's left 224px; the nodes, 56px tall and 248px wide, stand at 8px, 104px and 200px
   on the right from 272px, with the run's status under them. The loop back runs between them, on the nodes' left. */

const NODES = [
  { name: 'develop', type: 'agent', icon: <NamedIcon name='Developer' size='sidebar' />, top: 'top-2', y: 36 },
  { name: 'run-gates', type: 'mechanical', icon: <Cog />, top: 'top-26', y: 132 },
  { name: 'review', type: 'agent', icon: <NamedIcon name='Reviewer' size='sidebar' />, top: 'top-50', y: 228 }
] as const satisfies readonly { name: string; type: string; icon: ReactNode; top: string; y: number }[]

/** the file's lines, each with the node it belongs to */
const LINES = [
  ['- id: develop', 0],
  ['  type: agent', 0],
  ['- id: run-gates', 1],
  ['  type: mechanical', 1],
  ['- id: review', 2],
  ['  type: agent', 2],
  ['  decision:', 2],
  ['    if_false: develop', 2],
  ['    max_revisions: 8', 2]
] as const

const CYCLE = 46
/** ticks: each node compiled, each round's start, the loop back, the end, the fade */
const AT = { compiled: 1, round1: 6, back: 18, round2: 21, done: 33, fade: 40 } as const
/** ticks a node runs for */
const RUN = 3
const NODE_X = 272

type State = 'hidden' | 'idle' | 'running' | 'done' | 'rejected'

function nodeState(t: number, i: number): State {
  if (t < AT.compiled + i * 2) return 'hidden'
  const round = t >= AT.round2 ? AT.round2 : AT.round1
  const from = round + i * (RUN + 1)
  if (t < AT.round1) return 'idle'
  if (t < from) return 'idle'
  if (t < from + RUN) return 'running'
  return round === AT.round1 && i === 2 ? 'rejected' : 'done'
}

const BORDER: Record<State, string> = {
  hidden: '',
  idle: '',
  running: 'border-ring/55',
  done: 'border-success/50',
  rejected: 'border-warning/55'
}

export function FlowArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.done + 2)
  const states = NODES.map((_, i) => nodeState(t, i))
  const active = states.indexOf('running')
  const back = t >= AT.back && t < AT.round2 + 1
  const round = t >= AT.round2 ? 2 : 1
  const verdict: [string, Mood] =
    t >= AT.done
      ? ['approved in 2 rounds', 'success']
      : back
        ? ['changes asked · round 2', 'warning']
        : t >= AT.round1
          ? [`running · round ${round}`, 'accent']
          : ['compiling', 'muted']

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      <Threads>
        {/* the graph's edges, drawn as each node is compiled */}
        {NODES.slice(1).map((node, i) => (
          <motion.path
            key={node.name}
            d={`M${NODE_X + 124} ${(NODES[i]?.y ?? 0) + 28} L${NODE_X + 124} ${node.y - 28}`}
            className='stroke-border'
            strokeWidth={1.5}
            initial={false}
            animate={{ pathLength: states[i + 1] === 'hidden' ? 0 : 1 }}
            transition={{ duration: 0.3 }}
          />
        ))}
        {/* the decision's way back: from the Reviewer to the Developer, round the nodes' left */}
        <motion.path
          d={`M${NODE_X} 228 C${NODE_X - 36} 228 ${NODE_X - 36} 36 ${NODE_X} 36`}
          className={cn('transition-colors duration-300', back ? 'stroke-warning' : 'stroke-border')}
          strokeWidth={1.5}
          strokeDasharray='4 4'
          initial={false}
          animate={{ opacity: t >= AT.compiled + 4 ? 1 : 0 }}
        />
      </Threads>

      {/* the flow file, its active step's lines lit */}
      <CodeCard
        icon={<FileCode />}
        name='dev-review.flow'
        kind='yaml'
        lines={LINES.map(([text]) => text)}
        tone={(i) => {
          const [text, node] = LINES[i] ?? ['', -1]
          return node === active || (back && text.includes('if_false')) ? 'text-foreground' : 'text-muted-foreground'
        }}
      />

      {/* the graph the Engine compiled from it */}
      {NODES.map((node, i) => {
        const s = states[i] ?? 'hidden'
        return (
          <ArtCard
            key={node.name}
            className={cn(
              'left-68 flex h-14 w-62 items-center gap-3 px-4 transition-colors duration-300 [&_svg]:size-4',
              node.top,
              BORDER[s]
            )}
            initial={false}
            animate={{ opacity: s === 'hidden' ? 0 : 1, y: s === 'hidden' ? 8 : 0 }}
            transition={{ duration: 0.3 }}
          >
            <span className='flex text-muted-foreground'>{node.icon}</span>
            <span className='flex flex-col gap-1.5'>
              <Label>{node.name}</Label>
              <Meta className='text-muted-foreground'>{node.type}</Meta>
            </span>
            <span className='ml-auto flex'>
              {s === 'running' && <Chip mood='accent'>running</Chip>}
              {s === 'done' && <Tick />}
              {s === 'rejected' && <Chip mood='warning'>changes</Chip>}
            </span>
          </ArtCard>
        )
      })}

      <span className='absolute bottom-0 left-68'>
        <Chip mood={verdict[1]}>{verdict[0]}</Chip>
      </span>
    </ArtFrame>
  )
}
