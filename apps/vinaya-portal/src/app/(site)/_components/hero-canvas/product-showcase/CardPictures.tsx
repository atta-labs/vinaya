'use client'

import { cn, Text, STATION_ONE_INK as ONE_INK, STATION_TONES as TILE, WireLight } from '@vinaya/ui'
import { Check, GitMerge, Pause, Play, Wrench } from 'lucide-react'
import { animate, type MotionValue, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react'
import { NamedIcon } from '../../icons'
import { ShippingIcon } from '../../icons/topics'
import { PIPE } from '../../hero-factory/deploy'
import { TUBE } from '../../hero-factory/deploy-pipe'
import { move } from '../../hero-spec/motion'
import type { At } from './HarnessShot'

/* The landing cards' pictures, one to a product: a few large shapes and at most three words, still until the
   card is pointed at or focused from the keyboard, and then one quiet motion. They are
   laid out as page content, not scaled as one drawing, so the words keep their size on a phone. Every picture is as tall as
   every other and ends on the same line: its words, or the last row of the Log's. */

/** How long one pass takes, in seconds: a motion of several beats takes up to two, a round of a slow loop three. Every one runs on the heroes' curve, `move`. */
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
 * How far a card's motion is, from 0, the picture at rest. A `pass` runs once to 1 and is at rest there too, always
 * finishes, and then calls `onEnd`. A `loop` goes round slowly, 1 being 0 again, and goes to the nearer of the two when the
 * card is left. A `hold` stays at 1 while the card is pointed at, and goes back. A pass and a hold get there in `long`.
 * Left before its first frame, a loop or a hold is still at 0 and is only halted there.
 */
function useRun(how: 'pass' | 'loop' | 'hold', pointed: boolean, long = PASS, onEnd?: () => void) {
  const at = useMotionValue(0)
  const end = useRef(onEnd)
  end.current = onEnd
  useEffect(() => {
    const rest = () => at.set(0)
    const halt = () => {
      at.stop()
      rest()
    }
    if (how === 'hold') {
      if (pointed || at.get() > 0) animate(at, pointed ? 1 : 0, { duration: pointed ? long : PASS, ease: move })
      else halt()
    } else if (how === 'pass') {
      if (pointed && !at.isAnimating()) {
        const onComplete = () => {
          rest()
          end.current?.()
        }
        animate(at, 1, { duration: long, ease: move, onComplete })
      }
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
    } else {
      halt()
    }
  }, [at, how, long, pointed])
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

/** A word that becomes another in the same place. One goes before the other comes, as they do not lie on each other letter for
 * letter. The first may be `quiet`; what it becomes is in full ink. */
function Reworded({
  at,
  className,
  quiet,
  from,
  to
}: {
  at: MotionValue<number>
  className: string
  quiet?: boolean
  from: string
  to: string
}) {
  const before = useTransform(at, [0, 0.5], [1, 0])
  const after = useTransform(at, [0.5, 1], [0, 1])
  return (
    <span className={cn('grid', className)}>
      <motion.span className='col-start-1 row-start-1' style={{ opacity: before }}>
        <Word quiet={quiet}>{from}</Word>
      </motion.span>
      <motion.span className='col-start-1 row-start-1' style={{ opacity: after }}>
        <Word>{to}</Word>
      </motion.span>
    </span>
  )
}

/** A large tile with one drawing in it, in a station's inks, or in the accent for what is proposed. */
function Tile({ at, children }: { at: At | 'finished' | 'proposed'; children: ReactNode }) {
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

/** What a tile turns into: another border and a faint fill laid over its own, and a drawing in the same ink if it has one. */
function Turned({
  opacity,
  className,
  children
}: {
  opacity: MotionValue<number>
  className: string
  children?: ReactNode
}) {
  return (
    <motion.span
      className={cn('absolute -inset-px flex items-center justify-center rounded-2xl border', className)}
      style={{ opacity }}
    >
      {children}
    </motion.span>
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

/** The Harness: planned, being built, not merged yet. Pointed at, a light runs along the wire, behind the tiles, turns the
 * way to the merge green as it goes, and the pull request is merged: purple, as it is wherever the product shows one. */
export function HarnessPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const run = useRun('hold', pointed, 1.5 * PASS)
  const way = useTransform(run, [0, 0.7], [0, 1])
  const x = useTransform(way, (at) => `${100 * (at - 1)}%`)
  // the stretch between the last two tiles, which the light passes in this part of its way
  const passed = useTransform(way, [0.66, 0.84], [0, 1])
  const merged = useTransform(run, [0.6, 0.85], [0, 1])
  return (
    <Picture
      ref={ref}
      low
      words={
        <>
          <Word className='w-20'>Plan</Word>
          <Word className='w-20'>Build</Word>
          <Reworded at={merged} className='w-20' quiet from='Merge' to='Merged' />
        </>
      }
    >
      {/* as wide as the wire from the first tile's middle to the last one's, the light at its end; it is gone before the
          picture goes back, so nothing runs backwards */}
      <motion.span
        className='absolute inset-x-10 top-1/2'
        style={{ x }}
        initial={false}
        animate={{ opacity: pointed ? 1 : 0 }}
        transition={{ duration: PASS / 6, ease: move }}
      >
        <WireLight className='left-full' />
      </motion.span>
      <Tile at='done'>
        <Agent name='Planner' />
      </Tile>
      <span className='h-px flex-1 bg-success/60' />
      <Tile at='working'>
        <Agent name='Developer' />
      </Tile>
      <span className='h-px flex-1 bg-foreground/20'>
        <motion.span className='block h-px origin-left bg-success/60' style={{ scaleX: passed }} />
      </span>
      <Tile at='idle'>
        <GitMerge {...MARK} />
        <Turned opacity={merged} className='border-chart-5 bg-chart-5/10 text-chart-5'>
          <GitMerge {...MARK} />
        </Turned>
      </Tile>
    </Picture>
  )
}

/** The pipe's way from the document to the shipped code: up, over, down and on, the same from either end. */
const WAY =
  'M0 56H26A20 20 0 0 0 46 36V32A20 20 0 0 1 66 12H69A20 20 0 0 1 89 32V80A20 20 0 0 0 109 100H112A20 20 0 0 0 132 80V76A20 20 0 0 1 152 56H178'

/** The light in the pipe: strokes laid over each other round one point of the way, each shorter than the last, in hundredths
 * of the way, so it dies away softly to both sides. */
const LIGHT = Array.from({ length: 16 }, (_, n) => 46 - n * 2.75)
const LIGHT_AT = 46
/** What the light goes in one round: all of the way, and its own length out of sight. */
const LIGHT_ROUND = 100 + 46

/** Shipped code's blue: the theme's blue is its second series colour in light and its third in dark. */
const SHIPPED = 'border-chart-2 bg-chart-2/10 text-chart-2 dark:border-chart-3 dark:bg-chart-3/10 dark:text-chart-3'

/** The Factory: a document, one flat pipe, shipped code. The pipe has the measures of the Factory page's (deploy-pipe.js).
 * Pointed at, the light runs on into the shipped code, whose grey ship turns blue as it takes it in and grey again before
 * the next one comes from the document. */
export function FactoryPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const run = useRun('loop', pointed)
  const taken = useTransform(run, [0.25, 0.45, 0.75, 1], [0, 1, 1, 0])
  const strokeDashoffset = useTransform(run, (at) => {
    const gone = at * LIGHT_ROUND
    // once it is wholly in the shipped code it is behind the document
    return LIGHT_AT + gone > LIGHT_ROUND - LIGHT_AT / 2 ? LIGHT_ROUND - gone : -gone
  })
  return (
    <Picture
      ref={ref}
      low
      words={
        <>
          <Word className='w-17'>Document</Word>
          <Word className='w-20'>Shipped code</Word>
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
      <Tile at='finished'>
        <ShippingIcon className='size-11' />
        <Turned opacity={taken} className={SHIPPED}>
          <ShippingIcon className='size-11' />
        </Turned>
      </Tile>
    </Picture>
  )
}

/** The runs the Brain reads, a row to a task: one row keeps failing. */
const RUNS = [0, 1, 2, 3]
const FAILING = 2
const FAILED = [0, 2, 3]

/** A run that failed: `nth` of the failures, it passes in its turn, once the fix is in. */
function FailedRun({ nth, run, pulse }: { nth: number; run: MotionValue<number>; pulse: MotionValue<number> }) {
  const passes = useTransform(run, [0.5 + nth * 0.11, 0.68 + nth * 0.11], [0, 1])
  const fails = useTransform(passes, [0, 1], [1, 0])
  return (
    <span className='relative h-3 flex-1'>
      <motion.span
        className='absolute inset-0 rounded-xs border border-destructive/50 bg-destructive/15'
        style={{ opacity: fails }}
      >
        <motion.span className='absolute inset-0 bg-destructive/25' style={{ opacity: pulse }} />
      </motion.span>
      <motion.span
        className='absolute inset-0 rounded-xs border border-success/50 bg-success/25 dark:border-success dark:bg-success/50'
        style={{ opacity: passes }}
      />
    </span>
  )
}

/** The Brain: the failure that comes back, framed, and the fix it proposes for it. Pointed at, the failures
 * pulse once, the fix lights, and then the same task passes, one run after another, and is
 * fixed, the fix merged. */
export function BrainPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const pulse = useTransform(useRun('pass', pointed), (at) => swell(at, 0, 0.6))
  const run = useRun('hold', pointed, 2 * PASS)
  const lit = useTransform(run, [0.3, 0.5], [0, 1])
  // once the last run has passed
  const fixed = useTransform(run, [0.88, 1], [0, 1])
  return (
    <Picture
      ref={ref}
      low
      words={
        <>
          <Reworded at={fixed} className='flex-1' from='Same failure' to='Fixed' />
          <span className='w-10' />
          <Reworded at={fixed} className='w-20' from='Proposed fix' to='Fix merged' />
        </>
      }
    >
      <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
        {[0, 1, 2, 3, 4].map((row) => (
          <span
            key={row}
            className={cn('flex gap-2.5 px-2.5', row === FAILING && 'rounded-xl border border-ring/70 py-1.5')}
          >
            {RUNS.map((n) =>
              row === FAILING && FAILED.includes(n) ? (
                <FailedRun key={n} nth={FAILED.indexOf(n)} run={run} pulse={pulse} />
              ) : (
                <span key={n} className='h-3 flex-1 rounded-xs bg-muted-foreground/25' />
              )
            )}
          </span>
        ))}
      </span>
      <span className='h-px w-10 shrink-0 bg-ring/70' />
      <Tile at='proposed'>
        <Turned opacity={lit} className='border-ring bg-ring/15' />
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

/** A row of the Log. While the Log is written over, its mark and its record go, and in its turn the record grows from the
 * left to its length and the mark comes with it. Its step stays. */
function Recorded({
  record: { step, long, now },
  nth,
  writing,
  breath
}: {
  record: (typeof RECORDS)[number]
  nth: number
  writing: MotionValue<number>
  breath: MotionValue<number>
}) {
  const from = 0.16 + nth * 0.2
  const written = useTransform(writing, [from, from + 0.22], [0, 1])
  // at rest, and until the old record is gone, the row is whole
  const grown = useTransform(() => (writing.get() < 0.12 ? 1 : written.get()))
  const bar = useTransform(() => (writing.get() < 0.12 ? 1 - writing.get() / 0.12 : 1))
  const mark = useTransform(() => (writing.get() < 0.12 ? bar.get() : written.get()))
  const waits = useTransform(mark, [0, 1], [1, 0])
  const scale = useTransform(breath, [0, 1], [1, 1.5])
  const halo = useTransform(breath, [0, 1], [1, 1.35])
  return (
    <span className='flex items-center gap-3.5'>
      <span className='relative flex size-8 shrink-0 rounded-full bg-card'>
        {now && (
          <motion.span className='absolute inset-0 rounded-full bg-ring/25' style={{ opacity: breath, scale: halo }} />
        )}
        <motion.span className='absolute inset-0 rounded-full border border-border' style={{ opacity: waits }} />
        <motion.span
          className={cn(
            'relative flex size-8 items-center justify-center rounded-full border',
            now ? 'border-ring text-ring' : TILE.done
          )}
          style={{ opacity: mark }}
        >
          {now ? (
            <motion.span className='size-2.5 rounded-full bg-ring' style={{ scale }} />
          ) : (
            <Check className='size-4' strokeWidth={1.75} />
          )}
        </motion.span>
      </span>
      <Word className='w-14 justify-start'>{step}</Word>
      <span className='flex-1'>
        <motion.span
          className={cn('block h-2.5 origin-left rounded-full bg-muted-foreground/25', long)}
          style={{ scaleX: grown, opacity: bar }}
        />
      </span>
    </span>
  )
}

/** The Log: four steps on one line, the last one live. Its rows are the picture's words, so it takes the whole box. Pointed
 * at, it is written again from the top, and then the live one breathes. */
export function LogPicture() {
  const { ref, pointed } = usePointed<HTMLDivElement>()
  const [written, setWritten] = useState(false)
  // told as the card is left, or once a pass that outlasts the visit ends, so the next visit starts without it
  useEffect(() => {
    if (!pointed && written) setWritten(false)
  }, [pointed, written])
  const writing = useRun('pass', pointed, 2 * PASS, () => setWritten(true))
  const breath = useTransform(useRun('loop', pointed && written), (at) => swell(at))
  return (
    <div ref={ref} className='relative mx-auto mt-2 flex h-45 w-full max-w-84 flex-col justify-between'>
      <span className='absolute inset-y-4 left-4 w-px bg-foreground/20' />
      {RECORDS.map((record, nth) => (
        <Recorded key={record.step} record={record} nth={nth} writing={writing} breath={breath} />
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
