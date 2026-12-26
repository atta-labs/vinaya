'use client'

import { clamp01, cn, Frame as Band, Text, type TypeTone, stationCentre as centre, Wire, WireLight } from '@vinaya/ui'
import { memo, type Ref, useLayoutEffect, useRef } from 'react'
import { iconForName } from '../../icons/registry'
import { type At, STATIONS, type Station, AgentStation, WHY } from './HarnessShot'
import { LineWords, LoopArc } from './line-parts'

/* The Harness stages diagram shows one station per scroll step. The dashed review paths are reference
   marks, and the active station's detail is always visible. */

/** The agents of Shipping, in order: the harness's stations after the product definition, the pull request,
 * ready to merge once it is green, the Archivist, then Vinaya Brain, which reads every run. */
export const AGENTS: readonly Station[] = [
  ...STATIONS.slice(1),
  { key: 'archivist', name: 'Archivist', does: 'closes and keeps it', icons: [iconForName('Archivist')] },
  { key: 'brain', name: 'Vinaya Brain', does: 'proposes improvements', icons: [iconForName('Vinaya Brain')] }
]

/** Why each agent is built the way it is: the harness's own words, then the Archivist's and the Brain's. */
const REASONS = [
  ...WHY.slice(1),
  {
    title: 'Closed and kept in the Log.',
    line: 'Every task is closed and kept in the Log, and its batch once the last one merges. The Log feeds the Brain.'
  },
  {
    title: 'Every run makes the next one better.',
    line: 'The Brain reads every run and proposes improvements. Nothing changes until you approve.'
  }
]

/** The agents lit together, by their place in AGENTS: the three stages (Define, Build, Merge), then what follows the
 * merge (the Archivist and Vinaya Brain). */
const STAGES = [
  { from: 0, to: 1 },
  { from: 2, to: 4 },
  { from: 5, to: 5 },
  { from: 6, to: 7 }
] as const

/** The ways back, each from the agent that sends it to the one it goes back to; the last closes the cycle, from what
 * the Brain learns back to the next plan, drawn higher over the rest. */
const LOOPS = [
  { from: 1, to: 0, words: 'plan revised', rise: 'low' },
  { from: 4, to: 2, words: 'changes requested', rise: 'low' },
  { from: 7, to: 0, words: 'the next plan', rise: 'high' }
] as const

type Frame = { at: readonly At[]; card: number; name: string; note: string; tone?: TypeTone }

const I: At = 'idle'
const W: At = 'working'
const D: At = 'done'
const B: At = 'back'

/** One run through Shipping: the plan sent back once, the code once, a question for you (its `warning` frame, a decision
 * only a person can make), ready to merge when green, then closed and learned from. */
export const SHIPPING_FRAMES: readonly Frame[] = [
  { at: [W, I, I, I, I, I, I, I], card: 0, name: 'plan.md', note: 'drafting from product.md' },
  { at: [D, W, I, I, I, I, I, I], card: 1, name: 'plan.md', note: 'version 1, in review' },
  { at: [D, B, I, I, I, I, I, I], card: 1, name: 'plan.md', note: 'sent back', tone: 'destructive' },
  { at: [W, I, I, I, I, I, I, I], card: 0, name: 'plan.md', note: 'revising' },
  { at: [D, W, I, I, I, I, I, I], card: 1, name: 'plan.md', note: 'version 2, clean; approved by you' },
  { at: [D, D, W, I, I, I, I, I], card: 2, name: 'round 1', note: 'writing the code' },
  { at: [D, D, D, W, I, I, I, I], card: 3, name: 'round 1', note: 'checks running' },
  { at: [D, D, D, D, W, I, I, I], card: 4, name: 'round 1', note: 'in review' },
  { at: [D, D, D, D, B, I, I, I], card: 4, name: 'round 1', note: 'changes requested', tone: 'destructive' },
  { at: [D, D, W, I, I, I, I, I], card: 2, name: 'round 2', note: 'fixing what was found' },
  { at: [D, D, D, W, I, I, I, I], card: 3, name: 'round 2', note: 'checks running' },
  { at: [D, D, D, D, W, I, I, I], card: 4, name: 'round 2', note: 'in review' },
  { at: [D, D, D, D, D, W, I, I], card: 5, name: 'paused', note: 'a question for you, on your phone', tone: 'warning' },
  { at: [D, D, D, D, D, D, I, I], card: 5, name: 'pull request', note: 'ready to merge', tone: 'success' },
  { at: [D, D, D, D, D, D, W, I], card: 6, name: 'task', note: 'closed; kept in the Log', tone: 'success' },
  { at: [D, D, D, D, D, D, D, W], card: 7, name: 'brain', note: 'reading the run' },
  { at: [D, D, D, D, D, D, D, D], card: 7, name: 'brain', note: 'a proposal for the next plan', tone: 'success' }
]

/** Keep the first visit to each station for the scroll diagram. */
const SHIPPING_STEPS = SHIPPING_FRAMES.filter(
  (frame, index, frames) => frames.findIndex((visit) => visit.card === frame.card) === index
)

