'use client'

import { Check, GitMerge } from 'lucide-react'
import {
  type IconProps,
  ShowcaseHeading,
  ShowcaseSection,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  cn
} from '@vinaya/ui'
import { type Transition, motion, useInView, useReducedMotion } from 'motion/react'
import { type ComponentType, type RefObject, createContext, useContext, useEffect, useRef, useState } from 'react'
import { More } from '../../_components/hero-canvas/ProductFamily'
import { iconForName } from '../../_components/icons/registry'
import { WRAP } from './process-styles'

/* The harness on the landing, told in three steps on one frame: the heading, its line and its link, then one thin
   frame: the steps across its top, and under them the selected step's diagram across the full width, its stations
   lighting along its line, the last settling warm. The scroll tells the steps: the heading
   and the frame stay pinned, centred under the top bar, while the reader scrolls one screen more, and that screen's
   thirds pick the first step, then the second, then the third (scrolling back runs them backwards). A step picked by
   hand stays until the scroll next crosses into another third. Where the heading and the frame do not fit the screen
   together (a short phone), the heading scrolls away under the bar first and the frame alone stays pinned. Under
   reduced motion nothing is pinned: the section keeps its own height and the steps are picked by hand. */

/** Where the pinned screen of scroll passes from one step to the next, as fractions of it: the middle step, seen only
 * while pinned, gets the most room; the first is already on screen as the section arrives, the last as it leaves. */
const BOUNDS = [0.3, 0.68] as const

/** The room kept below the frame when the heading and the frame do not fit the screen together, in pixels. */
const EDGE = 16

/** How long a step's line takes to draw from its first station to its last, in seconds. */
const DRAW_S = 0.6

type Icon = ComponentType<IconProps>

/** A station: its name, and its drawing (the site's own for an agent or a product, lucide for a generic thing). */
type Station = { name: string; icon?: Icon; lucide?: typeof Check }

type Step = {
  value: string
  title: string
  stations: readonly Station[]
  /** The way back, as the dashed bracket over the stations it joins: from one place to another, by index. */
  loop?: { from: number; to: number; words: string }
  caption: string
}

/** The three steps, in the order work meets them: the plan you approve, the build and its reviews up to the merge, then
 * what the Log keeps and the Brain proposes from it. Words from the harness's own pages. */
const STEPS: readonly Step[] = [
  {
    value: '1',
    title: 'Approve a plan',
    stations: [
      { name: 'Planner', icon: iconForName('Planner') },
      { name: 'Plan reviewer', icon: iconForName('Reviewer') },
      { name: 'You approve', lucide: Check }
    ],
    loop: { from: 0, to: 1, words: 'Plan review loop' },
    caption: 'The plan is reviewed before you approve it.'
  },
  {
    value: '2',
    title: 'Build & review',
    stations: [
      { name: 'Developer', icon: iconForName('Developer') },
      { name: 'Checks', icon: iconForName('Gates') },
      { name: 'Reviewers', icon: iconForName('Reviewer') },
      { name: 'Merged', lucide: GitMerge }
    ],
    loop: { from: 0, to: 2, words: 'Dev review loop' },
    caption: 'Built, checked, reviewed. You merge, or Vinaya does with the merge switch on.'
  },
  {
    value: '3',
    title: 'Learn from runs',
    stations: [
      { name: 'Log', icon: iconForName('Log') },
      { name: 'Vinaya Brain', icon: iconForName('Vinaya Brain') },
      { name: 'Proposed fix', icon: iconForName('Proposals') }
    ],
    caption: 'Every run makes the next one better.'
  }
]

/** True under reduced motion: every piece renders as it ends, with no timing. */
const Still = createContext(false)

/** A piece's starting state, or none under reduced motion, so it renders as it ends. */
function useFrom<T>(from: T): T | false {
  return useContext(Still) ? false : from
}

/** A piece's timing, or none at all under reduced motion. */
function useTiming() {
  const still = useContext(Still)
  return (timing: Transition): Transition => (still ? { duration: 0 } : timing)
}

/* The diagram is sized by its own column (the step's panel is an `@container`), so the stations, their icons, the
   line through their middles grow with the room they have, never with the window alone: four stations
   and their names fit a phone's frame, and fill the wide column on a desktop. Each step of the scale below moves the
   tile, its drawing and the line's height together. */

