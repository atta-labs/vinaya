'use client'

import { Card, Text, cn } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'

type Run = [text: string, style: number]

/**
 * Every class `scripts/cast-frames.ts` can name. Tailwind scans source files, not the recordings' JSON, so the list
 * is written here for it to find; a class the converter learns must be added here too.
 */
export const CAST_CLASSES = [
  'text-destructive text-chart-1 text-chart-2 text-chart-3 text-chart-4 text-primary text-muted-foreground',
  'bg-foreground/10 font-bold italic underline'
] as const

/** A real terminal recording, as `scripts/cast-frames.ts` turned it into screens. */
export interface Cast {
  cols: number
  rows: number
  /** Seconds, after idle trimming. */
  duration: number
  /** Theme classes, one per style index a run names. */
  styles: string[]
  /** Each screen as the rows that changed from the one before. */
  frames: { t: number; d: [number, Run[]][] }[]
}

/** How long the last screen stays before the recording starts again, in seconds. */
export const CAST_HOLD = 3
/** The window's height beyond its text, in rem: the window bar (two rem and its border) and the text's padding. */
const CHROME_Y = 3.1
/** The window's width beyond its text, in rem: the text's padding. */
const CHROME_X = 1.25
/** How many times faster than recorded the player plays by default. */
export const CAST_SPEED = 1.5

/**
 * Plays a real recorded terminal session in a macOS window. The screens were drawn by a terminal emulator at build
 * time; this plays them at the recording's own pace (`speed` times faster) while the window is `active` and on
 * screen, from the start each time it becomes active, and starts again after a pause on the last screen. Off screen it
 * pauses; with reduced motion it shows the last screen and does not play. Text is text, coloured by theme classes: it
 * follows the light and the dark theme and stays sharp at any size, scaled to fit the window. Rows the recording never
 * writes, below its last written one, are left out, so the text is as large as the window allows.
 *
 * The recording is fetched from `src` (a JSON under `public/casts`) when the window mounts, so the page's script does
 * not carry it; until it arrives the window stands empty at the recording's size.
 */
export function CastPlayer({
  src,
  title,
  active = true,
  from = 0,
  to = Number.POSITIVE_INFINITY,
  speed = CAST_SPEED,
  cols = 100,
  rows = 32,
  className
}: {
  src: string
  /** The window's title, as a terminal app shows it: `claude — ~/code/notes`. */
  title: string
  /** Whether this window is the one on show: a window waiting its turn does not play. */
  active?: boolean
  /** The part of the recording to play, in seconds of the recording: from `from` to `to` (its end by default). */
  from?: number
  to?: number
  speed?: number
  /** The recording's size, for the empty window drawn while it loads. */
  cols?: number
  rows?: number
  className?: string
}) {
  const [cast, setCast] = useState<Cast | null>(null)
  useEffect(() => {
    let live = true
    fetch(src)
      .then((response) => response.json() as Promise<Cast>)
      .then((loaded) => live && setCast(loaded))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [src])
  const loaded = cast ?? { cols, rows, duration: 1, styles: [''], frames: [] }
  const box = useRef<HTMLDivElement>(null)
  const visible = useOnScreen(box)
  const still = useReducedMotion() === true
  const end = Math.min(to, loaded.duration)
  const at = usePlayhead(loaded, active && visible && !still, speed, from, end)
  return (
    <CastScreen ref={box} cast={loaded} at={still ? frameAt(loaded, end) : at} title={title} className={className} />
  )
}

/** Whether the element is on screen at all. */
function useOnScreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const watch = new IntersectionObserver(([entry]) => setOn(entry?.isIntersecting ?? false))
    watch.observe(el)
    return () => watch.disconnect()
  }, [ref])
  return on
}

