'use client'

import '../../_components/hero-canvas/hero-core.css'
import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useRef } from 'react'
import { ArrowRight, Code, Lightbulb, ListChecks, type LucideIcon, NotebookPen, ShieldCheck, Zap } from 'lucide-react'
import { BrandIcon, type Brand } from '@/process/components/BrandIcon'
import {
  Badge,
  Button,
  Card,
  Heading,
  NextLink,
  Text,
  cn,
  easeInOutCubic,
  easeInOutQuad,
  progressBetween
} from '@vinaya/ui'
import { NamedIcon } from '../../_components/icons'
import { LetterText } from '../../_components/hero-canvas/LetterText'
import { useReducedMotion } from '../../_components/landing/LandingInteractions'
import { surface } from '../../_components/PageHead'
import { BRAIN_PARTS, brainPartHref } from '../../_components/site-pages'
import { FindingShot } from '../findings/_components/shots'
import { BoardShot } from '../mission-control/_components/shots'
import { ProposalShot } from '../proposals/_components/shots'
import { StatisticsPeek as StatisticsShot } from '../statistics/_components/StatisticsShowcase'
import { usePinnedFrames } from '../../vinaya-process/_components/use-pinned-progress'
import css from './how-it-learns.module.css'

/* "How it learns", under the Brain page's hero: three full screens on one pinned track, built the way the harness
   page's Life cycle is (on usePinnedFrames). Any workflow (the Vinaya loop, Superpowers, or a loop of your own tools),
   the Log it writes, and the Brain that reads it. One line runs through all three, and the scroll draws it: each wire
   has its own stretch of the scroll, over which its light fills it and one packet runs its length, so scrolling back
   runs it back. Across a wide screen the track runs sideways and each screen is a 1440 × 810 design the stage zooms to
   the window; below 900 px wide the same three screens slide across a narrower track. Each title and
   line come in letter by letter when the camera arrives. Under reduced motion nothing is pinned: the three screens
   stand one under the other, every line drawn. */

/** One step of a loop: the role it plays, and who plays it, by an agent's drawn icon, a tool's brand (in the tool's
 * own colour, through a theme variable) or, for a step no brand names, a generic icon. */
interface Step {
  role: 'plan' | 'code' | 'review'
  name: string
  agent?: string
  brand?: Brand
  /** the brand's colour, as a theme text class */
  tone?: string
  Icon?: LucideIcon
}

interface Loop {
  name: string
  /** the loop's icon: one in the registry, or a generic icon for a published workflow the registry does not draw */
  icon: { name: string } | { Icon: LucideIcon }
  note: string
  steps: readonly Step[]
  vinaya?: boolean
}

/* The loops that write the Log: the Vinaya loop, a published workflow (Superpowers), and a loop of your own tools. */
const LOOPS: readonly Loop[] = [
  {
    name: 'Vinaya loop',
    icon: { name: 'loop' },
    note: 'writes the Log itself',
    vinaya: true,
    steps: [
      { role: 'plan', name: 'Planner', agent: 'planner' },
      { role: 'code', name: 'Developer', agent: 'developer' },
      { role: 'review', name: 'Code review', agent: 'reviewer' },
      { role: 'review', name: 'Security', agent: 'security-reviewer' }
    ]
  },
  {
    name: 'Superpowers',
    icon: { Icon: Zap },
    note: 'obra/superpowers',
    steps: [
      { role: 'plan', name: 'Brainstorm', Icon: Lightbulb },
      { role: 'plan', name: 'Write plan', Icon: NotebookPen },
      { role: 'code', name: 'Implementer', Icon: Code },
      { role: 'review', name: 'Task review', Icon: ListChecks },
      { role: 'review', name: 'Final review', Icon: ShieldCheck }
    ]
  },
  {
    name: 'Your own loop',
    icon: { name: 'own-loop' },
    note: 'for example',
    steps: [
      { role: 'plan', name: 'Spec Kit', brand: 'github', tone: 'text-foreground' },
      { role: 'code', name: 'Copilot', brand: 'copilot', tone: 'text-foreground' },
      { role: 'review', name: 'CodeRabbit', brand: 'coderabbit', tone: 'text-ring' },
      { role: 'review', name: 'Greptile', brand: 'greptile', tone: 'text-success' }
    ]
  }
]

