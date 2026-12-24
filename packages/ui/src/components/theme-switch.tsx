'use client'

import * as Ariakit from '@ariakit/react'
import type { CMSTheme } from '@vinaya/cms'
import { AnimatePresence, motion, useAnimate, useReducedMotion } from 'motion/react'
import { useEffect, useId, useRef, useState } from 'react'
import { COLOR_SCHEME_ATTRIBUTE, type ColorScheme } from '../lib/color-scheme'
import { useTheme } from '../lib/theme-context'
import { cn } from '../lib/utils'
import { CraftedHexagon } from './crafted-hexagon'
import { RadioGroup, RadioItem } from './radio-group'
import { HEXAGON_FRAME, SURFACE_FADE_MS, SurfaceItems, useSurface } from './surface-items'

export interface ThemeSwitchProps {
  /** The themes to offer, one hexagon each. */
  themes: CMSTheme[]
  /**
   * How the list deploys from the trigger: `down`, one column below it; `sides`, one row along an edge. With its own
   * trigger, `sides` is one hexagon in two halves: the coloured one opens the themes to its left, the textured one the
   * surfaces to its right. On a phone, too narrow for one line, the themes fold into rows of three.
   */
  direction?: 'down' | 'sides'
  /**
   * What the list hangs from. By default the current theme's hexagon, set in the frame's own colour (`--secondary`) as
   * if an edge thickened into it, and then the list offers only the other themes. Pass another element (the
   * colour-scheme toggle) to hang the list from it instead; the list then offers every theme, the current one larger.
   */
  children?: React.ReactNode
}

export interface ThemeSwitchRowProps {
  /** The themes to offer, one hexagon each, left to right. */
  themes: CMSTheme[]
  className?: string
}

/** A pointy-top hexagon in a 24-unit box, and the same hexagon at about a quarter of its size. */
const OUTER = '12,1.5 21.1,6.75 21.1,17.25 12,22.5 2.9,17.25 2.9,6.75'
/** The left half of the outer one, held back from the middle by half its line, so no colour crosses it. */
const LEFT_HALF = '11.37,1.86 11.37,22.14 2.9,17.25 2.9,6.75'
const INNER = '12,9 14.6,10.5 14.6,13.5 12,15 9.4,13.5 9.4,10.5'

const SPRING = { type: 'spring', stiffness: 700, damping: 32 } as const
/** Every size change of a hexagon: one soft spring with no overshoot, so it grows and shrinks without a jump. */
const GROW = { type: 'spring', visualDuration: 0.32, bounce: 0 } as const
/** A row swatch's half turn: quick out, long soft landing, and a new one picks up from wherever the last one is. */
const TURN = { type: 'spring', visualDuration: 0.45, bounce: 0 } as const

/** A clicked hexagon's spin: one full turn, fast at first, slowing to rest. */
const SPIN = { duration: 0.8, ease: [0.25, 1, 0.5, 1] } as const
/** The pick's pulse: one quick beat of the hexagon itself, out and back. */
const PULSE = { duration: 0.45, ease: 'easeInOut' } as const

/** A theme's own value for one colour field in one scheme — data from the CMS theme document, not a colour of ours. */
function themeColor(theme: CMSTheme, scheme: ColorScheme, field: string): string | undefined {
  const raw = theme[scheme]?.[field] ?? theme[scheme === 'dark' ? 'light' : 'dark']?.[field]
  return typeof raw === 'string' ? raw : (raw as { value?: string } | undefined)?.value
}

/** The page's current colour scheme, following the toggle as it flips `data-theme`. */
function useScheme(): ColorScheme {
  const [scheme, setScheme] = useState<ColorScheme>('dark')
  useEffect(() => {
    const read = () =>
      setScheme(document.documentElement.getAttribute(COLOR_SCHEME_ATTRIBUTE) === 'light' ? 'light' : 'dark')
    read()
    const watch = new MutationObserver(read)
    watch.observe(document.documentElement, { attributes: true, attributeFilter: [COLOR_SCHEME_ATTRIBUTE] })
    return () => watch.disconnect()
  }, [])
  return scheme
}

/**
 * One theme's swatch: this scheme's background as the body and its ring as the outline, and a small core in the other
 * scheme's background edged in that scheme's primary, which tells apart themes that share their colours in one scheme. Once picked, it splits
 * down the middle into background and primary, the core still in the middle. Every click spins it one full turn and
 * makes it beat once.
 */
