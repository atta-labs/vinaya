'use client'

import { cn, Text } from '@vinaya/ui'
import { Check, GitMerge, Pause, Play, Wrench } from 'lucide-react'
import { animate, type MotionValue, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react'
import { NamedIcon } from '../../icons'
import { PIPE } from '../../hero-factory/deploy'
import { TUBE } from '../../hero-factory/deploy-pipe'
import { move } from '../../hero-spec/motion'
import { type At, ONE_INK, TILE } from './HarnessShot'
import { WireLight } from './line-parts'

/* The landing cards' pictures, one to a product: a few large shapes and at most three words, still until the
   card is pointed at or focused from the keyboard, and then one quiet motion. They are
   laid out as page content, not scaled as one drawing, so the words keep their size on a phone. Every picture is as tall as
   every other and ends on the same line: its words, or the last row of the Log's. */

/** How long one pass takes, in seconds; a round of a slow loop is three. Every one runs on the heroes' curve, `move`. */
const PASS = 1.2
const ROUND = 3 * PASS

/** Whether the card round the picture is under the mouse, or focused from the keyboard. Never, for a visitor who asked for
 * less motion, so the picture stays as it is. */
function usePointed<T extends Element>() {
  const ref = useRef<T>(null)
  const reduced = useReducedMotion()
  const [pointed, setPointed] = useState(false)
  useEffect(() => {
    const card = ref.current?.closest('a')
    if (!card || reduced) return
    let over = false
    let focused = false
    const tell = () => setPointed(over || focused)
    const heard = {
      // a finger leaves nothing under it to look at
      pointerenter: (event: Event) => {
        over = (event as PointerEvent).pointerType !== 'touch'
        tell()
      },
      pointerleave: () => {
        over = false
        tell()
      },
      focus: () => {
        focused = card.matches(':focus-visible')
        tell()
      },
      blur: () => {
        focused = false
        tell()
      }
    }
    for (const [name, hear] of Object.entries(heard)) card.addEventListener(name, hear)
    return () => {
      for (const [name, hear] of Object.entries(heard)) card.removeEventListener(name, hear)
    }
  }, [reduced])
  return { ref, pointed }
}

/**
 * How far a card's motion is, from 0, the picture at rest. A `pass` runs once to 1 and is at rest there too, and always
 * finishes. A `loop` goes round slowly, 1 being 0 again, and goes to the nearer of the two when the card is left. A `hold`
 * stays at 1 while the card is pointed at, and goes back.
 */
function useRun(how: 'pass' | 'loop' | 'hold', pointed: boolean) {
  const at = useMotionValue(0)
  useEffect(() => {
    const rest = () => at.set(0)
    if (how === 'hold') {
      if (pointed || at.get() > 0) animate(at, pointed ? 1 : 0, { duration: PASS, ease: move })
    } else if (how === 'pass') {
      if (pointed && !at.isAnimating()) animate(at, 1, { duration: PASS, ease: move, onComplete: rest })
    } else if (pointed) {
      const round = () => {
        const left = ROUND * (1 - at.get())
        animate(at, 1, {
          duration: left,
          ease: move,
          onComplete: () => {
            rest()
            round()
          }
        })
      }
      round()
    } else if (at.get() > 0) {
      animate(at, at.get() < 0.5 ? 0 : 1, { duration: PASS, ease: move, onComplete: rest })
    }
  }, [at, how, pointed])
  useEffect(() => () => at.stop(), [at])
  return at
}

/** Up and down again between two points of a motion, softly at both ends; nothing outside them. */
const swell = (at: number, from = 0, to = 1) =>
  at <= from || at >= to ? 0 : (1 - Math.cos((2 * Math.PI * (at - from)) / (to - from))) / 2

/** A picture's box: the drawing, and under it the words that name its parts. A `low` drawing takes less height, so its
 * words stay near it, and leaves the rest of the box empty over it. */
function Picture({
  ref,
  low,
  words,
  children
}: {
  ref?: Ref<HTMLDivElement>
  low?: boolean
  words: ReactNode
  children: ReactNode
}) {
  return (
    <div ref={ref} className='mx-auto w-full max-w-84'>
      <div className={cn('relative flex items-center', low ? 'mt-12 h-28' : 'h-40')}>{children}</div>
      <div className='mt-2 flex h-5 items-center justify-between'>{words}</div>
    </div>
  )
}

/** A word under a part, centred on it: `className` is the part's own width. */
function Word({ quiet, className, children }: { quiet?: boolean; className?: string; children: string }) {
  return (
    <span className={cn('flex shrink-0 justify-center', className)}>
      <Text
        as='span'
        size='sm'
        weight='medium'
        tone={quiet ? 'muted' : 'foreground'}
        leading='none'
        className='whitespace-nowrap'
      >
        {children}
      </Text>
    </span>
  )
}

/** A large tile with one drawing in it, in a station's inks, or in the accent for what is proposed. */
function Tile({ at, children }: { at: At | 'proposed'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'relative z-1 flex size-20 shrink-0 items-center justify-center rounded-2xl border bg-card',
        at === 'proposed' ? 'border-ring/60 text-ring' : TILE[at],
        // what is being worked on keeps the accent in its drawing
        at !== 'working' && ONE_INK
      )}
    >
      {children}
    </span>
  )
}

