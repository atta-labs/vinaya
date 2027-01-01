'use client'

import type { CMSTheme } from '@vinaya/cms'
import { Moon, Sun } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../lib/utils'
import { Button, type ButtonProps } from './button'
import { SurfaceSwatch, useSurface } from './surface-items'
import { themeColor, useScheme, useThemeRefresh } from './theme-switch'

/** The whole hexagon. */
const FACE = '[clip-path:polygon(50%_0,100%_25%,100%_75%,50%_100%,0_75%,0_25%)]'

/** A circle with no edge: clear in the middle, full part of the way out, gone at its rim. Only the alpha is read. */
const SOFT_RING =
  '[mask-image:radial-gradient(closest-side,transparent_0,color-mix(in_srgb,var(--foreground)_25%,transparent)_30%,var(--foreground)_58%,color-mix(in_srgb,var(--foreground)_40%,transparent)_78%,transparent_100%)]'

/** One turn of the colours round the hexagon, in seconds: slow enough to be felt more than seen. */
const TURN_SECONDS = 16
/** The wait between two pulses, in ms: anywhere between the two. */
const PULSE_GAP_MS = [4000, 11000] as const
/** How long after the visitor last touched the button no pulse starts, in ms. */
const QUIET_MS = 4000
const PULSE_SECONDS = 2.6
/** The second wave follows the first by this long, fainter and softer. */
const ECHO_SECONDS = 0.6

/**
 * Pulses on a clock of its own, at random: nothing the visitor does starts one. `busy` while they are on the button or
 * in what it opened; one that falls due then, or just after, is skipped, never saved up.
 */
export function usePulse(on: boolean, busy: boolean) {
  const [pulse, setPulse] = useState(0)
  const held = useRef(busy)
  const touched = useRef(0)
  const count = useRef(0)
  useEffect(() => {
    if (held.current && !busy) touched.current = performance.now()
    held.current = busy
    // the one under way goes at once, and does not come back when they leave
    if (busy) setPulse(0)
  }, [busy])
  useEffect(() => {
    if (!on) return
    let timer = 0
    const schedule = () => {
      const [least, most] = PULSE_GAP_MS
      timer = window.setTimeout(
        () => {
          const quiet = !held.current && performance.now() - touched.current > QUIET_MS
          if (quiet && !document.hidden) setPulse(++count.current)
          schedule()
        },
        least + Math.random() * (most - least)
      )
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [on])
  return pulse
}

/** The colours that travel round the hexagon: every theme's accent, or the current theme's two where there is one theme. */
function wheel(themes: CMSTheme[], scheme: 'light' | 'dark') {
  const rings = themes.flatMap((theme) => themeColor(theme, scheme, 'ring') ?? [])
  const colours = rings.length > 1 ? rings : ['var(--ring)', 'var(--primary)']
  return `conic-gradient(${[...colours, colours[0]].join(', ')})`
}

const NONE: CMSTheme[] = []

export type ThemeButtonProps = Omit<ButtonProps, 'children' | 'variant' | 'size' | 'asChild' | 'loading'> & {
  /** The themes whose accents travel round it on hover. */
  themes?: CMSTheme[]
  /** Holds it still: no pulse and no turning. */
  still?: boolean
}

/**
 * The button that opens how the page looks: a hexagon cut from the surface the visitor picked, rimmed in the theme's two
 * colours, the sign of the colour scheme in its middle. Now and then two soft circles open from its middle; under the pointer or the focus, every theme's accent
 * turns slowly round it instead. It draws nothing moving for a visitor who asks for less motion.
 */
export function ThemeButton({ themes = NONE, still = false, className, ...props }: ThemeButtonProps) {
  const reduce = useReducedMotion() ?? false
  const scheme = useScheme()
  const surface = useSurface()
  useThemeRefresh(themes)
  // the pointer and the keyboard each hold it lit on their own: focus leaving into the window keeps a pointed one lit
  const [pointed, setPointed] = useState(false)
  const [focused, setFocused] = useState(false)
  const hot = pointed || focused
  const moving = !reduce && !still
  // open, what it opened counts as the visitor still being here
  const open = props['aria-expanded'] === true || props['aria-expanded'] === 'true'
  const pulse = usePulse(moving, hot || open)
  const colours = wheel(themes, scheme)
  const Scheme = scheme === 'dark' ? Moon : Sun
  const turning = (className: string) => (
    <motion.span
      aria-hidden
      className={cn('absolute -inset-3', className)}
      style={{ background: colours }}
      animate={(hot || open) && moving ? { rotate: 360 } : { rotate: 0 }}
      transition={
        (hot || open) && moving
          ? { duration: TURN_SECONDS, ease: 'linear', repeat: Number.POSITIVE_INFINITY }
          : { duration: 0 }
      }
    />
  )
  const lit = cn(
    'absolute inset-0 transition-opacity duration-700 motion-reduce:transition-none',
    hot || open ? 'opacity-100' : 'opacity-0'
  )

  return (
    <Button
      data-slot='theme-button'
      {...props}
      variant='ghost'
      size='icon'
      // its own drawing answers the pointer, so the button takes no fill of its own
      className={cn('h-11 w-10 max-sm:w-8 hover:bg-transparent dark:hover:bg-transparent', className)}
      onPointerEnter={(event) => {
        props.onPointerEnter?.(event)
        if (event.pointerType === 'mouse') setPointed(true)
      }}
      onPointerLeave={(event) => {
        props.onPointerLeave?.(event)
        setPointed(false)
      }}
      onFocus={(event) => {
        props.onFocus?.(event)
        if (event.currentTarget.matches(':focus-visible')) setFocused(true)
      }}
      onBlur={(event) => {
        props.onBlur?.(event)
        setFocused(false)
      }}
    >
      <span aria-hidden className='relative block h-10.5 w-9 shrink-0 max-sm:scale-80'>
        <span className={cn(lit, 'blur-sm')}>
          <span className={cn('absolute -inset-0.5 overflow-hidden opacity-60', FACE)}>{turning('')}</span>
        </span>
        {/* the rim is the whole hexagon in the edge colours, with the face laid a little inside it */}
        <span
          className={cn(
            'absolute inset-0 overflow-hidden bg-linear-160 from-15% from-ring to-85% to-[color-mix(in_oklch,var(--primary)_70%,var(--foreground))]',
            FACE
          )}
        >
          <span className={cn(lit, 'overflow-hidden')}>{turning('')}</span>
        </span>
        <span className={cn('absolute inset-[1.5px] overflow-hidden', FACE)}>
          <SurfaceSwatch id={surface.picked} className='absolute inset-0' />
          {moving && pulse > 0 && !hot && !open
            ? [0, ECHO_SECONDS].map((delay) => (
                <motion.span
                  key={`${pulse}-${delay}`}
                  className={cn(
                    'absolute -top-1.5 -left-2.5 size-13 rounded-full',
                    SOFT_RING,
                    delay ? 'blur-xs' : 'blur-[1px]'
                  )}
                  style={{ background: colours }}
                  initial={{ scale: 0, opacity: 0 }}
                  animate={{ scale: 2.3, opacity: delay ? [0, 0.2, 0.15, 0] : [0, 0.45, 0.35, 0] }}
                  transition={{
                    duration: PULSE_SECONDS,
                    delay,
                    ease: [0.3, 0.4, 0.6, 1],
                    opacity: { duration: PULSE_SECONDS, delay, times: [0, 0.12, 0.7, 1] }
                  }}
                />
              ))
            : null}
        </span>
        <Scheme className='absolute inset-0 m-auto size-4 text-foreground' />
      </span>
    </Button>
  )
}
