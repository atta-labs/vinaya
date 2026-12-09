'use client'

import { NamedIcon } from '../../_components/icons'
import { docsFor } from '../../_components/site-pages'
import { band, HeadWords, surface } from '../../_components/PageHead'
import { ArrowDown, ArrowRight, CircleCheck, Lightbulb } from 'lucide-react'
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { BrandIcon } from '@/process/components/BrandIcon'
import type { Tone } from '@/process/types'
import { Card, easeInOutQuad, progressBetween, cn, Heading, Logo, NextLink, Text } from '@vinaya/ui'
import { useReducedMotion, useSeen } from '../../_components/landing/LandingInteractions'
import { AuraGlow } from '../../_components/AuraGlow'
import { DriftingMotes } from './DriftingMotes'
import { type CrossingHandle, EnergyCrossing } from './EnergyCrossing'
import { type ProcessStep, ProcessSteps } from './ProcessSteps'
import { WRAP } from './process-styles'
import { useFitToPin, usePinnedFrames } from './use-pinned-progress'

// /vinaya-process: what Vinaya brings, every kind of deploy, product beside Vinaya, the four stages with the Studio bridge between 2 and 3, the
// gates, the roles with the five decisions a person keeps, and the way in. Backgrounds alternate background /
// secondary down to the CTA.

// This page draws its stages in one ink, the way Home draws its steps: every stage uses the `log` tone, the theme's
// `primary` (near black in light, near white in dark). The only other colours are meaningful ones: the theme's `ring`
// (orange) where a person decides, product included, and `success` / `destructive` for checks that passed or caught
// something. The diagrams keep their own stage palette.
const TONE = { think: 'log', exec: 'log', retro: 'log', hot: 'log' } as const satisfies Record<string, Tone>

const DEPLOYS = [
  {
    tone: TONE.exec,
    // The card's top bar: ring for planned work, the page's info blue for a backlog Issue, destructive for hot.
    bar: 'bg-ring',
    tag: 'Deploy complex work',
    name: 'Complex work',
    docs: 'complexWork',
    line: 'A feature with product specs: one milestone, several tranches, many tasks.'
  },
  {
    tone: TONE.exec,
    bar: 'bg-ring',
    tag: 'Deploy medium work',
    name: 'Medium work',
    docs: 'mediumWork',
    line: 'An engineering need with several tasks: one standalone tranche.'
  },
  {
    tone: TONE.exec,
    bar: 'bg-chart-2',
    tag: 'Deploy a backlog issue',
    name: 'Simple task',
    docs: 'simpleTask',
    line: 'A single fix found while working: one backlog Issue.'
  },
  {
    tone: TONE.hot,
    bar: 'bg-destructive',
    tag: 'Pair on a vibe issue',
    name: 'Vibe issue',
    docs: 'hotIssue',
    line: 'Pair with an agent and watch the change work live. The issue is written from the finished diff, then reviewed through the same gates.'
  }
] as const

// What product hands over, twice on the track: the release Vinaya builds, then the one Vinaya Brain's proposal
// becomes, each with its spec docs by short name.
const RELEASES = {
  first: {
    chip: 'Scope agreed',
    release: 'Checkout v2',
    specs: ['Ledger', 'Refunds', 'Mobile pay', 'Charge once', 'Fraud checks', 'Web checkout']
  },
  next: {
    chip: 'Brain proposal accepted',
    release: 'Checkout v2.1',
    specs: ['Partial refunds', 'Ledger exports', 'Mobile pay retries', 'Refund webhooks', 'Fraud rules']
  }
} as const

/** The product side's two steps, on Shipping's rhythm: Deciding ends in a success chip (the scope is closed, or the
 * proposal accepted); Defining hands over the release, drawn under the steps at the panel's full width. */
function productSteps({ chip }: (typeof RELEASES)[keyof typeof RELEASES]): readonly ProcessStep[] {
  return [
    {
      title: 'Deciding',
      circle: 'dash',
      mark: <Lightbulb className='size-3.5' strokeWidth={1.75} />,
      chip: (
        <Text
          as='span'
          size='xs'
          leading='none'
          className='inline-flex h-7 items-center gap-1.5 rounded-md border border-success/40 px-2 text-success'
        >
          <CircleCheck className='size-3.5 shrink-0' strokeWidth={1.75} aria-hidden />
          {chip}
        </Text>
      )
    },
    {
      title: 'Defining',
      circle: 'dash',
      mark: <ArrowRight className='size-3.5' strokeWidth={1.75} />
    }
  ]
}