/** A line of the Log as a run writes it: when, which repository and task, what happened, and how it went. */
const LOG_LINES = [
  ['11:00:40', 'vinaya 903', 'Security wants a ruling', 'warn'],
  ['11:02:42', 'vinaya 901', 'No sign of life for 10 min', 'bad'],
  ['11:03:10', 'onchain-rewind 899', 'Code review and security sent', ''],
  ['11:04:02', 'onchain-rewind 903', 'Developer: round 1 done', ''],
  ['11:04:31', 'vinaya 893', 'Code review: changes requested', 'bad'],
  ['11:04:33', 'vinaya 893', 'Round 2: developer addressing the findings', ''],
  ['11:04:42', 'vinaya 909', 'Quiet for 5 min', 'warn'],
  ['11:05:08', 'onchain-rewind 903', 'Security: pass', 'good'],
  ['11:05:40', 'vinaya 907', 'Both approved, waiting for your merge', 'good'],
  ['11:06:12', 'vinaya 897', 'Merged', 'good'],
  ['11:06:30', 'vinaya 911', 'Plan reviewer: approved', ''],
  ['11:06:41', 'onchain-rewind 905', 'Checks passed on push', 'good']
] as const

const TONE = { warn: css.warn, bad: css.bad, good: css.good, '': undefined } as const

const SCREENS = [
  { title: 'Any workflow', line: 'Plan, code, review: the Vinaya harness, or your own tools.' },
  { title: 'Vinaya Log', line: 'Every plan, review, check and stop, written as it happens.' },
  { title: 'Vinaya Brain', line: 'Keeps the Log. Every answer says how much data it used and what is unknown.' }
] as const

/* Where each wire draws, as a stretch of the pin's progress: the three lanes one after the other, then the line out of
   the loops, into and out of the Log, into the Brain, and out of the middle of the Brain's foot straight down to the
   bottom of the screen. The camera's slides (SLIDES) sit inside the
   stretches between screens, so the camera travels with the line's tip. */
const LANE_DRAW = [
  [0.02, 0.14],
  [0.05, 0.17],
  [0.08, 0.2]
] as const
const DRAW = {
  loopsOut: [0.17, 0.3],
  logIn: [0.3, 0.4],
  logOut: [0.46, 0.66],
  brainIn: [0.66, 0.76],
  brainDown: [0.8, 0.96]
} as const

/** The three stages every loop runs through, left to right: each is a column the loops' steps sit in. */
const STAGES = [
  { role: 'plan', name: 'Plan' },
  { role: 'code', name: 'Code' },
  { role: 'review', name: 'Review' }
] as const

/** One step: who plays it, by an agent's drawn icon (drawn bare: the drawing is its own frame), a tool's brand or a
 * generic icon, in a round node; its name under it. */
function StepNode({ step }: { step: Step }) {
  return (
    <li className={css.step}>
      <span className={cn(css.node, step.agent && css.bare)}>
        <span className={cn(css.stepIcon, step.tone)}>
          {step.agent && <NamedIcon name={step.agent} size='fill' />}
          {step.brand && <BrandIcon brand={step.brand} className='size-full' />}
          {step.Icon && <step.Icon className='size-full text-foreground' strokeWidth={1.5} />}
        </span>
      </span>
      <span className={css.stepName}>{step.name}</span>
    </li>
  )
}

/** One loop, as one lane: its name, then a track running through the three stage columns with its steps as nodes on
 * it; the scroll draws the track over `draw`. Below 900 px wide the lane stacks: a row per stage, its name
 * then its steps. */
function LoopLane({ loop, draw }: { loop: Loop; draw: readonly [number, number] }) {
  return (
    <div className={cn(css.lane, loop.vinaya && css.vinaya)}>
      <span className={css.loopHead}>
        <span className={css.loopIcon}>
          {'name' in loop.icon ? (
            <NamedIcon name={loop.icon.name} size='fill' />
          ) : (
            <loop.icon.Icon className='size-full text-foreground' strokeWidth={1.5} />
          )}
        </span>
        <span className='flex min-w-0 flex-col'>
          <span className={css.loopName}>{loop.name}</span>
          <span className={css.loopNote}>{loop.note}</span>
        </span>
      </span>
      <div className={css.row}>
        <Wire className={css.track} draw={draw} />
        {STAGES.map((stage) => (
          <Fragment key={stage.role}>
            {/* the stage's name beside its steps, shown only where the loops stack below 900 px wide */}
            <span className={cn(css.stageTag, css[stage.role])}>
              <i />
              {stage.name}
            </span>
            <ul className={css.stageSteps}>
              {loop.steps
                .filter((step) => step.role === stage.role)
                .map((step) => (
                  <StepNode key={step.name} step={step} />
                ))}
            </ul>
          </Fragment>
        ))}
      </div>
    </div>
  )
}

