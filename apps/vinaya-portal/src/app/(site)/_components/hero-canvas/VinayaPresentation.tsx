'use client'

import { AuraGlow } from '../AuraGlow'
import { type RefObject, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { type MotionValue, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  Heading,
  NextLink,
  type ShowcaseColor,
  ShowcaseHeading,
  ShowcasePanelTabs,
  ShowcaseTabs,
  type ShowcaseTabsLayout,
  TerminalCommand,
  Text
} from '@vinaya/ui'
import { BRAIN_PARTS, DEV_REVIEW_LOOP_HREF, PLAN_REVIEW_LOOP_HREF, brainPartHref } from '../site-pages'
import { SECTION_STAGES, type SectionStage } from './SectionVisuals'

/* What Vinaya is, told in five sections: each is one screen with a number, a big title and one line (the showcase's
   section heading), then the three points that carry that section's part of the story, and one link
   to the page that says more. The story reads on the sections' own faces; nothing waits behind a click. Each section
   leaves its right-hand side free, marked `data-section-visual`, for the animation that shows it.

   The sections are rendered two ways: as a part of the landing (VinayaSections), and as a page of their own over the
   hero's scene once its dive has crossed the tunnel (VinayaPresentation, HeroArrival.tsx), scrolled on its own over
   a quiet background in three depths (Backdrop). */

interface Link {
  label: string
  href: string
}
interface Point {
  title: string
  line: string
  /** the point's word on a phone's tab, where its title is too long for one */
  tab?: string
}
interface Section {
  id: string
  /* the product the section belongs to, shown small beside its number */
  product: string
  title: string
  line: string
  points: Point[]
  more: Link
  command?: string
}

const INSTALL = 'npx @attalabs/vinaya quickstart'

const SECTIONS: Section[] = [
  {
    id: 'plan',
    product: 'Vinaya Harness',
    title: 'Plan big',
    line: 'The Planner turns a complex feature into a reviewed plan of tasks.',
    points: [
      {
        title: 'A feature becomes tasks',
        tab: 'Tasks',
        line: 'As many as the work needs, each one sized for one agent.'
      },
      {
        title: 'Reviewed, then approved by you',
        tab: 'Reviewed',
        line: 'A fresh reviewer checks the plan, and you approve it before any code is written.'
      },
      { title: 'Ready to run', tab: 'Ready', line: 'Each task says what to build and how it will be checked.' }
    ],
    more: { label: 'How planning works', href: PLAN_REVIEW_LOOP_HREF }
  },
  {
    id: 'dispatch',
    product: 'Vinaya Harness',
    title: 'Run independent tasks in parallel',
    line: 'Tasks run side by side, each in its own loop: build, check and review, round after round, until it is green and merges.',
    points: [
      {
        title: 'Side by side',
        line: 'Each task gets its own worktree. Tasks with known conflicts run in sequence.'
      },
      {
        title: 'The loop',
        line: 'One agent builds, the checks run, two others review. Then again, until it is clean.'
      },
      {
        title: 'Merged when green',
        tab: 'Merged',
        line: 'Required checks and both reviews pass, then it merges and the next task starts.'
      }
    ],
    more: { label: 'How the loop works', href: DEV_REVIEW_LOOP_HREF }
  },
  {
    id: 'record',
    product: 'The Log',
    title: 'Record every act',
    line: 'Every plan, review, check and merge goes into the Log. Your own loop can write there too.',
    points: [
      { title: 'One record', line: 'Every act written down as it happens, read as plain sentences.' },
      { title: 'Typed events', line: 'Each act has a type and who made it, delivered where you say.' },
      { title: 'Your own loop', line: 'Any harness can write to the same Log with the SDK.' }
    ],
    more: { label: 'The Log docs', href: '/docs/features/log' }
  },
  {
    id: 'learn',
    product: 'Vinaya Brain',
    title: 'Learn from every run',
    line: 'Vinaya Brain reads every run, finds what keeps failing, and proposes the fix. Mission Control shows your work in progress, Statistics measure it across runs.',
    points: [
      { title: 'See and measure', line: 'Your agents live, and what each run cost: rounds, time, bottlenecks.' },
      { title: 'Learn', line: 'What keeps costing you, found across your runs.' },
      { title: 'Improve', line: 'Each finding becomes a proposal you approve before it ships.' }
    ],
    more: { label: 'Mission Control', href: brainPartHref(BRAIN_PARTS[0]) }
  },
  {
    id: 'start',
    product: 'Install',
    title: 'Start in one line',
    line: 'One command sets Vinaya up in your repository. It runs inside Claude Code or Codex, on your own subscription.',
    points: [
      { title: 'Install', line: 'One command, and it shows you what it will write before it writes it.' },
      { title: 'Prove it', line: 'It runs a broken commit through the checks, so you see it refused.' },
      { title: 'Make it yours', line: 'One committed file says how your repository is governed.' }
    ],
    more: { label: 'Install guide', href: '/docs/start/get-started' },
    command: INSTALL
  }
]

/* a pointy-top hexagon's corners, round (cx, cy) at radius r */
const hexPoints = (cx: number, cy: number, r: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = Math.PI / 2 + (i * Math.PI) / 3
    return `${(cx + Math.cos(a) * r).toFixed(1)},${(cy - Math.sin(a) * r).toFixed(1)}`
  }).join(' ')