/** A station's tile, and the line through its middle: half the tile, at each step of the scale. The largest is the
 * size of a `StationTile` (HarnessShot.tsx), so the harness's stations are one size wherever the site shows them. */
const TILE = 'size-12 @sm:size-14 @xl:size-16'
const MIDDLE = 'top-6 @sm:top-7 @xl:top-8'
const DRAWING = 'size-8 @sm:size-9 @xl:size-11'
const LUCIDE = 'size-5 @sm:size-6 @xl:size-7'

/** One station: its tile, lit in turn along the line, and its name under it. The last one settles warm. */
function StationNode({
  station,
  index,
  count,
  play
}: {
  station: Station
  index: number
  count: number
  play: boolean
}) {
  const last = index === count - 1
  const delay = (index / (count - 1)) * DRAW_S
  const Drawing = station.icon
  const Lucide = station.lucide
  const timing = useTiming()
  const dim = useFrom({ opacity: 0.35 })
  const unlit = useFrom({ opacity: 0 })
  const face = (warm: boolean) =>
    Drawing ? (
      <span className={cn('inline-flex', DRAWING)}>
        <Drawing size='fill' still />
      </span>
    ) : Lucide ? (
      <Lucide aria-hidden className={cn(LUCIDE, warm && 'text-ring')} strokeWidth={1.5} />
    ) : null
  return (
    <motion.div
      className='relative flex min-w-0 flex-1 flex-col items-center gap-2 @xl:gap-2.5'
      initial={dim}
      animate={{ opacity: play ? 1 : 0.35 }}
      transition={timing({ duration: 0.2, delay: play ? delay : 0 })}
    >
      <span
        className={cn('relative grid place-items-center rounded-xl border border-border bg-card text-foreground', TILE)}
      >
        {face(false)}
        {last && (
          // the warm state, laid over the tile as the line reaches it
          <motion.span
            className='absolute -inset-px grid place-items-center rounded-xl border border-ring/70 bg-[color-mix(in_oklab,var(--ring)_14%,var(--card))]'
            initial={unlit}
            animate={{ opacity: play ? 1 : 0 }}
            transition={timing({ duration: 0.25, delay: play ? DRAW_S : 0 })}
          >
            {face(true)}
          </motion.span>
        )}
      </span>
      {/* one line always: the scale above shrinks the stations before a name would wrap or run into its neighbour */}
      <Text as='span' size='sm' weight='medium' leading='tight' className='text-center whitespace-nowrap'>
        {station.name}
      </Text>
    </motion.div>
  )
}

/** A step's diagram, drawn as a window: a bar naming the step and how many stations it has, its stations on one line
 * with the way back as a dashed bracket over the ones it joins, and its caption in the window's foot. `play` runs it:
 * the line draws from left to right and the stations light in order. */
