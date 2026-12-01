'use client'

import { cn } from '@vinaya/ui'
import { useEffect, useRef } from 'react'
import { readThemeColors } from '../../_components/canvas/theme-colors'

/* Motes drifting behind a pinned scene: a few dozen specks of ink, one in five in the accent, each rising slowly and
   swaying, wrapping round when it leaves the top. Very faint (alpha 0.10 dark, 0.07 light, the accent ones a little
   more), so they read as air, not as content. A 2D canvas the size of its box, drawn only while the box is on screen;
   colours from the theme, re-read on a theme switch. Under reduced motion: one still frame. */

const COUNT = 42
const ALPHA = { dark: 0.1, light: 0.07 } as const
const ACCENT_BOOST = 1.6
const TAU = Math.PI * 2

/** deterministic 0..1 from an int, so the layout is the same on every mount */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

const MOTES = Array.from({ length: COUNT }, (_, i) => ({
  fx: hash01(i * 7 + 1),
  fy: hash01(i * 7 + 2),
  r: 0.6 + hash01(i * 7 + 3) * 1.2,
  /** rise, in screen heights per minute */
  rise: 0.04 + hash01(i * 7 + 4) * 0.08,
  sway: 4 + hash01(i * 7 + 5) * 10,
  period: 10 + hash01(i * 7 + 6) * 12,
  phase: hash01(i * 7 + 8) * TAU,
  accent: i % 5 === 0
}))

export function DriftingMotes({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let colors = readThemeColors(canvas)
    let ring = getComputedStyle(canvas).getPropertyValue('--ring').trim()
    let raf = 0
    let visible = false

    const draw = (now: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (w <= 0 || h <= 0) return
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const t = reduce ? 0 : now / 1000
      const base = document.documentElement.dataset.theme === 'dark' ? ALPHA.dark : ALPHA.light
      for (const m of MOTES) {
        const y = ((((m.fy - (t / 60) * m.rise) % 1) + 1) % 1) * (h + 20) - 10
        const x = m.fx * w + m.sway * Math.sin((TAU * t) / m.period + m.phase)
        ctx.globalAlpha = m.accent ? base * ACCENT_BOOST : base
        ctx.fillStyle = m.accent && ring ? ring : colors.foreground
        ctx.beginPath()
        ctx.arc(x, y, m.r, 0, TAU)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    const loop = (now: number) => {
      raf = visible ? requestAnimationFrame(loop) : 0
      draw(now)
    }
    const watch = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting)
      if (visible && !reduce && !raf) raf = requestAnimationFrame(loop)
    })
    watch.observe(canvas)
    const redraw = () => draw(performance.now())
    const themeWatch = new MutationObserver(() => {
      colors = readThemeColors(canvas)
      ring = getComputedStyle(canvas).getPropertyValue('--ring').trim()
      redraw()
    })
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    window.addEventListener('resize', redraw)
    redraw()
    return () => {
      cancelAnimationFrame(raf)
      watch.disconnect()
      themeWatch.disconnect()
      window.removeEventListener('resize', redraw)
    }
  }, [])

  return (
    <canvas ref={ref} aria-hidden className={cn('pointer-events-none absolute inset-0 -z-10 size-full', className)} />
  )
}
