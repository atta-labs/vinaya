'use client'

import '../../_components/hero-canvas/hero-core.css'
import type { CMSTheme } from '@vinaya/cms'
import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, Code, Lightbulb, ListChecks, type LucideIcon, NotebookPen, ShieldCheck, Zap } from 'lucide-react'
import { BrandIcon, type Brand } from '@/process/components/BrandIcon'
import {
  Badge,
  Button,
  Card,
  Frame,
  Heading,
  NextLink,
  ShowcaseGrid,
  Text,
  cn,
  easeInOutCubic,
  easeInOutQuad,
  progressBetween
} from '@vinaya/ui'
import { NamedIcon } from '../../_components/icons'
import { useReducedMotion } from '../../_components/landing/LandingInteractions'
import { surface } from '../../_components/section-fill'
import { BRAIN_PARTS, brainPartHref } from '../../_components/site-pages'
import { FindingShot } from '../findings/_components/shots'
import { BoardShot } from '../mission-control/_components/shots'
import { ProposalShot } from '../proposals/_components/shots'
import { StatisticsPeek as StatisticsShot } from '../statistics/_components/StatisticsShowcase'
import { usePinnedFrames } from '../../vinaya-process/_components/use-pinned-progress'
import css from './how-it-learns.module.css'
import { BrainSky } from './BrainSky'
import { Browser, Laptop, PlaceThemes, Rack } from './places'

/* "How it learns", under the Brain page's hero. Its first three screens are one pinned track, built the way the
   harness page's Life cycle is (on usePinnedFrames): Any workflow (the Vinaya loop, Superpowers, or a loop of your own
   tools), the Log it writes, and the Brain that reads it. One line runs through the three, and the scroll draws it:
   each wire has its own stretch of the scroll, over which its light fills it and one packet runs its length, so
   scrolling back runs it back; the camera slides across with the line's tip. Across a wide screen each screen is a
   1440 × 810 design the stage zooms to the window; below 900 px wide the same three screens slide across a narrower
   track. Where the Brain runs follows as two plain sections in the page's own scroll: Local Brain, a laptop, and
   Team Brain, a team's server and the browser its people open, the particle Brain in the sky behind it. Their words
   and pictures rise into place as they come into view. Under reduced motion nothing is pinned or rises: the
   screens stand one under the other, every line drawn. */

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
  { title: 'Any workflow', line: 'Plan, code, review: the Vinaya Harness, or your own tools.' },
  { title: 'Vinaya Log', line: 'Every plan, review, check and stop, written as it happens.' },
  { title: 'Vinaya Brain', line: 'Keeps the Log. Every answer says how much data it used and what is unknown.' },
  { title: 'Local Brain', line: 'Your runs, on your laptop.' },
  { title: 'Team Brain', line: "Your team's runs, on your server." }
] as const

/* Where each wire draws, as a stretch of the pin's progress: the three lanes one after the other, then the line out of
   the loops, into and out of the Log, into the Brain, and down out of it. The camera's slides (SLIDES) sit inside the
   stretches between screens, so the camera travels with the line's tip. */
const LANE_DRAW = [
  [0.025, 0.175],
  [0.062, 0.212],
  [0.1, 0.25]
] as const
const DRAW = {
  loopsOut: [0.212, 0.375],
  logIn: [0.375, 0.5],
  logOut: [0.575, 0.825],
  brainIn: [0.825, 0.95],
  // out of the foot of the Brain's card, down to the bottom of the screen: not on the pin's clock but on the page's
  // own scroll once the pin lets go, so the camera goes down with it (useDownWires)
  brainDown: [1, 1]
} as const

/** The three stages every loop runs through, left to right: each is a column the loops' steps sit in. */
const STAGES = [
  { role: 'plan', name: 'Plan' },
  { role: 'code', name: 'Code' },
  { role: 'review', name: 'Review' }
] as const