/** The index of the last screen shown at `time` seconds into the recording, -1 before the first. */
function frameAt(cast: Cast, time: number): number {
  let at = -1
  for (let lo = 0, hi = cast.frames.length - 1; lo <= hi; ) {
    const mid = (lo + hi) >> 1
    if ((cast.frames[mid]?.t ?? Number.POSITIVE_INFINITY) <= time) {
      at = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return at
}

/**
 * The index of the screen due now, playing the recording from `from` to `to`. The clock runs only while `playing`,
 * starts over at `from` each time playing begins or the part changes, and wraps after the last screen's hold; the
 * component re-renders only when the screen changes.
 */
function usePlayhead(cast: Cast, playing: boolean, speed: number, from: number, to: number): number {
  const [at, setAt] = useState(-1)
  useEffect(() => {
    if (!playing || cast.frames.length === 0) return
    const length = Math.max(0, to - from)
    const loop = length + CAST_HOLD
    const start = performance.now()
    let shown = -2
    let id = 0
    const tick = (now: number) => {
      const next = frameAt(cast, from + Math.min(length, (((now - start) / 1000) * speed) % loop))
      if (next !== shown) {
        shown = next
        setAt(next)
      }
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [cast, playing, speed, from, to])
  return at
}

function CastScreen({
  ref,
  cast,
  at,
  title,
  className
}: {
  ref: React.Ref<HTMLDivElement>
  cast: Cast
  at: number
  title: string
  className?: string
}) {
  // every screen in full, each sharing the rows it did not change with the one before
  const screens = useMemo(() => {
    let rows: Run[][] = Array.from({ length: cast.rows }, () => [])
    return cast.frames.map((frame) => {
      rows = rows.slice()
      for (const [y, runs] of frame.d) rows[y] = runs
      return rows
    })
  }, [cast])
  const rows = screens[at] ?? []
  // the rows the recording ever writes: everything below the last of them stays blank, so it is not drawn
  const used = useMemo(() => {
    let last = 0
    for (const frame of cast.frames)
      for (const [y, runs] of frame.d) if (runs.some(([text]) => text.trim() !== '')) last = Math.max(last, y + 1)
    return last || cast.rows
  }, [cast])
  return (
    // the window takes the recording's own shape: as wide as the box allows and as tall as its text, the text's
    // columns to rows (a cell about 0.6em wide, a row 1.25em tall) plus the window bar and padding (CHROME_Y, CHROME_X),
    // centred in the box, so no empty band is left under the last row
    <div ref={ref} className={cn('@container-[size] flex h-full min-h-0 items-center justify-center', className)}>
      <Card
        variant='terminal'
        className='flex min-h-0 flex-col overflow-hidden'
        style={{
          width: `min(100cqw, (100cqh - ${CHROME_Y}rem) * ${(cast.cols * 0.6) / (used * 1.25)} + ${CHROME_X}rem)`
        }}
      >
        {/* the macOS window bar the site's drawn terminals wear: three lights and the window's title */}
        <Text
          as='div'
          family='mono'
          size='xs'
          tone='muted'
          className='relative flex items-center gap-1.5 border-b border-border px-3 py-2'
        >
          <i className='size-2.5 rounded-full bg-destructive' />
          <i className='size-2.5 rounded-full bg-warning' />
          <i className='size-2.5 rounded-full bg-success' />
          <span className='absolute inset-x-0 truncate px-16 text-center'>{title}</span>
        </Text>
        <div className='@container min-h-0 px-2.5 py-2'>
          <Text
            as='div'
            family='mono'
            leading='tight'
            tone='foreground'
            // the size at which the recording's columns fill the window's width; its rows then fill its height
            style={{ fontSize: `calc(100cqw / ${cast.cols * 0.6})` }}
            aria-hidden
          >
            {Array.from({ length: used }, (_, y) => (
              <div key={y} className='h-[1.25em] whitespace-pre'>
                {(rows[y] ?? []).map(([text, style], x) => (
                  <span key={x} className={cast.styles[style] || undefined}>
                    {text}
                  </span>
                ))}
              </div>
            ))}
          </Text>
        </div>
      </Card>
    </div>
  )
}