function Swatch({
  theme,
  scheme,
  active,
  turns,
  className
}: {
  theme: CMSTheme
  scheme: ColorScheme
  active: boolean
  /** How many times it has been clicked: each click adds a full turn. */
  turns: number
  className?: string
}) {
  const reduce = useReducedMotion() ?? false
  // The outer hexagon is the theme in the page's scheme: its background as the body, its ring as the line. The core is
  // the theme in the other scheme: that scheme's background, edged in that scheme's primary. Themes that copy each
  // other in one scheme still differ in the other: on a light page Ink Dark's core is navy edged in beige, Factory
  // Soft's black edged in white.
  const other = scheme === 'dark' ? 'light' : 'dark'
  const body = themeColor(theme, scheme, 'background')
  const primary = themeColor(theme, scheme, 'primary')
  const line = themeColor(theme, scheme, 'ring') ?? primary
  const core = themeColor(theme, other, 'background') ?? body
  const coreEdge = themeColor(theme, other, 'primary') ?? primary
  const [beat, animate] = useAnimate<SVGGElement>()
  const half = useId()
  useEffect(() => {
    if (turns > 0 && !reduce && beat.current) animate(beat.current, { scale: [1, 1.1, 1] }, PULSE)
  }, [turns, animate, beat, reduce])
  const fade = { duration: reduce ? 0 : 0.2, ease: 'easeOut' } as const
  return (
    <motion.svg
      viewBox='0 0 24 24'
      aria-hidden
      className={cn('size-6 overflow-visible', className)}
      animate={{ rotate: reduce ? 0 : turns * 360 }}
      transition={SPIN}
    >
      {/* Beats once on each click (see the effect above) */}
      <motion.g ref={beat}>
        <motion.g initial={false} animate={{ opacity: active ? 0 : 1 }} transition={fade}>
          <polygon
            points={OUTER}
            fill={body}
            stroke={line}
            strokeWidth={0.75}
            strokeOpacity={0.7}
            strokeLinejoin='round'
          />
          <polygon points={INNER} fill={core} stroke={coreEdge} strokeWidth={0.75} strokeLinejoin='round' />
        </motion.g>
        {/* The picked one is split down the middle, the theme's background on one side and its primary on the other,
            so both of its colours show even where the primary is pale or close to the page */}
        <motion.g initial={false} animate={{ opacity: active ? 1 : 0 }} transition={fade}>
          <defs>
            <clipPath id={half}>
              <rect x={12} y={0} width={12} height={24} />
            </clipPath>
          </defs>
          <polygon points={OUTER} fill={body} />
          <polygon points={OUTER} fill={primary} clipPath={`url(#${half})`} />
          <polygon points={OUTER} fill='none' stroke={line} strokeWidth={1.25} strokeLinejoin='round' />
          <polygon points={INNER} fill={core} stroke={coreEdge} strokeWidth={0.75} strokeLinejoin='round' />
        </motion.g>
      </motion.g>
    </motion.svg>
  )
}

/**
 * The hexagons themselves, as radio items of the enclosing `RadioGroup`, in a column or a row. Each floats gently in
 * place; the one the pointer (or focus) is on turns an eighth of a turn and shows the picked look, without growing,
 * and the rest stay where they are.
 */