function Diagram({ step, play }: { step: Step; play: boolean }) {
  const count = step.stations.length
  const centre = (i: number) => `${((i + 0.5) / count) * 100}%`
  const timing = useTiming()
  const hidden = useFrom({ opacity: 0 })
  const undrawn = useFrom({ scaleX: 0 })
  const at = STEPS.indexOf(step) + 1
  return (
    <div className='relative isolate flex h-full flex-col'>
      {/* the window's bar: which step this is, of how many, and how many stations it runs through */}
      <div className='flex items-center justify-between gap-3 border-b border-border px-4 py-3 @xl:px-5'>
        <Text as='span' family='mono' size='xs' className='flex min-w-0 items-center gap-2.5 whitespace-nowrap'>
          <span className='text-muted-foreground tabular-nums'>
            {String(at).padStart(2, '0')} / {String(STEPS.length).padStart(2, '0')}
          </span>
          <span className='truncate text-foreground'>{step.title}</span>
        </Text>
        <Text as='span' family='mono' size='xs' tone='muted' className='whitespace-nowrap tabular-nums'>
          {count} stations
        </Text>
      </div>
      <div className='flex min-h-0 flex-1 items-center justify-center px-3 py-5 @sm:px-6 @xl:py-6'>
        <div className='relative w-full max-w-3xl'>
          {/* the way back, over the stations it joins; its room is kept on every step, so the stations never move. Its
              words sit above the dashed line, so they never hide it and need no fill of their own on the metal. */}
          <div className='relative h-10 @xl:h-11'>
            {step.loop && (
              <motion.div
                aria-hidden
                className='absolute top-5 bottom-0 rounded-t-lg border-x border-t border-dashed border-muted-foreground/40 @xl:top-6'
                style={{ left: centre(step.loop.from), width: `${((step.loop.to - step.loop.from) / count) * 100}%` }}
                initial={hidden}
                animate={{ opacity: play ? 1 : 0 }}
                transition={timing({ duration: 0.25, delay: play ? 0.1 : 0 })}
              >
                <Text
                  as='span'
                  family='mono'
                  size='xs'
                  tone='muted'
                  className='absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap'
                >
                  {step.loop.words}
                </Text>
              </motion.div>
            )}
          </div>
          <div className='relative flex'>
            {/* the line, through the tiles' middles: faint, then drawn from the first station to the last */}
            <div
              aria-hidden
              className={cn('absolute -z-10 h-px bg-border', MIDDLE)}
              style={{ left: centre(0), right: `${(0.5 / count) * 100}%` }}
            >
              <motion.div
                className='h-full origin-left bg-linear-to-r from-muted-foreground/50 to-ring/80'
                initial={undrawn}
                animate={{ scaleX: play ? 1 : 0 }}
                transition={timing({ duration: DRAW_S, ease: 'easeInOut' })}
              />
            </div>
            {step.stations.map((station, i) => (
              <StationNode key={station.name} station={station} index={i} count={count} play={play} />
            ))}
          </div>
        </div>
      </div>
      {/* the window's foot: the caption, its room the same on every step (two lines on a phone, one wider), so the
          stations above sit at the same height whichever step is shown */}
      <motion.div
        className='flex min-h-16 items-center justify-center border-t border-border px-4 py-3 text-center @xl:min-h-14 @xl:px-5'
        initial={hidden}
        animate={{ opacity: play ? 1 : 0 }}
        transition={timing({ duration: 0.2 })}
      >
        <Text as='p' size='md' leading='snug' className='m-0'>
          {step.caption}
        </Text>
      </motion.div>
    </div>
  )
}

/**
 * The pinned block and its scroll: sets the block's sticky offset (centred in the screen under the bar, or, where it
 * is taller than that room, low enough that the whole frame shows and the heading goes under the bar), and calls
 * `onStep` with the step's index each time the scroll through the pin crosses into another third. Reads the scroll
 * position only: it never moves the scroll. Off under reduced motion, where nothing is pinned.
 */
