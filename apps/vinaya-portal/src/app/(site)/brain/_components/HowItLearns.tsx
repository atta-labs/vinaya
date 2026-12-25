'use client'

import '../../_components/hero-canvas/hero-core.css'
import type { CMSTheme } from '@vinaya/cms'
import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, Code, Lightbulb, ListChecks, type LucideIcon, NotebookPen, ShieldCheck, Zap } from 'lucide-react'
import { motion } from 'motion/react'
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

/** How a line went, as the ink of its words. */
const TONE = { warn: 'warning', bad: 'destructive', good: 'success', '': undefined } as const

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

/** The dot before a stage's name, in the stage's own colour. */
const STAGE_DOT = {
  plan: 'bg-chart-5 outline-chart-5/35',
  code: 'bg-ring outline-ring/35',
  review: 'bg-success outline-success/35'
} as const

/** The column of the lanes each stage's steps sit in. */
const STAGE_COLUMN = { plan: 'col-start-2', code: 'col-start-3', review: 'col-start-4' } as const

/** The columns the bands, the stage heads and every lane share, so they line up: the loop's name, then a stage each. */
const LANE_GRID = 'grid grid-cols-[216px_repeat(3,minmax(0,1fr))] gap-x-4'

/* Where the gap after each stage column sits on the lane's line, as a share of the line's length on the pinned screen
   (848 px: three columns of 266.7 px, the two 16 px gaps between them and 16 px past the last). The line is drawn only in
   the gaps, so it joins plan, code and review without crossing over them. */
const LANE_GAPS = {
  plan: [0.3145, 0.3333],
  code: [0.6478, 0.6667],
  review: [0.9811, 1]
} as const

/** What a step is drawn as: an agent's icon, a tool's brand in its own colour, or a generic icon. */
function StepIcon({ step, className }: { step: Step; className?: string }) {
  return (
    <span className={cn('inline-flex', step.tone, className)}>
      {step.agent && <NamedIcon name={step.agent} size='fill' />}
      {step.brand && <BrandIcon brand={step.brand} className='size-full' />}
      {step.Icon && <step.Icon className='size-full text-foreground' strokeWidth={1.5} />}
    </span>
  )
}

/** A loop's own icon. */
function LoopIcon({ loop, className }: { loop: Loop; className?: string }) {
  return (
    <span className={cn('inline-flex flex-none', className)}>
      {'name' in loop.icon ? (
        <NamedIcon name={loop.icon.name} size='fill' />
      ) : (
        <loop.icon.Icon className='size-full text-foreground' strokeWidth={1.5} />
      )}
    </span>
  )
}

/** One step on a lane: a round node on the line, its name under it. An agent is drawn bare: the drawing is its own
 * frame, its hexagon filled with the page's colour so the stage's tint stops at its edge. */
function LaneStep({ step }: { step: Step }) {
  return (
    <li className='relative flex justify-center'>
      <span
        className={cn(
          'inline-flex size-13 items-center justify-center rounded-full outline-6 outline-background',
          !step.agent && 'border border-border bg-card'
        )}
      >
        {step.agent ? (
          <span className='relative isolate inline-flex'>
            <span aria-hidden='true' className='absolute top-2.25 left-1.25 -z-1 size-9 clip-hexagon bg-background' />
            <StepIcon step={step} className='size-11.5' />
          </span>
        ) : (
          <StepIcon step={step} className='size-6.5' />
        )}
      </span>
      <Text
        as='span'
        size='sm'
        leading='tight'
        tone={step.agent ? 'foreground' : 'muted'}
        className='absolute top-full left-1/2 mt-2 -translate-x-1/2 whitespace-nowrap'
      >
        {step.name}
      </Text>
    </li>
  )
}

/** One loop, as one lane: its name, then a line running through the three stage columns with its steps as nodes on it;
 * the scroll draws the line over `draw`. */