function HexItems({
  themes,
  axis,
  enter,
  spread
}: {
  themes: CMSTheme[]
  axis: 'column' | 'row'
  enter: boolean
  /** A row that deploys sideways from a centre: `left` slides out leftward, `right` rightward, nearest first. */
  spread?: 'left' | 'right'
}) {
  const { theme } = useTheme()
  const scheme = useScheme()
  const reduce = useReducedMotion() ?? false
  const [spins, setSpins] = useState<Record<string, number>>({})
  const [hovered, setHovered] = useState<string | null>(null)
  // A row's swatches turn half a turn on the way in and half a turn on the way out, always the same way round, so a
  // turn never reverses and each lands square on the line.
  const [halves, setHalves] = useState<Record<string, number>>({})
  const half = (id: string) => setHalves((current) => ({ ...current, [id]: (current[id] ?? 0) + 1 }))

  return themes.map((t, i) => {
    const active = t._id === theme?._id
    // how far this one is from where it comes out, in order: down the column, or out from the centre along the row
    const step = spread === 'left' ? themes.length - 1 - i : i
    // where it comes from and folds back to: above for the column, the centre for a sideways row
    const away = spread
      ? { opacity: 0, x: (spread === 'left' ? 1 : -1) * (12 + step * 42), scale: 0.4 }
      : { opacity: 0, y: -14, scale: 0.4 }

    return (
      <motion.div
        key={t._id}
        initial={enter ? (reduce ? { opacity: 0 } : away) : false}
        animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
        exit={
          reduce
            ? { opacity: 0 }
            : {
                ...away,
                // Folding away mirrors coming in, last out first back, but quicker: a short tween with a tight stagger,
                // so it is gone in about a quarter of a second.
                transition: { duration: 0.12, ease: 'easeIn', delay: (themes.length - 1 - step) * 0.004 }
              }
        }
        transition={{ ...SPRING, delay: reduce || !enter ? 0 : step * 0.018 }}
      >
        <motion.div
          // a column hangs free and floats a little; a row along a frame's edge sits on the line and holds still
          animate={reduce || spread ? undefined : { y: [0, -1.5, 0, 1.5, 0], x: [0, 0.8, 0, -0.8, 0] }}
          transition={{ duration: 2.4 + (i % 4) * 0.35, repeat: Number.POSITIVE_INFINITY, ease: 'easeInOut' }}
        >
          <RadioItem
            value={t._id}
            aria-label={t.name}
            // A mouse pick leaves focus behind, and a hovercard holding focus stays open; drop it so moving
            // away folds the column. A keyboard pick (`detail` 0) keeps focus where the visitor put it.
            onClick={(event) => {
              if (event.detail > 0) event.currentTarget.blur()
              setSpins((current) => ({ ...current, [t._id]: (current[t._id] ?? 0) + 1 }))
            }}
            render={
              <motion.div
                className={cn(
                  'flex cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  axis === 'column'
                    ? 'my-1 size-6'
                    : spread
                      ? // its square box overlaps its neighbours' where the hexagons touch, so the box takes no pointer:
                        // only the hexagon frame drawn inside it does, and hexagons that touch never overlap
                        'pointer-events-none relative -mx-0.5 size-9 sm:-mx-0.75 sm:size-12'
                      : 'size-7'
                )}
                // The picked one rests clearly larger than the rest.
                animate={{ scale: active && !reduce ? 1.3 : 1 }}
                // Pointing at a hexagon previews the picked look, colours only: it turns but does not grow. A row on
                // a frame's edge keeps its frame still (the frame is what the pointer hits) and turns only the swatch
                // inside it, a half turn, so it lands square on the line again.
                whileHover={reduce || spread ? undefined : { rotate: 45 }}
                whileFocus={reduce || spread ? undefined : { rotate: 45 }}
                onHoverStart={spread ? undefined : () => setHovered(t._id)}
                onHoverEnd={spread ? undefined : () => setHovered((current) => (current === t._id ? null : current))}
                // A row hands the pointer straight from one hexagon to the next: entering one makes it the pointed one,
                // and leaving clears only when the pointer goes somewhere that is not another hexagon of the row.
                onPointerEnter={
                  spread
                    ? () => {
                        setHovered(t._id)
                        half(t._id)
                      }
                    : undefined
                }
                onPointerLeave={
                  spread
                    ? (event) => {
                        half(t._id)
                        const next = event.relatedTarget instanceof Element ? event.relatedTarget : null
                        if (next?.closest('[data-slot=radio-item]')) return
                        setHovered((current) => (current === t._id ? null : current))
                      }
                    : undefined
                }
                onFocus={() => setHovered(t._id)}
                onBlur={() => setHovered((current) => (current === t._id ? null : current))}
                transition={GROW}
              />
            }
          >
            {/* on a frame's edge each one sits in its own hexagon of the band's colour, as the trigger does */}
            {spread && <span aria-hidden className={cn('absolute inset-0', HEXAGON_FRAME)} />}
            {spread && (
              <svg viewBox='0 0 100 100' aria-hidden className='absolute inset-0 size-full rotate-30 overflow-visible'>
                {/* the hit area: the frame a hair larger, so neighbours meet with no gap between them to fall through */}
                <polygon
                  points={FLAT}
                  className='pointer-events-auto origin-center scale-103 fill-transparent transform-fill'
                />
              </svg>
            )}
            {spread ? (
              <motion.span
                className='relative flex'
                animate={{ rotate: reduce ? 0 : (halves[t._id] ?? 0) * 180 }}
                transition={TURN}
              >
                <Swatch
                  theme={t}
                  scheme={scheme}
                  active={active || hovered === t._id}
                  turns={spins[t._id] ?? 0}
                  // a sideways row on a frame's edge sits beside a large trigger, so its hexagons are a size up
                  className='size-6 sm:size-8'
                />
              </motion.span>
            ) : (
              <Swatch theme={t} scheme={scheme} active={active || hovered === t._id} turns={spins[t._id] ?? 0} />
            )}
          </RadioItem>
        </motion.div>
      </motion.div>
    )
  })
}

