import { onSurfaceChange, smoothstep } from '@vinaya/ui'
import { FLOW, gathered, seeded } from '../hero-spec/sky'
import { mountBelow } from './tiles-below'

/* What lies behind and under the tiles (TilesStage): the fabric and the particles of the site's machine, seen by the same
   camera, on two flat canvases instead of a 3D scene. Its numbers are theirs (hero-spec/sky.ts); the camera is where
   hero-scene.js rests.

   The fabric lies far below the hexagons, with its horizon under them, and bends to them (tiles-below.js): the hero says what
   hangs over it, `Weighs`. The particles are drawn thirty pictures a second at most, and only while they can be seen. */

/**
 * @typedef {(width: number, height: number, T: number) => import('./tiles-below').Mass[]} Weighs what hangs over the fabric at
 *   the moment `T` of a hero's opening, in pixels from the corner of a stage of that size
 */

/** The camera: how far from what it looks at, how far down it looks, how high over the sheet that is, and its lens in
 * pixels, as on a screen 900 pixels tall. */
const CAMERA = { distance: 10.4, down: (17 * Math.PI) / 180, over: 0.83, lens: 450 / Math.tan((18 * Math.PI) / 180) }
const [SIN, COS] = [Math.sin(CAMERA.down), Math.cos(CAMERA.down)]
const EYE = { y: CAMERA.over + CAMERA.distance * SIN, z: CAMERA.distance * COS }

/** the streams the particles run on, and the wider rings close round what stands on the sheet */
const STREAMS = [...FLOW.streams, ...FLOW.close]
/** the share of the particles shown: on a wide page, and on a narrow one, where the same view is a small part of the sky */
const SHOWN = [0.5, 0.6]
/** one picture in this many milliseconds */
const BEAT = 1000 / 30

/** how far under the row's middle the sheet's own middle is, in shares of the row's height */
const STANDS = 0.16

const TAU = Math.PI * 2

/** the particles kept: a place along a stream, off its middle, a size, and now and then a spark or a warm colour */
const scatter = (shown) => {
  const random = seeded(FLOW.seed)
  return STREAMS.flatMap((stream) =>
    Array.from({ length: Math.round(FLOW.each * shown) }, () => {
      const [u, a, b] = [random(), gathered(random), gathered(random)]
      const size = 1 + random() ** 4 * 2.2
      const spark = random() < 0.025 ? 0.1 + random() : 0
      const near = 0.5 + 0.5 * Math.exp(-(a * a + b * b) * 0.8)
      return { stream, u, a, b, size, spark, near, tint: random() < 0.01 ? 1 + Math.floor(random() * 3) : 0 }
    })
  )
}

/**
 * Draws the backdrop of the row `stage` on the two canvases of `layer`, which it lays over the section the row stands in,
 * and moves its particles. `still` draws one picture and moves nothing.
 *
 * @param {{ layer: HTMLElement, fabric: HTMLCanvasElement, dots: HTMLCanvasElement, stage: HTMLElement, still: boolean, weighs: Weighs }} options
 */
