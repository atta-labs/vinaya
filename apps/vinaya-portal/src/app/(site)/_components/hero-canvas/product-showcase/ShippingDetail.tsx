'use client'

import { clamp01, cn, Frame as Band, ShowcaseElement, ShowcaseTint, Text } from '@vinaya/ui'
import { ChevronDown, Undo2 } from 'lucide-react'
import { iconForName } from '../../icons/registry'
import { type At, BACK, OK, STATIONS, type Station, StationTile, WHY } from './HarnessShot'

/* The Harness Life cycle diagram shows one station per scroll step. The dashed review paths are reference
   marks, and the active station's detail is always visible. */

/** The agents of Shipping, in order: the harness's stations after the product definition, the pull request that
 * merges itself once it is green, the Archivist, then Vinaya Brain, which reads every run. */
export const AGENTS: readonly Station[] = [
  ...STATIONS.slice(1).map((station) => (station.key === 'pr' ? { ...station, does: 'merged when green' } : station)),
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

/** The four stages and the agents each holds, by their place in AGENTS. */
const STAGES = [
  { n: 1, name: 'Think', line: 'You approve the plan. The last thing you sign off before code.', from: 0, to: 1 },
  {
    n: 2,
    name: 'Build',
    line: 'Every task is built, checked and reviewed in parallel, and recovers from failures on its own.',
    from: 2,
    to: 4
  },
  {
    n: 3,
    name: 'Merge',
    line: 'Green tasks merge themselves. It stops only for a decision that is yours.',
    from: 5,
    to: 5
  },
  {
    n: 4,
    name: 'Learn',
    line: 'The Brain reads every run and proposes improvements. You approve; the next plan is better.',
    from: 6,
    to: 7
  }
] as const

/** The ways back, each from the agent that sends it to the one it goes back to; the last closes the cycle, from what
 * the Brain learns back to the next plan, drawn higher over the rest. */
const LOOPS = [
  { from: 1, to: 0, words: 'plan revised' },
  { from: 4, to: 2, words: 'changes requested' },
  { from: 7, to: 0, words: 'the next plan', high: true }
] as const

type Frame = { at: readonly At[]; loop?: 0 | 1; card: number; name: string; note: string; tone?: string }

const I: At = 'idle'
const W: At = 'working'
const D: At = 'done'
const B: At = 'back'

/** A pause: the run stops for a decision only a person can make. */
export const ASK = 'text-warning'

/** One run through Shipping: the plan sent back once, the code once, a question for you, merged when green, then
 * closed and learned from. */
export const SHIPPING_FRAMES: readonly Frame[] = [
  { at: [W, I, I, I, I, I, I, I], card: 0, name: 'plan.md', note: 'drafting from product.md' },
  { at: [D, W, I, I, I, I, I, I], card: 1, name: 'plan.md', note: 'version 1, in review' },
  { at: [D, B, I, I, I, I, I, I], loop: 0, card: 1, name: 'plan.md', note: 'sent back', tone: BACK },
  { at: [W, I, I, I, I, I, I, I], card: 0, name: 'plan.md', note: 'revising' },
  { at: [D, W, I, I, I, I, I, I], card: 1, name: 'plan.md', note: 'version 2, clean; approved by you' },
  { at: [D, D, W, I, I, I, I, I], card: 2, name: 'round 1', note: 'writing the code' },
  { at: [D, D, D, W, I, I, I, I], card: 3, name: 'round 1', note: 'checks running' },
  { at: [D, D, D, D, W, I, I, I], card: 4, name: 'round 1', note: 'in review' },
  { at: [D, D, D, D, B, I, I, I], loop: 1, card: 4, name: 'round 1', note: 'changes requested', tone: BACK },
  { at: [D, D, W, I, I, I, I, I], card: 2, name: 'round 2', note: 'fixing what was found' },
  { at: [D, D, D, W, I, I, I, I], card: 3, name: 'round 2', note: 'checks running' },
  { at: [D, D, D, D, W, I, I, I], card: 4, name: 'round 2', note: 'in review' },
  { at: [D, D, D, D, D, W, I, I], card: 5, name: 'paused', note: 'a question for you, on your phone', tone: ASK },
  { at: [D, D, D, D, D, D, I, I], card: 5, name: 'pull request', note: 'merged when green', tone: OK },
  { at: [D, D, D, D, D, D, W, I], card: 6, name: 'task', note: 'closed; kept in the Log', tone: OK },
  { at: [D, D, D, D, D, D, D, W], card: 7, name: 'brain', note: 'reading the run' },
  { at: [D, D, D, D, D, D, D, D], card: 7, name: 'brain', note: 'a proposal for the next plan', tone: OK }
]

/** Keep the first visit to each station for the scroll diagram. */
const SHIPPING_STEPS = SHIPPING_FRAMES.filter(
  (frame, index, frames) => frames.findIndex((visit) => visit.card === frame.card) === index
)

const centre = (at: number) => `${((at + 0.5) / AGENTS.length) * 100}%`

function LoopArc({ loop }: { loop: (typeof LOOPS)[number] }) {
  return (
    <div
      aria-hidden
      className={cn('absolute max-sm:hidden', 'high' in loop ? '-top-28 h-28' : '-top-16 h-16')}
      style={{ left: centre(loop.to), width: `${((loop.from - loop.to) / AGENTS.length) * 100}%` }}
    >
      <div className='absolute inset-0 rounded-t-2xl border-x border-t border-dashed border-input' />
      <ChevronDown
        className='absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2 text-input'
        strokeWidth={2.25}
      />
      <span className='absolute -top-6 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap font-mono text-xs text-muted-foreground'>
        <Undo2 className='size-3.5' strokeWidth={1.75} />
        {loop.words}
      </span>
    </div>
  )
}

export function ShippingDetail({ progress = 0 }: { progress?: number }) {
  const position = clamp01(progress) * SHIPPING_STEPS.length
  const index = Math.min(SHIPPING_STEPS.length - 1, Math.floor(position))
  const frame = SHIPPING_STEPS[index]
  if (!frame) return null
  const stage = STAGES.find((each) => frame.card >= each.from && frame.card <= each.to) ?? STAGES[0]
  const travel = clamp01((position - index - 0.55) / 0.45)
  const onWire = index < SHIPPING_STEPS.length - 1 && travel > 0 && travel < 1
  return (
    // One panel, top to bottom: the stage, the agents with the ways back over them and their names under them, then
    // the card. The life cycle moves its own line onto the agents' row, wherever the panel puts it.
    // In a frame's band like the Product cards on either side of it, washed grey to black to grey across its middle,
    // the card inside it sharing the same wash
    <Band className='w-full'>
      <ShowcaseTint value={{}}>
        <div className='relative flex flex-col items-center rounded-xl bg-card px-6 pt-6 pb-5 max-sm:px-4 max-sm:pt-4'>
          {/* Every stage measures the same header slot, including on narrow screens. */}
          <div className='mb-36 grid w-full max-sm:mb-6'>
            {STAGES.map((entry) => (
              <div
                key={entry.n}
                aria-hidden={entry !== stage}
                className={cn(
                  'col-start-1 row-start-1 flex flex-col items-center gap-3 text-center transition-opacity duration-200 motion-reduce:transition-none max-sm:gap-2',
                  entry !== stage && 'opacity-0'
                )}
              >
                <span className='inline-flex items-center gap-3 text-4xl font-semibold tracking-tight text-foreground max-sm:text-3xl'>
                  <span className='inline-flex size-12 items-center justify-center rounded-full border border-foreground/50 font-mono text-xl max-sm:size-8 max-sm:text-base'>
                    {entry.n}
                  </span>
                  {entry.name}
                </span>
                <span className='text-lg text-muted-foreground max-sm:text-base'>{entry.line}</span>
              </div>
            ))}
          </div>
          {/* the agents across the line, their names under them */}
          <div className='relative w-full pb-12 max-sm:pb-0'>
            {AGENTS.slice(1).map((agent, i) => (
              <div
                key={agent.key}
                aria-hidden
                className={cn(
                  'absolute top-8 h-px transition-colors duration-700',
                  frame.at[i] === 'done' ? 'bg-success/50' : 'bg-border'
                )}
                style={{ left: centre(i), width: `${100 / AGENTS.length}%` }}
              />
            ))}
            {onWire && (
              <span
                aria-hidden
                data-handoff-particle=''
                className='pointer-events-none absolute top-8 size-2 -translate-1/2 rounded-full bg-ring motion-reduce:hidden'
                style={{ left: centre(index + travel), opacity: Math.min(1, travel * 6, (1 - travel) * 6) }}
              />
            )}
            {LOOPS.map((loop) => (
              <LoopArc key={loop.words} loop={loop} />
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
                      <StationTile station={agent} at={at} size='lg' dim={!inStage} />
                    </span>
                    <span
                      className={cn(
                        'absolute inset-x-0 top-full mt-1 flex flex-col items-center gap-1 transition-opacity duration-500 max-sm:hidden',
                        !inStage && 'opacity-45'
                      )}
                    >
                      <span
                        className={cn(
                          'text-sm font-semibold leading-tight whitespace-nowrap transition-colors duration-500',
                          at === 'idle' ? 'text-muted-foreground' : 'text-foreground'
                        )}
                      >
                        {agent.name}
                      </span>
                      <span className='text-xs text-muted-foreground'>{agent.does}</span>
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
                  <span className='text-base font-semibold text-foreground'>{agent.name}</span>
                  <span className='text-sm text-muted-foreground'>{agent.does}</span>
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
          <div aria-live='polite' className='mt-6 grid w-full max-w-2xl max-sm:mt-5'>
            {SHIPPING_STEPS.map((entry) => {
              const reason = REASONS[entry.card]
              if (!reason) return null
              return (
                <ShowcaseElement
                  key={entry.card}
                  className={cn(
                    'col-start-1 row-start-1 transition-opacity duration-200 motion-reduce:transition-none',
                    entry !== frame && 'opacity-0'
                  )}
                >
                  <div aria-hidden={entry !== frame} className='flex flex-col gap-2 p-4 sm:p-5'>
                    <span className={cn('font-mono text-xs', entry.tone ?? 'text-muted-foreground')}>
                      {entry.name}: {entry.note}
                    </span>
                    <span className='text-xl font-semibold leading-snug text-foreground'>{reason.title}</span>
                    <span className='text-base leading-normal text-muted-foreground'>{reason.line}</span>
                  </div>
                </ShowcaseElement>
              )
            })}
          </div>
        </div>
      </ShowcaseTint>
    </Band>
  )
}