/** The loops that write the Log: the stage columns, a lane per loop, the lanes merging into the line to the Log. */
function LoopCards({ className }: { className?: string }) {
  return (
    <div className={cn(css.loops, className)}>
      <div className={css.lanes}>
        <div aria-hidden='true' className={css.bands}>
          <span />
          {STAGES.map((stage) => (
            <span key={stage.role} className={cn(css.band, css[stage.role])} />
          ))}
        </div>
        <div className={css.stages}>
          <span />
          {STAGES.map((stage) => (
            <span key={stage.role} className={cn(css.stage, css[stage.role])}>
              <i />
              {stage.name}
            </span>
          ))}
        </div>
        {LOOPS.map((loop, i) => (
          <LoopLane key={loop.name} loop={loop} draw={LANE_DRAW[i] ?? LANE_DRAW[0]} />
        ))}
        <span aria-hidden='true' className={css.merge} />
      </div>
    </div>
  )
}

/**
 * A wire: a faint hairline the scroll fills with light over its stretch `draw` of the pin's progress, one packet riding
 * the light's tip. The frame scales the light and places the packet, across or, for a `down` wire, down.
 */
function Wire({ className, draw, down }: { className?: string; draw: readonly [number, number]; down?: boolean }) {
  return (
    <span
      aria-hidden='true'
      data-wire={draw.join(' ')}
      data-down={down || undefined}
      className={cn(css.wire, down && css.down, className)}
    >
      <b />
      <i />
    </span>
  )
}

/** The Log's lines, scrolling up, each coloured by how it went. */
function LogLines() {
  return (
    <div aria-hidden='true' className={css.stream}>
      <div className={css.fadeTop} />
      <div className={css.roll}>
        {[0, 1].flatMap((copy) =>
          LOG_LINES.map(([time, where, what, tone]) => (
            <div key={`${copy}-${time}`} className={css.entry}>
              <span className={css.time}>{time}</span>
              <span className={TONE[tone]}>
                <span className={css.where}>{where} · </span>
                {what}
              </span>
            </div>
          ))
        )}
      </div>
      <div className={css.fadeBottom} />
    </div>
  )
}

function LogCard({ className }: { className?: string }) {
  return (
    <Card variant='flat' className={cn(css.log, className)}>
      <span className='flex items-center justify-between'>
        <span className={css.kicker}>
          <span className={css.dot} />
          Vinaya Log
        </span>
        <Badge variant='status' tone='success' size='xs'>
          Live
        </Badge>
      </span>
      <LogLines />
    </Card>
  )
}

/** Each part's page opens on this screen; its tile shows a faded corner of it. */
const PEEKS: Record<string, () => ReactNode> = {
  'mission-control': BoardShot,
  statistics: StatisticsShot,
  findings: FindingShot,
  proposals: ProposalShot
}

/** A faded corner of the part's own screen, behind the tile's words on its right side; wide screens only. */
function PartPeek({ id }: { id: string }) {
  const Shot = PEEKS[id]
  if (!Shot) return null
  return (
    <span aria-hidden='true' className={css.peek}>
      <span className={css.peekShot}>
        <Shot />
      </span>
    </span>
  )
}