/* How far each layer of the backdrop travels for each screen the presentation scrolls, as a share of a screen: the
   mid dust drifts by, the near hexagons pass quickly; the text itself travels a whole screen. */
const DEPTH = { mid: 0.12, near: 0.3 } as const
// the background gradient, the deepest and slowest layer: 150dvh tall, it travels 10dvh a screen across the five sections
const SKY_RATE = 0.1
const useLayerY = (screens: MotionValue<number>, rate: number) => useTransform(screens, (s) => `${-s * rate * 100}dvh`)

/* the mid layer's dust: a few specks, each drifting on its own clock; the layer is taller than a screen so its specks
   keep coming as it travels */
const MID_SPECKS: readonly { at: string; drift: number }[] = [
  { at: 'left-[17%] top-[6%]', drift: 11 },
  { at: 'left-[71%] top-[11%]', drift: 14 },
  { at: 'left-[38%] top-[29%]', drift: 12 },
  { at: 'left-[91%] top-[38%]', drift: 16 },
  { at: 'left-[9%] top-[57%]', drift: 13 },
  { at: 'left-[64%] top-[73%]', drift: 15 },
  { at: 'left-[28%] top-[91%]', drift: 12 }
]

/* the near layer: small hexagon outlines along the edges, out of the text's way */
const NEAR_HEXAGONS: readonly { at: string; drift: number; turn: number }[] = [
  { at: 'left-[3%] top-[5%] size-10', drift: 13, turn: 8 },
  { at: 'left-[97%] top-[7%] size-7', drift: 11, turn: -10 },
  { at: 'left-[4%] top-[44%] size-6', drift: 15, turn: 12 },
  { at: 'left-[97%] top-[66%] size-9', drift: 12, turn: -6 },
  { at: 'left-[58%] top-[88%] size-8', drift: 14, turn: 9 }
]

/* The background, in three layers that each move at their own rate with the presentation's scroll and drift a
   little when still: deepest, one tall gradient warming very slightly toward the ring as you go down; mid, a few
   specks of dust; near, a handful of small hexagons along the edges. Under reduced motion it is a still picture. */
function Backdrop({ screens }: { screens: MotionValue<number> }) {
  const still = useReducedMotion() ?? false
  const mid = useLayerY(screens, DEPTH.mid)
  const near = useLayerY(screens, DEPTH.near)
  const sky = useLayerY(screens, SKY_RATE)
  return (
    <div aria-hidden className='pointer-events-none absolute inset-0 overflow-hidden'>
      {/* the deepest layer: one tall gradient, from the background to the faintest warmth of the ring, sliding slower than the page */}
      <motion.div
        className='absolute inset-x-0 top-0 h-[150dvh] bg-[linear-gradient(to_bottom,var(--background),color-mix(in_oklch,var(--background),var(--ring)_9%))]'
        style={still ? undefined : { y: sky }}
      />
      <motion.div className='absolute inset-x-0 top-0 h-[150%]' style={still ? undefined : { y: mid }}>
        {MID_SPECKS.map(({ at, drift }) => (
          <motion.span
            key={at}
            className={cn('absolute size-1 rounded-full bg-ring/25', at)}
            animate={still ? undefined : { y: [0, -14, 0], opacity: [0.4, 1, 0.4] }}
            transition={{ duration: drift, repeat: Number.POSITIVE_INFINITY, ease: 'easeInOut' }}
          />
        ))}
      </motion.div>
      <motion.div className='absolute inset-x-0 top-0 h-[230%]' style={still ? undefined : { y: near }}>
        {NEAR_HEXAGONS.map(({ at, drift, turn }) => (
          <motion.svg
            key={at}
            viewBox='0 0 40 40'
            className={cn('absolute overflow-visible', at)}
            animate={still ? undefined : { y: [0, 10, 0], rotate: [0, turn, 0] }}
            transition={{ duration: drift, repeat: Number.POSITIVE_INFINITY, ease: 'easeInOut' }}
          >
            <polygon
              points={hexPoints(20, 20, 18)}
              className='fill-none stroke-border'
              strokeWidth={1}
              vectorEffect='non-scaling-stroke'
            />
          </motion.svg>
        ))}
      </motion.div>
    </div>
  )
}

