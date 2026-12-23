'use client'

import { surface } from '../../_components/section-fill'
import { ArrowDown, ArrowUpRight, FileText } from 'lucide-react'
import {
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react'
import { BrandIcon } from '@/process/components/BrandIcon'
import type { Tone } from '@/process/types'
import {
  easeInOutQuad,
  progressBetween,
  cn,
  FadeSwap,
  Frame,
  FrameSurface,
  Heading,
  NextLink,
  ShowcaseHeading,
  Text
} from '@vinaya/ui'
import { useInView } from 'motion/react'
import { useReducedMotion } from '../../_components/landing/LandingInteractions'
import { AuraGlow } from '../../_components/AuraGlow'
import { DriftingMotes } from './DriftingMotes'
import { type CrossingHandle, EnergyCrossing } from './EnergyCrossing'
import { ProcessSteps } from './ProcessSteps'
import { ShippingStages } from './ShippingStages'
import { WRAP } from './process-styles'
import { useFitToPin, usePinnedFrames } from './use-pinned-progress'

// The Life cycle: product beside Vinaya, the stages between them, and the lines that cross from one to the other, as
// one scroll-driven scene, under the showcase's section heading.

// This page draws its stages in one ink, the way Home draws its steps: every stage uses the `log` tone, the theme's
// `primary` (near black in light, near white in dark). The only other colours are meaningful ones: the theme's `ring`
// (orange) where a person decides, product included, and `success` / `destructive` for checks that passed or caught
// something. The diagrams keep their own stage palette.
const TONE = { think: 'log', exec: 'log', retro: 'log', hot: 'log' } as const satisfies Record<string, Tone>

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

type SpecName = (typeof RELEASES)[keyof typeof RELEASES]['specs'][number]

const SPEC_SUMMARIES: Record<SpecName, string> = {
  Ledger: 'Record each confirmed charge.',
  Refunds: 'Refund the full original charge.',
  'Mobile pay': 'Support Apple Pay and Google Pay.',
  'Charge once': 'Retries must never charge twice.',
  'Fraud checks': 'Hold risky payments for review.',
  'Web checkout': 'Keep checkout on one page.',
  'Partial refunds': 'Refund part of a charge.',
  'Ledger exports': 'Export ledger entries as CSV.',
  'Mobile pay retries': 'Resume a failed wallet payment.',
  'Refund webhooks': 'Notify merchants when a refund clears.',
  'Fraud rules': 'Set review thresholds by market.'
}

/** One spec doc, drawn as a page: a folded top corner, its title and summary, then faint lines of body text. */
/** How long each spec doc takes to be written in, in ms: one after another, fast. */
const SPEC_WRITE_MS = 140

function SpecSheet({ name, written = true }: { name: SpecName; written?: boolean }) {
  return (
    <li
      className={cn(
        'relative flex min-w-0 flex-col gap-1 rounded-lg bg-background p-2.5 [clip-path:polygon(0_0,calc(100%-1rem)_0,100%_1rem,100%_100%,0_100%)]',
        // written in: it drops into place as the next page of the definition, its body lines drawn after it
        'transition-[opacity,translate] duration-200 ease-out motion-reduce:transition-none',
        written ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0'
      )}
    >
      {/* the page's folded corner */}
      <span aria-hidden className='absolute top-0 right-0 size-4 rounded-bl-sm bg-muted' />
      {/* three to a row: the icon above the name, so a long name wraps instead of being cut */}
      <FileText aria-hidden className='size-3.5 shrink-0 text-ring' strokeWidth={1.5} />
      <Text as='span' size='sm' weight='semibold' tone='foreground' leading='tight'>
        {name}
      </Text>
      <Text as='p' size='xs' tone='muted' className='m-0'>
        {SPEC_SUMMARIES[name]}
      </Text>
      {/* the rest of the page: lines of text too small to read */}
      <span aria-hidden className='mt-auto flex flex-col gap-1 pt-1'>
        {['w-full delay-100', 'w-4/5 delay-150', 'w-3/5 delay-200'].map((line) => (
          // each line typed out after the title, left to right
          <span
            key={line}
            className={cn(
              'h-1 origin-left rounded-full bg-muted transition-transform duration-300 ease-out motion-reduce:transition-none',
              line,
              written ? 'scale-x-100' : 'scale-x-0'
            )}
          />
        ))}
      </span>
    </li>
  )
}

const VINAYA_STAGES = [
  { tone: TONE.think, title: 'You approve a plan' },
  { tone: TONE.exec, title: 'Built, reviewed, merged' },
  { tone: TONE.hot, title: 'The Brain learns' }
] as const

// The two panels' own titles, large enough to read from across the room.
// The track's pieces at every width: a panel is a phone's width (sized to the column from `sm` up), a gap is wide
// enough for its label and line.
const PANEL_W = 'w-72 shrink-0 sm:w-96 lg:w-112'
const GAP_W = 'w-44 shrink-0 lg:w-56'
// Shipping with its agents' flow beside its stages: wider, for the two side by side
const WIDE_PANEL_W = 'w-72 shrink-0 sm:w-[40rem] lg:w-[50rem]'

export function ProductPanel({ release, progress }: { release: keyof typeof RELEASES; progress?: number }) {
  const definition = RELEASES[release]
  // the docs are written in, one after another, the moment the card is on screen, whatever the scroll; `progress` is
  // kept for the callers that drive the panels by scroll
  void progress
  const place = useRef<HTMLUListElement>(null)
  const near = useInView(place, { once: true, amount: 0.3 })
  const reduced = useReducedMotion()
  const [written, setWritten] = useState(0)
  useEffect(() => {
    if (reduced) {
      setWritten(definition.specs.length)
      return
    }
    if (!near) return
    let count = 0
    const id = window.setInterval(() => {
      count += 1
      setWritten(count)
      if (count >= definition.specs.length) window.clearInterval(id)
    }, SPEC_WRITE_MS)
    return () => window.clearInterval(id)
  }, [near, reduced, definition.specs.length])
  return (
    <Frame className='flex flex-1 flex-col'>
      <FrameSurface className='flex flex-1 flex-col gap-3 p-4'>
        <div className='flex items-center justify-between gap-4'>
          <Heading level={3} weight='medium' variant='subtitle'>
            Product
          </Heading>
          <span role='img' aria-label='Linear and Jira' className='flex items-center gap-2 text-ring'>
            <BrandIcon brand='linear' className='size-4' />
            <BrandIcon brand='jira' className='size-4' />
          </span>
        </div>
        <div className='flex flex-col gap-1'>
          <Text as='span' variant='eyebrow' tone='accent'>
            Definition
          </Text>
          <Heading level={4} variant='subtitle' weight='semibold'>
            {definition.release}
          </Heading>
          <Text as='p' size='xs' tone='success' className='m-0 mt-1'>
            {definition.chip}
          </Text>
        </div>
        {/* the spec docs: pages laid straight on the surface, no second band */}
        <div>
          <ul
            ref={place}
            aria-label='Specification documents'
            className='m-0 grid list-none grid-cols-2 gap-1.5 p-0 sm:grid-cols-3'
          >
            {definition.specs.map((spec, i) => (
              <SpecSheet key={spec} name={spec} written={i < written} />
            ))}
          </ul>
        </div>
      </FrameSurface>
    </Frame>
  )
}

function LandingWorkflow({ progress, stages }: { progress?: number; stages: number }) {
  const names = VINAYA_STAGES.slice(0, stages)
  return (
    <ShippingStages
      progress={progress}
      names={names}
      steps={
        <ProcessSteps
          steps={names.map((stage, index) => ({ ...stage, circle: 'tone', mark: index + 1 }))}
          progress={progress}
        />
      }
    />
  )
}

type MiddleHandle = { setProgress: (progress: number) => void }

/** Vinaya's panel on the track, holding its own scroll progress, so a scroll step re-renders this panel and nothing
 * else of the section. */
function MiddlePanel({
  ref,
  render,
  stages
}: {
  ref: Ref<MiddleHandle>
  render?: (progress?: number) => ReactNode
  stages: number
}) {
  const [progress, setProgress] = useState(0)
  useImperativeHandle(ref, () => ({ setProgress }), [])
  return render ? render(progress) : <LandingWorkflow progress={progress} stages={stages} />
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

// "From product to production" as one horizontal track at every width, pinned for 3.4 screens, read like a camera
// that only ever frames one thing: Product → "Starting" → Vinaya → "Proposing" → the next Product. Each gap is wider
// than the room beside a centred panel, so a panel always stands alone on screen, and between panels the camera
// follows the line's tip as it draws until it meets the next panel. The intro sits above the pin. A Product panel
// writes its docs in by time, the moment it is on screen, so the scroll spends only a short beat on each Product and
// keeps Vinaya's stages at the same length they always had. Scroll order:
//   0.00–0.07 the first Product, alone, its docs already written in as the section arrived
//   0.07–0.27 "Starting" draws out of it and the camera follows the tip to Vinaya; Vinaya's frame lights on arrival
//   0.27–0.68 Vinaya, alone: its steps light one by one
//   0.71–0.91 then "Proposing" draws and the camera follows it to the next Product
//   0.91–1.00 the next Product, alone, writing in its docs
// Scrolling back reverses it all. On a phone the same track runs down the screen: the panels stack, the pipes run down
// and the fabric lies across them, and the camera moves down. The block is fitted to the pin's height across; under
// reduced motion the panels stack, finished, joined by their labels.
/** Product on one side, Vinaya on the other, and the line that crosses between them. `stages` is how many of
 * Vinaya's stages its panel lists: all four here, the workflow's three where the page counts learning as the Brain's. */
export function TwoWorlds({
  stages = VINAYA_STAGES.length,
  id,
  docs,
  docsLabel = 'Read the docs',
  shade = false,
  fadeToSky = false,
  renderMiddle,
  words,
  captions
}: {
  stages?: number
  /** One plain sentence for each part of the animation (the first panel, Vinaya, the next panel), shown under the
   * title in place of the fixed line while that part is on screen. */
  captions?: readonly [string, string, string]
  id?: string
  /** Renders the middle panel with normalized scroll progress, or undefined for the static layout. */
  renderMiddle?: (progress?: number) => ReactNode
  /** The section's own words, in place of the Life cycle's: a page that shows it under another name. */
  words?: { title: string; line?: string }
  /** The section's fill (`surface` in section-fill.ts): the page's own background unless a page picks another. */
  shade?: boolean | number
  /** Fade the backdrop at the bottom where the next section shares the landing's sky. */
  fadeToSky?: boolean
  /** The docs page its head links to, at the end of its line. */
  docs?: string
  /** The words of that link, when it is not the docs. */
  docsLabel?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const reduced = useReducedMotion()
  const block = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const startingLine = useRef<CrossingHandle>(null)
  const proposingLine = useRef<CrossingHandle>(null)
  const glow = useRef<HTMLDivElement>(null)
  const vertical = useVerticalTrack()
  useFitToPin(block, !reduced && !vertical)
  const geo = useTrackGeometry(track, ruler, vertical)
  // Vinaya's own steps re-render its panel alone (MiddlePanel), never the whole track with its lines and walls.
  const middle = useRef<MiddleHandle>(null)
  // Which part of the animation is on screen, for its caption: each part owns the scroll up to halfway along the line
  // that leaves it.
  const [part, setPart] = useState(0)

  // Every frame of scroll, without a React render: the camera (the track's position), the two lines' energy and labels.
  const frame = useCallback(
    (p: number) => {
      const starting = easeInOutQuad(progressBetween(p, 0.07, 0.27))
      const proposing = easeInOutQuad(progressBetween(p, 0.71, 0.91))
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
      middle.current?.setProgress(progressBetween(p, 0.27, 0.68))
      setPart(p < 0.17 ? 0 : p < 0.81 ? 1 : 2)
    },
    [geo, vertical]
  )
  usePinnedFrames(ref, frame, !reduced)

  // Across, the section's words stay at the top of the pinned screen, so the heading and the animation are seen together;
  // down a phone, where the screen is too short for both, they scroll away first. The words are the showcase's section
  // heading, with the docs link, when there is one, under the line.
  const line =
    words?.line ??
    `Your team decides what to build. Vinaya takes it to merged code in ${stages === 3 ? 'three' : 'four'} stages, each one written to the Log.`
  const caption = captions && !reduced && (
    <FadeSwap swapKey={part} className='mt-4 text-center lg:mt-6'>
      <Heading level={3} weight='normal' variant='title' tone='muted' className='m-0'>
        {captions[part]}
      </Heading>
    </FadeSwap>
  )
  const intro = (
    <div className={cn(WRAP, 'pt-6')}>
      <ShowcaseHeading
        id={`${id ?? 'life-cycle'}-title`}
        title={words?.title ?? 'Life cycle'}
        line={
          caption ? undefined : docs ? (
            <>
              {line}{' '}
              <NextLink href={docs} variant='nav' className='inline-flex min-h-11 items-center gap-1.5'>
                {docsLabel} <ArrowUpRight aria-hidden className='size-3.5' />
              </NextLink>
            </>
          ) : (
            line
          )
        }
      />
      {caption}
    </div>
  )

  const bottomFade = 'mask-b-from-[calc(100%-10rem)] mask-b-to-100%'
  const sectionFill = fadeToSky ? 'relative isolate' : surface(shade)
  const backdrop = fadeToSky && (
    <div aria-hidden='true' className={cn('pointer-events-none absolute inset-0 -z-10', surface(shade), bottomFade)} />
  )

  if (reduced) {
    const arrow = <ArrowDown aria-hidden className='my-3 size-5 self-center' strokeWidth={1.75} />
    return (
      <section id={id} className={cn('scroll-mt-14', sectionFill)}>
        {backdrop}
        {intro}
        <div className={cn(WRAP, 'flex max-w-2xl flex-col pt-12 pb-21 sm:pb-37')}>
          <ProductPanel release='first' />
          {arrow}
          {renderMiddle ? renderMiddle() : <LandingWorkflow stages={stages} />}
          {arrow}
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
    <section ref={ref} id={id} className={cn('relative scroll-mt-14', sectionFill)}>
      {backdrop}
      {/* down a phone the words scroll away like any text, and the pinned screen is the animation alone */}
      {vertical && intro}
      <div className='relative h-[340vh]'>
        {/* An overlaid header has no space reserved in the scroll container. */}
        <div className='sticky top-0 isolate flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden group-data-[overlay-header]/site-scroll:top-14'>
          {/* the air behind the whole scene: a strip three screens long that the camera crosses, one screen to a panel,
              each with an aura in the landing page's section colours and places (AuraGlow.tsx), and a few motes */}
          <div aria-hidden='true' className={cn('pointer-events-none absolute inset-0 -z-10', fadeToSky && bottomFade)}>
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
          <DriftingMotes className={fadeToSky ? bottomFade : undefined} />
          {!vertical && <div className='shrink-0'>{intro}</div>}
          <div className='relative flex min-h-0 flex-1 items-center overflow-hidden'>
            <div aria-hidden='true' className={cn(WRAP, 'pointer-events-none absolute inset-x-0 top-0')}>
              <div ref={ruler} />
            </div>
            <div ref={block} className={vertical ? 'absolute inset-x-0 top-0' : 'w-full'}>
              <div
                ref={track}
                className={vertical ? cn(WRAP, 'relative flex flex-col') : 'relative flex w-max items-center'}
              >
                <div data-panel='' className={cn(!vertical && PANEL_W, 'flex flex-col')}>
                  <ProductPanel release='first' />
                </div>
                <EnergyCrossing
                  ref={startingLine}
                  length={startingGap.length}
                  wall={startingGap.wall}
                  into
                  vertical={vertical}
                  className={vertical ? undefined : GAP_W}
                />
                <div
                  data-panel=''
                  className={cn(
                    'flex flex-col',
                    !vertical && (renderMiddle ? 'w-[calc(100vw-4rem)] max-w-5xl shrink-0' : WIDE_PANEL_W)
                  )}
                >
                  <MiddlePanel ref={middle} render={renderMiddle} stages={stages} />
                </div>
                <EnergyCrossing
                  ref={proposingLine}
                  length={proposingGap.length}
                  wall={proposingGap.wall}
                  into={false}
                  vertical={vertical}
                  className={vertical ? undefined : GAP_W}
                />
                <div data-panel='' className={cn(!vertical && PANEL_W, 'flex flex-col')}>
                  <ProductPanel release='next' />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

/** The Life cycle's glows, one to a panel: the landing page's first three section colours, in its order. */
const LIFE_CYCLE_TONES = ['text-chart-5', 'text-ring', 'text-success'] as const
/** and where each sits on its screen, as the landing page's glows drift from the left edge to the right one */
const LIFE_CYCLE_PLACES = ['left', 'middle', 'right'] as const