/** The Brain: its four parts as a grid of tiles, each opening that part, a faded corner of its screen behind. */
function BrainCard({ className }: { className?: string }) {
  return (
    <Card variant='flat' className={cn(css.brain, className)}>
      <ul className={css.parts}>
        {BRAIN_PARTS.map((part) => (
          <li key={part.id}>
            <NextLink href={brainPartHref(part)} variant='unstyled' className={css.part}>
              <span className={css.partTop}>
                <span className={css.verb}>{part.verb}</span>
                <Badge variant={part.built ? 'status' : 'label'} tone={part.built ? 'success' : undefined} size='xs'>
                  {part.built ? 'Built' : 'Defined'}
                </Badge>
              </span>
              <span className={css.partIcon}>
                <NamedIcon name={part.id} size='fill' />
              </span>
              <PartPeek id={part.id} />
              <span className={css.partName}>
                {part.name}
                <Button asChild variant='outline' size='sm' className={css.partCta}>
                  <span>
                    Explore
                    <ArrowRight aria-hidden />
                  </span>
                </Button>
              </span>
            </NextLink>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** One pinned screen across: its glow, its title and line coming in letter by letter, and its body on the line. */
function Screen({ index }: { index: number }) {
  const screen = SCREENS[index]
  if (!screen) return null
  return (
    <div data-screen={index} className={cn(css.screen, 'w-1/3')}>
      <span aria-hidden='true' className={cn(css.glow, [css.glow0, css.glow1, css.glow2][index])} />
      <div className={css.head}>
        <h3 className={css.title}>
          <LetterText text={screen.title} mode='flicker' />
        </h3>
        <p className={css.line}>
          <LetterText text={screen.line} mode='type' delay={0.4} />
        </p>
      </div>
      {index === 0 && (
        <div className={cn(css.body, css.flow)}>
          <span className={css.lead} />
          <LoopCards className={css.loopsPinned} />
          <Wire draw={DRAW.loopsOut} />
        </div>
      )}
      {index === 1 && (
        <div className={cn(css.body, css.flow)}>
          <Wire draw={DRAW.logIn} />
          <LogCard className={css.logPinned} />
          <Wire draw={DRAW.logOut} />
        </div>
      )}
      {index === 2 && (
        <div className={cn(css.body, css.flow)}>
          <Wire draw={DRAW.brainIn} />
          <div className={css.brainHold}>
            <BrainCard className={css.brainPinned} />
            <Wire draw={DRAW.brainDown} down />
          </div>
          <span className={css.end} />
        </div>
      )}
    </div>
  )
}

/** One pinned screen of the phone or tablet track, slid across like the wide one: the title and line, then the body
 * centred on the line, which comes in from the screen on the left and leaves to the screen on the right; it ends in
 * the Brain. */
function SideScreen({ index }: { index: number }) {
  const screen = SCREENS[index]
  if (!screen) return null
  const into = [undefined, DRAW.logIn, DRAW.brainIn][index]
  const out = [DRAW.loopsOut, DRAW.logOut][index]
  return (
    <div data-screen={index} className={cn(css.sideScreen, 'w-1/3')}>
      <span aria-hidden='true' className={cn(css.glow, [css.glow0, css.glow1, css.glow2][index])} />
      <div className={css.sideHead}>
        <h3 className={css.sideTitle}>
          <LetterText text={screen.title} mode='flicker' />
        </h3>
        <p className={css.sideLine}>
          <LetterText text={screen.line} mode='type' delay={0.4} />
        </p>
      </div>
      <div className={css.sideBody}>
        {into ? <Wire draw={into} className={css.sideWire} /> : <span className={css.sideWire} />}
        <div data-side-card className={css.sideCard}>
          {index === 0 && <LoopCards />}
          {index === 1 && <LogCard />}
          {index === 2 && <BrainCard />}
        </div>
        {out ? <Wire draw={out} className={css.sideWire} /> : <span className={css.sideWire} />}
      </div>
    </div>
  )
}

/* The design's screen: the stage zooms so the whole 1440 × 810 design fits the window, on a laptop or a wide screen. */
const DESIGN = { width: 1440, height: 810, min: 0.5, max: 2 }

/** Zooms the pinned stage so the design fits the window. A zoomed box's percentage size still resolves against its
 * parent, so the stage stays the window's size and each screen's design sits centred in it. */
function useStageZoom(stage: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = stage.current
    const room = element?.parentElement
    if (!element || !room || !enabled) return
    const measure = () => {
      const fit = Math.min(room.clientWidth / DESIGN.width, room.clientHeight / DESIGN.height)
      element.style.zoom = String(Math.min(Math.max(fit, DESIGN.min), DESIGN.max))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(room)
    return () => observer.disconnect()
  }, [stage, enabled])
}

/** Below 900 px wide, shrinks each screen's card so it fits the height left under the screen's words: on a
 * short phone the cards are taller than that room. A card that fits keeps its size. */
function useSideFit(track: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = track.current
    if (!element || !enabled) return
    const measure = () => {
      for (const card of element.querySelectorAll<HTMLElement>('[data-side-card]')) {
        const room = card.parentElement
        if (!room) continue
        card.style.zoom = '1'
        const fit = Math.min(1, room.clientHeight / Math.max(1, card.offsetHeight))
        card.style.zoom = fit < 1 ? String(fit) : ''
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [track, enabled])
}

/* The camera's path through the pin's progress: a hold on each screen, and a slide between two holds. */
const SLIDES = [
  [0.24, 0.4],
  [0.6, 0.76]
] as const

/** The section's id on the Brain page. */
const HOW_IT_LEARNS_ID = 'how-it-learns'

/** The three screens one under the other, every line drawn: reduced motion. */
function Stacked() {
  return (
    <div className='flex flex-col items-center gap-16 px-6 py-14 sm:px-10'>
      {SCREENS.map((screen, i) => (
        <div key={screen.title} className='flex w-full flex-col items-center gap-8'>
          <div className='flex max-w-3xl flex-col items-center gap-3 text-center'>
            <Heading level={3} weight='normal' variant='page'>
              {screen.title}
            </Heading>
            <Text variant='lead' tone='muted'>
              {screen.line}
            </Text>
          </div>
          {i === 0 && <LoopCards className='w-full max-w-xl' />}
          {i === 1 && <LogCard className='w-full max-w-xl' />}
          {i === 2 && <BrainCard className='w-full max-w-xl' />}
        </div>
      ))}
    </div>
  )
}

export function HowItLearns({ shade }: { shade: boolean | number }) {
  const ref = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const sideTrack = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  useStageZoom(stage, !reduced)
  useSideFit(sideTrack, !reduced)

  // Every frame of scroll, without a React render: the camera (wide or narrow track; only one of the two is on screen),
  // every wire's light, each screen's fade, and each screen's play trigger. A screen is marked to play when the camera
  // arrives on it with the section on screen, and unmarked once the camera has left it, so its words play again on its
  // next arrival.
  const frame = useCallback((p: number) => {
    const section = ref.current
    if (!section) return
    const at = SLIDES.reduce((sum, [from, to]) => sum + easeInOutCubic(progressBetween(p, from, to)), 0)
    for (const strip of [track.current, sideTrack.current]) {
      if (strip) strip.style.transform = `translate3d(${(-at * 100) / 3}%, 0, 0)`
    }
    for (const wire of section.querySelectorAll<HTMLElement>('[data-wire]')) {
      const [from = 0, to = 1] = (wire.dataset.wire ?? '').split(' ').map(Number)
      const draw = easeInOutQuad(progressBetween(p, from, to))
      const [fill, packet] = wire.children as unknown as [HTMLElement?, HTMLElement?]
      const down = wire.hasAttribute('data-down')
      if (fill) fill.style.transform = `${down ? 'scaleY' : 'scaleX'}(${draw.toFixed(4)})`
      if (packet) packet.style[down ? 'top' : 'left'] = `calc(${draw.toFixed(4)} * (100% - 8px))`
      wire.toggleAttribute('data-live', draw > 0 && draw < 1)
      wire.toggleAttribute('data-on', draw > 0)
    }
    const box = section.getBoundingClientRect()
    const inView = box.top < window.innerHeight * 0.6 && box.bottom > window.innerHeight * 0.4
    for (const element of section.querySelectorAll<HTMLElement>('[data-screen]')) {
      const distance = Math.abs(at - Number(element.dataset.screen))
      element.style.opacity = String(1 - Math.min(distance, 1) * 0.6)
      if (inView && distance < 0.05) element.dataset.play = ''
      else if (!inView || distance > 0.5) delete element.dataset.play
    }
  }, [])
  usePinnedFrames(ref, frame, !reduced)

  return (
    <section
      ref={ref}
      id={HOW_IT_LEARNS_ID}
      aria-labelledby='how-it-learns-title'
      className={cn('relative scroll-mt-14', surface(shade))}
    >
      <Heading id='how-it-learns-title' level={2} className='sr-only'>
        How it learns
      </Heading>
      {reduced ? (
        <Stacked />
      ) : (
        <>
          <div className='relative hidden h-[400vh] min-[900px]:block'>
            <div className='sticky top-0 isolate h-[calc(100dvh-3.5rem)] overflow-hidden bg-background'>
              <div ref={stage} className='relative size-full'>
                <div ref={track} className='flex h-full w-[300%] will-change-transform'>
                  <Screen index={0} />
                  <Screen index={1} />
                  <Screen index={2} />
                </div>
              </div>
            </div>
          </div>
          <div className='relative h-[400vh] min-[900px]:hidden'>
            <div className='sticky top-0 isolate h-[calc(100dvh-3.5rem)] overflow-hidden bg-background'>
              <div ref={sideTrack} className='flex h-full w-[300%] will-change-transform'>
                <SideScreen index={0} />
                <SideScreen index={1} />
                <SideScreen index={2} />
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