/* one section, one screen: at the left its number, title and line (the showcase's section heading, its number muted as
   a step of the run), then its three points and its link; the right is left free for the section's animation (the
   points sit under the text until the screen is wide enough for both) */
function PresentationSection({ section, index }: { section: Section; index: number }) {
  return (
    <section
      id={section.id}
      className='relative isolate grid min-h-dvh w-full snap-start items-center gap-12 px-[clamp(1rem,8vw,8rem)] py-24 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'
    >
      <LandingAura index={index} />
      <ShowcaseHeading
        id={`${section.id}-title`}
        eyebrow={`0${index + 1} · ${section.product}`}
        eyebrowTone='muted'
        title={section.title}
        line={section.line}
        className='relative max-w-4xl'
      >
        <ul className='m-0 grid list-none gap-x-8 gap-y-6 p-0 sm:grid-cols-3'>
          {section.points.map((point) => (
            <li key={point.title} className='border-t border-border pt-4'>
              <Heading level={3} variant='subtitle' weight='medium' className='m-0'>
                {point.title}
              </Heading>
              <Text size='sm' tone='muted' className='m-0 mt-2'>
                {point.line}
              </Text>
            </li>
          ))}
        </ul>
        {section.command ? (
          <div className='max-w-xl'>
            <TerminalCommand command={section.command} />
          </div>
        ) : null}
        <Text size='sm' className='m-0'>
          <NextLink href={section.more.href} variant='link'>
            {section.more.label}
            <ArrowUpRight aria-hidden className='ml-1 inline size-3.5 align-text-bottom' />
          </NextLink>
        </Text>
      </ShowcaseHeading>
      <div aria-hidden data-section-visual={section.id} className='hidden h-full lg:block' />
    </section>
  )
}

/** The sections whose picture is a drawn panel, not a screen recording. */
const DRAWN_SECTIONS: ReadonlySet<string> = new Set(['learn'])

/** Each landing section's frame colours: no two sections in a row washed alike. */
const SECTION_COLORS: readonly [ShowcaseColor, ...ShowcaseColor[]][] = [
  ['purple', 'orange'],
  ['orange', 'purple'],
  ['green', 'purple'],
  ['amber', 'orange'],
  ['purple', 'green']
]

/** Each landing section's arrangement, in turn, so no two sections in a row are laid out alike. */
const SECTION_LAYOUTS: readonly ShowcaseTabsLayout[] = ['words-right', 'words-left']

/** Whether the screen is wide (lg and up); unknown until mounted, when both layouts render and CSS picks one. */
function useWide() {
  const [wide, setWide] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const on = () => setWide(query.matches)
    on()
    query.addEventListener('change', on)
    return () => query.removeEventListener('change', on)
  }, [])
  return wide
}

/* A landing section, told like every showcase section: its number, big title and line, centred, then its points as
   showcase tabs on one panel: the points in a side bar, on the right or the left by turns, beside the section's window
   playing the picked point's part (SectionVisuals.tsx). One window at a time: the first point's to begin with. On a
   phone the points are tabs along the panel's top edge instead (ShowcasePanelTabs), the caption under the frame. */
