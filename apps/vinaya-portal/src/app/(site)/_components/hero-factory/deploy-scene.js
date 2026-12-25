/* Runs the Factory hero on one canvas: the clock, the page's size, theme and material, and the two tiles' own scene, which
   draws their picture on a canvas of its own that is never shown (hero-tiles/tiles-scene.js, `driven`). The factory's plate
   is one more such tile, a larger one. It is mounted as the tiles' scene is, by the same stage (hero-tiles/TilesStage.tsx).

   The opening plays once. After it only what runs in the two pipes goes on, for as long as the hero is seen. */
import { onSurfaceChange } from '@vinaya/ui'
import { mountTiles } from '../hero-tiles/tiles-scene'
import { timesOf } from '../hero-tiles/tiles-timing'
import { SHAPE } from '../hero-tiles/tiles-tokens'
import { AT, FACTORY, placeOn, poseAt, restingRects, WAYS } from './deploy'
import { drawFactory } from './deploy-draw'

/** what the pipes' clock says at the first picture: at rest, for whoever asked for less motion, their light is on its way */
const LIT = 3.6
/** how soon a pipe's fire follows its tile's light, in seconds */
const FOLLOWS = 0.12
/** the lines cut under the tiles' words: the three hexagons show theirs together, or none does */
const labelsOf = (tiles) => tiles.flatMap(({ label }) => label ?? [])
/** how far apart the two tiles stand in their own picture, in units: neither's shadow falls on the other's piece of it; and
 * the room beside the hexagons of a picture, for their shadows */
const APART = 40
const BESIDE = 60

/**
 * @typedef {Parameters<typeof mountTiles>[0]} StageOptions
 * @param {StageOptions & { plate: import('../hero-tiles/tiles-scene').Tile }} options as `mountTiles` has them; `plate` is the
 *   factory's own tile, and `onMoment` is told the opening's time with each picture of it.
 */