function LoopLane({ loop, draw }: { loop: Loop; draw: readonly [number, number] }) {
  return (
    <div className={cn('relative h-28 items-center', LANE_GRID)}>
      <span className='col-start-1 row-start-1 flex min-w-0 items-center gap-3 pl-1'>
        <LoopIcon loop={loop} className='size-7' />
        <span className='flex min-w-0 flex-col'>
          <Text as='span' size='lg' weight='medium' tracking='tight' className='whitespace-nowrap'>
            {loop.name}
          </Text>
          <Text as='span' size='xs' family='mono' tone='muted' className='truncate'>
            {loop.note}
          </Text>
        </span>
      </span>
      {STAGES.map((stage) => (
        <Fragment key={stage.role}>
          <Wire
            draw={draw}
            part={LANE_GAPS[stage.role]}
            className={cn('row-start-1 -mr-4 w-4 justify-self-end', STAGE_COLUMN[stage.role])}
          />
          <ul className={cn('relative z-1 row-start-1 flex items-center justify-evenly', STAGE_COLUMN[stage.role])}>
            {loop.steps
              .filter((step) => step.role === stage.role)
              .map((step) => (
                <LaneStep key={step.name} step={step} />
              ))}
          </ul>
        </Fragment>
      ))}
    </div>
  )
}

/** The loops that write the Log, across a wide screen: the stage columns and a lane per loop. On the pinned screen
 * (`merge`) the three lanes merge at the right into the one line to the Log, and light with it once it has started. */
function LoopLanes({ merge, className }: { merge?: boolean; className?: string }) {
  return (
    <div className={className}>
      {/* room under the last lane, so its steps' names never sit on the stage columns' bottom edge */}
      <div className='relative pb-6'>
        <div aria-hidden='true' className={cn('pointer-events-none absolute inset-0', LANE_GRID)}>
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
        <div className={cn('relative h-10 items-center', LANE_GRID)}>
          <span />
          {STAGES.map((stage) => (
            <span key={stage.role} className='flex items-center justify-center gap-2'>
              <span className={cn('size-1.5 rounded-full outline-2', STAGE_DOT[stage.role])} />
              <Text as='span' variant='eyebrow' weight='normal' tone='muted'>
                {stage.name}
              </Text>
            </span>
          ))}
        </div>
        {LOOPS.map((loop, i) => (
          <LoopLane key={loop.name} loop={loop} draw={LANE_DRAW[i] ?? LANE_DRAW[0]} />
        ))}
        {merge && (
          // a bracket from the first lane's line to the last's, the middle lane's line running through it
          <span
            aria-hidden='true'
            className={cn(
              'absolute top-23.75 -right-14 h-56.5 w-14 rounded-r-4xl border-2 border-l-0 border-border/80 transition-colors duration-300',
              'after:absolute after:inset-x-0 after:top-27.75 after:h-0.5 after:bg-border/80',
              'group-has-[>[data-wire][data-on]]/flow:border-ring/75 group-has-[>[data-wire][data-on]]/flow:after:bg-ring/75'
            )}
          />
        )}
      </div>
    </div>
  )
}

/** The loops that write the Log, on a phone or a tablet: one card, a block per loop. Its name, then a row per stage:
 * the stage's name on the left and its steps beside it in two equal columns, which line up from row to row and loop to
 * loop. The rows carry the order, so no line is drawn. From the `sm` width every size steps up. */