function useThemeRadio(themes: CMSTheme[]) {
  const { theme, setTheme } = useTheme()
  return {
    value: theme?._id ?? null,
    onValueChange: (id: string) => {
      const next = themes.find((t) => t._id === id)
      if (!next || next._id === theme?._id) return
      setTheme(next)
      // The page's canvases (the hero skies, the fabric, the motes) repaint when <html>'s data-theme changes, as the
      // colour-scheme toggle changes it. A theme swap rewrites only the theme's style tag, so write data-theme again,
      // same value: that still tells every one of them to read the new colours.
      const root = document.documentElement
      root.setAttribute('data-theme', root.getAttribute('data-theme') ?? '')
    }
  }
}

/**
 * Whether the colour-scheme toggle can be seen: laid out, inside the viewport, not faded out, and the thing on top at
 * its centre (so a bar slid away or covered does not count).
 */
function toggleShown(anchor: HTMLElement | null): boolean {
  if (!anchor) return false
  // The toggle's button, not only the wrapper around it: a page can hide the button (the landing keeps it invisible
  // until its lockup docks) while the wrapper stays laid out. The button may be see-through on purpose (the toggle
  // draws itself on a canvas under it), so only its visibility counts, not its opacity.
  const button = anchor.querySelector<HTMLElement>('button') ?? anchor
  for (let node: HTMLElement | null = button; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.visibility === 'hidden' || style.display === 'none') return false
    if (node !== button && Number(style.opacity) < 0.1) return false
  }
  const box = button.getBoundingClientRect()
  if (box.width === 0 || box.height === 0) return false
  if (box.bottom <= 0 || box.top >= window.innerHeight || box.right <= 0 || box.left >= window.innerWidth) return false
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  return !!top && anchor.contains(top)
}

/**
 * A light reflection that crosses the current theme's hexagon every 5 to 9 seconds: a soft band of the page's ink, clipped
 * to the hexagon, sliding bottom to top, then top to bottom the next time, and so on. Off with reduced motion.
 */
function Sheen() {
  const reduce = useReducedMotion() ?? false
  const [band, animateBand] = useAnimate<SVGGElement>()
  const clip = useId()
  const glow = useId()
  useEffect(() => {
    if (reduce) return
    let timer = 0
    let upward = true
    // the first pass comes soon, so a visitor sees it; then every 4 to 7 seconds, alternating up and down
    const schedule = (wait: number) => {
      timer = window.setTimeout(() => {
        const node = band.current
        if (node) {
          // the band crosses on a slight slant, a different one each pass
          const tilt = (Math.random() * 2 - 1) * 25
          const [from, to] = upward ? [30, -30] : [-30, 30]
          animateBand(
            node,
            { y: [from, to], rotate: [tilt, tilt], opacity: [0, 1, 1, 0] },
            { duration: 0.9, ease: [0.4, 0, 0.2, 1] }
          )
          upward = !upward
        }
        schedule(4000 + Math.random() * 3000)
      }, wait)
    }
    schedule(1500 + Math.random() * 1500)
    return () => window.clearTimeout(timer)
  }, [reduce, band, animateBand])
  if (reduce) return null
  return (
    <svg viewBox='0 0 24 24' aria-hidden className='pointer-events-none absolute inset-0 size-6 text-foreground'>
      <defs>
        <clipPath id={clip}>
          <polygon points={OUTER} />
        </clipPath>
        <linearGradient id={glow} x1='0' y1='0' x2='0' y2='1'>
          <stop offset='0' stopColor='currentColor' stopOpacity={0} />
          <stop offset='0.45' stopColor='currentColor' stopOpacity={0.55} />
          <stop offset='0.5' stopColor='currentColor' stopOpacity={0.9} />
          <stop offset='0.55' stopColor='currentColor' stopOpacity={0.55} />
          <stop offset='1' stopColor='currentColor' stopOpacity={0} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <g ref={band} opacity={0} className='origin-center transform-view'>
          <rect x={-12} y={7} width={48} height={10} fill={`url(#${glow})`} />
        </g>
      </g>
    </svg>
  )
}

/** A flat-topped hexagon in a 100 × 100 box, touching its left and right edges; turned upright, a hexagon's hit area. */
const FLAT = '100,50 75,93.3 25,93.3 0,50 25,6.7 75,6.7'

/** The two halves of the switch's own hexagon. */
type Side = 'theme' | 'surface'

/**
 * The switch's own hexagon, in two halves: the theme's colour on the left, the page's surface on the right. Pointing at
 * a half opens its row on its own side and quiets the other half.
 */