export function mountDeploy({
  canvas,
  host,
  config,
  freezeAt = null,
  wait = 0,
  onShown,
  onPlaced,
  onSettled,
  onReady,
  onMoment,
  plate
}) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const still = freezeAt !== null || reduced
  let T = freezeAt !== null ? Math.min(Math.max(freezeAt, 0), AT.end) : reduced ? AT.end : 0
  let time = LIT + T
  let place = placeOn(1, 1)
  let frame = null
  /* whether anything but the pipes is new since the last picture */
  let fresh = true
  /* whether a tile has the ring of the keyboard's focus round it: that reaches into the pipes' strips */
  let ringed = false
  let shown = false
  let begun = false
  let seen = false
  let settled = false
  let raf = 0
  let last = 0
  let disposed = false

  const box = () => canvas.getBoundingClientRect()
  const tell = () => {
    const { width, height } = box()
    onPlaced?.(restingRects(width, height))
  }

  const factory = drawFactory(canvas, host)

  /* ── the tiles' picture ── */
  const hiddenSheet = () => {
    const made = document.createElement('canvas')
    made.setAttribute('aria-hidden', 'true')
    Object.assign(made.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      visibility: 'hidden',
      pointerEvents: 'none'
    })
    return made
  }
  const sheet = hiddenSheet()
  /* and the factory's own plate: larger, on a sheet of its own, with its fire first */
  const plateSheet = hiddenSheet()
  let plateFrame = null
  let warm = 0
  let plateDone = false
  const plateEnd = timesOf({ tiles: [plate] }).end
  let tiles = null
  let way = ''
  const sizeSheets = () => {
    sheet.style.width = `${(2 * SHAPE.w + APART + BESIDE) * place.k}px`
    sheet.style.height = `${SHAPE.tall * place.k}px`
    const k = (place.k * FACTORY) / SHAPE.w
    plateSheet.style.width = `${(SHAPE.w + BESIDE) * k}px`
    plateSheet.style.height = `${SHAPE.tall * k}px`
  }
  const burnt = () => Math.max(0, T - AT.burns)
  const warmed = () => {
    warm += 1
    if (warm < 2) return
    begun = true
    last = 0
    run()
  }
  const renewed = () => {
    fresh = true
    if (!raf) redraw()
  }
  const layPlate = () =>
    mountTiles({
      canvas: plateSheet,
      host,
      config: { tiles: [plate], beside: { labels: labelsOf(config.tiles), larger: FACTORY / SHAPE.w } },
      freezeAt: still ? T : null,
      wait,
      driven: true,
      onWarm: warmed,
      onFrame: (drawn) => {
        plateFrame = drawn
        renewed()
      }
    })
  const layTiles = () => {
    tiles?.dispose()
    way = place.way
    frame = null
    const mounted = mountTiles({
      canvas: sheet,
      host,
      config: {
        ...config,
        apart: APART,
        together: true,
        beside: { labels: labelsOf([plate]), larger: 1 },
        /* each is cut from the side its pipe is on */
        tiles: config.tiles.map((tile, i) => ({ ...tile, from: WAYS[place.way].turn[i] + Math.PI }))
      },
      freezeAt: still || T > 0 ? burnt() : null,
      wait,
      driven: true,
      onWarm: warmed,
      onReady,
      onFrame: (drawn) => {
        if (tiles !== mounted) return
        frame = drawn
        renewed()
      }
    })
    tiles = mounted
  }

  /* ── one picture ── */
  /** how far each tile is lit, for the fire in its pipe, and which one is to be */
  const raised = [0, 0]
  let lights = -1
  const draw = () => {
    const { width, height } = box()
    if (!frame || !plateFrame || width < 2 || height < 2) return
    /* as the tiles' own scene does: a small canvas can afford a phone's every pixel */
    const dpr = Math.min(window.devicePixelRatio || 1, width < 600 ? 3 : 2)
    const [w, h] = [width, height].map((v) => Math.round(v * dpr))
    factory.draw({
      w,
      h,
      dpr,
      k: place.k * dpr,
      x: place.x * dpr,
      y: place.y * dpr,
      time,
      way: place.way,
      pose: poseAt(place.way, T),
      tiles: { canvas: sheet, frame },
      plate: { canvas: plateSheet, frame: plateFrame },
      raised,
      pipesOnly: !fresh && !ringed && canvas.width === w && canvas.height === h
    })
    if (fresh) onMoment?.(T)
    fresh = T < AT.end
    if (!shown) {
      shown = true
      onShown?.()
      tell()
    }
    if (!settled && T >= AT.rises[1][1]) {
      settled = true
      onSettled?.()
    }
  }
  const redraw = () => {
    if (!disposed && !raf) draw()
  }

  /* ── the clock ── */
  const tick = (now) => {
    /* the tiles drawn on the way there are in this picture, and ask for no other */
    raf = -1
    /* a stall, or the time a hidden tab took, is not played */
    const dt = last ? Math.min(now - last, 60) / 1000 : 0
    last = now
    time += dt
    for (const i of [0, 1]) raised[i] += ((i === lights ? 1 : 0) - raised[i]) * (1 - Math.exp(-dt / FOLLOWS))
    if (begun && T < AT.end) {
      T = Math.min(AT.end, T + dt)
      if (burnt() > 0) tiles.seek(burnt())
      if (!plateDone) {
        plateScene.seek(T)
        plateDone = T >= plateEnd
      }
    }
    draw()
    raf = 0
    run()
  }
  const run = () => {
    if (raf || still || disposed || !seen || document.hidden) return
    raf = requestAnimationFrame(tick)
  }
  const pause = () => {
    cancelAnimationFrame(raf)
    raf = 0
    last = 0
  }

  /* ── the page round it ── */
  const measure = () => {
    const { width, height } = box()
    if (width < 2 || height < 2) return
    place = placeOn(width, height)
    sizeSheets()
    fresh = true
    if (way !== place.way) layTiles()
  }
  const sized = new ResizeObserver(() => {
    const before = `${place.x} ${place.y} ${place.k}`
    measure()
    if (before === `${place.x} ${place.y} ${place.k}`) return
    if (shown) tell()
    redraw()
  })
  const sight = new IntersectionObserver(
    (entries) => {
      const { isIntersecting, intersectionRatio } = entries[entries.length - 1]
      /* it begins once a good part of it is on screen, and then stops only out of sight */
      seen = isIntersecting && (T > 0 || intersectionRatio >= 0.25)
      if (seen) run()
      else pause()
    },
    { threshold: [0, 0.25] }
  )
  const onHidden = () => (document.hidden ? pause() : run())
  const renew = () => {
    factory.paint()
    fresh = true
    redraw()
  }

  host.append(sheet, plateSheet)
  measure()
  const plateScene = layPlate()
  sized.observe(canvas)
  sight.observe(canvas)
  document.addEventListener('visibilitychange', onHidden)
  const settle = onSurfaceChange(renew)

  /* ── the pointer: a place on a tile here, as the same place on that tile in the tiles' own picture ── */
  let pointed = 0
  const onSheet = (link, at) => {
    const here = box()
    const there = sheet.getBoundingClientRect()
    const rects = restingRects(here.width, here.height)
    const middles = rects.map((r) => [here.left + r.x + r.width / 2, here.top + r.y + r.height / 2])
    if (link) {
      const [x, y] = [link.left + link.width / 2, link.top + link.height / 2]
      const near = middles.map(([mx, my]) => Math.hypot(mx - x, my - y))
      pointed = near.indexOf(Math.min(...near))
    }
    const { middles: drawn, scale, k } = frame
    const [dx, dy] = [
      there.left + (drawn[pointed][0] / scale) * k - middles[pointed][0],
      there.top + (drawn[pointed][1] / scale) * k - middles[pointed][1]
    ]
    return [
      link && new DOMRect(link.left + dx, link.top + dy, link.width, link.height),
      at && { x: at.x + dx, y: at.y + dy }
    ]
  }

  return {
    /** Lights the tile a link lies over (`mountTiles` `point`). */
    point: (/** @type {DOMRect | null} */ link, /** @type {{ x: number, y: number } | undefined} */ pointer) => {
      if (!frame) return
      tiles?.point(...onSheet(link, pointer))
      lights = link ? pointed : -1
      if (!still) return
      for (const i of [0, 1]) raised[i] = i === lights ? 1 : 0
      renewed()
    },
    /** Rings the tile a link lies over (`mountTiles` `focus`). */
    focus: (/** @type {DOMRect | null} */ link) => {
      if (!frame) return
      ringed = link !== null
      tiles?.focus(onSheet(link)[0])
    },
    dispose: () => {
      disposed = true
      pause()
      sized.disconnect()
      sight.disconnect()
      settle()
      document.removeEventListener('visibilitychange', onHidden)
      tiles?.dispose()
      sheet.remove()
      plateScene.dispose()
      plateSheet.remove()
    }
  }
}