export function mountBackdrop({ layer, fabric, dots, stage, still, weighs }) {
  const screen = dots.getContext('2d')
  const page = stage.closest('section') ?? stage
  const isDark = () => document.documentElement.dataset.theme === 'dark'
  const colorOf = (color) => {
    dots.style.color = color
    return getComputedStyle(dots).color
  }

  /* the box, where the middle of the particles' view is in it, and the words over it, all from the box's corner */
  let box = { w: 0, h: 0, k: 1 }
  let middle = [0, 0]
  /* the row itself, for what hangs over the sheet far below */
  let stands = { x: 0, y: 0, w: 0, h: 0 }
  let words = []
  let flock = []
  let sprites = []
  let time = 20

  const measure = () => {
    const whole = page.getBoundingClientRect()
    const from = layer.parentElement?.getBoundingClientRect().top ?? whole.top
    layer.style.top = `${whole.top - from}px`
    layer.style.height = `${whole.height}px`
    const outer = layer.getBoundingClientRect()
    const row = stage.getBoundingClientRect()
    const root = layer.parentElement
    const inBox = (r) => [r.left - outer.left, r.top - outer.top, r.width, r.height]
    const over = [...page.querySelectorAll('h1, p, a, button')].filter((e) => !root?.contains(e))
    box = { w: outer.width, h: outer.height, k: Math.min(window.devicePixelRatio || 1, 2) }
    stands = { x: row.left - outer.left, y: row.top - outer.top, w: row.width, h: row.height }
    middle = [outer.width / 2, row.top - outer.top + row.height * (0.5 + STANDS)]
    words = over.flatMap((e) => {
      const range = document.createRange()
      range.selectNodeContents(e)
      return [e.matches('a, button') ? e.getBoundingClientRect() : null, ...range.getClientRects()]
        .filter(Boolean)
        .map(inBox)
    })
    for (const canvas of [fabric, dots]) {
      canvas.width = Math.round(box.w * box.k)
      canvas.height = Math.round(box.h * box.k)
    }
  }

  /** a point of the scene as the camera sees it: `middle` is where the point 0, 0, 0 falls */
  const origin = (() => {
    const deep = EYE.z * COS + EYE.y * SIN
    return ((EYE.y * COS - EYE.z * SIN) / deep) * CAMERA.lens
  })()
  const project = (x, y, z) => {
    const [up, back] = [y - EYE.y, EYE.z - z]
    const deep = back * COS - up * SIN
    const scale = CAMERA.lens / deep
    return [middle[0] + x * scale, middle[1] - origin - (up * COS + back * SIN) * scale, deep]
  }

  /* ── the sheet far below ── */
  let moment = 0
  /** the box of the link that is pointed at or focused, in the window */
  let leant = null
  const below = mountBelow(fabric, still)
  /** what hangs over it at `T`, from the box's corner */
  const weighsAt = (T) =>
    weighs(stands.w, stands.h, T).map((mass) => ({ ...mass, x: mass.x + stands.x, y: mass.y + stands.y }))
  const layBelow = () => {
    const color = colorOf('var(--foreground)')
    /* read once: the sheet asks for them with every picture */
    const tints = new Map()
    below.lay({
      box,
      rests: weighsAt(Number.POSITIVE_INFINITY),
      masses: weighsAt(moment),
      color,
      tint: (share) => {
        const known = tints.get(share) ?? colorOf(`color-mix(in srgb, var(--foreground) ${share * 100}%, transparent)`)
        tints.set(share, known)
        return known
      },
      dark: isDark()
    })
  }
  const leanTo = () => {
    if (!leant) return below.lean(-1)
    const outer = layer.getBoundingClientRect()
    const [x, y] = [leant.left + leant.width / 2 - outer.left, leant.top + leant.height / 2 - outer.top]
    below.lean(weighsAt(moment).findIndex((mass) => Math.hypot(mass.x - x, mass.y - y) < mass.w / 4))
  }

  /** a soft point of each colour, drawn once: the ink, and the ink leaning to each colour of the site's fire */
  const drawSprites = () => {
    const ink = 'var(--foreground)'
    const leaning = ['--warning', '--destructive', '--success'].map((c) => `color-mix(in srgb, ${ink} 55%, var(${c}))`)
    sprites = [ink, ...leaning].map((color) => {
      const sprite = document.createElement('canvas')
      sprite.width = 16
      sprite.height = 16
      const c = sprite.getContext('2d')
      c.fillStyle = colorOf(color)
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
          c.globalAlpha = smoothstep(0.5, 0.08, Math.hypot(x - 7.5, y - 7.5) / 16)
          c.fillRect(x, y, 1, 1)
        }
      return sprite
    })
  }

  /** what the last picture covered, so only that is wiped */
  let drawn = []
  const drawDots = () => {
    const { w, h, k } = box
    screen.setTransform(k, 0, 0, k, 0, 0)
    screen.globalAlpha = 1
    for (const [x, y, s] of drawn) screen.clearRect(x - 1, y - 1, s + 2, s + 2)
    drawn = []
    const t = time * FLOW.pace
    const strength = FLOW.strength[isDark() ? 0 : 1]
    for (const { stream, u, a, b, size, spark, near, tint } of flock) {
      const [radius, height, wave, waves, speed, wide, squash, phase] = stream
      const s = (((u + t * speed) % 1) + 1) % 1
      const turn = TAU * s
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
      const r = radius * (1 + 0.16 * Math.sin(3 * turn + phase + t * 0.05))
      const swell = Math.sin(Math.PI * ((s * 2 + phase * 0.31 + t * 0.01) % 1))
      const width = wide * (0.3 + 0.7 * swell * swell)
      const z = sin * (r * squash + a * width)
      if (z > EYE.z - 0.5) continue
      const up = height + wave * Math.sin(waves * turn + phase + t * 0.09) + b * width * 0.6
      const [x, y, deep] = project(cos * (r + a * width), up, z)
      if (deep < 0.3 || x < 0 || x > w || y < 0 || y > h) continue
      const twinkle = spark ? 0.6 + 0.4 * Math.sin(t * 2.6 + spark * 40) : 0.38
      const alpha = twinkle * near * strength * smoothstep(0, 60, y) * smoothstep(h, h - 40, y)
      const span = size * (spark ? 2.4 : 1) * (1 + 3 / deep)
      if (alpha < 0.01 || words.some(([l, o, bw, bh]) => x > l - 4 && x < l + bw + 4 && y > o - 3 && y < o + bh + 3))
        continue
      screen.globalAlpha = alpha
      screen.drawImage(sprites[tint], x - span / 2, y - span / 2, span, span)
      drawn.push([x - span / 2, y - span / 2, span])
    }
  }

  const redraw = () => {
    measure()
    if (box.w === 0) return
    layBelow()
    drawSprites()
    flock = scatter(SHOWN[box.w < 700 ? 1 : 0])
    drawn = []
    drawDots()
  }

  let timer = 0
  let frame = 0
  let last = 0
  let seen = false
  let gone = false
  const pause = () => {
    window.clearTimeout(timer)
    cancelAnimationFrame(frame)
    timer = 0
    frame = 0
    last = 0
  }
  const run = () => {
    if (!still && seen && !document.hidden && !timer && !frame) timer = window.setTimeout(next, BEAT - 8)
  }
  const next = () => {
    timer = 0
    frame = requestAnimationFrame((now) => {
      frame = 0
      if (last) time += Math.min(now - last, 100) / 1000
      last = now
      drawDots()
      run()
    })
  }

  redraw()
  /* the words and buttons take their last places with their letters */
  document.fonts.ready.then(() => {
    if (!gone) redraw()
  })
  const sight = new IntersectionObserver((entries) => {
    seen = entries[entries.length - 1].isIntersecting
    if (seen) run()
    else pause()
  })
  sight.observe(dots)
  const onHidden = () => (document.hidden ? pause() : run())
  document.addEventListener('visibilitychange', onHidden)
  /* where the section and the row are changes with the window, and with the words over the row */
  const placeNow = () => {
    const [whole, row] = [page, stage].map((e) => e.getBoundingClientRect())
    return [whole.width, whole.height, row.top - whole.top, row.height].map(Math.round).join(' ')
  }
  let place = placeNow()
  const resized = new ResizeObserver(() => {
    if (placeNow() === place) return
    place = placeNow()
    redraw()
  })
  for (const part of [page, stage, ...page.querySelectorAll('h1, p')]) resized.observe(part)
  const settle = onSurfaceChange(redraw)
  /* a finger is no pointer: the sheet would stay where it was lifted */
  const listening = new AbortController()
  if (!still) {
    const { signal } = listening
    const onPointer = (event) => {
      if (event.pointerType === 'touch') return
      const outer = layer.getBoundingClientRect()
      below.point({ x: event.clientX - outer.left, y: event.clientY - outer.top })
    }
    page.addEventListener('pointermove', onPointer, { signal, passive: true })
    page.addEventListener('pointerleave', () => below.point(null), { signal })
  }

  return {
    /** Where the hero's opening is, in seconds: the sheet far below dips under its hexagons where they are then. */
    moveTo: (/** @type {number} */ T) => {
      moment = T
      if (box.w > 0) below.weigh(weighsAt(T))
    },
    /** The box in the window of the tile's link that is pointed at or focused, or none: that hexagon weighs a little more. */
    lean: (/** @type {DOMRect | null} */ link) => {
      leant = link
      if (box.w > 0) leanTo()
    },
    dispose: () => {
      gone = true
      listening.abort()
      below.dispose()
      pause()
      sight.disconnect()
      resized.disconnect()
      settle()
      document.removeEventListener('visibilitychange', onHidden)
    }
  }
}
