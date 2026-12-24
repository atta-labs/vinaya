import { MACHINE } from '../hero-spec/metal'
import { FLOW, gathered, seeded } from '../hero-spec/sky'

/* The homepage's first stars: the drifting points of its opening (cosmos.js `buildEnergyFlow`, as factory-scene.js frames
   them in its first frame), drawn once on a flat canvas by a few lines written into the page itself. So the sky is there
   from the first paint, long before `three` and the scene are, and the scene then fades in over the very same points and
   goes on from there. With no scripts, or none that can draw, the page is simply without them. */

/* Where the scene stands in its first frame, in its own lengths: the numbers of factory-scene.js (`layout`), which cannot
   be read from there without `three`. Should they part, the points only shift a little as the scene takes over. */
const VIEW = {
  streams: FLOW.streams,
  each: FLOW.each,
  seed: FLOW.seed,
  strength: FLOW.strength,
  /* the points' clock in the opening's first moment */
  time: -0.8205,
  /* half the view's height, and how far it is tipped, both in radians */
  half: Math.PI / 10,
  tip: (-88 * Math.PI) / 180,
  /* the hexagon: its size and the most it grows, the room at its sides, how far it stands under the energy, wide and tall */
  unit: { w: MACHINE.w, h: MACHINE.h, largest: 2.1, room: 16, drop: 212, dropTall: 297, middle: 98 },
  /* the mark that comes later, which sets the scale: its middle and size, the energy's foot, the share of the room it has */
  mark: {
    y: 4.025956,
    ring: 1.122368,
    foot: 0.831524,
    far: 8,
    share: 0.81,
    high: 2.08,
    wide: 1.8,
    up: 0.03,
    aim: 0.15
  },
  /* where the homepage's own view rests, against which the second, nearer set of the same points is drawn in */
  rest: { y: -0.150548, far: 13.5 }
}

/** Draws them, and again only where the words or the screen have changed their size since. Whether they are there: not before
 * the words they stand behind are in the page. It is also written into the page as text, so it uses only what it is handed. */