/** One spec, drawn as a small card: its name and a few ruled lines of text under it. */
function SpecSheet({ name }: { name: string }) {
  return (
    <span className='relative flex min-w-0 flex-col gap-1.5 rounded-md border border-ring/25 bg-ring/5 p-2.5'>
      <Text tracking='widest' caps as='span' size='xs' family='mono' tone='accent' leading='none'>
        Spec
      </Text>
      <Text as='span' size='xs' weight='medium' tone='foreground' leading='tight' className='line-clamp-2'>
        {name}
      </Text>
      {/* the ruled lines; dropped on a phone, where the panel must fit the screen */}
      <span aria-hidden='true' className='hidden flex-col gap-1 pt-0.5 sm:flex'>
        <span className='h-px w-full bg-foreground/15' />
        <span className='h-px w-4/5 bg-foreground/15' />
        <span className='h-px w-3/5 bg-foreground/15' />
      </span>
    </span>
  )
}

/** The release's spec docs, the panel's full width: two to a row on a phone, three where the panel is wider. */
function ReleaseDocs({ release, specs, shown }: { release: string; specs: readonly string[]; shown: boolean }) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 transition duration-400 motion-reduce:transition-none',
        shown ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
      )}
    >
      <Text as='span' family='mono' size='xs' tracking='widest' tone='accent' caps>
        {release}
      </Text>
      <div className='grid grid-cols-2 gap-2 sm:grid-cols-3'>
        {specs.map((spec) => (
          <SpecSheet key={spec} name={spec} />
        ))}
      </div>
    </div>
  )
}

const VINAYA_STAGES = [
  {
    tone: TONE.think,
    title: 'Thinking',
    line: 'The plan is drafted, reviewed and approved.'
  },
  {
    tone: TONE.exec,
    title: 'Executing',
    line: 'Each task is built, checked and reviewed until it is ready for you to merge.'
  },
  { tone: TONE.retro, title: 'Retrospecting', line: 'After you merge, the task is closed and archived.' },
  {
    tone: TONE.hot,
    title: 'Self-improving',
    line: 'Vinaya Brain learns and proposes changes.'
  }
] as const

// Who does what (The Vinaya process — definition §14), in the order work meets them.
const ROLES = [
  ['Architect', 'Thinking', 'Sets the milestone and names its tranches', 'Agent'],
  ['Planner', 'Thinking', 'Reads the code first, writes each task as an Issue', 'Agent'],
  ['Operator', 'Executing', 'Starts, watches, resumes and cancels tasks; never plans or rules', 'Agent or person'],
  ['Developer', 'Executing', 'Builds one task in a sandbox, through the controller’s tools', 'Agent'],
  ['Reviewer and Security', 'Executing', 'Judge the change, fresh each round, never talking to each other', 'Agents'],
  ['Archivist and Tranche Archivist', 'Retrospecting', 'Close the task, then the tranche, after merge', 'Agents']
] as const

const DECISIONS = [
  ['Approve the plan', 'Before any task is dispatched'],
  ['Rule at a pause', 'When a task cannot continue safely'],
  ['Ask for review on a hot Issue', 'Per Issue, the Principal’s call'],
  ['Merge', 'Only once every gate is green'],
  ['Adopt an improvement', 'The Improver proposes, the Principal approves']
] as const
const ENTER = 'transition duration-400 ease-out motion-reduce:transition-none'

// "What Vinaya brings" plays in once as it comes up the screen, with the site's own reveals: the eyebrow fades in,
// the title wipes in left to right (WipeReveal, as Home's titles do), the line fades up 300ms later; then the four
// kinds of deploy, 120ms apart, each drawing its coloured rule left to right with its words rising in behind it.
// Under reduced motion everything shows at once.
const CARD_DELAYS = ['delay-0', 'delay-120', 'delay-240', 'delay-360'] as const
const CARD_WORD_DELAYS = ['delay-200', 'delay-320', 'delay-440', 'delay-560'] as const