/** An agent's own drawing, at a tile's size. */
function Agent({ name }: { name: string }) {
  return (
    <span className='flex size-14'>
      <NamedIcon name={name} size='fill' still />
    </span>
  )
}

const MARK = { className: 'size-9', strokeWidth: 1.25 } as const

/** The Harness: planned, being built, not merged yet. Pointed at, a light runs along the wire, behind the tiles. */
export function HarnessPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const x = useTransform(useRun('pass', pointed), (at) => `${100 * (at - 1)}%`)
  return (
    <Picture
      ref={ref}
      low
      words={
        <>
          <Word className='w-20'>Plan</Word>
          <Word className='w-20'>Build</Word>
          <Word className='w-20' quiet>
            Merge
          </Word>
        </>
      }
    >
      {/* as wide as the wire from the first tile's middle to the last one's, the light at its end */}
      <motion.span className='absolute inset-x-10 top-1/2' style={{ x }}>
        <WireLight className='left-full' />
      </motion.span>
      <Tile at='done'>
        <Agent name='Planner' />
      </Tile>
      <span className='h-px flex-1 bg-success/60' />
      <Tile at='working'>
        <Agent name='Developer' />
      </Tile>
      <span className='h-px flex-1 bg-foreground/20' />
      <Tile at='idle'>
        <GitMerge {...MARK} />
      </Tile>
    </Picture>
  )
}

/** The pipe's way from the document to the merged code: up, over, down and on, the same from either end. */
const WAY =
  'M0 56H26A20 20 0 0 0 46 36V32A20 20 0 0 1 66 12H69A20 20 0 0 1 89 32V80A20 20 0 0 0 109 100H112A20 20 0 0 0 132 80V76A20 20 0 0 1 152 56H178'

/** The light in the pipe: strokes laid over each other round one point of the way, each shorter than the last, in hundredths
 * of the way, so it dies away softly to both sides. */
const LIGHT = Array.from({ length: 16 }, (_, n) => 46 - n * 2.75)
const LIGHT_AT = 46
/** What the light goes in one round: all of the way, and its own length out of sight. */
const LIGHT_ROUND = 100 + 46

/** The Factory: a document, one flat pipe, merged code. The pipe has the measures of the Factory page's (deploy-pipe.js).
 * Pointed at, the light runs on into the merged code, and another comes from the document. */