function ShowcaseStory({
  section,
  index,
  stage,
  numbered
}: {
  section: Section
  index: number
  stage: SectionStage
  /** the sections are the page's own numbered run (the landing); a page that shows only some of them, among its own
   * sections, shows them unnumbered */
  numbered: boolean
}) {
  const wide = useWide()
  const colors = SECTION_COLORS[index % SECTION_COLORS.length] ?? ['orange']
  const more = (
    <Text size='sm' className='m-0'>
      <NextLink href={section.more.href} variant='link'>
        {section.more.label}
        <ArrowUpRight aria-hidden className='ml-1 inline size-3.5 align-text-bottom' />
      </NextLink>
    </Text>
  )
  return (
    <div id={section.id} className='relative px-4 pt-20 lg:px-10 lg:pt-32'>
      <LandingAura index={index} />
      <ShowcaseHeading
        id={`${section.id}-title`}
        eyebrow={numbered ? `0${index + 1} · ${section.product}` : undefined}
        title={section.title}
        line={section.line}
        className='relative mx-auto max-w-300'
      >
        {wide !== false && (
          <div className={wide === undefined ? 'hidden lg:block' : undefined}>
            <ShowcaseTabs
              className='mx-auto w-full max-w-5xl'
              colors={colors}
              layout={SECTION_LAYOUTS[index % SECTION_LAYOUTS.length]}
              tabs={section.points.map((point, at) => ({
                label: point.title,
                title: point.title,
                line: point.line,
                picture: (
                  <div
                    aria-hidden
                    data-section-visual={section.id}
                    // every picture on the page takes one shape, a terminal's (the tallest of them), so every panel is
                    // one height on every tab: a recorded window sets it itself; a drawn one stands on its foot in it
                    className={
                      DRAWN_SECTIONS.has(section.id) ? 'flex aspect-[25/18] min-w-0 flex-col justify-end' : 'min-w-0'
                    }
                  >
                    <stage.Window step={at} />
                  </div>
                )
              }))}
              footer={more}
            />
          </div>
        )}
        {wide !== true && (
          // on a phone the points are tabs along the panel's top edge, the window under them
          <ShowcasePanelTabs
            className={cn('mx-auto w-full', wide === undefined && 'lg:hidden')}
            colors={colors}
            label={section.title}
            height='h-80 sm:h-110'
            tabs={section.points.map((point, at) => ({
              label: point.tab ?? point.title,
              title: point.title,
              line: point.line,
              action: more,
              picture: (
                <div
                  aria-hidden
                  data-section-visual={section.id}
                  className='absolute inset-x-4 top-4 bottom-0 overflow-hidden'
                >
                  <div
                    className={
                      DRAWN_SECTIONS.has(section.id) ? 'flex aspect-[25/18] min-w-0 flex-col justify-end' : 'min-w-0'
                    }
                  >
                    <stage.Window step={at} />
                  </div>
                </div>
              )
            }))}
          />
        )}
      </ShowcaseHeading>
    </div>
  )
}

/* The presentation's own scroller and what reads it: `screens` is how far it is scrolled, in screens (0 on the first
   section, 1 on the second), which every layer of the backdrop and every section's passing element take their depth
   from. It lives inside the dialog's content, which mounts only while the presentation is open. */
/* the site's own top bar (TopBarChromeHost marks its host `data-bare`): the presentation shows it over itself, away
   while scrolling down and back as soon as it scrolls up. The hero writes the host's own transform on every frame (and
   keeps it away while the dive is under way), so the presentation moves the bar inside the host instead, each frame
   making up for wherever the host is, so the bar shows exactly when the presentation wants it. */
const SITE_BAR = '[data-bare]'
const BAR_SLIDE = 'transform 600ms ease-out'

function useSiteBar(scroller: RefObject<HTMLDivElement | null>, reduced: boolean) {
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let want = true
    let last = el.scrollTop
    let raf = 0
    const onScroll = () => {
      const top = el.scrollTop
      if (Math.abs(top - last) > 4) want = top < last || top < 40
      last = top
    }
    const tick = () => {
      const host = document.querySelector<HTMLElement>(SITE_BAR)
      const inner = host?.firstElementChild as HTMLElement | null | undefined
      if (host && inner) {
        const hostAway = host.style.transform.includes('-100%')
        const next = want ? (hostAway ? 'translateY(100%)' : '') : hostAway ? '' : 'translateY(-100%)'
        if (inner.style.transform !== next) {
          inner.style.transition = reduced ? '' : BAR_SLIDE
          inner.style.transform = next
        }
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      el.removeEventListener('scroll', onScroll)
      const inner = document.querySelector<HTMLElement>(SITE_BAR)?.firstElementChild as HTMLElement | null | undefined
      if (inner) {
        inner.style.transform = ''
        inner.style.transition = ''
      }
    }
  }, [scroller, reduced])
}

function PresentationBody({ onClose }: { onClose: () => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const screens = useMotionValue(0)
  const reduced = useReducedMotion() ?? false
  useSiteBar(scroller, reduced)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const on = () => screens.set(el.clientHeight ? el.scrollTop / el.clientHeight : 0)
    on()
    el.addEventListener('scroll', on, { passive: true })
    window.addEventListener('resize', on)
    return () => {
      el.removeEventListener('scroll', on)
      window.removeEventListener('resize', on)
    }
  }, [screens])
  return (
    <>
      <Backdrop screens={screens} />
      <div ref={scroller} className='absolute inset-0 snap-y snap-mandatory overflow-y-auto'>
        {SECTIONS.map((section, i) => (
          <PresentationSection key={section.id} section={section} index={i} />
        ))}
      </div>
      <Button
        variant='ghost'
        className='absolute bottom-4 left-4 z-10 bg-background/80 backdrop-blur-sm'
        onClick={onClose}
      >
        <ArrowLeft aria-hidden />
        Back to the harness
      </Button>
    </>
  )
}