/** The four ways of work: one section of the harness page, at the anchor `id`. */
export function ShipAllDay({ id, docs, shade = true }: { id?: string; docs?: string; shade?: boolean | number } = {}) {
  const cards = useRef<HTMLUListElement>(null)
  const cardsIn = useSeen(cards, 0.85)
  const rise = (on: boolean) => (on ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0')
  return (
    <section id={id} className={band(shade)}>
      <div className={cn(WRAP, 'flex flex-col gap-8')}>
        <HeadWords
          tag='Vinaya harness'
          title='Ways of work'
          icon='Ways of work'
          line='Ship all day, break nothing. Every deploy, from a hot fix to a whole feature, goes through the same plan, the same gates and the same record.'
          docs={docs}
        />
        <ul ref={cards} className='m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-4'>
          {DEPLOYS.map((deploy, i) => (
            <li key={deploy.name} className='flex'>
              <NextLink
                href={docsFor(deploy.docs) ?? '/docs/process'}
                variant='unstyled'
                className='flex w-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              >
                <Card variant='hover' className='relative flex w-full flex-col gap-4 overflow-hidden p-5'>
                  <span
                    aria-hidden='true'
                    className={cn(
                      'absolute inset-x-0 top-0 h-0.5 origin-left transition-transform duration-600 ease-out motion-reduce:transition-none',
                      deploy.bar,
                      CARD_DELAYS[i],
                      'motion-reduce:delay-0',
                      cardsIn ? 'scale-x-100' : 'scale-x-0'
                    )}
                  />
                  <span
                    className={cn(
                      'flex flex-col gap-4',
                      ENTER,
                      CARD_WORD_DELAYS[i],
                      'motion-reduce:delay-0',
                      rise(cardsIn)
                    )}
                  >
                    <NamedIcon name={deploy.name} size='heading' />
                    <span className='flex flex-col gap-2'>
                      <Text tracking='tight' as='span' size='lg' leading='tight'>
                        {deploy.name}
                      </Text>
                      <Text as='span' size='md' tone='muted' leading='normal'>
                        {deploy.line}
                      </Text>
                    </span>
                  </span>
                </Card>
              </NextLink>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

// The two panels' own titles, large enough to read from across the room.
// The track's pieces at every width: a panel is a phone's width (sized to the column from `sm` up), a gap is wide
// enough for its label and line.
const PANEL_W = 'w-72 shrink-0 sm:w-96 lg:w-112'
const GAP_W = 'w-44 shrink-0 lg:w-56'

/** The product panel, outside Vinaya, in the ring; its steps light as `progress` runs. */
export function ProductPanel({ release, progress }: { release: keyof typeof RELEASES; progress?: number }) {
  return (
    <div className='flex flex-1 flex-col gap-3'>
      <div className='flex flex-1 flex-col gap-4 rounded-xl border border-dashed border-ring/40 bg-card p-5'>
        <Heading level={3} weight='medium' variant='subtitle' tone='accent' className='flex items-center gap-2.5'>
          Product
          <BrandIcon brand='linear' className='size-4' />
          <BrandIcon brand='jira' className='size-4' />
        </Heading>
        <ProcessSteps steps={productSteps(RELEASES[release])} progress={progress} />
        {/* lit with Defining, the last step: ProcessSteps lights it as its fill reaches the end */}
        <ReleaseDocs
          release={RELEASES[release].release}
          specs={RELEASES[release].specs}
          shown={progress === undefined || progress >= 0.86}
        />
      </div>
    </div>
  )
}

/** Vinaya's panel, headed by the Vinaya logo: dimmed until reached, then its frame turns ink and its four steps light
 * one by one. */
export function VinayaPanel({
  lit,
  progress,
  logoUrl,
  stages
}: {
  lit: boolean
  progress?: number
  logoUrl: string | null
  stages: number
}) {
  return (
    // its name centred over it, the card only as tall as its steps, both centred on the track: the card never
    // stretches to the product panels beside it
    <div className='flex flex-1 flex-col justify-center gap-3'>
      <Heading
        level={3}
        weight='medium'
        variant='subtitle'
        tone={lit ? 'foreground' : 'muted'}
        className='flex items-center justify-center gap-2.5 transition-colors duration-300 motion-reduce:transition-none'
      >
        <Logo dark={logoUrl ?? undefined} alt='Vinaya' size='h-5' />
        Shipping
      </Heading>
      <div
        className={cn(
          'flex flex-col rounded-xl border bg-card p-5 transition-colors duration-300 motion-reduce:transition-none',
          lit ? 'border-foreground/30' : 'border-border'
        )}
      >
        <ProcessSteps
          steps={VINAYA_STAGES.slice(0, stages).map((stage, index) => ({ ...stage, circle: 'tone', mark: index + 1 }))}
          progress={progress}
        />
      </div>
    </div>
  )
}

/** True on a phone (below Tailwind's `sm`, 40rem): there the track runs down the screen instead of across it. */
function useVerticalTrack() {
  const [vertical, setVertical] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 39.99rem)')
    const update = () => setVertical(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return vertical
}

/**
 * Where the track stands, along its own direction (across, or down when `vertical`): the panels' centres in the track
 * (`data-panel`), the first panel's length, the pin's length and the column's leading edge (`ruler`, a WRAP inside
 * the pin), all in the track's own unzoomed pixels. Re-measured on every resize.
 */
function useTrackGeometry(
  track: RefObject<HTMLDivElement | null>,
  ruler: RefObject<HTMLDivElement | null>,
  vertical: boolean
) {
  const [geo, setGeo] = useState({ centers: [0, 0, 0], lengths: [0, 0, 0], panel: 0, view: 0, pad: 0, rem: 16 })
  useEffect(() => {
    const el = track.current
    const block = el?.parentElement
    const pin = block?.parentElement
    if (!el || !block || !pin) return
    const measure = () => {
      const zoom = Number.parseFloat(getComputedStyle(block).zoom) || 1
      const panels = [...el.querySelectorAll<HTMLElement>(':scope > [data-panel]')]
      const pinLeft = pin.getBoundingClientRect().left
      setGeo(
        vertical
          ? {
              centers: panels.map((panel) => panel.offsetTop + panel.offsetHeight / 2),
              lengths: panels.map((panel) => panel.offsetHeight),
              panel: panels[0]?.offsetHeight ?? 0,
              view: pin.clientHeight,
              rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
              pad: 0
            }
          : {
              centers: panels.map((panel) => panel.offsetLeft + panel.offsetWidth / 2),
              lengths: panels.map((panel) => panel.offsetWidth),
              panel: panels[0]?.offsetWidth ?? 0,
              view: pin.clientWidth / zoom,
              rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
              pad: ruler.current ? (ruler.current.getBoundingClientRect().left - pinLeft) / zoom : 0
            }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pin)
    observer.observe(el)
    return () => observer.disconnect()
  }, [track, ruler, vertical])
  return geo
}

// "From product to production" as one horizontal track at every width, pinned for 4.5 screens, read like a camera
// that only ever frames one thing: Product → "Starting" → Vinaya → "Proposing" → the next Product. Each gap is wider
// than the room beside a centred panel, so a panel always stands alone on screen, and between panels the camera
// follows the line's tip as it draws until it meets the next panel. The intro sits above the pin. Scroll order:
//   0.00–0.10 the first Product, alone: its steps light (Deciding, its chip, Defining and the docs)
//   0.12–0.30 "Starting" draws out of it and the camera follows the tip to Vinaya; Vinaya's frame lights on arrival
//   0.30–0.58 Vinaya, alone: its four steps light one by one
//   0.62–0.80 only then "Proposing" draws and the camera follows it to the next Product
//   0.80–0.95 the next Product, alone: Deciding, its chip, then Defining and its three docs
// Scrolling back reverses it all. On a phone the same track runs down the screen: the panels stack, the pipes run down
// and the fabric lies across them, and the camera moves down. The block is fitted to the pin's height across; under
// reduced motion the panels stack, finished, joined by their labels.
/** Product on one side, Vinaya on the other, and the line that crosses between them. `stages` is how many of
 * Vinaya's stages its panel lists: all four here, the workflow's three where the page counts learning as the Brain's. */
export function TwoWorlds({
  logoUrl,
  stages = VINAYA_STAGES.length,
  id,
  docs,
  shade = false,
  inside,
  words
}: {
  logoUrl: string | null
  stages?: number
  id?: string
  /** What Shipping holds, opened: with it, the camera goes into the Vinaya box once its first stage lights, plays
   * `frames` frames of `draw` across the screen, and comes back out. Across only; a phone keeps the plain track. */
  inside?: { frames: number; draw: (frame: number) => ReactNode }
  /** The section's own words, in place of the Life cycle's: a page that shows it under another name. */
  words?: { tag: string; title: string; icon?: string; line?: string; center?: boolean }
  /** The section's fill (`surface` in PageHead.tsx): the page's own background unless a page picks another. */
  shade?: boolean | number
  /** The docs page its head links to, at the end of its line. */
  docs?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const reduced = useReducedMotion()
  const block = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const startingLine = useRef<CrossingHandle>(null)
  const proposingLine = useRef<CrossingHandle>(null)
  const glow = useRef<HTMLDivElement>(null)
  const opened = useRef<HTMLDivElement>(null)
  const lead = useRef<HTMLDivElement>(null)
  // the scale Shipping opened was last drawn at, so what it holds is measured at its own size
  const scaled = useRef(1)
  // the tallest Shipping opened has been, at its own size, for the screen height it was measured in
  const reach = useRef({ tall: 0, view: 0 })
  const vertical = useVerticalTrack()
  const zooms = Boolean(inside)
  // With the workflow's three stages on show, the way back to product is named for who proposes: the Brain.
  const proposing = stages === 3 ? 'Vinaya Brain proposes' : 'Proposing'
  useFitToPin(block, !reduced && !vertical)
  const geo = useTrackGeometry(track, ruler, vertical)
  // The panels' own steps re-render, but only while a panel is alone on screen: their values never change while the
  // camera moves between panels.
  const [panels, setPanels] = useState({ first: 0, vinayaLit: false, vinaya: 0, next: 0 })
  const [insideFrame, setInsideFrame] = useState(-1)

  // Every frame of scroll, without a React render: the camera (the track's position), the two lines' energy and labels.
  const frame = useCallback(
    (scroll: number) => {
      // With Shipping opened, the scroll has a stretch of its own in the middle: the life cycle runs to Vinaya's first
      // stage, holds there while the camera goes in, the agents run and the camera comes out, then runs on.
      const { p, zoom, through } = zooms ? openTimeline(scroll) : { p: scroll, zoom: 0, through: 0 }
      // Only the Shipping box goes in: it grows and gives way to Shipping opened, while everything around it (the
      // fabric walls, the lines, the glow) stays exactly as the life cycle draws it.
      if (zooms) {
        // The camera goes into the Shipping box: it grows and gives way to Shipping opened, which grows in out of it,
        // while everything around it (the fabric walls, the lines, the glow) stays as the life cycle draws it. Nothing
        // moves up or down: the section's head only fades where it stands, and comes back on the way out
        const box = track.current?.querySelectorAll<HTMLElement>(':scope > [data-panel]')[1]
        if (box) {
          box.style.opacity = String(1 - Math.min(1, zoom * 2))
          box.style.transform = zoom > 0 ? `scale(${1 + zoom * 0.5})` : ''
        }
        if (lead.current) lead.current.style.opacity = zoom > 0 ? String(1 - Math.min(1, zoom / 0.3)) : ''
        // the lines' words step aside while Shipping is open
        track.current?.toggleAttribute('data-opened', zoom > 0.25)
        if (opened.current) {
          opened.current.style.opacity = String(Math.max(0, (zoom - 0.3) / 0.7))
          const room = opened.current.getBoundingClientRect()
          // drawn smaller when the screen is shorter than what it holds: measured at its own size (the scale it was
          // drawn at taken off), and at the most it has held, so it is sized once for its tallest card and stays that
          // size instead of growing and shrinking with every card; a new screen size starts again
          const shown = opened.current.firstElementChild?.firstElementChild?.getBoundingClientRect()
          const tall = shown ? shown.height / scaled.current : 0
          const most = reach.current.view === room.height ? reach.current.tall : 0
          reach.current = { tall: Math.max(most, tall), view: room.height }
          const fit = reach.current.tall > 0 ? Math.max(0.5, Math.min(1, (room.height - 32) / reach.current.tall)) : 1
          scaled.current = (0.6 + 0.4 * zoom) * fit
          opened.current.style.transform = `scale(${scaled.current})`
          opened.current.style.visibility = zoom > 0.001 ? 'visible' : 'hidden'
        }
      }
      if (inside) {
        const at = zoom > 0 ? Math.min(inside.frames - 1, Math.floor(through * inside.frames)) : -1
        setInsideFrame((previous) => (previous === at ? previous : at))
      }
      const starting = easeInOutQuad(progressBetween(p, 0.12, 0.3))
      const proposing = easeInOutQuad(progressBetween(p, 0.62, 0.8))
      // The camera: centred on a panel while it plays, and between panels moving with the line's tip, which runs from
      // the panel's edge to the next one's as the line draws, so the camera reaches the next panel as the line does.
      const [c0 = 0, c1 = 0, c2 = 0] = geo.centers
      const shift = geo.view / 2 - (c0 + (c1 - c0) * starting + (c2 - c1) * proposing)
      if (track.current) track.current.style.transform = vertical ? `translateY(${shift}px)` : `translateX(${shift}px)`
      // The aurora strip behind the scene travels with the camera, one screen of it per panel: the first Product's
      // light, then Vinaya's as the camera crosses to it, then the next Product's on the way back out.
      if (glow.current) {
        const at = ((starting + proposing) / 2) * (200 / 3)
        glow.current.style.transform = vertical ? `translateY(-${at}%)` : `translateX(-${at}%)`
      }
      startingLine.current?.setDraw(starting)
      proposingLine.current?.setDraw(proposing)
      const next = {
        first: progressBetween(p, 0, 0.1),
        vinayaLit: starting >= 1,
        vinaya: progressBetween(p, 0.3, 0.58),
        next: progressBetween(p, 0.8, 0.95)
      }
      setPanels((previous) =>
        previous.first === next.first &&
        previous.vinayaLit === next.vinayaLit &&
        previous.vinaya === next.vinaya &&
        previous.next === next.next
          ? previous
          : next
      )
    },
    [geo, vertical, zooms, inside]
  )
  usePinnedFrames(ref, frame, !reduced)

  // Across, the section's words stay at the top of the pinned screen, so the heading and the animation are seen together;
  // down a phone, where the screen is too short for both, they scroll away first.
  const intro = (
    <div className={cn(WRAP, 'pt-8')}>
      <HeadWords
        tag={words?.tag ?? 'Vinaya harness'}
        title={words?.title ?? 'Life cycle'}
        icon={words?.icon ?? 'Life cycle'}
        center={words?.center}
        line={
          words?.line ??
          `Your team decides what to build. Vinaya takes it to merge in ${stages === 3 ? 'three' : 'four'} stages, and writes every one to the Log.`
        }
        docs={docs}
      />
    </div>
  )

  if (reduced) {
    const join = (label: string) => (
      <div aria-hidden='true' className='flex items-center gap-3 py-3 text-lg'>
        <ArrowDown className='size-5' strokeWidth={1.75} />
        {label}
      </div>
    )
    return (
      <section id={id} className={cn('scroll-mt-14', surface(shade))}>
        {intro}
        <div className={cn(WRAP, 'flex max-w-2xl flex-col pt-12 pb-21 sm:pb-37')}>
          <ProductPanel release='first' />
          {join('Starting')}
          <VinayaPanel lit logoUrl={logoUrl} stages={stages} />
          {join(proposing)}
          <ProductPanel release='next' />
        </div>
      </section>
    )
  }

  // A gap leaves at least a margin of empty screen beside a centred panel, so its neighbours stay out of frame, and
  // is never shorter than half a panel, so its label has room. Down a phone, panels differ in height: the gap is
  // most of a screen, so the next panel stays below until the line reaches it.
  // Each fabric wall is a fixed object on the track, standing on the seam between two screens: with the panel before it
  // centred the seam is the screen's far side, with the panel after it centred the near side. The lines meet the wall
  // exactly there, and only the wall past the seam, on Vinaya's side, is drawn, so it slides in as soon as the track
  // moves and stands whole against the Vinaya screen's border. A gap is the room left beside the two panels on one
  // screen. It never fades: it scrolls with the track. (On a phone a panel can fill the screen; the gap keeps a minimum.)
  const [l0 = 0, l1 = 0, l2 = 0] = geo.lengths
  const seam = (before: number, after: number) => {
    // Down a phone the panels fill the screen, so the gap is most of a screen with the wall in its middle.
    if (vertical) return { length: geo.view * 0.6, wall: 0.5 }
    const length = Math.max(geo.view * (vertical ? 0.4 : 0.25), geo.view - (before + after) / 2)
    return { length, wall: Math.min(1, Math.max(0, (geo.view / 2 - before / 2) / length)) }
  }
  const startingGap = seam(l0, l1)
  const proposingGap = seam(l1, l2)

  return (
    <section ref={ref} id={id} className={cn('relative scroll-mt-14', surface(shade))}>
      {/* down a phone the words scroll away like any text, and the pinned screen is the animation alone */}
      {vertical && intro}
      <div className={cn('relative', zooms ? 'h-[900vh]' : 'h-[450vh]')}>
        {/* One pinned screen in two rows: the section's words, then the room left under them, where the track is
            centred and, when the room is short, drawn smaller to fit. The two never share space. */}
        <div className='sticky top-0 isolate flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden'>
          {/* the air behind the whole scene: a strip three screens long that the camera crosses, one screen to a panel,
              each with an aura in the landing page's section colours and places (AuraGlow.tsx), and a few motes */}
          <div aria-hidden='true' className='pointer-events-none absolute inset-0 -z-10'>
            <div
              ref={glow}
              className={cn('absolute top-0 left-0 flex', vertical ? 'h-[300%] w-full flex-col' : 'h-full w-[300%]')}
            >
              {LIFE_CYCLE_TONES.map((tone, i) => (
                <div key={tone} className='relative isolate flex-1'>
                  <AuraGlow at={LIFE_CYCLE_PLACES[i] ?? 'middle'} tone={tone} />
                </div>
              ))}
            </div>
          </div>
          <DriftingMotes />
          {!vertical && (
            <div ref={lead} className='shrink-0 overflow-hidden'>
              {intro}
            </div>
          )}
          <div className='relative flex min-h-0 flex-1 items-center overflow-hidden'>
            <div aria-hidden='true' className={cn(WRAP, 'pointer-events-none absolute inset-x-0 top-0')}>
              <div ref={ruler} />
            </div>
            <div ref={block} className={vertical ? 'absolute inset-x-0 top-0' : 'w-full'}>
              <div
                ref={track}
                className={
                  vertical
                    ? cn(WRAP, 'relative flex flex-col')
                    : 'relative flex w-max items-stretch data-opened:[&_[data-crossing-label]]:invisible'
                }
              >
                <div data-panel='' className={cn(!vertical && PANEL_W, 'flex flex-col')}>
                  <ProductPanel release='first' progress={panels.first} />
                </div>
                <EnergyCrossing
                  ref={startingLine}
                  label='Starting'
                  length={startingGap.length}
                  wall={startingGap.wall}
                  into
                  vertical={vertical}
                  className={vertical ? undefined : GAP_W}
                />
                <div data-panel='' className={cn(!vertical && PANEL_W, 'flex flex-col')}>
                  <VinayaPanel lit={panels.vinayaLit} progress={panels.vinaya} logoUrl={logoUrl} stages={stages} />
                </div>
                <EnergyCrossing
                  ref={proposingLine}
                  label={proposing}
                  length={proposingGap.length}
                  wall={proposingGap.wall}
                  into={false}
                  vertical={vertical}
                  className={vertical ? undefined : GAP_W}
                />
                <div data-panel='' className={cn(!vertical && PANEL_W, 'flex flex-col')}>
                  <ProductPanel release='next' progress={panels.next} />
                </div>
              </div>
            </div>
          </div>
          {/* Shipping, opened: it grows out of the Shipping box as the camera goes in, centred on the pinned screen */}
          {zooms && inside && (
            <div
              ref={opened}
              aria-hidden={insideFrame < 0}
              className='invisible absolute inset-0 flex origin-center items-center opacity-0'
            >
              <div className={cn(WRAP, 'flex w-full justify-center')}>
                {insideFrame >= 0 && inside.draw(insideFrame)}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

/** The scroll of a life cycle with Shipping opened, mapped onto the plain one (`p`), the camera's way in and out
 * (`zoom`, 0 outside to 1 inside) and how far through Shipping's frames it is (`through`). */
function openTimeline(scroll: number): { p: number; zoom: number; through: number } {
  // The section is twice the plain one's height: the plain life cycle at its own pace (half the scroll in all), with
  // the other half, Shipping opened, put in where Vinaya's first stage is lit.
  const HOLD_AT = 0.37
  const before = HOLD_AT / 2
  const after = before + 0.5
  const ease = 0.06
  if (scroll < before) return { p: scroll * 2, zoom: 0, through: 0 }
  if (scroll >= after) return { p: HOLD_AT + (scroll - after) * 2, zoom: 0, through: 1 }
  const into = scroll - before
  if (into < ease) return { p: HOLD_AT, zoom: easeInOutQuad(into / ease), through: 0 }
  if (into > 0.5 - ease) return { p: HOLD_AT, zoom: easeInOutQuad((0.5 - into) / ease), through: 1 }
  return { p: HOLD_AT, zoom: 1, through: (into - ease) / (0.5 - ease * 2) }
}

/** The Life cycle's glows, one to a panel: the landing page's first three section colours, in its order. */
const LIFE_CYCLE_TONES = ['text-chart-5', 'text-ring', 'text-success'] as const
/** and where each sits on its screen, as the landing page's glows drift from the left edge to the right one */
const LIFE_CYCLE_PLACES = ['left', 'middle', 'right'] as const

/** Who does what: one section of the harness page, at the anchor `id`. */
export function Roles({ id, docs, shade = true }: { id?: string; docs?: string; shade?: boolean | number } = {}) {
  return (
    <section id={id} className={band(shade)}>
      <div className={cn(WRAP, 'flex flex-col gap-8')}>
        <HeadWords
          tag='Vinaya harness'
          title='Agents'
          icon='Agents'
          line='Who does what. Agents do the work, each with only the tools its role needs. A person holds the decisions.'
          docs={docs}
        />
        <ul className='m-0 list-none border-t border-border/50 p-0'>
          {ROLES.map(([role, stage, does, who]) => (
            <li
              key={role}
              className='grid grid-cols-[minmax(0,1fr)] gap-y-1 border-b border-border/50 py-2.5 sm:grid-cols-[minmax(0,4fr)_minmax(0,7fr)_11rem] sm:items-baseline sm:gap-x-8'
            >
              <span className='flex items-center gap-3'>
                <NamedIcon name={role.split(' ')[0] ?? role} size='row' />
                <span className='flex flex-col gap-1'>
                  <Text tracking='tight' as='span' size='lg' leading='snug'>
                    {role}
                  </Text>
                  <Text as='span' variant='eyebrow' tone='muted'>
                    {stage}
                  </Text>
                </span>
              </span>
              <Text as='span' size='md' tone='muted' leading='normal'>
                {does}
              </Text>
              <Text as='span' variant='eyebrow' tone='muted' className='sm:text-right'>
                {who}
              </Text>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/** The five decisions that stay with a person: the section after the agents, on the page's own shade. */
export function Principal({ docs, shade = false }: { docs?: string; shade?: boolean | number } = {}) {
  return (
    <section className={band(shade)}>
      <div className={cn(WRAP, 'flex flex-col gap-8')}>
        <HeadWords
          tag='Vinaya harness'
          title='The Principal'
          line='Five decisions stay with a person. Any engineer can hold the seat, and every decision is written to the Log under their name.'
          docs={docs}
        />
        <ul className='m-0 list-none border-t border-border/50 p-0'>
          {DECISIONS.map(([what, when]) => (
            <li
              key={what}
              className='grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 border-b border-border/50 py-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]'
            >
              <Text as='span' size='md' tone='accent' leading='snug' aria-hidden='true' className='w-6'>
                ☞
              </Text>
              <Text tracking='tight' as='span' size='lg' leading='snug'>
                {what}
              </Text>
              <Text as='span' size='md' tone='muted' leading='normal' className='col-start-2 sm:col-start-auto'>
                {when}
              </Text>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