export function FactoryPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const strokeDashoffset = useTransform(useRun('loop', pointed), (at) => {
    const gone = at * LIGHT_ROUND
    // once it is wholly in the merged code it is behind the document
    return LIGHT_AT + gone > LIGHT_ROUND - LIGHT_AT / 2 ? LIGHT_ROUND - gone : -gone
  })
  return (
    <Picture
      ref={ref}
      low
      words={
        <>
          <Word className='w-17'>Document</Word>
          <Word className='w-20'>Merged code</Word>
        </>
      }
    >
      <svg viewBox='0 0 68 90' fill='none' className='relative z-1 w-17 shrink-0'>
        <path
          d='M4 1H48L67 20V85Q67 89 63 89H5Q1 89 1 85V4Q1 1 4 1Z'
          strokeWidth={1.25}
          strokeLinejoin='round'
          className='fill-card stroke-foreground/50'
        />
        <path d='M48 1V16Q48 20 52 20H67' strokeWidth={1.25} strokeLinejoin='round' className='stroke-foreground/50' />
        <path
          d='M15 37H53M15 52H53M15 67H40'
          strokeWidth={5}
          strokeLinecap='round'
          className='stroke-muted-foreground/25'
        />
      </svg>
      {/* a little under the document and the tile, so its ends never show */}
      <svg viewBox='0 0 178 112' fill='none' className='-mx-0.5 min-w-0 flex-1 overflow-visible'>
        <path d={WAY} strokeWidth={PIPE.wide} className='stroke-muted-foreground/60' />
        <path d={WAY} strokeWidth={PIPE.wide - 2 * TUBE.edge} className='stroke-card' />
        <path d={WAY} strokeWidth={TUBE.groove} className='stroke-foreground/20 dark:stroke-background' />
        <path d={WAY} strokeWidth={TUBE.fire.wide} className='stroke-ring/35' />
        <motion.g style={{ strokeDashoffset }}>
          {LIGHT.map((long) => (
            <path
              key={long}
              d={WAY}
              pathLength={100}
              strokeDasharray={`0 ${LIGHT_AT - long / 2} ${long} 300`}
              strokeWidth={TUBE.fire.wide}
              className='stroke-ring/20'
            />
          ))}
        </motion.g>
      </svg>
      <Tile at='done'>
        <GitMerge {...MARK} />
      </Tile>
    </Picture>
  )
}

/** The runs the Brain reads, a row to a task: one row keeps failing. */
const RUNS = [0, 1, 2, 3]
const FAILING = 2
const FAILED = [true, false, true, true]

/** The Brain: the failure that comes back, framed, and the fix it proposes for it. Pointed at, the failures
 * pulse once, and then the fix lights. */
export function BrainPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const pulse = useTransform(useRun('pass', pointed), (at) => swell(at, 0, 0.6))
  const lit = useTransform(useRun('hold', pointed), [0.5, 1], [0, 1])
  return (
    <Picture
      ref={ref}
      low
      words={
        <>
          <Word className='flex-1'>Same failure</Word>
          <span className='w-10' />
          <Word className='w-20'>Proposed fix</Word>
        </>
      }
    >
      <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
        {[0, 1, 2, 3, 4].map((row) => (
          <span
            key={row}
            className={cn('flex gap-2.5 px-2.5', row === FAILING && 'rounded-xl border border-ring/70 py-1.5')}
          >
            {RUNS.map((run) => (
              <span
                key={run}
                className={cn(
                  'h-3 flex-1 rounded-xs',
                  row === FAILING && FAILED[run]
                    ? 'relative border border-destructive/50 bg-destructive/15'
                    : 'bg-muted-foreground/25'
                )}
              >
                {row === FAILING && FAILED[run] && (
                  <motion.span className='absolute inset-0 bg-destructive/25' style={{ opacity: pulse }} />
                )}
              </span>
            ))}
          </span>
        ))}
      </span>
      <span className='h-px w-10 shrink-0 bg-ring/70' />
      <Tile at='proposed'>
        <motion.span
          className='absolute -inset-px rounded-2xl border border-ring bg-ring/15'
          style={{ opacity: lit }}
        />
        <Wrench {...MARK} />
      </Tile>
    </Picture>
  )
}

