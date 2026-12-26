'use client'

import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { CONTAINER_MATERIAL, CONTAINER_TONE, NextLink, textureClass } from '@vinaya/ui'
import { mountBackdrop, type Weighs } from './tiles-backdrop'
import { HEXAGON_CLIPS_LINKS, hexagonPath, TALL } from '../hero-spec/hexagon'
import { COLORS, CORNER, METAL, OWN } from '../hero-spec/metal'
import { SHAPE } from './tiles-tokens'
import type { OpeningMark } from './tiles-marks'
import type { mountTiles, TileRect, TilesConfig } from './tiles-scene'
import brainDark from './tiles-still-brain-dark.webp'
import brainDarkSmall from './tiles-still-brain-dark-small.webp'
import brainLight from './tiles-still-brain-light.webp'
import brainLightSmall from './tiles-still-brain-light-small.webp'
import harnessDark from './tiles-still-harness-dark.webp'
import harnessDarkSmall from './tiles-still-harness-dark-small.webp'
import harnessLight from './tiles-still-harness-light.webp'
import harnessLightSmall from './tiles-still-harness-light-small.webp'

/** `&at=<seconds>` in the page's address freezes the scene at that moment, for a screenshot. */
function freezeFromAddress(): number | null {
  const query = new URLSearchParams(window.location.search)
  const at = Number(query.get('at'))
  return query.has('at') && Number.isFinite(at) && at >= 0 ? at : null
}

/* The room the tiles take, from the width of what they stand in, never the window's: one row at every width. A unit of
   the scene is a pixel at 1008px and wider, and gets smaller with the width under that, faster on a phone, where the
   room at the sides goes too. The scene takes its size from this box's height (tiles-scene.js `layOut`). */
const ROOM = 'relative mx-auto h-[calc(244*min(1px,0.113cqw,0.2046px+0.0789cqw))] w-full max-w-[63rem]'
/* The stage comes in from the page as the site's other heroes do (VinayaHeroEmblem, BrainSky): one fade of the finished
   picture, by the style sheet alone, so it needs no script. The first fire is lit once the tile is nearly all there. */
const COMES_IN = 'transition-opacity duration-1600 ease-out motion-reduce:transition-none starting:opacity-0'
const FADE_MS = 1600
const LIT_AFTER_MS = 1200
const FADED_BY_MS = 2500
const fadesOf = (stage: HTMLElement | null) =>
  (stage?.parentElement?.getAnimations({ subtree: true }) ?? []).filter(
    (fade) => fade instanceof CSSTransition && fade.transitionProperty === 'opacity'
  )
/** ends the fades of a stage and of the fabric behind it, wherever they are */
const allThere = (stage: HTMLElement | null) => {
  for (const fade of fadesOf(stage)) fade.finish()
}
/** how long it still is, in milliseconds, before the fire is lit on a stage that is coming in, the fabric behind it too */
function stillToCome(stage: HTMLElement): number {
  return Math.max(0, ...fadesOf(stage).map((fade) => LIT_AFTER_MS - Number(fade.currentTime ?? 0)))
}
/* The hexagon of the opening is no taller than the row, so the stage has this one height throughout. The canvas is a
   little taller, for the shadow under a raised tile only. */
const CANVAS = 'absolute inset-x-0 top-0 h-[108.2%]'
/* A browser does not say where a resting pointer is after a reload, until it moves. The page notes it as it goes, for
   itself to find right after. */
const POINTER_NOTE = 'tiles-pointer'
const NOTE_MS = 5000
function leavePointerNote(at: { x: number; y: number } | undefined) {
  try {
    if (at) sessionStorage.setItem(POINTER_NOTE, JSON.stringify({ ...at, when: Date.now() }))
    else sessionStorage.removeItem(POINTER_NOTE)
  } catch {
    /* no storage: the tile lights at the first move instead */
  }
}
function findPointerNote(): { x: number; y: number } | undefined {
  try {
    const note = JSON.parse(sessionStorage.getItem(POINTER_NOTE) ?? 'null')
    const [opened] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    /* the time this page set out, not now: a slow page still finds its own note */
    const fresh = note && opened?.type === 'reload' && performance.timeOrigin - note.when < NOTE_MS
    return fresh ? { x: Number(note.x), y: Number(note.y) } : undefined
  } catch {
    return undefined
  }
}
/* The tiles' links lie over them: each takes the pointer only inside its hexagon. Once the scene is drawn it rings the
   focused tile itself, in the tile's own shape, and a link's own outline goes; it is there for when there is no scene. A
   focused link keeps its whole box, for that outline to show. */
const OVER = `${HEXAGON_CLIPS_LINKS} [[data-drawn]_&_a]:outline-hidden!`
/* The stills are the scene's first picture without the metal's own face, 240 by 244 of its units, and lie over that face.
   A small stage has its own, its lines as wide as the scene draws them there. They show only until the canvas has drawn
   (`data-drawn` on the stage). */
