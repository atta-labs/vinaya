'use client'

import { Moon, Sun } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { generateThemeCSS } from '@vinaya/cms'
import { Toggle } from '../components/toggle'
import { COLOR_SCHEME_ATTRIBUTE, COLOR_SCHEME_COOKIE_MAX_AGE, type ColorScheme, DEFAULT_SCHEME } from './color-scheme'
import { useCookieName } from './cookie-name-context'
import { type GlyphShape, ParticleGlyph } from './particle-glyph'
import { colorHex, tokenHex } from './theme-color'
import { useTheme } from './theme-context'

const shapeOf = (scheme: ColorScheme): GlyphShape => (scheme === 'dark' ? 'moon' : 'sun')

function readScheme(): ColorScheme | null {
  const value = document.documentElement.getAttribute(COLOR_SCHEME_ATTRIBUTE)
  return value === 'light' || value === 'dark' ? value : null
}

/** The glyph's ink and accent: the theme's `--foreground` and `--ring`, or the button's own text colour when no theme rendered. */
function readColors(canvas: HTMLCanvasElement) {
  try {
    return { ink: tokenHex('--foreground'), accent: tokenHex('--ring') }
  } catch {
    const own = colorHex(getComputedStyle(canvas).color)
    return { ink: own, accent: own }
  }
}

/**
 * Switches the page to a colour scheme and keeps the pick in the scheme cookie. Everything that shows the scheme follows
 * the `data-theme` attribute this writes, so every control that calls it stays in step.
 */
export function useSetColorScheme(): (next: ColorScheme) => void {
  const cookieName = useCookieName()
  const { theme, styleId } = useTheme()
  return (next) => {
    // Write both schemes into the product theme style tag, the dark one gated by the attribute set below and by the
    // `.dark` class, so an element that always shows the dark scheme (a console window) keeps it in either scheme
    if (theme && styleId) {
      const styleEl = document.getElementById(styleId)
      if (styleEl) styleEl.textContent = generateThemeCSS(theme)
    }

    document.documentElement.setAttribute(COLOR_SCHEME_ATTRIBUTE, next)
    // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API lacks Safari/Firefox support; document.cookie is the cross-browser write path
    document.cookie = `${cookieName}=${next}; Path=/; Max-Age=${COLOR_SCHEME_COOKIE_MAX_AGE}; SameSite=Lax`
  }
}

/**
 * The light/dark switch. Its icon is a few hundred particles that stream in to form a sun (light) or a
 * moon (dark). Pointing at it previews the switch: the particles flow into the other shape. Pressing
 * it switches the scheme and lights the particles up in the theme's `--ring` accent before they cool
 * back to ink. With reduced motion it shows a still Lucide sun or moon instead.
 */
export function ColorSchemeToggle() {
  const setColorScheme = useSetColorScheme()
  const [scheme, setScheme] = useState<ColorScheme>(DEFAULT_SCHEME)
  const [hovered, setHovered] = useState(false)
  // After a press the pointer is still over the button; the preview stays off until it leaves,
  // or the glyph would flow straight back to the shape the visitor just left.
  const [armed, setArmed] = useState(true)
  const prefersReduce = useReducedMotion() ?? false
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    setReduce(prefersReduce)
  }, [prefersReduce])
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const glyph = useRef<ParticleGlyph | null>(null)

  // Follow the page's scheme, whichever toggle (desktop bar, mobile sheet) changed it, and re-read
  // the theme's colours each time it changes.
  useEffect(() => {
    const sync = () => {
      const current = readScheme()
      if (current) setScheme(current)
      const canvas = canvasRef.current
      if (canvas && glyph.current) glyph.current.setColors(readColors(canvas))
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: [COLOR_SCHEME_ATTRIBUTE, 'style'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (reduce || !canvas) return
    const engine = new ParticleGlyph(canvas)
    engine.setColors(readColors(canvas))
    engine.show(shapeOf(readScheme() ?? DEFAULT_SCHEME))
    glyph.current = engine
    return () => {
      engine.destroy()
      glyph.current = null
    }
  }, [reduce])

  const previewing = hovered && armed
  const shown: GlyphShape = shapeOf(previewing ? (scheme === 'dark' ? 'light' : 'dark') : scheme)
  useEffect(() => {
    glyph.current?.show(shown)
  }, [shown])

  function flip() {
    const next: ColorScheme = scheme === 'dark' ? 'light' : 'dark'
    setColorScheme(next)
    setScheme(next)
    setArmed(false)
    glyph.current?.show(shapeOf(next))
    glyph.current?.pulse()
  }

  const label = scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
  const StillIcon = scheme === 'dark' ? Moon : Sun

  // `pressed` mirrors the scheme the flip already derives, and onPressedChange
  // calls the same flip(). A toggle button carries its state in `aria-pressed`,
  // so per the WAI-ARIA APG its name is static and names the thing toggled
  // ('Dark mode'), never the action; `title` stays action-phrased as the
  // sighted-user tooltip for what a click will do.
  return (
    <Toggle
      variant='bare'
      size='icon'
      pressed={scheme === 'dark'}
      onPressedChange={flip}
      aria-label='Dark mode'
      title={label}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setHovered(true)
      }}
      onPointerLeave={() => {
        setHovered(false)
        setArmed(true)
      }}
    >
      {reduce ? (
        <StillIcon className='h-4 w-4' />
      ) : (
        <canvas
          ref={canvasRef}
          aria-hidden
          className='pointer-events-none absolute -top-2 -left-2 size-[calc(100%+1rem)]'
        />
      )}
    </Toggle>
  )
}