/** What the Log has recorded, each row as long as its record; the last one is being written. */
const RECORDS = [
  { step: 'Plan', long: 'w-full' },
  { step: 'Review', long: 'w-3/4' },
  { step: 'Check', long: 'w-5/6' },
  { step: 'Merge', long: 'w-1/2', now: true }
]

/** The Log: four steps on one line, the last one live. Its rows are the picture's words, so it takes the whole box. Pointed
 * at, the live one breathes. */
export function LogPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const breath = useTransform(useRun('loop', pointed), (at) => swell(at))
  const scale = useTransform(breath, [0, 1], [1, 1.4])
  return (
    <div ref={ref} className='relative mx-auto mt-2 flex h-45 w-full max-w-84 flex-col justify-between'>
      <span className='absolute inset-y-4 left-4 w-px bg-foreground/20' />
      {RECORDS.map(({ step, long, now }) => (
        <span key={step} className='flex items-center gap-3.5'>
          <span
            className={cn(
              'relative flex size-8 shrink-0 items-center justify-center rounded-full border bg-card',
              now ? 'border-ring text-ring' : TILE.done
            )}
          >
            {now ? (
              <>
                <motion.span className='absolute inset-0 rounded-full bg-ring/20' style={{ opacity: breath }} />
                <motion.span className='size-2.5 rounded-full bg-ring' style={{ scale }} />
              </>
            ) : (
              <Check className='size-4' strokeWidth={1.75} />
            )}
          </span>
          <Word className='w-14 justify-start'>{step}</Word>
          <span className='flex-1'>
            <span className={cn('block h-2.5 rounded-full bg-muted-foreground/25', long)} />
          </span>
        </span>
      ))}
    </div>
  )
}

/** The Engine's run, round a ring 160 across: where on it a point stands, by its angle from the right, clockwise. */
const RING = 64
const onRing = (angle: number): [number, number] => {
  const turn = (angle * Math.PI) / 180
  // short numbers, so the server's and the browser's are the same text
  return [Math.cos(turn), Math.sin(turn)].map((v) => Number((80 + RING * v).toFixed(2))) as [number, number]
}
const START = onRing(-90)
const CHECKPOINTS = [START, onRing(-10), onRing(70)]
const HALT = onRing(150)

/** The Engine: a run halted between two checkpoints, with the rest of its way still open. Pointed at, it
 * resumes and goes the rest of the way. */
export function EnginePicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const run = useRun('hold', pointed)
  const strokeDashoffset = useTransform(run, [0.2, 1], [1, 0])
  const halted = useTransform(run, [0, 0.3], [1, 0])
  const resumed = useTransform(run, [0.2, 0.5], [0, 1])
  return (
    <Picture ref={ref} words={<Word className='flex-1'>Halt and resume</Word>}>
      <span className='relative mx-auto flex size-40 items-center justify-center'>
        <svg viewBox='0 0 160 160' fill='none' className='absolute inset-0 size-full'>
          <path
            d={`M${HALT}A${RING} ${RING} 0 0 1 ${START}`}
            strokeWidth={1.5}
            strokeDasharray='4 6'
            className='stroke-muted-foreground/70'
          />
          <motion.path
            d={`M${HALT}A${RING} ${RING} 0 0 1 ${START}`}
            pathLength={1}
            strokeWidth={2}
            strokeDasharray='1 2'
            style={{ strokeDashoffset }}
            className='stroke-success'
          />
          <path d={`M${START}A${RING} ${RING} 0 1 1 ${HALT}`} strokeWidth={2} className='stroke-success' />
          {CHECKPOINTS.map(([x, y]) => (
            <g key={x} className='text-success'>
              <circle cx={x} cy={y} r={12.5} strokeWidth={1.5} className='fill-card stroke-current' />
              <Check x={x - 8} y={y - 8} size={16} strokeWidth={2} />
            </g>
          ))}
          <g className='text-ring'>
            <circle cx={HALT[0]} cy={HALT[1]} r={17} strokeWidth={1.5} className='fill-card stroke-current' />
            <motion.g style={{ opacity: halted }}>
              <Pause x={HALT[0] - 9} y={HALT[1] - 9} size={18} strokeWidth={0} fill='currentColor' />
            </motion.g>
            <motion.g style={{ opacity: resumed }}>
              <Play x={HALT[0] - 8} y={HALT[1] - 8} size={16} strokeWidth={0} fill='currentColor' />
            </motion.g>
          </g>
        </svg>
        <span className='flex size-14 text-foreground'>
          <NamedIcon name='Vinaya Engine' size='fill' still />
        </span>
      </span>
    </Picture>
  )
}

