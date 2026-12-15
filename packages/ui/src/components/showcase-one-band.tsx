'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '../lib/utils'
import type { FrameTint, FrameTintFrom } from './frame'

/*
 * One band for a whole showcase panel: a single painted layer, one gradient, cut to the band's shape. The shape is the
 * panel's ring (everything outside its lit area) and a rounded rectangle round each piece on it, measured from where the
 * pieces really are. A piece's band that reaches a wall of the panel runs square into the ring there, and where its
 * side leaves that wall a quarter-circle join fills the corner, so every join is the same clean curve and, being part
 * of the one shape, can never take another colour. It lies inside the lit area, under the pieces' cards; the panel's own `Frame` paints the ring outside it with
 * the same gradient, lined up to the same box.
 */

type Shape = {
  w: number
  h: number
  /** the band's thickness and its corner radius, read from the panel's own frame (`Frame`'s size) */
  band: number
  radius: number
  pieces: { x: number; y: number; w: number; h: number }[]
}

/** A gradient's line across the panel's frame box (the lit area plus the band all round), from the tint's side. */
function line(from: FrameTintFrom, w: number, h: number, band: number) {
  const [l, t, r, b] = [-band, -band, w + band, h + band]
  const at = {
    left: [l, 0, r, 0],
    right: [r, 0, l, 0],
    top: [0, t, 0, b],
    bottom: [0, b, 0, t],
    'top-left': [l, t, r, b],
    'top-right': [r, t, l, b],
    'bottom-left': [l, b, r, t],
    'bottom-right': [r, b, l, t],
    middle: [l, 0, r, 0]
  } as const
  return at[from]
}

/** The tint's colour at the start of its wash, as the band's CSS layers mix it (see `Frame`'s `TINT`). */
const TINT_COLOUR: Record<FrameTint, string> = {
  ring: 'color-mix(in oklab, var(--ring) 45%, var(--secondary))',
  accent: 'color-mix(in oklab, var(--accent) 70%, var(--secondary))',
  primary: 'color-mix(in oklab, var(--primary) 40%, var(--secondary))',
  success: 'color-mix(in oklab, var(--success) 40%, var(--secondary))',
  warning: 'color-mix(in oklab, var(--warning) 40%, var(--secondary))',
  'chart-1': 'color-mix(in oklab, var(--chart-1) 40%, var(--secondary))',
  'chart-5': 'color-mix(in oklab, var(--chart-5) 45%, var(--secondary))',
  background: 'var(--background)',
  black: 'var(--background)'
}

export function ShowcaseOneBand({
  tint,
  tintFrom = 'top-left',
  tintTo = 'band',
  front
}: {
  tint?: FrameTint
  tintFrom?: FrameTintFrom
  tintTo?: 'band' | 'black'
  /** Only the front pieces' bands, laid over the piece behind them (and under the front pieces). */
  front?: boolean
}) {
  const svg = useRef<SVGSVGElement>(null)
  const [shape, setShape] = useState<Shape | null>(null)
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  useEffect(() => {
    const lit = svg.current?.parentElement
    if (!lit) return
    let frame = 0
    let last = ''
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const box = lit.getBoundingClientRect()
        // the band as thick, and as round, as the panel's frame draws its own ring
        const frame = getComputedStyle(lit.parentElement ?? lit)
        const BAND = Number.parseFloat(frame.paddingTop) || 4
        const RADIUS = Number.parseFloat(frame.borderTopLeftRadius) || 16
        // each piece's card, grown by the band on every side: where it stands on a wall the band runs into the ring
        const pieces = [
          ...lit.querySelectorAll<HTMLElement>(
            front
              ? '[data-slot=showcase-piece][data-front] [data-slot=showcase-piece-content]'
              : '[data-slot=showcase-piece-content]'
          )
        ].map((card) => {
          const at = card.getBoundingClientRect()
          return {
            x: at.left - box.left - BAND,
            y: at.top - box.top - BAND,
            w: at.width + BAND * 2,
            h: at.height + BAND * 2
          }
        })
        const next = { w: box.width, h: box.height, band: BAND, radius: RADIUS, pieces }
        const key = JSON.stringify(next)
        if (key !== last) {
          last = key
          setShape(next)
        }
      })
    }
    measure()
    const settle = [300, 900, 1800].map((ms) => window.setTimeout(measure, ms))
    const resize = new ResizeObserver(measure)
    resize.observe(lit)
    window.addEventListener('scroll', measure, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      for (const t of settle) window.clearTimeout(t)
      resize.disconnect()
      window.removeEventListener('scroll', measure)
    }
  }, [front])
  const black = tint === 'black' || (tint !== undefined && tintTo === 'black')
  const washBlack = tint === 'black'
  const BAND = shape?.band ?? 4
  const RADIUS = shape?.radius ?? 16
  return (
    <svg
      ref={svg}
      aria-hidden='true'
      className={cn('pointer-events-none absolute inset-0 size-full text-foreground', front && 'z-[1]')}
    >
      {shape && (
        <>
          <defs>
            <filter id={`${id}-dark`}>
              <feComponentTransfer>
                <feFuncR type='linear' slope={0.15} />
                <feFuncG type='linear' slope={0.15} />
                <feFuncB type='linear' slope={0.15} />
              </feComponentTransfer>
            </filter>
            <mask id={`${id}-shape`} maskUnits='userSpaceOnUse' style={{ maskType: 'alpha' }}>
              <g fill='currentColor'>
                {/* the ring: everything outside the lit area */}
                <path
                  fillRule='evenodd'
                  d={`M${-RADIUS * 2} ${-RADIUS * 2}H${shape.w + RADIUS * 2}V${shape.h + RADIUS * 2}H${-RADIUS * 2}Z M0 0V${shape.h}H${shape.w}V0Z`}
                />
                {shape.pieces.map((piece) => (
                  <PieceBand key={`${piece.x}-${piece.y}`} piece={piece} w={shape.w} h={shape.h} radius={RADIUS} />
                ))}
              </g>
            </mask>
            {tint && (
              <linearGradient
                id={`${id}-wash`}
                gradientUnits='userSpaceOnUse'
                {...(() => {
                  const [x1, y1, x2, y2] = line(tintFrom, shape.w, shape.h, BAND)
                  return { x1, y1, x2, y2 }
                })()}
              >
                {tintFrom === 'middle' ? (
                  <>
                    <stop offset='0' style={{ stopColor: TINT_COLOUR[tint], stopOpacity: 0 }} />
                    <stop offset='0.5' style={{ stopColor: TINT_COLOUR[tint], stopOpacity: 1 }} />
                    <stop offset='1' style={{ stopColor: TINT_COLOUR[tint], stopOpacity: 0 }} />
                  </>
                ) : (
                  <>
                    <stop offset='0' style={{ stopColor: TINT_COLOUR[tint], stopOpacity: 1 }} />
                    <stop offset={washBlack ? 0.35 : 0} style={{ stopColor: TINT_COLOUR[tint], stopOpacity: 1 }} />
                    <stop
                      offset={tintTo === 'band' && !washBlack ? 0.7 : 1}
                      style={{ stopColor: TINT_COLOUR[tint], stopOpacity: 0 }}
                    />
                  </>
                )}
              </linearGradient>
            )}
          </defs>
          <g mask={`url(#${id}-shape)`}>
            {/* the band's own colour, or black under a tint that fades to black */}
            <rect
              x={-BAND}
              y={-BAND}
              width={shape.w + BAND * 2}
              height={shape.h + BAND * 2}
              style={{ fill: black && !washBlack ? 'var(--background)' : 'var(--secondary)' }}
              filter={black && !washBlack ? `url(#${id}-dark)` : undefined}
            />
            {tint && (
              <rect
                x={-BAND}
                y={-BAND}
                width={shape.w + BAND * 2}
                height={shape.h + BAND * 2}
                fill={`url(#${id}-wash)`}
                filter={washBlack ? `url(#${id}-dark)` : undefined}
              />
            )}
          </g>
        </>
      )}
    </svg>
  )
}