function LoopList({ className }: { className?: string }) {
  return (
    <Card texture={false} className={cn('px-4 max-[375px]:px-3 sm:px-6', className)}>
      {LOOPS.map((loop) => (
        <div
          key={loop.name}
          className='flex flex-col gap-2.5 border-border/70 py-3.5 not-first:border-t sm:gap-3.5 sm:py-5'
        >
          <span className='flex min-w-0 items-center gap-2.5'>
            <LoopIcon loop={loop} className='size-5.5 sm:size-6.5' />
            <span className='flex min-w-0 flex-wrap items-baseline gap-x-2.5'>
              <Text
                as='span'
                size={{ base: 'lg', sm: 'xl' }}
                weight='medium'
                leading='snug'
                tracking='tight'
                className='whitespace-nowrap'
              >
                {loop.name}
              </Text>
              <Text as='span' size='xs' family='mono' tone='muted' className='truncate'>
                {loop.note}
              </Text>
            </span>
          </span>
          <div className='grid grid-cols-[60px_minmax(0,1fr)] items-center gap-y-2 sm:grid-cols-[104px_minmax(0,1fr)] sm:gap-y-3'>
            {STAGES.map((stage) => (
              <Fragment key={stage.role}>
                <span className='flex items-center gap-1.75'>
                  <span className={cn('size-1.5 rounded-full', STAGE_DOT[stage.role])} />
                  <Text as='span' variant='eyebrow' size={{ base: '2xs', sm: 'xs' }} weight='normal' tone='muted'>
                    {stage.name}
                  </Text>
                </span>
                <ul className='grid grid-cols-2 gap-x-2.5 gap-y-2 max-[375px]:gap-x-1.5'>
                  {loop.steps
                    .filter((step) => step.role === stage.role)
                    .map((step) => (
                      // a stage with one step gives it the whole row
                      <li
                        key={step.name}
                        className='flex min-w-0 items-center gap-2 only:col-span-full max-[375px]:gap-1.5'
                      >
                        <span className='inline-flex size-7 flex-none items-center justify-center rounded-full border border-border bg-background outline-6 outline-background max-[375px]:size-6 sm:size-9.5'>
                          {/* an agent's drawing, antennae and all, is drawn larger than a plain icon */}
                          <StepIcon step={step} className={step.agent ? 'size-5 sm:size-7' : 'size-3.5 sm:size-4.75'} />
                        </span>
                        <Text as='span' size={{ base: 'sm', sm: 'lg' }} leading='tight' className='min-w-0 truncate'>
                          {step.name}
                        </Text>
                      </li>
                    ))}
                </ul>
              </Fragment>
            ))}
          </div>
        </div>
      ))}
    </Card>
  )
}

/**
 * A wire: a faint hairline the scroll fills with light over its stretch `draw` of the pin's progress, one packet riding
 * the light's tip, shown only while the wire is drawing. The frame scales the light and places the packet, across or, for
 * a `down` wire, down. `part` is the share of a longer line this wire shows, where the rest of that line is not drawn: it
 * fills as the line's tip crosses it, and carries no packet. A `down` wire hangs from the middle of its parent's foot to
 * the bottom of the screen, which clips it. Under reduced motion a wire stands full.
 */
function Wire({
  className,
  draw,
  part,
  down
}: {
  className?: string
  draw: readonly [number, number]
  part?: readonly [number, number]
  down?: boolean
}) {
  return (
    <span
      aria-hidden='true'
      data-wire={[...draw, ...(part ?? [])].join(' ')}
      data-down={down || undefined}
      className={cn(
        'group/wire block bg-border/55',
        down ? 'absolute top-full left-1/2 -ml-px h-screen w-0.5' : 'relative h-0.5 flex-1',
        className
      )}
    >
      <span
        className={cn(
          'absolute inset-0 bg-ring/75 motion-reduce:scale-100',
          down ? 'origin-top scale-y-0' : 'origin-left scale-x-0'
        )}
      />
      <span
        className={cn(
          'absolute -top-0.75 left-0 size-2 rounded-full bg-ring opacity-0 outline-2 outline-ring/35 transition-opacity duration-200 group-data-live/wire:opacity-100 motion-reduce:hidden',
          (down || part) && 'hidden'
        )}
      />
    </span>
  )
}

/** The Log's lines, scrolling up, each coloured by how it went. The list is written twice and moves up by one of its
 * two copies, so each pass ends where the next begins; still, it stands at its first line. */
function LogLines() {
  const reduced = useReducedMotion()
  return (
    // faded at both ends by a mask, not by a painted gradient, so the fade follows whatever surface is under it
    <div aria-hidden='true' className='relative h-75 overflow-hidden mask-y-from-80%'>
      <motion.div
        key={reduced ? 'still' : 'rolling'}
        className='flex flex-col'
        animate={reduced ? undefined : { transform: ['translateY(0%)', 'translateY(-50%)'] }}
        transition={{ duration: 22, ease: 'linear', repeat: Number.POSITIVE_INFINITY }}
      >
        {[0, 1].flatMap((copy) =>
          LOG_LINES.map(([time, where, what, tone]) => (
            <div
              key={`${copy}-${time}`}
              className='grid grid-cols-[72px_minmax(0,1fr)] gap-2.5 pb-2.25 min-[900px]:grid-cols-[84px_minmax(0,1fr)]'
            >
              <Text as='span' size='sm' family='mono' tone='muted'>
                {time}
              </Text>
              {/* on a narrow screen a line wraps rather than cutting off */}
              <Text as='span' size='sm' family='mono' tone={TONE[tone]} className='min-[900px]:truncate'>
                <span className='text-muted-foreground'>{where} · </span>
                {what}
              </Text>
            </div>
          ))
        )}
      </motion.div>
    </div>
  )
}