/* On the page the last section, "Start in one line", is not one of these screens: it heads the practical part below
   the product portals (HeroFacts.tsx), where the install command is shown once. */
const PAGE_SECTIONS = SECTIONS.filter((section) => section.id !== 'start')
const PAGE_SECTION_COUNT = PAGE_SECTIONS.length
/** each section's aura colour, in turn (AuraGlow.tsx) */
const LANDING_TONES = ['text-chart-5', 'text-ring', 'text-success', 'text-chart-2'] as const

/** A section's aura, as on the loop pages: down the page it moves from the left edge through the middle to the right
    one, section by section, in the section's colour, each section with its own shape. */
function LandingAura({ index }: { index: number }) {
  const along = PAGE_SECTION_COUNT <= 1 ? 0 : index / (PAGE_SECTION_COUNT - 1)
  const at = along < 1 / 3 ? 'left' : along > 2 / 3 ? 'right' : 'middle'
  const shape = (index % 3) as 0 | 1 | 2
  return <AuraGlow at={at} shape={shape} tone={LANDING_TONES[index % LANDING_TONES.length] ?? 'text-ring'} />
}

/* The same sections as a plain part of a page, scrolled by the page itself rather than a dialog's own scroller.
   The backdrop stays pinned behind them while they pass, and `screens` comes from where the sections' box sits against
   the viewport, so it holds whatever element scrolls the page. */
export function VinayaSections({
  sky = false,
  only
}: {
  /* a sky is pinned behind the page already (SkyPage.tsx): the sections draw no backdrop and no background */ sky?: boolean
  /* the sections to draw, by id, in their own order; every one when not given */
  only?: readonly string[]
}) {
  const box = useRef<HTMLDivElement>(null)
  const screens = useMotionValue(0)
  useEffect(() => {
    const el = box.current
    if (!el) return
    // only the backdrop pinned behind the sections reads `screens`: under a shared sky there is none, and off screen
    // nothing shows it, so a scroll elsewhere on the page measures nothing here
    if (sky) return
    let near = true
    const on = () => {
      if (near) screens.set(-el.getBoundingClientRect().top / (window.innerHeight || 1))
    }
    on()
    const watch = new IntersectionObserver((entries) => {
      near = entries.some((e) => e.isIntersecting)
      on()
    })
    watch.observe(el)
    // a scroll anywhere in the page, whichever element scrolls it, reaches window in its capture phase
    window.addEventListener('scroll', on, { capture: true, passive: true })
    window.addEventListener('resize', on)
    return () => {
      watch.disconnect()
      window.removeEventListener('scroll', on, { capture: true })
      window.removeEventListener('resize', on)
    }
  }, [screens, sky])
  return (
    // under a shared sky the box clips only sideways: the last section's aura (AuraGlow.tsx) reaches past its bottom
    // and fades into the portals below instead of ending on this box's edge
    <div ref={box} className={sky ? 'relative overflow-x-clip' : 'relative overflow-clip bg-background'}>
      {sky ? null : (
        <div className='sticky top-0 -mb-[100dvh] h-dvh'>
          <Backdrop screens={screens} />
        </div>
      )}
      {PAGE_SECTIONS.filter((section) => !only || only.includes(section.id)).map((section, i) => {
        const stage = SECTION_STAGES[section.id]
        return stage ? (
          <ShowcaseStory key={section.id} section={section} index={i} stage={stage} numbered={!only} />
        ) : (
          <PresentationSection key={section.id} section={section} index={i} />
        )
      })}
    </div>
  )
}

export function VinayaPresentation({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        backdrop={false}
        hideOnInteractOutside={false}
        getPersistentElements={() => Array.from(document.querySelectorAll<HTMLElement>(SITE_BAR))}
        className='z-20 inset-0 top-0 left-0 h-dvh w-screen max-w-none translate-x-0 translate-y-0 gap-0 rounded-none border-0 bg-background p-0 shadow-none data-enter:translate-y-0 motion-reduce:translate-y-0'
      >
        <DialogTitle className='sr-only'>Inside Vinaya</DialogTitle>
        <PresentationBody onClose={onClose} />
      </DialogContent>
    </Dialog>
  )
}