/** How close to a wall, in px, a piece's band counts as standing on it. */
const ON_WALL = 2

/**
 * One piece's band: a rounded rectangle, square and run past the panel's edge on each wall it reaches, with a
 * quarter-circle join at each end of that wall's side where the piece's side leaves it.
 */
function PieceBand({
  piece,
  w,
  h,
  radius
}: {
  piece: { x: number; y: number; w: number; h: number }
  w: number
  h: number
  radius: number
}) {
  const left = piece.x <= ON_WALL
  const top = piece.y <= ON_WALL
  const right = piece.x + piece.w >= w - ON_WALL
  const bottom = piece.y + piece.h >= h - ON_WALL
  const out = radius * 2
  // run past every wall it reaches, so its rounded corners there fall outside the panel and the band meets it square
  const x0 = left ? -out : piece.x
  const y0 = top ? -out : piece.y
  const x1 = right ? w + out : piece.x + piece.w
  const y1 = bottom ? h + out : piece.y + piece.h
  // the join's size follows the theme's radius (read from the frame, so from the CMS's `--radius`)
  const j = Math.round((radius * 2) / 3)
  // a join: the corner square between the piece's side and the wall, less the quarter circle round its far corner
  const joins: string[] = []
  if (bottom) {
    if (!left) joins.push(`M${x0} ${h}V${h - j}A${j} ${j} 0 0 1 ${x0 - j} ${h}Z`)
    if (!right) joins.push(`M${x1} ${h}V${h - j}A${j} ${j} 0 0 0 ${x1 + j} ${h}Z`)
  }
  if (top) {
    if (!left) joins.push(`M${x0} 0V${j}A${j} ${j} 0 0 0 ${x0 - j} 0Z`)
    if (!right) joins.push(`M${x1} 0V${j}A${j} ${j} 0 0 1 ${x1 + j} 0Z`)
  }
  if (left) {
    if (!top) joins.push(`M0 ${y0}H${j}A${j} ${j} 0 0 1 0 ${y0 - j}Z`)
    if (!bottom) joins.push(`M0 ${y1}H${j}A${j} ${j} 0 0 0 0 ${y1 + j}Z`)
  }
  if (right) {
    if (!top) joins.push(`M${w} ${y0}H${w - j}A${j} ${j} 0 0 0 ${w} ${y0 - j}Z`)
    if (!bottom) joins.push(`M${w} ${y1}H${w - j}A${j} ${j} 0 0 1 ${w} ${y1 + j}Z`)
  }
  return (
    <>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={radius} />
      {joins.length > 0 && <path d={joins.join(' ')} />}
    </>
  )
}