const STILL =
  'absolute top-0 left-1/2 aspect-60/61 h-[92.42%] w-auto max-w-none -translate-x-1/2 [[data-drawn]_&]:invisible'
/* The face under a still, made by the page's own style sheet (`texture-*`), so it is of the material the visitor picked and
   changes with it: the metal's tone, the grain of that material, and the light on it. The scene draws the same
   (tiles-scene.js `faceOf`). */
const [BOX_W, BOX_H] = [240, 244]
const percent = (share: number) => `${(share * 100).toFixed(3)}%`
const HEXAGON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${BOX_W} ${BOX_H}'%3E%3Cpath d='${hexagonPath(SHAPE.big, SHAPE.big * CORNER, [BOX_W / 2, BOX_H / 2])}'/%3E%3C/svg%3E")`
const FACE: CSSProperties = { maskImage: HEXAGON, maskSize: '100% 100%' }
const GRAIN_AT: CSSProperties = {
  backgroundPosition: `calc(50% - ${OWN.grain.tiles.x}px) calc(50% - ${OWN.grain.tiles.y}px)`
}
/** on a light page, the very surface every container has, as large as the hexagon, so its light falls the same */
const LIGHT_FACE: CSSProperties = {
  width: percent(SHAPE.big / BOX_W),
  height: percent((SHAPE.big * TALL) / BOX_H),
  backgroundPosition: `0 0, ${GRAIN_AT.backgroundPosition}`
}
/** the metal's light on a dark page (METAL) */
const DARK_LIGHT: CSSProperties = (() => {
  const { x, y, rx, ry, end, strength } = METAL.light
  const [w, h] = [SHAPE.big / BOX_W, (SHAPE.big * TALL) / BOX_H]
  const stops = [0, 0.25, 0.5, 0.75, 1].map(
    (k) =>
      `color-mix(in srgb, var(${COLORS.ink}) ${percent(strength[0] * (1 - k * k * (3 - 2 * k)))}, transparent) ${percent(k)}`
  )
  return {
    backgroundImage: `radial-gradient(${percent(end * rx * w)} ${percent(end * ry * h)} at ${percent(0.5 + x * w)} ${percent(0.5 + y * h)}, ${stops.join(', ')})`
  }
})()

const SHOWN_ON = {
  dark: 'not-dark:hidden @max-[512px]:hidden',
  light: 'dark:hidden @max-[512px]:hidden',
  darkSmall: 'not-dark:hidden @min-[512px]:hidden',
  lightSmall: 'dark:hidden @min-[512px]:hidden'
}
/* The backdrop's box: as wide as the page, and over all of the section the stage stands in once it is measured
   (tiles-backdrop.js). It is only laid over the page, so it moves nothing. */
const BACKDROP =
  'absolute inset-x-0 opacity-0 transition-opacity duration-1600 ease-out motion-reduce:transition-none data-drawn:opacity-100'
/** Plays a stage's scene on its canvas, as tiles-scene.js `mountTiles` does. */
export type MountStage = (
  options: Parameters<typeof mountTiles>[0]
) => Pick<ReturnType<typeof mountTiles>, 'point' | 'focus' | 'dispose'>
const loadTiles = (): Promise<MountStage> => import('./tiles-scene').then(({ mountTiles }) => mountTiles)

type Stills = Record<keyof typeof SHOWN_ON, { src: string }>
const STILLS: Record<OpeningMark, Stills> = {
  harness: { dark: harnessDark, light: harnessLight, darkSmall: harnessDarkSmall, lightSmall: harnessLightSmall },
  brain: { dark: brainDark, light: brainLight, darkSmall: brainDarkSmall, lightSmall: brainLightSmall }
}

/* The same pictures as text, for the page's own render: it carries its opening inside it, so the tile is finished the
   first time anything is painted and waits for no other file. React leaves the written picture as it finds it
   (`suppressHydrationWarning`). Only a server reads them, and the build ships the files because it can see them read: the
   `require` calls and the whole path stay written out where they are used. The browser's script never holds the text, and a
   page reached without a render of its own shows the files. */
const FILES = 'src/app/(site)/_components/hero-tiles'
const written = new Map<string, string>()
export function writtenStill(mark: string, kind: keyof typeof SHOWN_ON): string | undefined {
  if (typeof window !== 'undefined') return undefined
  const name = `${mark}-${kind.replace('Small', '-small')}`
  if (!written.has(name)) {
    try {
      const { readFileSync } = require('node:fs') as typeof import('node:fs')
      const { join } = require('node:path') as typeof import('node:path')
      const bytes = readFileSync(join(process.cwd(), FILES, `tiles-still-${name}.webp`))
      written.set(name, `data:image/webp;base64,${bytes.toString('base64')}`)
    } catch {
      return undefined
    }
  }
  return written.get(name)
}