export function ShippingDetail({ progress = 0 }: { progress?: number }) {
  const position = clamp01(progress) * SHIPPING_STEPS.length
  const index = Math.min(SHIPPING_STEPS.length - 1, Math.floor(position))
  const travel = clamp01((position - index - 0.55) / 0.45)
  const onWire = index < SHIPPING_STEPS.length - 1 && travel > 0 && travel < 1
  // The particle moves with every step of the scroll, straight on its element; the diagram renders again only when
  // the agent at work changes.
  const particle = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = particle.current
    if (!el) return
    el.style.left = centre(index + travel, AGENTS.length)
    el.style.opacity = onWire ? String(Math.min(1, travel * 6, (1 - travel) * 6)) : '0'
  }, [index, travel, onWire])
  return <ShippingDiagram index={index} particle={particle} />
}

const ShippingDiagram = memo(function ShippingDiagram({
  index,
  particle
}: {
  index: number
  particle: Ref<HTMLSpanElement>
}) {
  const frame = SHIPPING_STEPS[index]
  if (!frame) return null
  const stage = STAGES.find((each) => frame.card >= each.from && frame.card <= each.to) ?? STAGES[0]
  return (
    // One panel, top to bottom: the agents with the ways back over them and their names under them, then what the one
    // at work is doing, on the plate. The stage reads from which agents are lit; the page's own line names it.
    // In a frame's band like the Product cards on either side of it
    <Band className='w-full'>
      <div className='relative flex flex-col items-center rounded-xl px-6 pt-6 pb-5 max-sm:px-4 max-sm:pt-4'>
        {/* the agents across the line, their names under them */}
        <div className='relative mt-36 w-full pb-12 max-sm:mt-2 max-sm:pb-0'>
          {AGENTS.slice(1).map((agent, i) => (
            <Wire key={agent.key} at={i} of={AGENTS.length} done={frame.at[i] === 'done'} />
          ))}
          <WireLight
            ref={particle}
            data-handoff-particle=''
            className='pointer-events-none top-8 opacity-0 motion-reduce:hidden'
          />
          {LOOPS.map((loop) => (
            <LoopArc key={loop.words} {...loop} of={AGENTS.length} className='max-sm:hidden' />
          ))}
          <ol className='relative m-0 grid list-none grid-cols-8 p-0'>
            {AGENTS.map((agent, i) => {
              const at = frame.at[i] ?? 'idle'
              const inStage = i >= stage.from && i <= stage.to
              return (
                <li
                  key={agent.key}
                  aria-current={i === frame.card ? 'step' : undefined}
                  aria-label={agent.name}
                  className='relative flex justify-center px-1 text-center'
                >
                  {/* the tile a step smaller, scaled about its slot's middle, which is the wire, so a tall tile keeps its foot */}
                  <span className='flex scale-80 max-sm:scale-[0.6]'>
                    <AgentStation station={agent} at={at} size='lg' dim={!inStage} />
                  </span>
                  <span
                    className={cn(
                      'absolute inset-x-0 top-full mt-1 flex flex-col items-center gap-1 transition-opacity duration-500 max-sm:hidden',
                      !inStage && 'opacity-45'
                    )}
                  >
                    <Text
                      as='span'
                      size='sm'
                      weight='semibold'
                      leading='tight'
                      tone={at === 'idle' ? 'muted' : 'foreground'}
                      className='whitespace-nowrap transition-colors duration-500'
                    >
                      {agent.name}
                    </Text>
                    <Text as='span' size='xs' tone='muted'>
                      {agent.does}
                    </Text>
                  </span>
                </li>
              )
            })}
          </ol>
          <div className='mt-3 grid sm:hidden'>
            {AGENTS.map((agent, i) => (
              <span
                key={agent.key}
                aria-hidden={i !== frame.card}
                className={cn(
                  'col-start-1 row-start-1 flex flex-col items-center gap-0.5 text-center',
                  i !== frame.card && 'invisible'
                )}
              >
                <Text as='span' weight='semibold' tone='foreground'>
                  {agent.name}
                </Text>
                <Text as='span' size='sm' tone='muted'>
                  {agent.does}
                </Text>
              </span>
            ))}
          </div>
        </div>
        <ol
          aria-label='All Harness stations'
          className='mt-3 grid w-full list-none grid-cols-2 gap-2 p-0 sm:hidden motion-safe:hidden'
        >
          {AGENTS.map((agent) => (
            <li key={agent.key}>
              <Text as='span' size='xs' weight='medium'>
                {agent.name}
              </Text>
            </li>
          ))}
        </ol>
        {/* The detail cards share one aligned grid cell. Its tallest entry sets the height for the entire sequence. */}
        <div aria-live='polite' className='mt-10 grid w-full max-w-2xl max-sm:mt-5'>
          {SHIPPING_STEPS.map((entry) => {
            const reason = REASONS[entry.card]
            if (!reason) return null
            return (
              <div
                key={entry.card}
                aria-hidden={entry !== frame}
                className={cn(
                  'col-start-1 row-start-1 flex flex-col items-center gap-1.5 text-center transition-opacity duration-200 motion-reduce:transition-none',
                  entry !== frame && 'opacity-0'
                )}
              >
                <LineWords
                  note={`${entry.name}: ${entry.note}`}
                  tone={entry.tone}
                  title={reason.title}
                  line={reason.line}
                />
              </div>
            )
          })}
        </div>
      </div>
    </Band>
  )
})