/** The wires from the three steps to the Log, in a box 100 wide that is stretched to the room there is: the heights they
 * start at, all ending in the middle, and how far along each one its event is. */
const WIRES = [
  { from: 24, sent: 0.2 },
  { from: 80, sent: 0.45 },
  { from: 136, sent: 0.75 }
]
/** A share as short as a browser writes it, so the server's text and the browser's are one. */
const percent = (share: number) => `${Number(share.toFixed(2))}%`

/** An event on its wire, moved along the curve drawn below: a box as large as the wires', the light in its last corner, so
 * the box's own size carries it and it never reaches past the wires. Gone into the Log, it is sent again. */
function SentEvent({ from, sent, run }: { from: number; sent: number; run: MotionValue<number> }) {
  const along = (at: number) => (sent + at) % 1
  const x = useTransform(run, (at) => {
    const t = along(at)
    return percent(3 * (1 - t) ** 2 * t * 50 + 3 * (1 - t) * t ** 2 * 45 + t ** 3 * 100 - 100)
  })
  const y = useTransform(run, (at) => {
    const t = along(at)
    return percent((from + (80 - from) * (3 * (1 - t) * t ** 2 + t ** 3)) / 1.6 - 100)
  })
  // it fades at both ends of the wire, where it starts again
  const opacity = useTransform(run, (at) => Math.min(1, along(at) * 10, (1 - along(at)) * 10))
  return (
    <motion.span className='absolute inset-0' style={{ x, y, opacity }}>
      <WireLight className='top-full left-full' />
    </motion.span>
  )
}

/** The Log SDK: the steps of a workflow of your own, each sending its events to the Log. Pointed at, the
 * events run along their wires into it. */
export function SdkPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const run = useRun('loop', pointed)
  return (
    <Picture
      ref={ref}
      words={
        <>
          <Word className='w-24'>Your workflow</Word>
          <Word className='w-20'>Log</Word>
        </>
      }
    >
      <span className='relative flex h-full w-24 shrink-0 flex-col items-center justify-between py-1'>
        <span className='absolute inset-y-6 w-px bg-foreground/20' />
        {WIRES.map(({ from }) => (
          <span
            key={from}
            className='relative z-1 flex size-10 items-center justify-center rounded-lg border border-foreground/40 bg-card'
          >
            <span className='size-2.5 rounded-full bg-muted-foreground' />
          </span>
        ))}
      </span>
      {/* from the steps' own edge, which stands in from their column's */}
      <span className='relative -ml-7 h-full flex-1'>
        <svg viewBox='0 0 100 160' preserveAspectRatio='none' fill='none' className='absolute inset-0 size-full'>
          {WIRES.map(({ from }) => (
            <path
              key={from}
              d={`M0 ${from}C50 ${from} 45 80 100 80`}
              vectorEffect='non-scaling-stroke'
              strokeWidth={1.25}
              className='stroke-foreground/25'
            />
          ))}
        </svg>
        {WIRES.map(({ from, sent }) => (
          <SentEvent key={from} from={from} sent={sent} run={run} />
        ))}
      </span>
      <span className='flex size-20 shrink-0 text-foreground'>
        <NamedIcon name='Log' size='fill' still />
      </span>
    </Picture>
  )
}
