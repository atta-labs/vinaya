'use client'

import * as Ariakit from '@ariakit/react'
import type { CMSTheme } from '@vinaya/cms'
import { Moon, SlidersHorizontal, Sun } from 'lucide-react'
import { AnimatePresence, motion, useAnimate, useReducedMotion } from 'motion/react'
import { useEffect, useId, useRef, useState } from 'react'
import { COLOR_SCHEME_ATTRIBUTE, type ColorScheme } from '../lib/color-scheme'
import { useSetColorScheme } from '../lib/color-scheme-toggle'
import { useTheme } from '../lib/theme-context'
import { LAYER } from '../lib/layers'
import { CONTAINER_MATERIAL, PANEL_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import { Button } from './button'
import { CraftedHexagon } from './crafted-hexagon'
import { popupMotion } from './popover'
import { RadioGroup, RadioItem } from './radio-group'
import { HEXAGON_FRAME, SURFACE_FADE_MS, SURFACES, SurfaceItems, SurfaceSwatch, useSurface } from './surface-items'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'
import { Text } from './typography/text'

export interface ThemeSwitchProps {
  /** The themes to offer, one hexagon each. */
  themes: CMSTheme[]
  /**
   * What the list hangs from. By default one hexagon in two halves, set in the frame's own colour (`--secondary`) as if
   * an edge thickened into it: the coloured one opens the themes to its left, only the others, the textured one the
   * surfaces to its right. Pass another element (the colour-scheme toggle) to hang the list from it instead; the list
   * then offers every theme, on both sides, the current one larger.
   */
  children?: React.ReactNode
  /**
   * `sides` (the default) unfolds its rows left and right of the trigger. `compact` is for a bar: one icon
   * button, opening one small panel under it with the theme, the surface and the light or dark scheme, a row each. With
   * a single theme there is no theme row. It takes no `children`.
   */
  variant?: 'sides' | 'compact'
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
export function themeColor(theme: CMSTheme, scheme: ColorScheme, field: string): string | undefined {
  const raw = theme[scheme]?.[field] ?? theme[scheme === 'dark' ? 'light' : 'dark']?.[field]
  return typeof raw === 'string' ? raw : (raw as { value?: string } | undefined)?.value
}

/** The page's current colour scheme, following the toggle as it flips `data-theme`. */
export function useScheme(): ColorScheme {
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
 * The hexagons themselves, as radio items of the enclosing `RadioGroup`, in a row. On their own each floats gently in
 * place; the one the pointer (or focus) is on turns an eighth of a turn and shows the picked look, without growing,
 * and the rest stay where they are.
 */
function HexItems({
  themes,
  enter,
  spread
}: {
  themes: CMSTheme[]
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
    // how far this one is from where it comes out, in order: out from the centre along the row
    const step = spread === 'left' ? themes.length - 1 - i : i
    // where it comes from and folds back to: the centre for a sideways row, above for one on its own
    const away = spread
      ? { opacity: 0, x: (spread === 'left' ? 1 : -1) * (12 + step * 42), scale: 0.4 }
      : { opacity: 0, y: -14, scale: 0.4 }

    return (
      <motion.div
        key={t._id}
        // the one the keyboard is on stands over its neighbours, so they never cover its focus line
        className='has-focus-visible:z-10'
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
          // a row on its own floats a little; a row along a frame's edge sits on the line and holds still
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
                  'flex cursor-pointer items-center justify-center rounded-full',
                  spread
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

/** Holds a visitor's saved theme against the themes a control offers, as soon as that control is on the page. */
export function useThemeRefresh(themes: CMSTheme[]) {
  const { refresh } = useTheme()
  useEffect(() => refresh(themes), [refresh, themes])
}

function useThemeRadio(themes: CMSTheme[]) {
  const { theme, setTheme } = useTheme()
  useThemeRefresh(themes)
  return {
    value: theme?._id ?? null,
    onValueChange: (id: string) => {
      const next = themes.find((t) => t._id === id)
      if (!next || next._id === theme?._id) return
      setTheme(next)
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
  // drawn under reduced motion too, where it never lights: the server cannot know, and both must draw the same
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

/** The plate under the switch's hexagon, split down the middle: the right is the footer's own plate, in the page's
 * surface; the left is washed in the theme's accent. */
function SplitPlate({ line }: { line?: string }) {
  return (
    <>
      <span aria-hidden className={cn('absolute inset-0', HEXAGON_FRAME)} />
      <svg viewBox='0 0 100 100' aria-hidden className='absolute inset-0 size-full'>
        <polygon points='50,0 50,100 6.7,75 6.7,25' fill={line} fillOpacity={0.35} />
      </svg>
    </>
  )
}

/** The left half of the switch's hexagon, in the theme's colour. */
function ThemeHalf({ primary, line, className }: { primary?: string; line?: string; className?: string }) {
  return (
    <svg viewBox='0 0 24 24' aria-hidden className='absolute inset-0 size-full overflow-visible'>
      <polygon
        points={LEFT_HALF}
        fill={primary}
        stroke={line}
        strokeWidth={1.25}
        strokeLinejoin='round'
        className={className}
      />
    </svg>
  )
}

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
      <SplitPlate line={line} />
      <span ref={tease} aria-hidden className='flex'>
        <span ref={beat} className='relative flex size-12'>
          <ThemeHalf primary={primary} line={line} className={quiet('theme')} />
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
          className={cn('absolute inset-y-0 w-1/2 cursor-pointer', place)}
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
 * deploys from it to its sides, in one row along an edge; on a phone, too narrow for one line, in rows of three.
 * Pointing at the trigger, focusing it or tapping it deploys the list: the hexagons come out fast, one after another;
 * the one under the pointer turns and shows the picked look; a click swaps the page to its theme in place and leaves the
 * list open. Moving away, tapping elsewhere or Escape folds them back.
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

export function ThemeSwitch({ variant = 'sides', ...props }: ThemeSwitchProps) {
  return variant === 'compact' ? <CompactSwitch themes={props.themes} /> : <SideSwitch {...props} />
}

function SideSwitch({ themes, children }: Omit<ThemeSwitchProps, 'variant'>) {
  const radio = useThemeRadio(themes)
  const { theme } = useTheme()
  const scheme = useScheme()
  const reduce = useReducedMotion() ?? false
  const [open, setOpen] = useState(false)
  const [hot, setHot] = useState(false)
  const [spins, setSpins] = useState(0)
  const [tease, animateTease] = useAnimate<HTMLSpanElement>()
  const [order, setOrder] = useState<string[]>([])
  const closing = useRef<number | undefined>(undefined)
  const root = useRef<HTMLDivElement>(null)
  // the pointer is over the trigger or the list
  const inside = useRef(false)
  // A mouse opens the list by pointing, so its click leaves it open; a tap or a key press opens and closes it.
  const pointer = useRef<string>('mouse')
  // its own trigger is one hexagon in two halves: the themes on its left, the surfaces on its right
  const split = children === undefined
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

  // Every 7 to 14 seconds, while the list is closed and nothing points at it, the trigger hexagon twitches once: a small
  // beat, or a little shake, picked at random.
  useEffect(() => {
    if (!split || reduce || open || hot) return
    let timer = 0
    const schedule = () => {
      timer = window.setTimeout(
        () => {
          const node = tease.current
          if (node) {
            if (Math.random() < 1 / 3)
              animateTease(node, { scale: [1, 1.12, 1] }, { duration: 0.45, ease: 'easeInOut' })
            else animateTease(node, { rotate: [0, -10, 10, -6, 6, 0] }, { duration: 0.5, ease: 'easeInOut' })
          }
          schedule()
        },
        7000 + Math.random() * 7000
      )
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [split, reduce, open, hot, tease, animateTease])

  // the longer side's count: every theme but the trigger's own on one side, or every theme split over two
  const widest = split ? themes.length - 1 : Math.ceil(themes.length / 2)
  // One line each side while it fits beside the trigger; rows of three only when the page is too narrow for it.
  const [stack, setStack] = useState(false)
  useEffect(() => {
    if (!open) return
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
  }, [open, widest])

  if (themes.length < 2 || !theme) return <>{children}</>

  // With its own hexagon as the trigger, the current theme is the trigger and the list offers only the others, each
  // once, in places that hold still: a pick puts the theme left behind where the picked one was.
  const listed = split ? themes.filter((t) => t._id !== theme._id).map((t) => t._id) : themes.map((t) => t._id)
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

  // once the list is drawn anew, focus the theme left behind: it stands where the picked one was
  const focusTheme = (id: string) => {
    requestAnimationFrame(() => {
      const items = root.current?.querySelectorAll<HTMLElement>('[data-slot=radio-item]') ?? []
      for (const item of items) if (item.dataset.value === id) item.focus({ preventScroll: true })
    })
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
  ) : (
    <div data-slot='theme-switch-trigger' className='flex'>
      {children}
    </div>
  )

  return (
    <div
      ref={root}
      data-slot='theme-switch'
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
          // picked by keyboard, the hexagon under the focus leaves the list, and the focus would leave the switch with it
          const byKey = root.current?.querySelector('[data-slot=radio-item]:focus-visible') != null
          radio.onValueChange(id)
          if (split) {
            setSpins((n) => n + 1)
            setOrder(placed.map((slot) => (slot === id ? theme._id : slot)))
            if (byKey) focusTheme(theme._id)
          }
        }}
        className='contents'
      >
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
            {open && (!split || side === 'theme') && <HexItems themes={items.slice(0, half)} enter spread='left' />}
          </AnimatePresence>
        </div>
        <div
          className={cn(
            'absolute top-0 left-full z-50 flex h-full -ml-1.25 items-center gap-0',
            stack &&
              'w-24 flex-wrap content-center sm:w-31.5 [&>*:nth-child(4)]:ml-4 sm:[&>*:nth-child(4)]:ml-5.25 [&>*:nth-child(n+4)]:-mt-2.25 sm:[&>*:nth-child(n+4)]:-mt-3'
          )}
        >
          <AnimatePresence>{open && <HexItems themes={items.slice(half)} enter spread='right' />}</AnimatePresence>
        </div>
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

/** How long the pointer rests on the compact switch before it opens, so one crossing the bar opens nothing, in ms. */
const COMPACT_OPEN_MS = 80
/** How long the pointer may be off the compact switch and its panel before it closes, in ms. */
const COMPACT_LEAVE_MS = 300

/** What the compact switch and its panel are called. */
const COMPACT_NAME = 'Look: theme, surface and scheme'

/** The two colour schemes, as the compact switch's panel offers them. */
const SCHEMES = [
  { id: 'light', name: 'Light', Icon: Sun },
  { id: 'dark', name: 'Dark', Icon: Moon }
] as const satisfies readonly { id: ColorScheme; name: string; Icon: typeof Sun }[]

/** One row of the compact switch's panel: what is chosen, what is picked now, and under them the options on one grid. */
function Choice({
  name,
  now,
  value,
  onValueChange,
  plain = false,
  end = false,
  children
}: {
  name: string
  now?: string
  /** Its name and hexagons stand against the right edge, for the second of two rows that share a line. */
  end?: boolean
  /** The name in the ink of a heading with what is picked beside it, for a window; else small, as a popup's label. */
  plain?: boolean
  value: string | null
  onValueChange: (value: string) => void
  children: React.ReactNode
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', end && 'ml-auto items-end')}>
      <div aria-hidden className={cn('flex items-baseline', plain ? 'gap-2' : 'justify-between gap-4')}>
        {plain ? (
          <Text as='span' size='sm' weight='semibold' tone='foreground'>
            {name}
          </Text>
        ) : (
          <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
            {name}
          </Text>
        )}
        <Text
          as='span'
          family='sans'
          size='sm'
          weight={plain ? 'normal' : 'medium'}
          tone={plain ? 'muted' : 'foreground'}
          data-now
        >
          {now}
        </Text>
      </div>
      {/* a hexagon is narrower than its box: the row reaches out by the difference, so the drawings meet the words' edges.
          On a phone the boxes stand closer, so nine still make one line */}
      <RadioGroup
        aria-label={name}
        value={value}
        onValueChange={onValueChange}
        className='-mx-1 flex flex-wrap gap-1 max-sm:gap-x-0.25'
      >
        {children}
      </RadioGroup>
    </div>
  )
}

/**
 * One option of the compact switch's panel: a hexagon with its name in a tooltip, the same size in every row and the
 * picked one edged in the accent. A click spins it one full turn. Escape closes the tooltip and the panel at once.
 */
function HexOption({
  value,
  name,
  picked,
  edge = 'stroke-muted-foreground',
  children
}: {
  value: string
  name: string
  picked: boolean
  /** Its edge at rest; an option that draws its own passes `stroke-none`. */
  edge?: string
  /** What the hexagon shows, told whether it is pointed at or focused. */
  children: (hot: boolean) => React.ReactNode
}) {
  // the panel it stands in: a hovercard (the bar's switch) or a popover (the Brain's)
  const hovercard = Ariakit.useHovercardContext()
  const popover = Ariakit.usePopoverContext()
  const panel = hovercard ?? popover
  const reduce = useReducedMotion() ?? false
  const [hot, setHot] = useState(false)
  const [turns, setTurns] = useState(0)
  return (
    <Tooltip>
      <TooltipTrigger
        data-slot='radio-item'
        render={
          <RadioItem
            value={value}
            aria-label={name}
            // a mouse pick lets go of the focus, so moving away closes the panel
            onClick={(event) => {
              if (event.detail > 0) event.currentTarget.blur()
              setTurns((n) => n + 1)
            }}
            onPointerEnter={() => setHot(true)}
            onPointerLeave={() => setHot(false)}
            onFocus={() => setHot(true)}
            onBlur={() => setHot(false)}
            className='relative block size-9 cursor-pointer rounded-full focus-visible:z-10'
          />
        }
      >
        <motion.span
          aria-hidden
          className='absolute inset-0'
          initial={false}
          animate={{ rotate: reduce ? 0 : turns * 360 }}
          transition={SPIN}
        >
          {children(hot)}
          <svg viewBox='0 0 24 24' aria-hidden className='absolute inset-0 size-full overflow-visible'>
            <polygon
              points={OUTER}
              strokeWidth={picked ? 1.75 : 1}
              strokeLinejoin='round'
              className={cn('fill-none', picked ? 'stroke-ring' : hot ? 'stroke-foreground' : edge)}
            />
          </svg>
        </motion.span>
      </TooltipTrigger>
      <TooltipContent
        hideOnEscape={() => {
          panel?.hide()
          return true
        }}
      >
        {name}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The theme, surface and scheme rows, each a line of hexagons under its name and what is picked: what the compact
 * switch's panel holds, and what any other place that offers the look draws. Without the themes to offer, or with
 * only one, there is no theme row.
 */
export function AppearanceRows({
  themes = [],
  onSurfacePick,
  plain,
  sideBySide
}: {
  themes?: CMSTheme[]
  /** Told before a picked surface fades in. */
  onSurfacePick?: () => void
  /** Each row's name as a window's own heading, not a popup's small label. */
  plain?: boolean
  /** Surface and scheme share a line, the scheme at its right end; they wrap where there is no room. */
  sideBySide?: boolean
}) {
  const { theme } = useTheme()
  const scheme = useScheme()
  const setScheme = useSetColorScheme()
  const radio = useThemeRadio(themes)
  const surface = useSurface()
  return (
    <>
      {themes.length > 1 && theme ? (
        <Choice plain={plain} name='Theme' now={theme.name} {...radio}>
          {themes.map((each) => {
            const picked = each._id === theme._id
            return (
              <HexOption key={each._id} value={each._id} name={each.name} picked={picked} edge='stroke-none'>
                {(hot) => (
                  <Swatch theme={each} scheme={scheme} active={picked || hot} turns={0} className='block size-full' />
                )}
              </HexOption>
            )
          })}
        </Choice>
      ) : null}
      <div className={sideBySide ? 'flex flex-wrap items-start justify-between gap-x-6 gap-y-4' : 'contents'}>
        <Choice
          plain={plain}
          name='Surface'
          now={SURFACES.find(({ id }) => id === surface.picked)?.name}
          value={surface.picked}
          onValueChange={(id) => {
            onSurfacePick?.()
            surface.pick(id)
          }}
        >
          {SURFACES.map(({ id, name }) => (
            <HexOption key={id} value={id} name={name} picked={id === surface.picked}>
              {/* `clip-hexagon` fills its box; at this scale it is the hexagon the edge is drawn around */}
              {() => <SurfaceSwatch id={id} className='size-full scale-88 clip-hexagon' />}
            </HexOption>
          ))}
        </Choice>
        <Choice
          plain={plain}
          name='Scheme'
          end={sideBySide}
          now={SCHEMES.find(({ id }) => id === scheme)?.name}
          value={scheme}
          onValueChange={(id) => setScheme(id === 'light' ? 'light' : 'dark')}
        >
          {SCHEMES.map(({ id, name, Icon }) => (
            <HexOption key={id} value={id} name={name} picked={id === scheme}>
              {/* each in the theme's own page and ink for that scheme */}
              {() => (
                <svg viewBox='0 0 24 24' className='block size-full'>
                  <polygon points={OUTER} fill={theme ? themeColor(theme, id, 'background') : 'transparent'} />
                  <Icon
                    x={6.5}
                    y={6.5}
                    width={11}
                    height={11}
                    color={theme ? themeColor(theme, id, 'foreground') : 'currentColor'}
                  />
                </svg>
              )}
            </HexOption>
          ))}
        </Choice>
      </div>
    </>
  )
}

/**
 * The switch for a bar, an Ariakit hovercard whose anchor is also a button: pointing at the button opens the panel, a tap
 * or Enter opens and closes it, and only the keyboard moves the focus inside. Escape closes it and gives the focus back.
 */
function CompactSwitch({ themes }: { themes: CMSTheme[] }) {
  const { theme } = useTheme()
  const store = Ariakit.useHovercardStore({
    placement: 'bottom-end',
    showTimeout: COMPACT_OPEN_MS,
    hideTimeout: COMPACT_LEAVE_MS
  })
  const side = Ariakit.useStoreState(store, 'currentPlacement').split('-')[0]
  const pointer = useRef<string>('mouse')
  const fadingUntil = useRef(0)
  if (!theme) return null

  return (
    <>
      <Ariakit.HovercardAnchor
        store={store}
        render={
          <Ariakit.PopoverDisclosure
            store={store}
            // a mouse has already opened it by pointing, so its click leaves it open
            toggleOnClick={(event) => event.detail === 0 || pointer.current !== 'mouse' || !store.getState().open}
            render={<Button variant='outline' size='icon' />}
          />
        }
        data-slot='theme-switch-trigger'
        aria-label={COMPACT_NAME}
        onPointerDown={(event) => {
          pointer.current = event.pointerType
        }}
        onClick={(event) => store.setAutoFocusOnShow(event.detail === 0)}
      >
        <SlidersHorizontal aria-hidden />
      </Ariakit.HovercardAnchor>
      <Ariakit.Hovercard
        store={store}
        data-slot='theme-switch-panel'
        data-texture={CONTAINER_MATERIAL}
        data-side={side}
        aria-label={COMPACT_NAME}
        portal
        // the bar it hangs from does not scroll with the page
        fixed
        unmountOnHide
        // a press between two hexagons must not focus the panel: one that holds the focus stays open
        focusable={false}
        gutter={8}
        // while a picked surface fades in the browser points at nothing, so the pointer only seems to have left
        hideOnHoverOutside={() => performance.now() >= fadingUntil.current}
        className={cn(
          LAYER.popup,
          'flex max-w-(--popover-available-width) flex-col gap-4 rounded-md border border-border p-4 text-popover-foreground outline-none max-sm:px-3',
          // it wears the surface it offers, over its own solid fill, so a pick shows on the panel itself
          textureClass(CONTAINER_MATERIAL, PANEL_TONE),
          popupMotion,
          // it opens over a page's headline, so it never fades: solid from its first frame, it only slides and grows
          'transition-[scale,translate] motion-reduce:transition-none'
        )}
      >
        <AppearanceRows
          themes={themes}
          onSurfacePick={() => {
            fadingUntil.current = performance.now() + SURFACE_FADE_MS
          }}
        />
      </Ariakit.Hovercard>
    </>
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
      <HexItems themes={themes} enter={false} />
    </RadioGroup>
  )
}