/** Each stage column's tint, falling from its top over the page's own colour. */
const STAGE_TINT = {
  plan: 'from-chart-5/9',
  code: 'from-ring/9',
  review: 'from-success/9'
} as const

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
          {/* the three stage columns: tiles on one frame's band, as far apart as the band is thick */}
          <Frame className='col-span-3 -m-1 grid grid-cols-3'>
            {STAGES.map((stage) => (
              <span
                key={stage.role}
                className={cn('rounded-xl bg-background bg-linear-to-b to-transparent to-55%', STAGE_TINT[stage.role])}
              />
            ))}
          </Frame>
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
      <i className={down ? 'hidden' : undefined} />
    </span>
  )
}

/** The Log's lines, scrolling up, each coloured by how it went. */
function LogLines() {
  return (
    // faded at both ends by a mask, not by a painted gradient, so the fade follows whatever surface is under it
    <div aria-hidden='true' className={cn(css.stream, 'mask-y-from-80%')}>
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
    </div>
  )
}

function LogCard({ className }: { className?: string }) {
  return (
    <Card className={cn(css.log, className)}>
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
    <span aria-hidden='true' className={cn(css.peek, 'group-hover:opacity-100 group-focus-visible:opacity-100')}>
      <span className={css.peekShot}>
        <Shot />
      </span>
    </span>
  )
}

/** The Brain: its four parts as a grid of tiles, each opening that part, a faded corner of its screen behind. */
function BrainCard({ className }: { className?: string }) {
  return (
    // the four parts: tiles on the plate, lit under the pointer as every grid of tiles that opens somewhere is
    // (ShowcaseGrid's `alive`). The two that are built, Mission Control and Statistics, are the product: they take the
    // large tiles; the two still planned sit in a short row under them
    <ShowcaseGrid alive className={cn('grid-cols-2 md:grid-cols-2', className)}>
      {BRAIN_PARTS.map((part) => (
        <NextLink
          key={part.id}
          href={brainPartHref(part)}
          variant='unstyled'
          className={cn(
            'group relative isolate flex h-full min-w-0 flex-col overflow-hidden rounded-xl text-foreground no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            // one inset on every tile, so the four parts' words line up across the grid
            part.built ? 'min-h-64 gap-5 p-6' : 'gap-2 px-6 py-4'
          )}
        >
          <span className={css.partTop}>
            <span className={css.verb}>{part.verb}</span>
            <Badge variant={part.built ? 'status' : 'label'} tone={part.built ? 'success' : undefined} size='xs'>
              {part.built ? 'Built' : 'Defined'}
            </Badge>
          </span>
          <span className={cn(css.partIcon, part.built ? 'size-16!' : 'hidden!')}>
            <NamedIcon name={part.id} size='fill' />
          </span>
          {/* a planned part's tile is a short row: no room for a corner of its screen */}
          {part.built && <PartPeek id={part.id} />}
          <span className={cn(css.partName, part.built && 'mt-auto')}>
            {part.name}
            <Button asChild variant='outline' size='sm' className={css.partCta}>
              <span>
                Explore
                <ArrowRight aria-hidden />
              </span>
            </Button>
          </span>
        </NextLink>
      ))}
    </ShowcaseGrid>
  )
}

/** Where each screen sits on the track: side by side. */
const PLACE_ON_TRACK = ['col-start-1', 'col-start-2', 'col-start-3'] as const