/**
 * The stage of four forged tiles (tiles-scene.js), with the opening's hexagon standing there from the page's own
 * render: a still picture, until the scene, fetched only here, takes its place. A tile that leads somewhere has its link
 * once its word and all that is cut into it are there, and cold, and lights while that is pointed at or focused. The stage's
 * own box says how far it is: `data-settled`, the tiles stand in their places, and `data-ready`, how many are finished. The
 * config is read once, on mount.
 *
 * Another hero whose tiles are drawn by a scene of its own stands on the same stage (hero-factory/FactoryStage.tsx): it says
 * which `scene`, the `room` it takes, the `canvas` over that room, and its own `still` picture.
 */
export function TilesStage({
  config,
  label,
  weighs,
  scene: loadScene = loadTiles,
  room = ROOM,
  canvas: over = CANVAS,
  still
}: {
  config: TilesConfig
  /** What the tiles tell, in words. */
  label: string
  /** What hangs over the fabric, which lies far below the tiles (tiles-below.js) and needs room under them. */
  weighs: Weighs
  /** Fetches the scene; read once, on mount. */
  scene?: () => Promise<MountStage>
  /** The classes of the stage's own box, and of the canvas over it and the links' box, which is the same. */
  room?: string
  canvas?: string
  /** What stands there until the scene does, in place of the opening's own still. */
  still?: ReactNode
}) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  /* lights the tile a resting pointer is on */
  const look = useRef<() => void>(() => {})
  /* what moves the fabric with the opening, and with the tile that is pointed at or focused */
  const fabric = useRef<Moves>(STANDS_STILL)
  const [rects, setRects] = useState<TileRect[]>([])
  const [settled, setSettled] = useState(false)
  const [ready, setReady] = useState<boolean[]>(() => config.tiles.map(() => false))

  useEffect(() => {
    let cancelled = false
    let scene: ReturnType<MountStage> | undefined
    loadScene().then((mount) => {
      if (cancelled || !canvas.current || !stage.current) return
      scene = mount({
        canvas: canvas.current,
        host: stage.current,
        config,
        freezeAt: freezeFromAddress(),
        wait: stillToCome(stage.current),
        /* Marked on the stage itself, in the very step that draws the canvas's first picture, so the two change in one
           frame. That picture is not always the opening: with less motion asked for it is the row at rest, and a still left
           for one frame more would stand behind it. */
        onShown: () => {
          stage.current?.setAttribute('data-drawn', '')
          if (freezeFromAddress() !== null) allThere(stage.current)
        },
        onPlaced: setRects,
        onSettled: () => setSettled(true),
        onReady: setReady,
        onMoment: (T) => fabric.current.moveTo(T)
      })
    })
    /* A tile whose link is pointed at, or focused from the keyboard, takes light (`point`). A finger lights nothing: it
       would stay lit after the tap. */
    const listening = new AbortController()
    const { signal } = listening
    const box = stage.current
    let pointed: Element | null = null
    let focused: Element | null = null
    let leant: Element | null = null
    const light = (pointer?: { x: number; y: number }) => {
      const link = pointed ?? focused
      const at = link?.getBoundingClientRect() ?? null
      scene?.point(at, pointed || !link ? pointer : undefined)
      if (link !== leant) fabric.current.lean(at)
      leant = link
    }
    const linkOf = (event: Event) => (event.target instanceof Element ? event.target.closest('a, button') : null)
    /* where the pointer last was, anywhere on the page: a tile that is finished under a resting one is lit too */
    let last = findPointerNote()
    window.addEventListener('pointermove', () => leavePointerNote(undefined), { signal, once: true, passive: true })
    const onSeen = (event: PointerEvent) => {
      last = event.pointerType === 'touch' ? undefined : { x: event.clientX, y: event.clientY }
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      pointed = linkOf(event)
      light({ x: event.clientX, y: event.clientY })
    }
    look.current = () => {
      if (pointed?.isConnected) return
      const under = last
        ? document.elementFromPoint(last.x, last.y)?.closest('a, button')
        : window.matchMedia('(hover: hover)').matches && box?.querySelector('a:hover, button:hover')
      if (!under || !box?.contains(under)) return
      pointed = under
      light(last)
    }
    const onLeave = (event: PointerEvent) => {
      if (!pointed) return
      pointed = null
      light({ x: event.clientX, y: event.clientY })
    }
    const onFocus = (event: FocusEvent) => {
      const link = linkOf(event)
      focused = event.type === 'focusin' && link?.matches(':focus-visible') ? link : null
      scene?.focus(focused?.getBoundingClientRect() ?? null)
      if (!pointed) light()
    }
    window.addEventListener('pagehide', () => leavePointerNote(last), { signal })
    window.addEventListener('pointermove', onSeen, { signal, capture: true, passive: true })
    window.addEventListener('pointerover', onSeen, { signal, capture: true, passive: true })
    document.documentElement.addEventListener('pointerleave', () => (last = undefined), { signal })
    box?.addEventListener('pointermove', onMove, { signal })
    box?.addEventListener('pointerover', onMove, { signal })
    box?.addEventListener('pointerleave', onLeave, { signal })
    box?.addEventListener('focusin', onFocus, { signal })
    box?.addEventListener('focusout', onFocus, { signal })
    return () => {
      cancelled = true
      listening.abort()
      scene?.dispose()
    }
  }, [])

  /* after the links of the tiles just finished are in the page */
  useEffect(() => look.current(), [ready, rects])

  /* A page that opens unseen, or is slowed down, may never be given the pictures its fade is made of: it is ended by the
     clock, and as soon as a visitor comes back to it. */
  useEffect(() => {
    const opened = performance.now()
    const late = window.setTimeout(() => allThere(stage.current), FADED_BY_MS)
    const onSight = () => {
      if (!document.hidden && performance.now() - opened > FADE_MS) allThere(stage.current)
    }
    document.addEventListener('visibilitychange', onSight)
    return () => {
      window.clearTimeout(late)
      document.removeEventListener('visibilitychange', onSight)
    }
  }, [])

  const { opening } = config
  const stills = opening ? STILLS[opening.mark] : undefined
  return (
    <div className='pointer-events-none relative @container'>
      <Backdrop stage={stage} weighs={weighs} moves={fabric} />
      <div
        ref={stage}
        data-settled={settled ? '' : undefined}
        data-ready={ready.filter(Boolean).length}
        className={`${room} ${COMES_IN}`}
      >
        <div role='img' aria-label={label} className={over}>
          {still}
          {stills && (
            <span aria-hidden style={FACE} className={STILL}>
              <span className='absolute inset-0 bg-muted not-dark:hidden' />
              <span style={GRAIN_AT} className='absolute inset-0 texture-grain not-dark:hidden' />
              <span data-material-light style={DARK_LIGHT} className='absolute inset-0 not-dark:hidden' />
              <span
                style={LIGHT_FACE}
                className={`absolute top-1/2 left-1/2 -translate-1/2 dark:hidden ${textureClass(CONTAINER_MATERIAL, CONTAINER_TONE)}`}
              />
            </span>
          )}
          {opening &&
            stills &&
            (['dark', 'light', 'darkSmall', 'lightSmall'] as const).map((kind) => (
              // biome-ignore lint/performance/noImgElement: a baked picture, already at its one size, that must show before any script runs
              <img
                key={kind}
                src={writtenStill(opening.mark, kind) ?? stills[kind].src}
                alt=''
                loading='eager'
                decoding='sync'
                suppressHydrationWarning
                className={`${STILL} ${SHOWN_ON[kind]}`}
              />
            ))}
          <canvas ref={canvas} aria-hidden className='absolute inset-0 block size-full' />
        </div>
        {rects.length > 0 && (
          <div className={`${over} ${OVER}`}>
            {config.tiles.map(({ link }, i) => {
              const place = rects[i]
              if (!link || !place || !ready[i]) return null
              return (
                <NextLink
                  key={link.href}
                  href={link.href}
                  variant='unstyled'
                  aria-label={link.name}
                  className='pointer-events-auto absolute rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
                  style={{ left: place.x, top: place.y, width: place.width, height: place.height }}
                />
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

type Moves = Pick<ReturnType<typeof mountBackdrop>, 'moveTo' | 'lean'>
const STANDS_STILL: Moves = { moveTo: () => {}, lean: () => {} }

/** The fabric and the particles over it (tiles-backdrop.js), which come in together as soon as they are drawn. */
function Backdrop({
  stage,
  weighs,
  moves
}: {
  stage: RefObject<HTMLDivElement | null>
  weighs: Weighs
  /** given what moves the fabric */
  moves: RefObject<Moves>
}) {
  const layer = useRef<HTMLDivElement>(null)
  const fabric = useRef<HTMLCanvasElement>(null)
  const dots = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!layer.current || !fabric.current || !dots.current || !stage.current) return
    const drawn = mountBackdrop({
      layer: layer.current,
      fabric: fabric.current,
      dots: dots.current,
      stage: stage.current,
      still: freezeFromAddress() !== null || window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      weighs
    })
    moves.current = drawn
    layer.current.setAttribute('data-drawn', '')
    return drawn.dispose
  }, [stage, weighs, moves])
  return (
    <div ref={layer} aria-hidden data-backdrop className={BACKDROP}>
      <canvas ref={fabric} className='absolute inset-0 block size-full' />
      <canvas ref={dots} className='absolute inset-0 block size-full' />
    </div>
  )
}