function SplitTrigger({
  theme,
  scheme,
  shown,
  beats,
  tease,
  onHot,
  onShow,
  onPress,
  onPick
}: {
  theme: CMSTheme
  scheme: ColorScheme
  /** The half whose row is open. */
  shown: Side | null
  /** How many times a theme was picked: the hexagon beats once for each. */
  beats: number
  tease: React.RefObject<HTMLSpanElement | null>
  onHot: (hot: boolean) => void
  onShow: (side: Side) => void
  onPress: (side: Side) => void
  onPick: (side: Side, byKey: boolean) => void
}) {
  const reduce = useReducedMotion() ?? false
  const [beat, animate] = useAnimate<HTMLSpanElement>()
  useEffect(() => {
    if (beats > 0 && !reduce && beat.current) animate(beat.current, { scale: [1, 1.1, 1] }, PULSE)
  }, [beats, animate, beat, reduce])
  const primary = themeColor(theme, scheme, 'primary')
  const line = themeColor(theme, scheme, 'ring') ?? primary
  const quiet = (side: Side) => cn('transition-opacity duration-200', shown && shown !== side && 'opacity-35')
  const halves = [
    { side: 'theme', label: 'Theme', place: 'left-0 rounded-l-full' },
    { side: 'surface', label: 'Surface', place: 'right-0 rounded-r-full' }
  ] as const
  return (
    <div data-slot='theme-switch-trigger' className='relative flex size-20 items-center justify-center'>
      {/* the plate, split down the middle: the right is the footer's own plate, in the page's surface; the left is
          washed in the theme's accent */}
      <span aria-hidden className={cn('absolute inset-0', HEXAGON_FRAME)} />
      <svg viewBox='0 0 100 100' aria-hidden className='absolute inset-0 size-full'>
        <polygon points='50,0 50,100 6.7,75 6.7,25' fill={line} fillOpacity={0.35} />
      </svg>
      <span ref={tease} aria-hidden className='flex'>
        <span ref={beat} className='relative flex size-12'>
          <svg viewBox='0 0 24 24' aria-hidden className='absolute inset-0 size-full overflow-visible'>
            <polygon
              points={LEFT_HALF}
              fill={primary}
              stroke={line}
              strokeWidth={1.25}
              strokeLinejoin='round'
              className={quiet('theme')}
            />
          </svg>
          {/* the right: the hexagon cut into the plate; as the light crosses the left, a fire runs through this one */}
          <CraftedHexagon
            half
            hot={shown === 'surface'}
            restless={shown === null}
            className={cn('absolute inset-0', quiet('surface'))}
          />
          {/* the light crosses the coloured half only: the clip is the drawing's left half, before it is doubled */}
          <span className='absolute inset-0 origin-top-left scale-200 [clip-path:polygon(0_0,25%_0,25%_50%,0_50%)]'>
            <Sheen />
          </span>
        </span>
      </span>
      {halves.map(({ side, label, place }) => (
        <Ariakit.Button
          key={side}
          aria-label={label}
          aria-expanded={shown === side}
          className={cn(
            'absolute inset-y-0 w-1/2 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring',
            place
          )}
          onPointerEnter={(event) => {
            onHot(true)
            if (event.pointerType === 'mouse') onShow(side)
          }}
          onPointerLeave={() => onHot(false)}
          onPointerDown={() => onPress(side)}
          onFocus={() => {
            onHot(true)
            onShow(side)
          }}
          onBlur={() => onHot(false)}
          onClick={(event) => onPick(side, event.detail === 0)}
        />
      ))}
    </div>
  )
}

/**
 * A nameless theme switch: a trigger and a list of hexagons, one per theme, each in that theme's own colours, that
 * deploys from it in one `direction`. Pointing at the trigger, focusing it or tapping it deploys the list: the hexagons
 * come out fast, one after another, then float; the one under the pointer turns and shows the picked look; a click swaps
 * the page to its theme in place and leaves the list open. Moving away, tapping elsewhere or Escape folds them back.
 * The list belongs to its trigger: it opens only while the trigger can be seen and folds the moment it cannot. The
 * themes' names reach screen readers only.
 */
/** How long after a pick the switch is held in place while the new theme's fonts reflow the page, in ms. */
const HOLD_MS = 1500
/** How far apart the row's joined hexagons sit, in px: below the `sm` breakpoint and from it up. */
const ROW_PITCH = { narrow: 32, wide: 42 } as const
/** The space, in px, the row leaves between its last hexagon and the page's edge. */
const EDGE_ROOM = 8
/** The hold lasts at least this long, in ms, for the new fonts to start loading. */
const HOLD_MIN_MS = 250
/** Once the switch has held still this long, in ms, the page has settled and the hold ends early. */
const HOLD_SETTLED_MS = 200

