import { lerp, onSurfaceChange } from '@vinaya/ui'
import { FABRIC, FLOW, gathered, seeded } from '../hero-spec/sky'

/* What the tiles stand on (TilesStage): the fabric and the particles of the site's machine, seen by the same
   camera, on two flat canvases instead of a 3D scene. Its numbers are theirs (hero-spec/sky.ts); the camera is where
   hero-scene.js rests.

   The fabric is drawn once for a size and a theme. Only the particles move, thirty pictures a second at most, and only
   while they can be seen. */

/** The camera: how far from what it looks at, how far down it looks, how high over the sheet that is, and its lens in
 * pixels, as on a screen 900 pixels tall. */
const CAMERA = { distance: 10.4, down: (17 * Math.PI) / 180, over: 0.83, lens: 450 / Math.tan((18 * Math.PI) / 180) }
const [SIN, COS] = [Math.sin(CAMERA.down), Math.cos(CAMERA.down)]
const EYE = { y: CAMERA.over + CAMERA.distance * SIN, z: CAMERA.distance * COS }

/** how large a square of the sheet is */
const SQUARE = (2 * FABRIC.half) / FABRIC.squares
/** where the sheet's lines go with the distance from the eye */
const [NEAR, FAR] = FABRIC.far.map((share) => CAMERA.distance * share)
/** the streams the particles run on, and the wider rings close round what stands on the sheet */
const STREAMS = [...FLOW.streams, ...FLOW.close]
/** the share of the particles shown: on a wide page, and on a narrow one, where the same view is a small part of the sky */
const SHOWN = [0.5, 0.6]
/** one picture in this many milliseconds */
const BEAT = 1000 / 30

/** how far under the row's middle the sheet's own middle is, in shares of the row's height */
const STANDS = 0.16

const TAU = Math.PI * 2
const smoothstep = (a, b, v) => {
  const k = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return k * k * (3 - 2 * k)
}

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
 * @param {{ layer: HTMLElement, fabric: HTMLCanvasElement, dots: HTMLCanvasElement, stage: HTMLElement, still: boolean }} options
 */
export function mountBackdrop({ layer, fabric, dots, stage, still }) {
  const screen = dots.getContext('2d')
  const page = stage.closest('section') ?? stage
  const isDark = () => document.documentElement.dataset.theme === 'dark'
  const colorOf = (color) => {
    dots.style.color = color
    return getComputedStyle(dots).color
  }

  /* the box, where the sheet's middle and the row's foot are in it, and what stands over it, all from the box's corner */
  let box = { w: 0, h: 0, k: 1 }
  let middle = [0, 0]
  let foot = 0
  let buttons = []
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
    foot = row.bottom - outer.top
    middle = [outer.width / 2, row.top - outer.top + row.height * (0.5 + STANDS)]
    buttons = over
      .filter((e) => e.matches('a, button'))
      .map((e) => ({
        at: inBox(e.getBoundingClientRect()),
        corner: Number.parseFloat(getComputedStyle(e).borderTopLeftRadius)
      }))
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

  const drawFabric = () => {
    const c = fabric.getContext('2d')
    const { w, h, k } = box
    const { half, dent } = FABRIC
    const at = (x, z) => project(x, -dent.depth * Math.exp(-((x * x + z * z) / dent.wide ** 2) * dent.falls), z)
    /* the nearest line drawn: the sheet runs on under the eye, below the box */
    const near = 8
    const bend = 5
    /* a line is straight but where the dent bends it */
    const stops = (from, to) => {
      const between = []
      for (let v = -bend; v <= bend; v += SQUARE) if (v > from && v < to) between.push(v)
      return [from, ...between, to]
    }
    const run = (points) => {
      c.moveTo(points[0][0], points[0][1])
      for (const [x, y] of points) c.lineTo(x, y)
    }
    c.setTransform(k, 0, 0, k, 0, 0)
    c.clearRect(0, 0, w, h)
    c.strokeStyle = colorOf('var(--foreground)')
    c.globalAlpha = FABRIC.ink[isDark() ? 0 : 1] * FABRIC.share
    c.lineWidth = 1 / k
    /* one path, so a crossing takes the ink once, like the rest of its lines */
    c.beginPath()
    for (let v = -half; v <= half; v += SQUARE) {
      if (v <= near) run(stops(-half, half).map((x) => at(x, v)))
      run(stops(-half, near).map((z) => at(v, z)))
    }
    c.stroke()

    /* its fades, found for each spot of the sheet on a small picture and laid over it, and the end of the screen */
    const mask = document.createElement('canvas')
    const grain = 4
    mask.width = Math.ceil(w / grain)
    mask.height = Math.ceil(h / grain)
    const m = mask.getContext('2d')
    const picture = m.createImageData(mask.width, mask.height)
    for (let j = 0; j < mask.height; j++) {
      const y = (j + 0.5) * grain
      const rise = (middle[1] - origin - y) / CAMERA.lens
      const falls = SIN - rise * COS
      if (falls <= 0) continue
      const deep = EYE.y / falls
      const along = smoothstep(FAR, NEAR, deep) * smoothstep(h - 4, Math.min(h - 90, lerp(foot, h, 0.2)), y)
      for (let i = 0; i < mask.width; i++) {
        const aside = ((i + 0.5) * grain - middle[0]) / CAMERA.lens
        const steep = falls / Math.hypot(1, rise, aside)
        picture.data[(j * mask.width + i) * 4 + 3] = Math.round(255 * along * smoothstep(...FABRIC.edgeOn, steep))
      }
    }
    m.putImageData(picture, 0, 0)
    c.globalAlpha = 1
    c.globalCompositeOperation = 'destination-in'
    c.drawImage(mask, 0, 0, mask.width * grain, mask.height * grain)
    /* the sheet lies behind the buttons, which are drawn under this canvas */
    c.globalCompositeOperation = 'destination-out'
    c.beginPath()
    for (const { at: rect, corner } of buttons) c.roundRect(...rect, corner)
    c.fill()
    c.globalCompositeOperation = 'source-over'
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
    drawFabric()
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

  return {
    dispose: () => {
      gone = true
      pause()
      sight.disconnect()
      resized.disconnect()
      settle()
      document.removeEventListener('visibilitychange', onHidden)
    }
  }
}