/** One pinned screen: its glow, its title and line, and its body on the line. */
function Screen({ index }: { index: number }) {
  const screen = SCREENS[index]
  if (!screen) return null
  return (
    <div data-screen={index} className={cn(css.screen, PLACE_ON_TRACK[index])}>
      <span aria-hidden='true' className={cn(css.glow, [css.glow0, css.glow1, css.glow2][index])} />
      <div className={css.head}>
        <h3 className={css.title}>{screen.title}</h3>
        <p className={css.line}>{screen.line}</p>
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
            <BrainCard className={cn(css.brainPinned, 'w-215!')} />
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
    <div data-screen={index} className={cn(css.sideScreen, 'justify-center', PLACE_ON_TRACK[index])}>
      <span aria-hidden='true' className={cn(css.glow, [css.glow0, css.glow1, css.glow2][index])} />
      <div className={css.sideHead}>
        <h3 className={css.sideTitle}>{screen.title}</h3>
        <p className={css.sideLine}>{screen.line}</p>
      </div>
      {/* the card stays close under its title: the two sit together in the middle of the screen, never a gap between */}
      <div className={cn(css.sideBody, 'max-h-136')}>
        {into ? <Wire draw={into} className={css.sideWire} /> : <span className={css.sideWire} />}
        <div data-side-card className={cn(css.sideCard, 'relative w-[min(32rem,calc(100%-40px))]!')}>
          {index === 0 && <LoopCards />}
          {index === 1 && <LogCard />}
          {index === 2 && <BrainCard />}
          {index === 2 && <Wire draw={DRAW.brainDown} down />}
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

/* The camera's path through the pin's progress: a hold on each screen, and a slide between two holds; after the
   last slide it holds on the Brain until the pin lets go. */
const SLIDES = [
  [0.3, 0.5],
  [0.75, 0.95]
] as const

/** How far each wire's light was drawn on the last frame. */
const drawn = new WeakMap<HTMLElement, number>()

/** The section's id on the Brain page. */
const HOW_IT_LEARNS_ID = 'how-it-learns'

/* The split's stretch of the scroll: it starts as the section's top comes up past this share of the window and
   ends, the arms landing, once it has risen to the second. The stem takes the first part, the arms the rest. */
/* how far above the places the arms leave the stem, and the bend's radius, in px */
const SPLIT_DROP = 40
const SPLIT_RADIUS = 16
/** How far below the top of the screen the Brain in this section's sky is when the light lands on the machines. */
const BRAIN_TOP_PAD = 100
/** Where the top of the Brain in this section's sky sits, as a share of the section's height from its top. */
const BRAIN_IN_SKY = 0.05

/** One way the Brain runs: the place it runs on, its arm of the line landing on top of it, then its name and line. */
function Way({ index, children }: { index: number; children: ReactNode }) {
  const screen = SCREENS[index]
  if (!screen) return null
  return (
    <div className='flex flex-col items-center gap-8 px-4 md:px-8'>
      <div
        id={index === 3 ? 'where-it-runs' : undefined}
        className='flex h-60 w-full scroll-mt-40 justify-center md:h-80'
      >
        {children}
      </div>
      <div className='flex flex-col items-center gap-2 text-center'>
        <Heading level={3} weight='normal' variant='title'>
          {screen.title}
        </Heading>
        <Text variant='lead' tone='muted'>
          {screen.line}
        </Text>
      </div>
    </div>
  )
}

/** Where the Brain runs: one Brain, two ways to run it. The line out of the Brain splits in two; each
 * arm runs down onto its place, Local Brain's laptop and Team Brain's server with the browser its people open, and as
 * the two land both places switch on: the screens light and Mission Control starts, the rack's lights come up. Until
 * then they stand dark. Where the two stack, on a phone, the line runs straight down and both come on together. */
function WhereItRuns({ still }: { still: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [on, setOn] = useState(still)
  // the Brain in the sky stays dark until the places are on: it lights after them, with a strike
  const lit = useRef(still)
  lit.current = on
  const brain = useCallback(() => lit.current, [])
  // the scroll draws the line on, as it draws the one above: the stem down out of the Brain, then both arms at once;
  // the places switch on the moment the arms land, and off again if the scroll takes the line back
  useEffect(() => {
    const element = box.current
    if (!element) return
    // the line is drawn as the wires above are: a faint track, the light filling it, and one packet riding the light's
    // tip. The first path is the stem and the left arm, the second only the right arm, from the split: so the stem is
    // drawn once, one packet runs down it, and at the split a second packet sets off along the other arm.
    const paths = [...element.querySelectorAll<SVGPathElement>('[data-split=path]')]
    const fills = [...element.querySelectorAll<SVGPathElement>('[data-split=fill]')]
    const packets = [...element.querySelectorAll<SVGGElement>('[data-split=packet]')]
    const zone = element.querySelector<HTMLElement>('[data-split=zone]')
    let lengths: number[] = []
    let stem = 0
    let last = 0
    // The line out of the Brain card above and this one are one line with one particle: the card's wire draws the
    // track down to the bottom of its screen, and this path starts at that wire's top, `up` px above this zone, at its
    // x. Its own track is shown only from the zone down, so the two tracks meet without overlapping, and the particle
    // rides this path from the card all the way down, splitting only at the fork. `up` is read once the pinned screens
    // let go, when the card's screen is the one shown.
    const source = () =>
      [...(element.parentElement?.querySelectorAll<HTMLElement>('[data-pin] [data-down]') ?? [])].find(
        (candidate) => candidate.offsetParent !== null
      )
    let up = 0
    let x = -1
    let width = -1
    const shape = (settled = false) => {
      if (!zone) return
      const w = zone.clientWidth
      const h = zone.clientHeight
      const zoneBox = zone.getBoundingClientRect()
      const wire = settled ? source()?.getBoundingClientRect() : undefined
      const nextUp = wire ? Math.max(zoneBox.top - wire.top, 0) : 0
      // both lines run down the middle of the page; the card's wire may still be sliding in when the screens let go,
      // so its x is not read
      const nextX = w / 2
      if (Math.abs(nextUp - up) < 0.5 && Math.abs(nextX - x) < 0.5 && w === width) return
      up = nextUp
      x = nextX
      width = w
      const c = x
      // across, each arm leaves the stem SPLIT_DROP above the places and turns down onto its place; down a phone, one
      // stem straight down
      const across = window.matchMedia('(min-width: 48rem)').matches
      const turn = h - SPLIT_DROP
      const arm = (to: number) => {
        const r = Math.sign(to - c) * SPLIT_RADIUS
        return `H${to - r}Q${to} ${turn} ${to} ${turn + SPLIT_RADIUS}V${h}`
      }
      const shapes = across
        ? [`M${c} ${-up}V${turn}${arm(w / 4)}`, `M${c} ${turn}${arm((w * 3) / 4)}`]
        : [`M${c} ${-up}V${h}`, '']
      for (const [k, d] of shapes.entries()) {
        paths[k]?.setAttribute('d', d)
        fills[k]?.setAttribute('d', d)
      }
      // the track above the zone is the card's own wire
      const track = paths[0]
      if (track) {
        const length = track.getTotalLength()
        track.style.strokeDasharray = `0 ${up} ${length} ${length}`
      }
      stem = up + (across ? turn : h)
      lengths = fills.map((fill) => (fill.getAttribute('d') ? fill.getTotalLength() : 0))
    }
    // no lit line here: one particle rides the faint wire down out of the Brain and, at the split, becomes two, one
    // on each arm, each running on into its machine. `drawn` is how far the particle has come, in px along the first
    // path; the fill path is only measured, never painted
    const paint = (drawn: number) => {
      last = drawn
      // the right arm runs its own length in the time the left arm runs the rest of the first path, so both particles
      // land together and neither is left short of its machine
      const first = lengths[0] ?? 0
      const armShare = (drawn - stem) / Math.max(first - stem, 1)
      const along = [drawn, armShare * (lengths[1] ?? 0)]
      for (const [k, fill] of fills.entries()) {
        const length = lengths[k] ?? 0
        const at = Math.min(Math.max(along[k] ?? 0, 0), length)
        const packet = packets[k]
        if (!packet) continue
        if (length) {
          const point = fill.getPointAtLength(at)
          packet.setAttribute('transform', `translate(${point.x} ${point.y})`)
        }
        packet.style.opacity = length && at > 0 && at < length - 0.5 ? '1' : '0'
      }
      setOn(drawn >= (lengths[0] ?? 0) && drawn > 0)
    }
    shape()
    const resized = new ResizeObserver(() => {
      width = -1
      if (still) {
        shape()
        paint(last)
      } else schedule()
    })
    if (zone) resized.observe(zone)
    if (still) {
      paint(Number.POSITIVE_INFINITY)
      return () => resized.disconnect()
    }
    let frame = 0
    const measure = () => {
      frame = 0
      const wire = source()
      const pin = wire?.closest<HTMLElement>('[data-pin]')
      if (!zone || !wire || !pin) {
        paint(0)
        return
      }
      // the particle leaves the Brain card the moment the pinned screens let go, and holds one spot on screen while
      // the page moves on behind it, down to this zone
      const past = window.innerHeight - pin.getBoundingClientRect().bottom
      shape(past > 0)
      if (past <= 0) {
        paint(0)
        return
      }
      const zoneTop = zone.getBoundingClientRect().top
      const at = wire.getBoundingClientRect().top + past
      const travelled = at - zoneTop
      if (travelled <= 0) {
        paint(Math.min(past, up))
        return
      }
      // from the zone on, it reaches both machines just before the Brain in this section's sky reaches the top of the
      // screen (BRAIN_TOP_PAD under it), however tall the screen is
      const box = element.getBoundingClientRect()
      const left = Math.max(box.top + box.height * BRAIN_IN_SKY - BRAIN_TOP_PAD, 0)
      const share = Math.min(travelled / Math.max(travelled + left, 1), 1)
      paint(up + share * ((lengths[0] ?? 0) - up))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    return () => {
      resized.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule, { capture: true })
      window.removeEventListener('resize', schedule)
    }
  }, [still])
  useEffect(() => {
    for (const rack of box.current?.querySelectorAll<HTMLElement>('[data-rack]') ?? [])
      rack.toggleAttribute('data-on', on)
  }, [on])
  return (
    <div
      ref={box}
      className='relative isolate flex min-h-screen flex-col items-center overflow-x-clip px-6 pb-24 sm:px-10'
    >
      <div aria-hidden='true' className='pointer-events-none absolute inset-0 -z-10'>
        <BrainSky brain={brain} bareOnPhone />
      </div>
      <div className='relative flex w-full max-w-7xl flex-1 flex-col'>
        {/* the line: the stem down from the Brain, then, side by side, an arm out to each place and down onto it */}
        <div aria-hidden='true' data-split='zone' className='relative min-h-56 flex-1'>
          <svg className='absolute inset-0 size-full overflow-visible' fill='none'>
            {[0, 1].map((k) => (
              <Fragment key={k}>
                <path data-split='path' className='stroke-border/55' strokeWidth={2} />
                <path data-split='fill' className='stroke-transparent' strokeWidth={2} />
              </Fragment>
            ))}
            {[0, 1].map((k) => (
              <g key={k} data-split='packet' className='opacity-0 transition-opacity duration-200'>
                <circle r={4} className='origin-center animate-ping fill-ring/50 [transform-box:fill-box]' />
                <circle r={4} className='fill-ring stroke-ring/35 drop-shadow-[0_0_6px_var(--ring)]' strokeWidth={2} />
              </g>
            ))}
          </svg>
        </div>
        <div className='grid gap-20 md:grid-cols-2 md:gap-0'>
          <Way index={3}>
            <Laptop still={still} off={!on} note='none' className='h-full w-full max-w-125' />
          </Way>
          <Way index={4}>
            <div className='flex h-full w-full max-w-125 gap-3'>
              <Browser still={still} off={!on} opens='stats' className='h-full min-w-0 flex-1' />
              <Rack still={still} className='h-full w-20 flex-none sm:w-28' />
            </div>
          </Way>
        </div>
      </div>
    </div>
  )
}

/** The first three screens one under the other, every line drawn: reduced motion. */
function Stacked() {
  return (
    <div className='flex flex-col items-center gap-16 px-6 py-14 sm:px-10'>
      {SCREENS.slice(0, 3).map((screen, i) => (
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

/* The line down out of the Brain draws as the page scrolls on past the pin, as fast as the page moves, so its tip holds
   still on screen while the camera goes down with it: when the scroll has carried the screen up by the line's length,
   the line is whole and the section below carries it on. */
function useDownWires(section: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = section.current
    if (!enabled || !element) return
    let frame = 0
    const measure = () => {
      frame = 0
      for (const wire of element.querySelectorAll<HTMLElement>('[data-wire][data-down]')) {
        const pin = wire.closest<HTMLElement>('[data-pin]')
        if (!pin) continue
        // how far the page has scrolled on since the pin let go
        const past = window.innerHeight - pin.getBoundingClientRect().bottom
        const [fill, packet] = wire.children as unknown as [HTMLElement?, HTMLElement?]
        // the wire runs to the bottom of its screen, which clips it; screen and wire scroll together, so this holds
        const screen = wire.closest<HTMLElement>('[data-screen]') ?? element
        const length = Math.max(1, screen.getBoundingClientRect().bottom - wire.getBoundingClientRect().top)
        const draw = Math.min(Math.max(past / length, 0), 1)
        // no lit line down: only the particle travels it
        if (fill) fill.style.transform = 'scaleY(0)'
        if (packet) packet.style.top = `${(draw * length - 4).toFixed(1)}px`
        wire.toggleAttribute('data-live', draw > 0 && draw < 1)
        wire.toggleAttribute('data-on', draw > 0)
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule, { capture: true })
      window.removeEventListener('resize', schedule)
    }
  }, [section, enabled])
}

export function HowItLearns({ shade, themes }: { shade: boolean | number; themes?: CMSTheme[] }) {
  const ref = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const sideTrack = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  useStageZoom(stage, !reduced)
  useSideFit(sideTrack, !reduced)
  useDownWires(ref, !reduced)

  // Every frame of scroll, without a React render: the camera (wide or narrow track; only one of the two is on screen),
  // every wire's light, and each screen's fade.
  const frame = useCallback((p: number) => {
    const section = ref.current
    if (!section) return
    const at = SLIDES.reduce((sum, [from, to]) => sum + easeInOutCubic(progressBetween(p, from, to)), 0)
    for (const strip of [track.current, sideTrack.current]) {
      if (strip) strip.style.transform = `translate3d(${(-at * 100) / 3}%, 0, 0)`
    }
    for (const wire of section.querySelectorAll<HTMLElement>('[data-wire]:not([data-down])')) {
      const [from = 0, to = 1] = (wire.dataset.wire ?? '').split(' ').map(Number)
      const draw = easeInOutQuad(progressBetween(p, from, to))
      // a wire whose light has not moved since the last frame is left alone: only the one being drawn changes
      if (drawn.get(wire) === draw) continue
      drawn.set(wire, draw)
      const [fill, packet] = wire.children as unknown as [HTMLElement?, HTMLElement?]
      const down = wire.hasAttribute('data-down')
      if (fill) fill.style.transform = `${down ? 'scaleY' : 'scaleX'}(${draw.toFixed(4)})`
      if (packet) packet.style[down ? 'top' : 'left'] = `calc(${draw.toFixed(4)} * (100% - 8px))`
      wire.toggleAttribute('data-live', draw > 0 && draw < 1)
      wire.toggleAttribute('data-on', draw > 0)
    }
    for (const element of section.querySelectorAll<HTMLElement>('[data-screen]')) {
      const distance = Math.abs(at - Number(element.dataset.screen))
      const opacity = String(1 - Math.min(distance, 1) * 0.6)
      if (element.style.opacity !== opacity) element.style.opacity = opacity
    }
  }, [])
  usePinnedFrames(ref, frame, !reduced)

  return (
    <PlaceThemes.Provider value={themes}>
      <section
        id={HOW_IT_LEARNS_ID}
        aria-labelledby='how-it-learns-title'
        // the page's own colour throughout, so Team Brain's sky meets the screens above it with no seam
        className={cn('relative scroll-mt-14', surface(shade), 'bg-background')}
      >
        <Heading id='how-it-learns-title' level={2} className='sr-only'>
          How it learns
        </Heading>
        {reduced ? (
          <Stacked />
        ) : (
          <div ref={ref as RefObject<HTMLDivElement>} className='relative'>
            <div data-pin='' className='relative hidden h-[332vh] min-[900px]:block'>
              <div className='sticky top-0 isolate h-[calc(100dvh-3.5rem)] overflow-hidden bg-background'>
                <div ref={stage} className='relative size-full'>
                  <div ref={track} className='relative grid h-full w-[300%] grid-cols-3 will-change-transform'>
                    {SCREENS.slice(0, 3).map((screen, i) => (
                      <Screen key={screen.title} index={i} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <div data-pin='' className='relative h-[332vh] min-[900px]:hidden'>
              <div className='sticky top-0 isolate h-[calc(100dvh-3.5rem)] overflow-hidden bg-background'>
                <div ref={sideTrack} className='relative grid h-full w-[300%] grid-cols-3 will-change-transform'>
                  {SCREENS.slice(0, 3).map((screen, i) => (
                    <SideScreen key={screen.title} index={i} />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
        <WhereItRuns still={reduced} />
      </section>
    </PlaceThemes.Provider>
  )
}