export function ThemeSwitch({ themes, direction = 'sides', children }: ThemeSwitchProps) {
  const radio = useThemeRadio(themes)
  const { theme } = useTheme()
  const scheme = useScheme()
  const reduce = useReducedMotion() ?? false
  const [open, setOpen] = useState(false)
  const [hot, setHot] = useState(false)
  const [spins, setSpins] = useState(0)
  // how many times the pointer has arrived on the trigger hexagon: each arrival adds a full turn
  const [arrivals, setArrivals] = useState(0)
  const [tease, animateTease] = useAnimate<HTMLSpanElement>()
  const [order, setOrder] = useState<string[]>([])
  const closing = useRef<number | undefined>(undefined)
  const root = useRef<HTMLDivElement>(null)
  // the pointer is over the trigger or the list
  const inside = useRef(false)
  // A mouse opens the list by pointing, so its click leaves it open; a tap or a key press opens and closes it.
  const pointer = useRef<string>('mouse')
  const ownTrigger = children === undefined
  // one hexagon, two halves: the themes on its left, the surfaces on its right
  const split = ownTrigger && direction === 'sides'
  const [side, setSide] = useState<Side>('theme')
  // the half a press began on while its row was open: that press closes it
  const pressed = useRef<Side | null>(null)
  const surface = useSurface()
  // until when, after a pick, the switch is held where it stood: see holdInPlace
  const pinnedUntil = useRef(0)
  // where the mouse last was, so a check after the page moved asks the page what is under it now
  const lastPoint = useRef<[number, number] | null>(null)
  useEffect(() => {
    if (!open) return
    const track = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') lastPoint.current = [event.clientX, event.clientY]
    }
    window.addEventListener('pointermove', track, { passive: true })
    return () => window.removeEventListener('pointermove', track)
  }, [open])

  // a tap outside folds the list, and so does the trigger leaving the screen: the bar hidden or scrolled away, the
  // trigger swapped for a phone's menu, the window narrowed
  useEffect(() => {
    if (!open) return
    // while a pick settles or fades in, what the page says is under a point cannot be trusted
    const away = (event: PointerEvent) => {
      if (performance.now() < pinnedUntil.current) return
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const check = () => {
      if (performance.now() < pinnedUntil.current) return
      if (!toggleShown(root.current)) setOpen(false)
    }
    const timer = window.setInterval(check, 120)
    document.addEventListener('pointerdown', away)
    window.addEventListener('resize', check)
    window.addEventListener('scroll', check, true)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('pointerdown', away)
      window.removeEventListener('resize', check)
      window.removeEventListener('scroll', check, true)
    }
  }, [open])

  // Every 7 to 14 seconds, while the list is closed and nothing points at it, the trigger hexagon twitches once, picked
  // at random: a quick quarter turn and back, a small beat, or a little shake.
  useEffect(() => {
    if (!ownTrigger || reduce || open || hot) return
    let timer = 0
    const schedule = () => {
      timer = window.setTimeout(
        () => {
          const node = tease.current
          if (node) {
            const pick = Math.floor(Math.random() * 3)
            if (pick === 0 && !split) animateTease(node, { rotate: [0, 90, 0] }, { duration: 0.7, ease: 'easeInOut' })
            else if (pick === 1) animateTease(node, { scale: [1, 1.12, 1] }, { duration: 0.45, ease: 'easeInOut' })
            else animateTease(node, { rotate: [0, -10, 10, -6, 6, 0] }, { duration: 0.5, ease: 'easeInOut' })
          }
          schedule()
        },
        7000 + Math.random() * 7000
      )
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [ownTrigger, split, reduce, open, hot, tease, animateTease])

  // the longer side's count: every theme but the trigger's own on one side, or every theme split over two
  const widest = split ? themes.length - 1 : Math.ceil(themes.length / 2)
  // One line each side while it fits beside the trigger; rows of three only when the page is too narrow for it.
  const [stack, setStack] = useState(false)
  useEffect(() => {
    if (!open || direction === 'down') return
    const measure = () => {
      const node = root.current
      if (!node) return
      const box = node.getBoundingClientRect()
      const centre = box.left + box.width / 2
      const room = Math.min(centre, window.innerWidth - centre) - box.width / 2 - EDGE_ROOM
      const pitch = window.matchMedia('(min-width: 40rem)').matches ? ROW_PITCH.wide : ROW_PITCH.narrow
      setStack(widest * pitch > room)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [open, direction, widest])

  if (themes.length < 2 || !theme) return <>{children}</>

  // With its own hexagon as the trigger, the current theme is the trigger and the list offers only the others, each
  // once, in places that hold still: a pick puts the theme left behind where the picked one was.
  const listed = ownTrigger ? themes.filter((t) => t._id !== theme._id).map((t) => t._id) : themes.map((t) => t._id)
  const placed = order.length === listed.length && listed.every((id) => order.includes(id)) ? order : listed
  const items = placed.flatMap((id) => themes.find((t) => t._id === id) ?? [])
  const half = split ? items.length : Math.ceil(items.length / 2)

  const show = () => {
    window.clearTimeout(closing.current)
    if (toggleShown(root.current)) setOpen(true)
  }
  const hide = () => {
    window.clearTimeout(closing.current)
    // while a pick's reflow settles, a leave is the page moving, not the pointer: look again once it has settled
    const wait = Math.max(30, pinnedUntil.current - performance.now())
    closing.current = window.setTimeout(() => {
      const point = lastPoint.current
      const under = point ? document.elementFromPoint(point[0], point[1]) : null
      if (under && root.current?.contains(under)) inside.current = true
      if (!inside.current) setOpen(false)
    }, wait)
  }
  // A theme brings its own fonts, so a pick can reflow the page and move the switch out from under the pointer. For a
  // moment after a pick, every frame scrolls the page back by however far the switch moved, so it stays put.
  const holdInPlace = () => {
    const node = root.current
    if (!node) return
    const top = node.getBoundingClientRect().top
    let scroller: HTMLElement | null = node.parentElement
    while (scroller) {
      const { overflowY } = getComputedStyle(scroller)
      if ((overflowY === 'auto' || overflowY === 'scroll') && scroller.scrollHeight > scroller.clientHeight) break
      scroller = scroller.parentElement
    }
    const started = performance.now()
    pinnedUntil.current = started + HOLD_MS
    let still = started
    // the visitor scrolling or pressing a key takes the page back at once: the hold never fights their own scroll
    const release = () => {
      pinnedUntil.current = 0
    }
    const inputs = ['wheel', 'touchmove', 'keydown'] as const
    for (const name of inputs) window.addEventListener(name, release, { passive: true, capture: true, once: true })
    // a press anywhere but the switch itself, the scrollbar's included, is the visitor taking the page back too
    const press = (event: PointerEvent) => {
      if (!node.contains(event.target as Node)) release()
    }
    window.addEventListener('pointerdown', press, { passive: true, capture: true })
    const done = () => {
      for (const name of inputs) window.removeEventListener(name, release, { capture: true })
      window.removeEventListener('pointerdown', press, { capture: true })
    }
    const step = () => {
      const now = performance.now()
      if (now >= pinnedUntil.current) return done()
      const moved = node.getBoundingClientRect().top - top
      if (Math.abs(moved) >= 0.5) {
        if (scroller) scroller.scrollTop += moved
        else window.scrollBy(0, moved)
        still = now
      } else if (now - started > HOLD_MIN_MS && now - still > HOLD_SETTLED_MS) {
        // nothing has moved for a while: the new theme's fonts are in, the page has settled
        release()
        return done()
      }
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }

  const trigger = split ? (
    <SplitTrigger
      theme={theme}
      scheme={scheme}
      shown={open ? side : null}
      beats={spins}
      tease={tease}
      onHot={setHot}
      onShow={setSide}
      onPress={(half) => {
        pressed.current = open && side === half ? half : null
      }}
      onPick={(half, byKey) => {
        const closes = byKey ? open && side === half : pointer.current !== 'mouse' && pressed.current === half
        setSide(half)
        setOpen(!closes)
      }}
    />
  ) : ownTrigger ? (
    <Ariakit.Button
      data-slot='theme-switch-trigger'
      aria-label='Theme'
      aria-expanded={open}
      className='relative flex size-20 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring'
      onPointerEnter={() => {
        setHot(true)
        setArrivals((n) => n + 1)
      }}
      onPointerLeave={() => setHot(false)}
      onFocus={() => setHot(true)}
      onBlur={() => setHot(false)}
      onClick={(event) => {
        if (event.detail === 0 || pointer.current !== 'mouse') setOpen((current) => !current)
        else setOpen(true)
      }}
    >
      {/* the edge's own colour, thickened into a hexagon holding the current theme's swatch */}
      <span aria-hidden className={cn('absolute inset-0', HEXAGON_FRAME)} />
      <span className='flex scale-200'>
        {/* now and then, while nobody is near, a small unprompted twitch: an invitation to point at it */}
        <motion.span ref={tease} className='flex'>
          {/* each time the pointer arrives it spins one full turn, fast then settling */}
          <motion.span
            className='relative flex'
            initial={false}
            animate={{ rotate: reduce ? 0 : arrivals * 360 }}
            transition={SPIN}
          >
            <Swatch theme={theme} scheme={scheme} active turns={spins} />
            <Sheen />
          </motion.span>
        </motion.span>
      </span>
    </Ariakit.Button>
  ) : (
    <div data-slot='theme-switch-trigger' className='flex'>
      {children}
    </div>
  )

  return (
    <div
      ref={root}
      data-slot='theme-switch'
      data-direction={direction}
      className='relative flex items-center justify-center'
      onPointerDown={(event) => {
        pointer.current = event.pointerType
      }}
      onPointerEnter={(event) => {
        inside.current = true
        if (event.pointerType === 'mouse') show()
      }}
      onPointerLeave={(event) => {
        inside.current = false
        if (event.pointerType === 'mouse') hide()
      }}
      onFocus={show}
      // A click drops focus (the picked hexagon lets it go); while the pointer is still over the list that is no reason
      // to fold it: only focus leaving with the pointer elsewhere does.
      onBlur={(event) => {
        if (!inside.current && !event.currentTarget.contains(event.relatedTarget as Node)) hide()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false)
      }}
    >
      {trigger}
      <RadioGroup
        aria-label='Theme'
        {...radio}
        onValueChange={(id) => {
          holdInPlace()
          radio.onValueChange(id)
          if (ownTrigger) {
            setSpins((n) => n + 1)
            setOrder(placed.map((slot) => (slot === id ? theme._id : slot)))
          }
        }}
        className='contents'
      >
        {direction === 'down' ? (
          // the column hangs right under the trigger and touches it, so the pointer never leaves on its way down
          <div className='absolute top-full left-1/2 z-50 flex -translate-x-1/2 flex-col items-center pt-0.5 pb-1'>
            <AnimatePresence>{open && <HexItems themes={items} axis='column' enter />}</AnimatePresence>
          </div>
        ) : (
          <>
            {/* each side is as tall as the trigger and touches it, so the pointer can travel out to the farthest
                theme, even a little above or below the row, without ever leaving the switch; only where the page is
                too narrow for one line does each side fold into rows of three, nested like a honeycomb */}
            <div
              className={cn(
                'absolute top-0 right-full z-50 flex h-full -mr-1.25 items-center gap-0',
                stack &&
                  'w-28 flex-wrap content-center justify-end sm:w-36.75 [&>*:nth-child(n+4)]:-mt-2.25 sm:[&>*:nth-child(n+4)]:-mt-3 [&>*:nth-child(6n+4):last-child]:mr-4 sm:[&>*:nth-child(6n+4):last-child]:mr-5.25 [&>*:nth-child(6n+5):last-child]:mr-4 sm:[&>*:nth-child(6n+5):last-child]:mr-5.25 [&>*:nth-child(6n)]:mr-4 sm:[&>*:nth-child(6n)]:mr-5.25'
              )}
            >
              <AnimatePresence>
                {open && (!split || side === 'theme') && (
                  <HexItems themes={items.slice(0, half)} axis='row' enter spread='left' />
                )}
              </AnimatePresence>
            </div>
            <div
              className={cn(
                'absolute top-0 left-full z-50 flex h-full -ml-1.25 items-center gap-0',
                stack &&
                  'w-24 flex-wrap content-center sm:w-31.5 [&>*:nth-child(4)]:ml-4 sm:[&>*:nth-child(4)]:ml-5.25 [&>*:nth-child(n+4)]:-mt-2.25 sm:[&>*:nth-child(n+4)]:-mt-3'
              )}
            >
              <AnimatePresence>
                {open && <HexItems themes={items.slice(half)} axis='row' enter spread='right' />}
              </AnimatePresence>
            </div>
          </>
        )}
      </RadioGroup>
      {split && (
        <RadioGroup
          aria-label='Surface'
          value={surface.picked}
          onValueChange={(id) => {
            // while the page fades the browser points at nothing, so the pointer seems to leave: look again after it
            pinnedUntil.current = performance.now() + SURFACE_FADE_MS
            surface.pick(id)
          }}
          className='absolute top-0 left-full z-50 -ml-1.25 flex h-full items-center'
        >
          <AnimatePresence>{open && side === 'surface' && <SurfaceItems picked={surface.picked} />}</AnimatePresence>
        </RadioGroup>
      )}
    </div>
  )
}

/**
 * The same hexagons for a screen with no hover, such as a phone's menu: one row, always shown, a tap swapping the theme.
 */
export function ThemeSwitchRow({ themes, className }: ThemeSwitchRowProps) {
  const radio = useThemeRadio(themes)
  if (themes.length < 2) return null
  return (
    <RadioGroup aria-label='Theme' {...radio} className={cn('flex flex-wrap items-center', className)}>
      <HexItems themes={themes} axis='row' enter={false} />
    </RadioGroup>
  )
}