export function drawStars(random: typeof seeded, about: typeof gathered, view: typeof VIEW): boolean {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-stars]')
  const hero = canvas?.closest('[data-hero-viewport]')
  const steps = hero?.querySelector('[data-part="steps"]')
  const title = hero?.querySelector('[data-part="title"]')
  const ways = hero?.querySelector<HTMLElement>('[data-part="ways"]')
  if (!canvas || !hero || !steps || !title || !ways) return false
  const pen = canvas.getContext('2d')
  const box = hero.getBoundingClientRect()
  const w = box.width
  const h = box.height
  if (!pen || !w || !h) return true
  const { unit, mark, rest } = view

  /* the scene's own framing of its first frame */
  const top = steps.getBoundingClientRect().bottom - box.top
  const foot = title.getBoundingClientRect().bottom - box.top - ways.offsetHeight
  const dpr = window.devicePixelRatio || 1
  const measured = [w, h, top, foot, dpr].join(' ')
  if (canvas.dataset.on === measured) return true
  const above = Math.min(24, h * 0.024)
  const below = Math.min(72, h * 0.075)
  const scale = Math.min(unit.largest, (h - top - above - below) / unit.h, (w - 2 * unit.room) / unit.w)
  const lens = h / 2 / Math.tan(view.half)
  const radius = Math.min(lens / mark.far, ((foot - top) * mark.share) / mark.high, (w * 0.78) / mark.wide)
  const zoomed = radius * mark.far
  const shift = h / 2 - ((top + foot) / 2 + radius * (mark.up - mark.aim))
  let far = 1
  let size = 1
  let lift = 0
  for (let i = 0; i < 12; i++) {
    lift = mark.foot - (h > w ? unit.dropTall : unit.drop) * size
    far = Math.hypot(mark.ring * mark.far, mark.y - lift)
    size = (scale / zoomed) * far
  }
  const under = ((top + above + h - below) / 2 - (h / 2 - shift)) / zoomed
  const face = far * Math.cos(Math.atan(under))
  const rise = unit.middle * size
  const cos = Math.cos(view.tip)
  const sin = Math.sin(view.tip)
  const lean = Math.atan2(under * face - rise * cos, face + rise * sin)
  const away = (face + rise * sin) / Math.cos(lean)
  const eyeY = lift + rise + Math.sin(lean - view.tip) * away
  const eyeZ = Math.cos(lean - view.tip) * away
  const drawn = (eyeY - rest.y) / rest.far

  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  const page = getComputedStyle(document.documentElement)
  const dark = document.documentElement.dataset.theme === 'dark'
  const ink = page.getPropertyValue('--foreground').trim()
  const warm = ['--warning', '--destructive', '--success'].map((name) => page.getPropertyValue(name).trim())
  const strength = view.strength[dark ? 0 : 1] ?? 1
  pen.globalCompositeOperation = dark ? 'lighter' : 'source-over'

  /* each point as the scene's own shader places it (cosmos.js FLOW_VS), its randoms drawn in the same order */
  const rnd = random(view.seed)
  view.streams.forEach(([wide = 0, high = 0, wave = 0, waves = 0, speed = 0, width = 0, squash = 0, phase = 0]) => {
    for (let i = 0; i < view.each; i++) {
      const start = rnd()
      const out = about(rnd)
      const up = about(rnd)
      const big = 1 + rnd() ** 4 * 2.2
      const spark = rnd() < 0.025 ? 0.1 + rnd() : 0
      const tint = rnd() < 0.01 ? Math.floor(rnd() * 3) : -1
      const s = (((start + view.time * speed) % 1) + 1) % 1
      const turn = 6.2832 * s
      const swell = Math.sin(Math.PI * ((s * 2 + phase * 0.31 + view.time * 0.01) % 1))
      const loose = width * (0.3 + 0.7 * swell * swell)
      const round = wide * (1 + 0.16 * Math.sin(3 * turn + phase + view.time * 0.05))
      const x = Math.cos(turn) * (round + out * loose)
      const y = high + wave * Math.sin(waves * turn + phase + view.time * 0.09) + up * loose * 0.6
      const z = Math.sin(turn) * (round * squash + out * loose)
      const glow = spark ? 0.6 + 0.4 * Math.sin(view.time * 2.6 + spark * 40) : 0.38
      const alpha = glow * (0.5 + 0.5 * Math.exp(-(out * out + up * up) * 0.8)) * strength
      pen.fillStyle = ink
      if (tint >= 0) pen.fillStyle = `color-mix(in srgb-linear, ${ink} 55%, ${warm[tint]})`
      for (const k of [1, drawn]) {
        const dy = y * k + (k === 1 ? 0 : rest.y * (1 - drawn)) - eyeY
        const dz = z * k - eyeZ
        const depth = dy * sin - dz * cos
        if (depth < 0.05) continue
        const px = (w / 2 + (zoomed * x * k) / depth) * dpr
        const py = (h / 2 - shift - (zoomed * (dy * cos + dz * sin)) / depth) * dpr
        const dot = big * (spark ? 2.4 : 1) * dpr * (1 + 3 / depth)
        if (px < -dot || py < -dot || px > canvas.width + dot || py > canvas.height + dot) continue
        /* its soft edge, in two rounds */
        for (const [reach, share] of [
          [0.38, 0.45],
          [0.24, 0.55]
        ] as const) {
          pen.globalAlpha = Math.min(1, alpha * share)
          pen.beginPath()
          pen.arc(px, py, dot * reach, 0, 6.2832)
          pen.fill()
        }
      }
    }
  })
  canvas.dataset.on = measured
  return true
}

/** Drawn from the page's scripts, where the page came without the lines below (a visit from another page). */
export const drawFirstStars = () => drawStars(seeded, gathered, VIEW)

/** How long the entrance may hold anything back, from the browser's first frame: past its end (hero-core.css). Also how long
 * that frame may take to come: later, the page has stood ready out of sight, and is simply there when it is seen. */
export const ENTRANCE_MS = 2000

/** Plays the entrance (hero-core.css): asked for in a frame, so only where the browser draws any, and let go of by a timer,
 * which runs whether or not more frames come. It is also written into the page as text, so it uses only what it is handed. */
export function playEntrance(ms: number) {
  const page = document.documentElement
  const asked = performance.now()
  requestAnimationFrame(() => {
    if (performance.now() - asked > ms) return
    page.dataset.heroEnters = ''
    setTimeout(() => page.removeAttribute('data-hero-enters'), ms)
  })
}

/** The same as text, for the page's own render: tried before each paint until the words are in the page, and once more when
 * their lettering is there, should it have moved them. An opening asked for by name has another scene, and with less
 * motion asked for the scene opens at its end, so neither has them. */
export const FIRST_STARS = `(${playEntrance})(${ENTRANCE_MS});(()=>{const go=()=>{if(document.documentElement.dataset.heroWords==='named'||matchMedia('(prefers-reduced-motion: reduce)').matches)return;if(draw())document.fonts.ready.then(draw);else requestAnimationFrame(go)};const draw=()=>(${drawStars})(${seeded},${gathered},${JSON.stringify(VIEW)});requestAnimationFrame(go)})()`