function LogCard({ className }: { className?: string }) {
  return (
    <Card className={cn('flex flex-col gap-3 px-5.5 py-4.5', className)}>
      <span className='flex items-center justify-between'>
        <span className='flex items-center gap-2'>
          <span className='size-2 rounded-full bg-ring' />
          <Text as='span' variant='eyebrow' weight='normal' tone='muted'>
            Vinaya Log
          </Text>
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
    <span
      aria-hidden='true'
      className='pointer-events-none absolute top-13 right-0 bottom-0 left-5/12 -z-1 hidden overflow-hidden opacity-75 mask-l-from-55% mask-b-from-30% mask-b-to-72% group-hover:opacity-100 group-focus-visible:opacity-100 min-[900px]:block'
    >
      <span className='block w-270 zoom-34'>
        <Shot />
      </span>
    </span>
  )
}

/** The Brain: its four parts as a grid of tiles, each opening that part, a faded corner of its screen behind. */
function BrainCard({ className }: { className?: string }) {
  return (
    // the four parts: tiles on the plate, lit under the pointer as every grid of tiles that opens somewhere is
    // (ShowcaseGrid's `alive`). The two with a screen, Mission Control and Statistics, take the large
    // tiles; the two that are commands today, their screens planned, sit in a short row under them
    <ShowcaseGrid alive className={cn('grid-cols-2 md:grid-cols-2', className)}>
      {BRAIN_PARTS.map((part) => (
        <NextLink
          key={part.id}
          href={brainPartHref(part)}
          variant='unstyled'
          className={cn(
            'group relative isolate flex h-full min-w-0 flex-col overflow-hidden rounded-xl text-foreground no-underline',
            // one inset on every tile, so the four parts' words line up across the grid
            part.built ? 'min-h-64 gap-5 p-6' : 'gap-2 px-6 py-4'
          )}
        >
          <span className='flex items-center justify-between gap-2.5'>
            <Text as='span' variant='eyebrow' size='2xs' weight='normal' tone='muted'>
              {part.verb}
            </Text>
            <Badge variant={part.built ? 'status' : 'label'} tone={part.built ? 'success' : undefined} size='xs'>
              {part.built ? 'Built' : 'Command'}
            </Badge>
          </span>
          {/* the tile of a part with no screen yet is a short row: no room for its icon or a corner of its screen */}
          {part.built && (
            <span className='inline-flex size-16'>
              <NamedIcon name={part.id} size='fill' />
            </span>
          )}
          {part.built && <PartPeek id={part.id} />}
          {/* a phone's tile is too narrow for the name and its button side by side: the button goes under the name */}
          <span className='mt-auto flex flex-col items-start justify-between gap-2.5 min-[900px]:flex-row min-[900px]:items-center'>
            <Text as='span' size='lg' weight='medium'>
              {part.name}
            </Text>
            <Button asChild variant='outline' size='sm' className='flex-none'>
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

/** Each screen's glow: a soft light behind its body, in the colour of what it shows. */
const GLOW = [
  'bg-radial-[40%_45%_at_40%_62%] from-chart-5/14',
  'bg-radial-[40%_45%_at_50%_62%] from-ring/12',
  'bg-radial-[40%_45%_at_50%_62%] from-success/12'
] as const

function Glow({ index }: { index: number }) {
  return (
    <span
      aria-hidden='true'
      className={cn('pointer-events-none absolute inset-0 to-transparent to-70%', GLOW[index])}
    />
  )
}

/** The body of a pinned screen, 416 px tall: its middle is the line's height on every screen. */
const PINNED_BODY = 'group/flow absolute inset-x-0 top-1/2 z-1 -mt-35.75 flex h-104 items-center'

/** One pinned screen: its glow, its title and line, and its body on the line. */
function Screen({ index }: { index: number }) {
  const screen = SCREENS[index]
  if (!screen) return null
  return (
    <div
      data-screen={index}
      className={cn(
        'relative h-full overflow-hidden transition-opacity duration-500 motion-reduce:transition-none',
        PLACE_ON_TRACK[index]
      )}
    >
      <Glow index={index} />
      <div className='absolute inset-x-0 top-1/2 z-2 -mt-74.25 flex flex-col items-center gap-4.5 text-center'>
        <Heading level={3} variant='headline' weight='medium' tracking='tight'>
          {screen.title}
        </Heading>
        <Text variant='lead' tone='muted'>
          {screen.line}
        </Text>
      </div>
      {index === 0 && (
        <div className={PINNED_BODY}>
          {/* room on the left so the loops sit centred, and the line leaves from their right edge */}
          <span className='-mr-140 w-1/2 flex-none' />
          {/* the 24 px on top balances the room under the last lane, so the middle lane's line, where the merge sends the
              line out, sits on the body's middle */}
          <LoopLanes merge className='mt-6 h-110 w-280 flex-none pr-14' />
          <Wire draw={DRAW.loopsOut} />
        </div>
      )}
      {index === 1 && (
        <div className={PINNED_BODY}>
          <Wire draw={DRAW.logIn} />
          <LogCard className='w-165 flex-none' />
          <Wire draw={DRAW.logOut} />
        </div>
      )}
      {index === 2 && (
        <div className={PINNED_BODY}>
          <Wire draw={DRAW.brainIn} />
          <div className='relative flex-none'>
            <BrainCard className={'w-215'} />
            <Wire draw={DRAW.brainDown} down />
          </div>
          {/* keeps the card centred where the line would have left */}
          <span className='flex-1' />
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
    <div
      data-screen={index}
      className={cn(
        'relative flex h-full flex-col justify-center gap-4 overflow-hidden pt-22 pb-6 transition-opacity duration-500 motion-reduce:transition-none',
        PLACE_ON_TRACK[index]
      )}
    >
      <Glow index={index} />
      <div className='relative z-1 flex min-h-34 flex-col items-center gap-2.5 px-6 pt-0.5 text-center'>
        <Heading level={3} size='4xl' weight='medium' leading='none'>
          {screen.title}
        </Heading>
        <Text tone='muted' className='max-w-136'>
          {screen.line}
        </Text>
      </div>
      {/* the card stays close under its title: the two sit together in the middle of the screen, never a gap between */}
      <div className={'relative z-1 flex max-h-136 min-h-0 flex-1 items-center'}>
        {into ? <Wire draw={into} className='min-w-4 flex-1' /> : <span className='min-w-4 flex-1' />}
        <div data-side-card className='relative w-[calc(100%-40px)] max-w-128 flex-none'>
          {index === 0 && <LoopList />}
          {index === 1 && <LogCard />}
          {index === 2 && <BrainCard />}
          {index === 2 && <Wire draw={DRAW.brainDown} down />}
        </div>
        {out ? <Wire draw={out} className='min-w-4 flex-1' /> : <span className='min-w-4 flex-1' />}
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
          {i === 0 && (
            <>
              <LoopList className='w-full max-w-xl min-[900px]:hidden' />
              <LoopLanes className='hidden w-full max-w-xl min-[900px]:block' />
            </>
          )}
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
        if (fill) fill.style.scale = '1 0'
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
      const [from = 0, to = 1, start = 0, end = 1] = (wire.dataset.wire ?? '').split(' ').map(Number)
      // the light's tip along the whole line, then how much of the part this wire shows it has crossed
      const draw = progressBetween(easeInOutQuad(progressBetween(p, from, to)), start, end)
      // a wire whose light has not moved since the last frame is left alone: only the one being drawn changes
      if (drawn.get(wire) === draw) continue
      drawn.set(wire, draw)
      const [fill, packet] = wire.children as unknown as [HTMLElement?, HTMLElement?]
      const down = wire.hasAttribute('data-down')
      if (fill) fill.style.scale = down ? `1 ${draw.toFixed(4)}` : `${draw.toFixed(4)} 1`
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
