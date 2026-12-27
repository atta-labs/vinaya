'use client'

import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import {
  DEFAULT_PAGE_MATERIAL,
  isPageMaterial,
  markMaterial,
  onSurfaceChange,
  pageMaterial,
  type PageMaterial,
  storedMaterial,
  storeMaterial
} from '../lib/material'
import { CONTAINER_MATERIAL, PLATE_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import { CraftedHexagon } from './crafted-hexagon'
import { RadioItem } from './radio-group'

/** The hexagon a swatch is set in: cut from the same plate as the frame's band it thickens out of. */
export const HEXAGON_FRAME = cn('clip-hexagon', textureClass(CONTAINER_MATERIAL, PLATE_TONE))

/**
 * How each sample throws the light back, stronger than on a page so three small ones differ from afar: a grain scatters
 * it into a faint glow, a brushed metal catches it along its lines, evenly from side to side, and a flat one gives
 * nothing back. The lines are the same picture as on a page, drawn finer and stronger, so they show on a small piece.
 */
const GLOW =
  'bg-radial-[circle_at_50%_15%] from-card to-foreground/8 to-75% dark:from-foreground/16 dark:to-transparent'
const LINES = 'bg-foreground/4 dark:bg-foreground/8 texture-aluminium-sample'

/** Left to right: default first, flat last. */
const MATERIALS = [
  { id: 'titanium', name: 'Titanium', short: 'Titanium', swatch: textureClass('titanium', PLATE_TONE), light: GLOW },
  {
    id: 'aluminium',
    name: 'Brushed aluminium',
    short: 'Brushed',
    swatch: textureClass('aluminium', PLATE_TONE),
    light: LINES
  },
  { id: 'flat', name: 'Flat', short: 'Flat', swatch: 'bg-secondary', light: undefined }
] as const satisfies readonly { id: PageMaterial; name: string; short: string; swatch?: string; light?: string }[]

/** How long a pick's fade can take the page away from the pointer, in ms: the fade itself, timed at the end of
 * `globals.css`, and the browser getting ready for it. */
export const SURFACE_FADE_MS = 700

/**
 * Marks the page through a fade from the old surface to the new. The browser dissolves one picture of the page into the
 * other, so every textured surface changes together and nothing is repainted along the way. At once where the browser
 * cannot, or for a visitor who asks for less motion.
 */
function fadeTo(id: PageMaterial) {
  if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    return markMaterial(id)
  // a second pick cuts the first one's fade short, which is no error
  document.startViewTransition(() => markMaterial(id)).ready.catch(() => undefined)
}

/** The page's picked surface, kept in this browser and marked on the page; every switch on the page follows the mark. */
export function useSurface() {
  const [picked, setPicked] = useState<PageMaterial>(DEFAULT_PAGE_MATERIAL)
  useEffect(() => {
    const stored = storedMaterial()
    // marking repaints every canvas, so a page already marked before its first paint is left alone
    if (stored && stored !== pageMaterial()) markMaterial(stored)
    const follow = () => setPicked(pageMaterial())
    follow()
    return onSurfaceChange(follow)
  }, [])
  const pick = (id: string) => {
    if (!isPageMaterial(id)) return
    setPicked(id)
    storeMaterial(id)
    fadeTo(id)
  }
  return { picked, pick }
}

/** The line of accent laid in the picked one's groove, on the groove's own middle. */
const INLAY = 'M256 32L450 144V368L256 480L62 368V144Z'

/** The hexagons coming out of the trigger: quick, one after another, with no overshoot to speak of. */
const DEPLOY = { type: 'spring', stiffness: 700, damping: 32 } as const
/** How far apart they sit, in px, for the way each travels out of the trigger. */
const PITCH = 42

/** A material's sample: a hexagon cut from it with another engraved in it, inlaid with the accent once picked. */
function Sample({ material, picked, hot }: { material: (typeof MATERIALS)[number]; picked: boolean; hot: boolean }) {
  return (
    <span
      data-swatch
      className={cn(
        'pointer-events-auto absolute inset-0 grid cursor-pointer place-items-center clip-hexagon',
        material.swatch
      )}
    >
      {material.light && <span aria-hidden className={cn('absolute inset-0', material.light)} />}
      <span className='relative block size-6 sm:size-8'>
        <CraftedHexagon hot={hot} className='absolute inset-0' />
        {picked && (
          <svg viewBox='0 0 512 512' aria-hidden className='absolute inset-0 size-full'>
            <path d={INLAY} fill='none' strokeWidth={26} strokeLinejoin='round' className='stroke-ring' />
          </svg>
        )}
      </span>
    </span>
  )
}

/** The surfaces a visitor can pick, in the order they are shown: `short` is the name where room is tight. */
export const SURFACES: readonly { id: PageMaterial; name: string; short: string }[] = MATERIALS

/** One surface's material and nothing else, filling its box: for a swatch too small to engrave. */
export function SurfaceSwatch({ id, className }: { id: PageMaterial; className?: string }) {
  const material = MATERIALS.find((each) => each.id === id)
  return (
    <span aria-hidden data-swatch className={cn('block', material?.swatch, className)}>
      {material && 'light' in material && <span className={cn('block size-full', material.light)} />}
    </span>
  )
}

/**
 * The surfaces, as radio items of the enclosing `RadioGroup`: one hexagon per material, each cut from that material,
 * coming out of the trigger to their right. A click changes every textured surface on the page at once, and the light
 * scheme's 3D hero with them.
 */
export function SurfaceItems({ picked }: { picked: string }) {
  return MATERIALS.map((material, i) => (
    <SurfaceItem key={material.id} material={material} place={i} picked={material.id === picked} />
  ))
}

/** One surface: its hexagon with another engraved in it, which takes fire when pointed at; the picked one is inlaid. */
function SurfaceItem({
  material,
  place,
  picked
}: {
  material: (typeof MATERIALS)[number]
  place: number
  picked: boolean
}) {
  const reduce = useReducedMotion() ?? false
  const [hot, setHot] = useState(false)
  const away = reduce ? { opacity: 0 } : { opacity: 0, x: -(12 + place * PITCH), scale: 0.4 }
  return (
    <motion.div
      initial={away}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ ...away, transition: { duration: 0.12, ease: 'easeIn', delay: (MATERIALS.length - 1 - place) * 0.004 } }}
      transition={{ ...DEPLOY, delay: reduce ? 0 : place * 0.018 }}
      // the one the keyboard is on stands over its neighbours, so they never cover its focus line
      className='-mx-0.5 has-focus-visible:z-10 sm:-mx-0.75'
    >
      <RadioItem
        value={material.id}
        aria-label={material.name}
        title={material.name}
        // a mouse pick lets go of the focus, so moving away folds the row
        onClick={(event) => {
          if (event.detail > 0) event.currentTarget.blur()
        }}
        onPointerEnter={() => setHot(true)}
        onPointerLeave={() => setHot(false)}
        onFocus={() => setHot(true)}
        onBlur={() => setHot(false)}
        // the square box overlaps its neighbours', so it takes no pointer: only the hexagon cut inside it does. The box
        // itself is not cut, since a cut would take its focus line away with its corners
        className='pointer-events-none relative block size-9 rounded-full sm:size-12'
      >
        <Sample material={material} picked={picked} hot={hot} />
      </RadioItem>
    </motion.div>
  )
}
