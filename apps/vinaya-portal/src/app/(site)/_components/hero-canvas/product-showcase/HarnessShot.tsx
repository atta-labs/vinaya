'use client'

import { ChevronDown, FileText, GitPullRequest, Undo2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { type IconProps, ShowcaseElement, cn } from '@vinaya/ui'
import type { ComponentType } from 'react'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { iconForName } from '../../icons/registry'
import { useClock } from './clock'

/* The harness, played, and why it is built the way it is: the product definition goes to the Planner and the Plan
   reviewer, then the Developer, the gates and the two reviewers, and comes out a pull request ready to merge. The
   track is the workflow, each station an agent of the team in its square tile, in its state, with the two ways back
   (the plan revised, changes requested) arched over the stations they join. Under the track one card follows the
   station working: what it is working on, and why that step is built the way it is. It plays once through, holds on
   the pull request, and starts again; under reduced motion it shows the finished run. */

/** A station's state: not reached, working, done, or sent back. */
export type At = 'idle' | 'working' | 'done' | 'back'

export type Station = {
  key: string
  name: string
  does: string
  icons: readonly (ComponentType<IconProps> | undefined)[]
}

export const STATIONS: readonly Station[] = [
  { key: 'definition', name: 'Product definition', does: 'what to build', icons: [] },
  { key: 'planner', name: 'Planner', does: 'writes the plan', icons: [iconForName('Planner')] },
  { key: 'plan-reviewer', name: 'Plan reviewer', does: 'checks the plan', icons: [iconForName('Reviewer')] },
  { key: 'developer', name: 'Developer', does: 'writes the code', icons: [iconForName('Developer')] },
  { key: 'gates', name: 'Gates', does: 'before any reviewer', icons: [iconForName('Gates')] },
  {
    key: 'reviewers',
    name: 'Reviewers',
    does: 'code and security',
    icons: [iconForName('Reviewer'), iconForName('Security reviewer')]
  },
  { key: 'pr', name: 'Pull request', does: 'ready to merge', icons: [] }
]

/** The two ways back, each over the stations it joins (by their place on the track). */
const LOOPS = [
  { from: 2, to: 1, words: 'plan revised', place: 'left-[calc(100%*3/14)] w-[calc(100%/7)]' },
  { from: 5, to: 3, words: 'changes requested', place: 'left-1/2 w-[calc(100%*2/7)]' }
] as const

/** Why each station is built the way it is, in the words the harness pages use. */
export const WHY: readonly { title: string; line: string }[] = [
  {
    title: 'A feature, a backlog Issue or a hot fix.',
    line: 'Every size of work goes through the same plan, the same gates and the same record.'
  },
  {
    title: 'From your doc to the real code.',
    line: 'The Planner reads your doc in Linear or Jira, finds every file it touches, and writes tasks with their proof.'
  },
  {
    title: 'A fresh reviewer, six questions.',
    line: 'Read-only, with evidence for every answer. Nothing is published until you approve.'
  },
  { title: 'A Developer that works alone.', line: 'Its own worktree, its own sandbox. Claude Code or Codex.' },
  {
    title: 'The same checks on every commit and every pull request.',
    line: 'Tests, CI, mergeability and a security scan run before any reviewer is called. A red gate goes straight back to the Developer.'
  },
  { title: 'Two fresh reviewers, every round.', line: 'Code and security. A clean copy each time. No way to push.' },
  { title: 'Merges only once every gate is green.', line: 'You approve the plan, and you merge.' }
]

/** One frame of the run: each station's state, the loop being taken (if any), and the card: where, and what the
 * station works on. */
type Frame = { at: readonly At[]; loop?: 0 | 1; card: number; name: string; note: string; tone?: string }

const I: At = 'idle'
const W: At = 'working'
const D: At = 'done'
const B: At = 'back'

export const BACK = 'text-destructive'
export const OK = 'text-success'

const FRAMES: readonly Frame[] = [
  { at: [W, I, I, I, I, I, I], card: 0, name: 'product.md', note: 'what you want built' },
  { at: [D, W, I, I, I, I, I], card: 1, name: 'plan.md', note: 'drafting' },
  { at: [D, D, W, I, I, I, I], card: 2, name: 'plan.md', note: 'version 1, in review' },
  { at: [D, D, B, I, I, I, I], loop: 0, card: 2, name: 'plan.md', note: 'sent back', tone: BACK },
  { at: [D, W, I, I, I, I, I], card: 1, name: 'plan.md', note: 'revising' },
  { at: [D, D, W, I, I, I, I], card: 2, name: 'plan.md', note: 'version 2, in review' },
  { at: [D, D, D, W, I, I, I], card: 3, name: 'round 1', note: 'writing the code' },
  { at: [D, D, D, D, W, I, I], card: 4, name: 'round 1', note: 'checks running' },
  { at: [D, D, D, D, D, W, I], card: 5, name: 'round 1', note: 'in review' },
  { at: [D, D, D, D, D, B, I], loop: 1, card: 5, name: 'round 1', note: 'changes requested', tone: BACK },
  { at: [D, D, D, W, I, I, I], card: 3, name: 'round 2', note: 'fixing what was found' },
  { at: [D, D, D, D, W, I, I], card: 4, name: 'round 2', note: 'checks running' },
  { at: [D, D, D, D, D, W, I], card: 5, name: 'round 2', note: 'in review' },
  { at: [D, D, D, D, D, D, D], card: 6, name: 'pull request', note: 'ready to merge', tone: OK }
]

/** How long each frame shows, and how many frames the finished run holds before it starts again. */
const FRAME_MS = 1700
const HOLD = 4

/** How long the spark takes to carry the work from one station to the next, before the next one lights. */
const TRAVEL_MS = 700

/** A station's tile and ink in each state: dim, full ink and pulsing, green, red and dashed. */
const TILE: Record<At, string> = {
  idle: 'border-border text-muted-foreground/45',
  working: 'border-foreground/45 text-foreground',
  done: 'border-success/45 text-success',
  back: 'border-dashed border-destructive/60 text-destructive'
}

/** The drawing's accent lines and dots take the state's one ink, as a seat's glyph does on the board. */
const ONE_INK = '[&_.stroke-ring]:stroke-current [&_.fill-ring]:fill-current'

/** The words a station's state is read out with. */
const SAID: Record<At, string> = { idle: 'not reached', working: 'working', done: 'done', back: 'sent back' }

/** A station's centre on the track, for the card's pointer. */
const centre = (at: number) => `${((at + 0.5) / STATIONS.length) * 100}%`

/** A station's square tile, its drawing inside in the state's ink. */
export function StationTile({ station, at, size }: { station: Station; at: At; size: 'lg' | 'sm' }) {
  const lg = size === 'lg'
  const icons = station.icons.filter((icon) => icon !== undefined)
  return (
    <span
      aria-hidden
      className={cn(
        'relative z-[1] inline-flex shrink-0 items-center justify-center border bg-card transition-colors duration-500',
        lg ? 'size-16 rounded-xl' : 'size-12 rounded-xl',
        TILE[at],
        ONE_INK
      )}
    >
      <span className={cn('flex items-center', at === 'working' && 'motion-safe:animate-pulse')}>
        {station.key === 'definition' ? (
          <FileText className={lg ? 'size-7' : 'size-5'} strokeWidth={1.25} />
        ) : station.key === 'pr' ? (
          <GitPullRequest className={lg ? 'size-7' : 'size-5'} strokeWidth={1.25} />
        ) : (
          icons.map((Icon, i) => (
            <span
              key={i}
              className={cn(
                'inline-flex',
                icons.length > 1 ? (lg ? 'size-7' : 'size-5') : lg ? 'size-11' : 'size-9',
                i > 0 && 'ml-0.5'
              )}
            >
              <Icon size='fill' still />
            </span>
          ))
        )}
      </span>
    </span>
  )
}

/** The arc of a way back, over the two stations it joins, its head pointing down into the earlier one. */
function LoopArc({ loop, taking }: { loop: (typeof LOOPS)[number]; taking: boolean }) {
  return (
    <div aria-hidden className={cn('absolute -top-8 h-8', loop.place)}>
      <div
        className={cn(
          'absolute inset-0 rounded-t-2xl border-x border-t border-dashed transition-colors duration-500',
          taking ? 'border-ring' : 'border-input'
        )}
      />
      <ChevronDown
        className={cn(
          'absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2 transition-colors duration-500',
          taking ? 'text-ring' : 'text-input'
        )}
        strokeWidth={2.25}
      />
      <span
        className={cn(
          'absolute -top-6 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap font-mono text-xs transition-colors duration-500',
          taking ? 'text-ring' : 'text-muted-foreground'
        )}
      >
        <Undo2 className='size-3.5' strokeWidth={1.75} />
        {loop.words}
      </span>
    </div>
  )
}

/** One stretch of the line, from a station's centre to the next one's (the tiles cover its ends): grey until the
 * station it leaves is done, then green. */
function Stretch({ index, done }: { index: number; done: boolean }) {
  return (
    <div
      aria-hidden
      className={cn('absolute top-8 h-px transition-colors duration-700', done ? 'bg-success/50' : 'bg-border')}
      style={{ left: `${((index + 0.5) / STATIONS.length) * 100}%`, width: `${100 / STATIONS.length}%` }}
    />
  )
}

/** A hand-off along the line: the work leaving one station for the next. */
type Travel = { from: number; key: number }

/** The work moving on: one spark carried once along the stretch from the station that finished to the next, which
 * lights when it arrives. It moves only on a hand-off forward; going back is the arc's, not the line's. */
function Spark({ travel }: { travel: Travel | null }) {
  if (!travel) return null
  return (
    <div
      aria-hidden
      className='absolute top-8 h-px'
      style={{ left: `${((travel.from + 0.5) / STATIONS.length) * 100}%`, width: `${100 / STATIONS.length}%` }}
    >
      <motion.span
        key={travel.key}
        className='absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-success shadow-[0_0_12px_3px] shadow-success/60'
        initial={{ left: '12%', opacity: 0 }}
        animate={{ left: '88%', opacity: [0, 1, 1, 0] }}
        transition={{ duration: TRAVEL_MS / 1000, ease: 'easeInOut', times: [0, 0.15, 0.85, 1] }}
      />
    </div>
  )
}

/** The track on a wide screen: the stations in a row on one line, the ways back arched over them. */
function WideTrack({ frame, travel }: { frame: Frame; travel: Travel | null }) {
  return (
    <div className='relative mx-8'>
      {/* the stretches between stations, and the one spark of the present */}
      {STATIONS.slice(1).map((station, i) => (
        <Stretch key={station.key} index={i} done={frame.at[i] === 'done'} />
      ))}
      <Spark travel={travel} />
      {LOOPS.map((loop, i) => (
        <LoopArc key={loop.words} loop={loop} taking={frame.loop === i} />
      ))}
      <ol className='relative grid grid-cols-7'>
        {STATIONS.map((station, i) => {
          const at = frame.at[i] ?? 'idle'
          return (
            <li key={station.key} className='flex flex-col items-center gap-2.5 px-1 text-center'>
              <StationTile station={station} at={at} size='lg' />
              <span className='flex flex-col gap-1'>
                <span
                  className={cn(
                    'text-[15px] font-semibold leading-tight whitespace-nowrap transition-colors duration-500',
                    at === 'idle' ? 'text-muted-foreground' : 'text-foreground'
                  )}
                >
                  {station.name}
                  <span className='sr-only'>: {SAID[at]}</span>
                </span>
                <span className='text-xs leading-snug text-muted-foreground'>{station.does}</span>
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** The card under the track: it follows the station working, held inside the track at either end, and says what
 * that station works on and why it is built the way it is. A line points it up to its station. */
function WhyCard({ frame }: { frame: Frame }) {
  const why = WHY[frame.card]
  if (!why) return null
  return (
    <div className='relative mx-8 h-40'>
      <span
        aria-hidden
        className={cn(
          'absolute -top-8 h-8 w-px transition-[left,background-color] duration-700 ease-out motion-reduce:transition-none',
          frame.tone === BACK ? 'bg-destructive' : frame.tone === OK ? 'bg-success' : 'bg-foreground/40'
        )}
        style={{ left: centre(frame.card) }}
      />
      <div
        className='absolute top-0 w-lg transition-[left] duration-700 ease-out motion-reduce:transition-none'
        // centred on its station, held inside the track at either end
        style={{ left: `clamp(0px, calc(${centre(frame.card)} - 16rem), calc(100% - 32rem))` }}
      >
        <ShowcaseElement className='shadow-lg'>
          <div aria-live='polite' className='flex flex-col gap-2.5 p-6'>
            <span className={cn('font-mono text-xs', frame.tone ?? 'text-muted-foreground')}>
              {frame.name}: {frame.note}
            </span>
            <span className='text-xl font-semibold leading-snug text-foreground text-balance'>{why.title}</span>
            <span className='text-base leading-relaxed text-muted-foreground'>{why.line}</span>
          </div>
        </ShowcaseElement>
      </div>
    </div>
  )
}

/** The track on a phone: the stations down a line, each way back written in under the station that sends it; the
 * working station says what it works on. */
function PhoneTrack({ frame }: { frame: Frame }) {
  return (
    <ol className='relative flex flex-col gap-3 px-5 pt-6'>
      <span aria-hidden className='absolute top-12 bottom-8 left-[2.75rem] w-px bg-border' />
      {STATIONS.map((station, i) => {
        const at = frame.at[i] ?? 'idle'
        const loop = LOOPS.find((each) => each.from === i)
        const here = frame.card === i
        return (
          <Fragment key={station.key}>
            <li className='flex items-center gap-4'>
              <StationTile station={station} at={at} size='sm' />
              <span className='flex min-w-0 flex-col gap-0.5'>
                <span className={cn('font-semibold', at === 'idle' ? 'text-muted-foreground' : 'text-foreground')}>
                  {station.name}
                  <span className='sr-only'>: {SAID[at]}</span>
                </span>
                <span className={cn('text-sm', here ? (frame.tone ?? 'text-foreground') : 'text-muted-foreground')}>
                  {here ? `${frame.name}: ${frame.note}` : station.does}
                </span>
                {here && <span className='text-sm text-foreground'>{WHY[i]?.title}</span>}
              </span>
            </li>
            {loop && (
              <li
                className={cn(
                  'ml-16 inline-flex items-center gap-1.5 font-mono text-xs transition-colors duration-500',
                  frame.loop === LOOPS.indexOf(loop) ? 'text-ring' : 'text-muted-foreground'
                )}
              >
                <Undo2 aria-hidden className='size-3.5' strokeWidth={1.75} />
                {loop.words}: back to the {STATIONS[loop.to]?.name}
              </li>
            )}
          </Fragment>
        )
      })}
    </ol>
  )
}

/** The frame to draw, and the hand-off under way: when the run moves forward one station, the spark travels first and
 * the frame shows the station it left as done and the next one not yet lit; once the spark arrives, the frame is
 * drawn as it is. Going back, starting again, and reduced motion draw the frame at once. */
function useHandOff(index: number): { frame: Frame | undefined; travel: Travel | null } {
  const still = useReducedMotion()
  const last = useRef(index)
  const [travel, setTravel] = useState<Travel | null>(null)
  useLayoutEffect(() => {
    const before = FRAMES[last.current]
    const now = FRAMES[index]
    last.current = index
    if (still || !before || !now || now.loop !== undefined || now.card !== before.card + 1) return
    setTravel({ from: before.card, key: index })
    const done = setTimeout(() => setTravel(null), TRAVEL_MS)
    return () => {
      clearTimeout(done)
      setTravel(null)
    }
  }, [index, still])
  const now = FRAMES[index]
  const before = travel ? FRAMES[index - 1] : undefined
  if (!travel || travel.key !== index || !now || !before) return { frame: now, travel: null }
  // on the way: the station left is done, the one ahead keeps its state from before, the card waits where it was
  const at = before.at.map((state, i) => (i === travel.from ? (now.at[i] ?? state) : state))
  return { frame: { ...before, at }, travel }
}

export function HarnessShot() {
  const tick = useClock(FRAMES.length + HOLD, FRAME_MS)
  const { frame, travel } = useHandOff(Math.min(tick, FRAMES.length - 1))
  if (!frame) return null
  return (
    <div
      role='group'
      className='relative h-full'
      aria-label='The Vinaya harness, from a product definition to a pull request'
    >
      <div className='hidden h-full flex-col lg:flex'>
        {/* the track and its card, together in the middle of the panel; the line that holds for every step under them */}
        <div className='flex flex-1 flex-col justify-center pt-6'>
          <WideTrack frame={frame} travel={travel} />
          <div className='pt-7'>
            <WhyCard frame={frame} />
          </div>
        </div>
        <p className='mx-8 pb-6 text-center text-sm text-muted-foreground text-balance'>
          Each step is its own agent, with only the tools its role needs. Every loop back is bounded, so no loop runs
          forever.
        </p>
      </div>
      <div className='lg:hidden'>
        <PhoneTrack frame={frame} />
      </div>
    </div>
  )
}