function usePinnedSteps(
  track: RefObject<HTMLDivElement | null>,
  block: RefObject<HTMLDivElement | null>,
  frame: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onStep: (index: number) => void
) {
  const latest = useRef(onStep)
  latest.current = onStep
  useEffect(() => {
    const trackEl = track.current
    const blockEl = block.current
    const frameEl = frame.current
    if (!enabled || !trackEl || !blockEl || !frameEl) return
    let top = Number.NaN
    let zone = -1
    const place = () => {
      const bar = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 3.5
      const room = window.innerHeight - bar
      const height = blockEl.offsetHeight
      // the frame's bottom, measured from the block's top: what must show when the heading cannot
      const frameBottom = frameEl.getBoundingClientRect().bottom - blockEl.getBoundingClientRect().top
      const next = height <= room ? bar + (room - height) / 2 : bar + room - EDGE - frameBottom
      if (next !== top) {
        top = next
        blockEl.style.top = `${top}px`
      }
    }
    // read straight from each scroll event (the browser sends them once a frame), so it never waits on a frame of its own
    const read = () => {
      // the screen's height can change without a resize event (a phone's toolbar), so the offset is checked each read
      place()
      const span = Math.max(1, trackEl.offsetHeight - blockEl.offsetHeight)
      const p = Math.min(1, Math.max(0, (top - trackEl.getBoundingClientRect().top) / span))
      const next = p < BOUNDS[0] ? 0 : p < BOUNDS[1] ? 1 : 2
      if (next !== zone) {
        zone = next
        latest.current(next)
      }
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(blockEl)
    document.addEventListener('scroll', read, { passive: true, capture: true })
    window.addEventListener('resize', read)
    return () => {
      observer.disconnect()
      document.removeEventListener('scroll', read, { capture: true })
      window.removeEventListener('resize', read)
      blockEl.style.top = ''
    }
  }, [track, block, frame, enabled])
}

/** How long the spark takes down the line from the steps to the diagram, in seconds. */
const HANDOFF_S = 0.3

/**
 * The three steps and the selected one's diagram, in two containers one over the other: the steps above, the diagram
 * below, joined by a short line. A pick changes the diagram at once, and sends a spark down the line beside it: the
 * spark is only drawn, nothing waits for it.
 */
function Steps({ value, onPick }: { value: string; onPick: (value: string) => void }) {
  const frame = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const seen = useInView(frame, { once: true, amount: 0.5 })
  const play = reduced ? true : seen
  // the step whose spark has landed: none runs on arrival, only for a step picked after it
  const [landed, setLanded] = useState(value)
  const travelling = !reduced && landed !== value
  const step = STEPS.find((each) => each.value === value) ?? STEPS[0]
  const picked = Math.max(
    0,
    STEPS.findIndex((each) => each.value === value)
  )

  return (
    <Still.Provider value={reduced === true}>
      <div ref={frame}>
        <Tabs value={value} onValueChange={onPick} className='flex flex-col'>
          <ShowcaseSection colors={['orange']} contentClassName='p-2'>
            <TabsList variant='steps' aria-label='How the harness runs a task' className='w-full'>
              {STEPS.map((each, i) => (
                <TabsTrigger key={each.value} value={each.value} step={i + 1}>
                  {each.title}
                </TabsTrigger>
              ))}
            </TabsList>
          </ShowcaseSection>
          {/* the line between the two containers, from under the picked step's middle (the bar's padding, then a third of
              what is left per step) to the diagram's top edge, and the spark that carries a new step down it */}
          <div aria-hidden className='relative h-6'>
            <motion.div
              className='absolute inset-y-0 w-px -translate-x-1/2 bg-linear-to-b from-ring/60 to-border'
              initial={false}
              animate={{
                left: `calc(var(--spacing) * 2 + (100% - var(--spacing) * 4) * ${(picked + 0.5) / STEPS.length})`
              }}
              transition={reduced ? { duration: 0 } : { type: 'spring', duration: 0.25, bounce: 0.1 }}
            >
              {travelling && (
                <motion.span
                  key={value}
                  className='absolute left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ring shadow-[0_0_8px_var(--ring)]'
                  initial={{ top: '0%', opacity: 0 }}
                  animate={{ top: '100%', opacity: [0, 1, 1] }}
                  transition={{ duration: HANDOFF_S, ease: 'easeIn' }}
                  onAnimationComplete={() => setLanded(value)}
                />
              )}
            </motion.div>
          </div>
          {/* one panel for every step, never replaced, so only the diagram on it changes with a pick */}
          <TabsContent value={value} keepMounted className='mt-0 min-w-0'>
            <ShowcaseSection colors={['orange']} className='max-sm:min-h-67' contentClassName='@container'>
              {step && <Diagram key={step.value} step={step} play={play} />}
            </ShowcaseSection>
          </TabsContent>
        </Tabs>
      </div>
    </Still.Provider>
  )
}

/** The harness's section on the landing: its heading, line and link, then the steps' frame. */
export function HarnessSteps({
  id,
  title,
  line,
  docs,
  docsLabel
}: {
  id: string
  title: string
  line: string
  docs: string
  docsLabel: string
}) {
  const reduced = useReducedMotion()
  const track = useRef<HTMLDivElement>(null)
  const block = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [value, setValue] = useState(STEPS[0]?.value ?? '1')
  usePinnedSteps(track, block, frame, reduced !== true, (index) => setValue(STEPS[index]?.value ?? '1'))

  return (
    <div id={id} className='scroll-mt-14 py-10 lg:py-12'>
      {/* the track: the block, then one screen of scroll that the block stays pinned over. Its height is the block's
          and a screen's, known at first layout and never changed by a step; under reduced motion it is the block's. */}
      <div ref={track} className='relative'>
        <div ref={block} className='sticky top-14 motion-reduce:static'>
          <div className={WRAP}>
            <ShowcaseHeading
              id={`${id}-title`}
              title={title}
              line={
                <>
                  {line}
                  <More href={docs}>{docsLabel}</More>
                </>
              }
            >
              <div ref={frame}>
                {/* two containers, the library's own plate: the steps, then the diagram they hand down to */}
                <Steps value={value} onPick={setValue} />
              </div>
            </ShowcaseHeading>
          </div>
        </div>
        <div aria-hidden className='h-svh motion-reduce:hidden' />
      </div>
    </div>
  )
}
