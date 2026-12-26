/* the factory opening's scene (the homepage's default, hero-timeline.ts FACTORY_TIMELINE). One hexagonal
   unit of machined metal (factory-hexagon.js), seen from straight above, with what its display says laid on the glass as
   markup (FactoryOpening.tsx): a page is defined on it, built, merged, learned from, and proposed again, each step's
   name joining the row over it (FactoryCopy.tsx), until the five become one (factory-word.js). The display
   opens in the unit's plain face for that, and closes to plain metal after it. Then the view turns, stacks and tanks rise
   out of the middle of the face (factory-parts.js), and what rises out of the stacks (factory-stacks.js) makes the mark.

   It stands in the homepage's own scene (hero-scene.js), in the place of the harness, which is never drawn here, nor is
   its loop. That scene's clock is led from here: held where its view is still from above while the story plays, then run
   on at one pace. The drifting points, the fabric and the mark are that scene's. The unit and its energy are this one's,
   and so is the view, for as long as the hero lives (`view` below): it only looks on up, the unit as large on the screen
   all the way and left behind under it, until only the mark is there, which stands on the screen where that scene's own
   view would show it.

   `pose(t)` is the whole picture at `t` seconds, with nothing carried from one frame to the next, so a frozen frame
   (`&at=`) is the frame that plays. Colours are theme variables only, read again when the theme changes. */
import * as THREE from 'three'
import { clamp01, lerp, materialSheet, onSurfaceChange, smoothstep, tokenHex } from '@vinaya/ui'
import { COLORS, FIRE, MACHINE, METAL, OWN } from '../hero-spec/metal'
import { move } from '../hero-spec/motion'
import { buildUnit, HEX_FS, HEX_VS } from './factory-hexagon'
import { PARTS, PIPES } from './factory-parts'
import { buildStacks, leans, THIN } from './factory-stacks'
import { gatherWord } from './factory-word'

/* how long the groove is, in the unit's own pixels */
const GROOVE = 1148
/* the hexagon at its largest, against its own size, and the least room left at its sides, in pixels */
const LARGEST = 2.1
const ROOM = 16
/* the homepage's view from above is two degrees short of straight down: the unit faces it square until it turns */
const SQUARE = (2 * Math.PI) / 180
/* how far under the harness's place the unit's face stands, in its own pixels, so its streams have the height of the
   hero's own over them to be one in; further on a tall screen, which sees more of what is under the view */
const DROP = 212
const DROP_TALL = 297
/* the view goes round the middle of the unit, stacks and all: how high over its face that is, in its own pixels */
const MIDDLE = 98
/* how early in its one move the view comes down beside the stacks: the more, the sooner, and the longer it takes to
   come to rest */
const SOON = 3.2
/* how far over the tallest stack's mouth the view ends, as an angle seen from the view: a little, so the stacks are seen
   nearly from the side as they leave the frame, and there is still fabric to see under the mark. In radians */
const OVER = (7 * Math.PI) / 180
/* how far under the foot of the frame that mouth is by then, against the frame's height: the view goes on up as the
   energy grows, and the stacks are well out of it as they are both there */
const UNDER = 0.23
/* how far off the fabric starts to fade, and is gone, from a view this low: as far as it reaches */
const FABRIC = [12, 40]
/* and how much its lines thin out where they are seen edge-on, from none to as much as on the homepage */
const GRAZE = 0.6
/* where over the face the three streams, each leaning in from its own mouth, are one, in its own pixels */
const JOIN = PARTS[0].tall + 90
/* the second of the homepage's opening at which its view looks level at the mark */
const LEVEL = 8.35
/* how long the last of the energy takes into the mark, gone from under it as the ways on come in there, and how long the
   mark then takes to light */
const DRAINS = 0.65
const LIGHTS = 0.8
/* how far ahead of the energy's tip the furthest of its sparks fly as it sets off, in the unit's own pixels, and how long
   they take to get there */
const SPRAY = 42
const SPRAY_IN = 0.7
/* the light that runs along a strand (intelligence.js strandPulse): its beats along the stream's length, and those the
   clock alone sends up it in a second. What this scene adds makes that up to the energy's own speed */
const BEATS_ALONG = 5
const BEATS_SENT = 1.1
/* how full the energy is against the hero's own, how wide where the three are one, and how wide each thread leaves its
   mouth, in the unit's own pixels */
const FULL = 2.4
const WIDE = 1.15
const BORE = 6
/* when each part starts up out of the face (factory-parts.js PARTS), in seconds from the first, the big ones first; and
   when each pipe starts across to join them, once what it joins is up */
const COMES = [0, 0.07, 0.12, 0.18, 0.04, 0.14]
const JOINS = [0.62, 0.72]
/* the mark, brain and all, against the room between the words, and how tall and wide it is in its hexagon's own radii */
const MARK = { share: 0.81, high: 2.08, wide: 1.8, up: 1.07 }
/* how far back the homepage's view stands from the mark, and how far over it it aims, in those radii (hero-scene.js
   RING_FAR; the timeline's `logoLift`) */
const MARK_FAR = 8
/* with less motion asked for, how long after the one name has come it cools */
const READ = [0.8, 2.3]
/* a layer no camera here looks at */
const UNSEEN = 7

const within = ([from, to], t) => clamp01((t - from) / (to - from))

const isDark = () => document.documentElement.dataset.theme === 'dark'
/* the shaders here write what the screen shows, so a token goes in as the numbers it is written with */
const token = (name) => new THREE.Color().setHex(tokenHex(name), THREE.LinearSRGBColorSpace)

/* the branch as the markup draws it (FactoryOpening.tsx): its height at `x`, off main, along its checks, and back */
const branchAt = (x, { from, down, up, to, main, side }) => {
  if (x <= from || x >= to) return main
  if (x >= down && x <= up) return side
  const s = x < down ? (x - from) / (down - from) : (to - x) / (to - up)
  return lerp(main, side, smoothstep(0, 1, s))
}

/** `fine`: the markup is laid out so many times larger than it is seen, and brought down on the glass. */
export function mountFactoryScene({ heroCanvas, root, stage, branch, fine, led, timeline, onFirstFrame = () => {} }) {
  const hero = root.closest('[data-hero-viewport]')
  const beats = timeline.factory
  const { captureAt, logoLift } = timeline
  /* how far over the level the view looks, at the first and at the last: the last is found with the frame (`layout`) */
  const looks = [SQUARE - Math.PI / 2, 0]
  /* and how far over the mark the homepage's own view aims */
  const AIM = Math.atan(logoLift / MARK_FAR)
  /* with less motion asked for there is only the end, and it stands still */
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const parts = {}
  const collect = () => {
    for (const el of stage.querySelectorAll('[data-f]')) parts[el.dataset.f] = el
  }
  collect()
  const copy = hero.querySelector('[data-factory-copy]')
  const part = (name) => copy.querySelector(`[data-part="${name}"]`)
  const ways = copy.querySelector('[data-ways]')
  const named = (el) => ({ el, said: el.querySelector('[data-said]'), lit: el.querySelector('[data-lit]') })
  const names = [...copy.querySelectorAll('[data-step]')].map(named)
  /* the one name the five become (hero-timeline.ts `iterate`) */
  const one = named(copy.querySelector('[data-iterate]'))

  const colour = () => ({ value: new THREE.Color() })
  const uni = {
    uMetal: colour(),
    uInk: colour(),
    uFire: colour(),
    uPale: colour(),
    uCard: colour(),
    uGlass: colour(),
    uGlassLow: colour(),
    uSpill: colour(),
    uShade: colour(),
    uDark: { value: 1 },
    uIn: { value: 0 },
    uHead: { value: 0 },
    uTail: { value: 0 },
    uScreen: { value: 0 },
    uOpen: { value: 0 },
    uRing: { value: 0 },
    uBurn: { value: 1 },
    uPort: { value: PARTS.map(() => new THREE.Vector4()) },
    uPortUp: { value: PARTS.map(() => new THREE.Vector2()) },
    uPiped: { value: PIPES.map(() => 0) },
    uEye: { value: new THREE.Vector3() },
    /* the height on the screen the unit is gone under, as it leaves, and the one it is whole over */
    uFloor: { value: new THREE.Vector2(-2, -1) },
    uGrain: { value: null },
    uSheet: { value: new THREE.Vector2(1, 1) },
    /* the metal's soft light, none on a flat page */
    uSoft: { value: 1 }
  }
  /* the ink the one name of points is in, once cool */
  const wordInk = colour()
  /* the unit, turning about the middle of its face: `lean` tips it, `unit` is its face's own pixels */
  const lean = new THREE.Group()
  const unit = new THREE.Group()
  lean.add(unit)
  /* drawn after the fabric, which writes no depth, and before the points and the energy, which it hides or stands under */
  const metal = new THREE.Mesh(
    buildUnit(),
    new THREE.ShaderMaterial({ uniforms: uni, vertexShader: HEX_VS, fragmentShader: HEX_FS, transparent: true })
  )
  metal.renderOrder = 1.5
  metal.frustumCulled = false
  unit.add(metal)
  const hers = led.scene.getObjectByName('intelligence-energy')
  const stacks = buildStacks(uni, hers)
  unit.add(stacks.group)
  led.scene.add(lean, stacks.streams)
  for (const gone of [led.harness, led.loop]) gone.traverse((o) => o.layers.set(UNSEEN))
  /* nor is what runs under the fabric, nor its stream of energy, which is drawn here with what leads up to it */
  for (const gone of [led.under, hers]) gone.traverse((o) => o.layers.set(UNSEEN))

  /* the drifting points are behind the unit, never over it */
  const points = led.flow.points
  const drawnAt = points.renderOrder
  points.renderOrder = 1.4
  /* the one name, made of the points of the five; with less motion asked for it is plain lettering */
  const gathered = still ? null : gatherWord({ ...uni, uInk: wordInk })
  if (gathered) led.scene.add(gathered.points)
  /* from above the view stands nearer than the homepage's does there, among fewer of them: the same points once more,
     drawn in by as much, fill it as that one is filled, and go out one by one as it turns */
  const theirDots = points.material
  const dots = new THREE.ShaderMaterial({
    uniforms: { ...theirDots.uniforms, uKeep: { value: 0 } },
    vertexShader: theirDots.vertexShader,
    fragmentShader: theirDots.fragmentShader,
    transparent: true,
    depthWrite: false
  })
  const nearer = new THREE.Points(points.geometry, dots)
  nearer.renderOrder = 1.4
  nearer.frustumCulled = false
  led.scene.add(nearer)

  const paint = () => {
    const dark = isDark()
    const page = token(COLORS.page)
    const ink = token(COLORS.ink)
    const card = token(COLORS.card)
    const blue = token(dark ? '--chart-3' : '--chart-2')
    uni.uDark.value = dark ? 1 : 0
    uni.uInk.value.copy(ink)
    wordInk.value.copy(token('--muted-foreground'))
    uni.uCard.value.copy(card)
    uni.uFire.value.copy(token(COLORS.fire))
    uni.uPale.value.copy(token(COLORS.fire)).lerp(dark ? ink : card, FIRE.pale)
    /* on a light page the theme's own metal is nearly the page, so the hexagon takes some ink */
    if (dark) uni.uMetal.value.copy(token(COLORS.metal))
    else uni.uMetal.value.copy(page).lerp(ink, METAL.lightInk)
    uni.uShade.value.copy(dark ? page : ink)
    if (dark) uni.uShade.value.multiplyScalar(METAL.shadeDepth)
    /* the display is a lit one in both schemes: deep glass, the theme's blue in it */
    const deep = dark ? token(COLORS.metal) : ink.clone().lerp(card, 0.16)
    uni.uGlass.value.copy(deep).lerp(blue, 0.09)
    uni.uGlassLow.value.copy(dark ? card : ink.clone().lerp(card, 0.07)).lerp(blue, 0.055)
    uni.uSpill.value.copy(blue).lerp(dark ? ink : card, 0.12)
    stacks.retheme(dark)
    dots.blending = theirDots.blending
    dots.needsUpdate = true
  }

  /* ── where everything stands on this screen: the unit between the row of steps and the hero's
     foot, the mark after it between the row and the ways on, which come with it ── */
  /* the markup laid on the glass: the display's own corner and pixels, through the unit and the view, to the page's */
  const onGlass = new THREE.Matrix4()
  const toPage = new THREE.Matrix4()
  const lay = () => {
    const { screen } = MACHINE
    lean.updateMatrixWorld(true)
    led.camera.updateMatrixWorld()
    const [w, h] = [hero.clientWidth / 2, hero.clientHeight / 2]
    toPage.set(w, 0, 0, w, 0, -h, 0, h, 0, 0, 0, 0, 0, 0, 0, 1)
    onGlass.set(1, 0, 0, -screen.w / 2, 0, 0, 1, 0, 0, 1, 0, -screen.h / 2, 0, 0, 0, 1)
    onGlass.premultiply(unit.matrixWorld).premultiply(led.camera.matrixWorldInverse)
    onGlass.premultiply(led.camera.projectionMatrix).premultiply(toPage)
    onGlass.multiply(toPage.makeScale(1 / fine, 1 / fine, 1))
    const m = onGlass.elements
    const k = m[15]
    for (let i = 0; i < 16; i++) m[i] = i % 4 === 2 || (i >= 8 && i < 12) ? (i === 10 ? 1 : 0) : m[i] / k
    put(stage, 'transform', `matrix3d(${m.map((v) => v.toFixed(7)).join(',')})`)
  }
  /* the unit at a share of its size, its face at the one height, where the energy leaves from */
  let size = 1
  let lift = 0
  const place = { shift: 0, zoom: 1, ceiling: 0, rate: 0 }
  /* the view: how far it stands from the unit's middle, all the way round it; how far that middle is at first under what
     it looks at, and how far over it the view ends, as angles */
  const stand = { away: 1, under: 0, end: 0 }
  /* the mark as this view has it: its middle, its size, and how far it is tipped to face the view, all so that it is on
     the screen just as the homepage's own view shows it, over the unit it came out of */
  const mark = { y: 0, ring: 1, tip: 0, off: 1 }
  const brain = led.scene.getObjectByName('intelligence-ring').parent
  const layout = () => {
    const w = hero.clientWidth
    const h = hero.clientHeight
    const box = hero.getBoundingClientRect()
    const edge = (name, side) => part(name).getBoundingClientRect()[side] - box.top
    const [top, foot] = [edge('steps', 'bottom'), edge('title', 'bottom') - part('ways').offsetHeight]
    /* the unit, seen from above, has all of it under the row, and room under it for the view to come down in front of it
       a little before any of it is out of the frame */
    const [above, below] = [Math.min(24, h * 0.024), Math.min(72, h * 0.075)]
    const scale = Math.min(LARGEST, (h - top - above - below) / MACHINE.h, (w - 2 * ROOM) / MACHINE.w)
    const hex = (top + above + h - below) / 2
    place.ceiling = top
    /* the mark there after it is as large as the homepage shows it, or smaller where there is no room for that; and how
       far off that view's own middle it is framed, from the first frame to the last, to stand in the room there is */
    const lens = h / 2 / Math.tan((led.camera.fov * Math.PI) / 360)
    const radius = Math.min(lens / MARK_FAR, ((foot - top) * MARK.share) / MARK.high, (w * 0.78) / MARK.wide)
    place.zoom = (radius * MARK_FAR) / lens
    const middle = MARK.up - MARK.high / 2 // its hexagon's middle under the middle of all of it, brain included
    place.shift = h / 2 - ((top + foot) / 2 + radius * (middle - logoLift))
    /* the view stands as far off as the homepage's does at its end. The unit stands under the energy it gives, and is as
       large as it is to be on the screen from that far; each of the two follows from the other */
    const drop = h > w ? DROP_TALL : DROP
    const px = scale / (lens * place.zoom)
    const { B, ring } = led.mark()
    let far = 1
    for (let i = 0; i < 12; i++) {
      lift = led.energyY() - drop * size
      far = Math.hypot(ring * MARK_FAR, B.y - lift)
      size = px * far
    }
    /* its face, from above, is where the glass is to be; its middle, over that, is what the view goes round */
    const under = (hex - (h / 2 - place.shift)) / (lens * place.zoom)
    const face = far * Math.cos(Math.atan(under))
    const rise = MIDDLE * size
    const [cos, sin] = [Math.cos(looks[0]), Math.sin(looks[0])]
    stand.under = Math.atan2(under * face - rise * cos, face + rise * sin)
    stand.away = (face + rise * sin) / Math.cos(stand.under)
    /* where the view ends: that much over the tallest mouth, and looking up by as much as takes that far under the frame */
    const [tallest] = PARTS
    const mouth = lift + tallest.tall * size
    looks[1] = Math.atan((h * (0.5 + UNDER) + place.shift) / (lens * place.zoom)) - OVER
    let end = OVER
    for (let i = 0; i < 24; i++)
      end = Math.asin(
        (mouth - lift - rise + Math.tan(OVER) * (Math.cos(end) * stand.away - tallest.z * size)) / stand.away
      )
    stand.end = end
    mark.tip = looks[1] - AIM
    const [back, high] = [Math.cos(end) * stand.away, lift + rise + Math.sin(end) * stand.away]
    mark.y = high + Math.tan(mark.tip) * back
    mark.off = back / Math.cos(mark.tip)
    mark.ring = mark.off / MARK_FAR
    lean.position.set(0, lift, 0)
    const eyes = lift + rise + Math.sin(stand.under - looks[0]) * stand.away
    const drawn = (eyes - led.rest.y) / led.rest.distance
    nearer.scale.setScalar(drawn)
    nearer.position.y = led.rest.y * (1 - drawn)
    lean.scale.setScalar(size)
    /* it runs as fast on every screen, whatever the unit's size */
    place.rate = FIRE.speed / (GROOVE * scale)
    /* the row of steps is centred on as many of them as there are: how far each line of it stands off its own middle */
    rows.length = 0
    for (const [i, { el }] of names.entries()) {
      const to = el.offsetLeft + el.offsetWidth
      const row = rows.at(-1)
      if (row && row.top === el.offsetTop) {
        row.last = i
        row.ends.push(to)
      } else rows.push({ top: el.offsetTop, first: i, last: i, ends: [to] })
    }
    if (gathered) {
      const row = part('steps').getBoundingClientRect()
      const at = ({ el, said }, lit = false) => {
        const own = said.offsetParent
        const [x, y] = own === el ? [0, 0] : [own.offsetLeft, own.offsetTop]
        const left = row.left - box.left + el.offsetLeft + x
        return { el: said, left, top: row.top - box.top + el.offsetTop + y, high: own.offsetHeight, lit }
      }
      const from = names.map((name, i) => at(name, i === names.length - 1))
      gathered.lay(from, at(one), [w, h], heroCanvas.height / h)
    }
  }
  const rows = []

  /* with less motion asked for the five names fade into the one, which stands in the current's colour a while, then cools */
  const iterate = (t) => {
    const done = within(beats.iterate, t)
    const cool = within(READ, t - beats.iterate[1])
    for (const { el } of names) fade(el, 1 - smoothstep(0.1, 0.9, done))
    fade(one.el, smoothstep(0.1, 0.9, done))
    fade(one.lit, 1 - smoothstep(0.35, 1, cool))
    fade(one.said, smoothstep(0, 0.6, cool))
  }

  /* the five names go as their points take their places, and those gather */
  const gather = (t) => {
    const [from] = beats.iterate
    const left = 1 - smoothstep(from, from + 0.16, t)
    for (const { el } of names) fade(el, left)
    gathered.pose(smoothstep(from - 0.06, from + 0.1, t), within(beats.iterate, t), within(beats.cools, t), t)
  }
  /* once the hero's own scene plays alone, the one name lives on by the time since */
  const livesOn = () => {
    if (over) gathered.pose(1, 1, 1, t + (performance.now() - leftAt) / 1000)
  }

  /* ── the view: one turn, the unit as large on the screen all along, framed off its own middle by as much ── */
  let seen = still ? beats.over[1] : -1
  /* how much of a move is done at `t`: it gathers speed until the second of its four times, keeps that one speed until
     the third, and has come to rest by the fourth */
  const sweep = ([from, full, slows, to], t) => {
    const speed = 1 / (slows - from / 2 - full / 2 + (to - slows) / 2)
    if (t <= from) return 0
    if (t >= to) return 1
    if (t <= full) return (speed * (t - from) ** 2) / (2 * (full - from))
    if (t <= slows) return speed * (t - (from + full) / 2)
    return 1 - (speed * (to - t) ** 2) / (2 * (to - slows))
  }
  /* two things at once: the view comes down beside the unit, soon at first and ever more gently, and leaves it down the
     screen, slowly at first and ever faster, to be there in one short brake. So it turns fast to the last. How far up it
     looks at `t`, which follows, and how far over the unit's middle it is */
  const faces = (t) => {
    const { tilts } = beats
    const under = lerp(stand.under, looks[1] + stand.end, sweep(tilts, t))
    const x = within([tilts[0], tilts[2]], t)
    const over = lerp(stand.under - looks[0], stand.end, 1 - (1 - x) ** SOON * (1 + SOON * x))
    return { up: under - over, over }
  }
  /* where on the screen a height is seen at `t`, on the upright through `z` */
  const seenAt = (t) => {
    const { up, over } = faces(t)
    const lens = (hero.clientHeight / 2 / Math.tan((led.camera.fov * Math.PI) / 360)) * place.zoom
    const middle = hero.clientHeight / 2 - place.shift
    const eye = lift + MIDDLE * size + Math.sin(over) * stand.away
    const back = Math.cos(over) * stand.away
    return (height, z) => middle + Math.tan(up - Math.atan2(height - eye, back - z)) * lens
  }
  const view = () => {
    if (resized) {
      resized = false
      layout()
    }
    livesOn()
    const { camera } = led
    const [w, h] = [hero.clientWidth, hero.clientHeight]
    const { up, over } = faces(seen)
    const round = Math.atan2(camera.position.x, camera.position.z)
    const out = Math.cos(over) * stand.away
    camera.position.set(
      Math.sin(round) * out,
      lift + MIDDLE * size + Math.sin(over) * stand.away,
      Math.cos(round) * out
    )
    camera.rotation.set(up, round, 0, 'YXZ')
    camera.zoom = place.zoom
    led.fabric.setFade(...FABRIC)
    led.fabric.material.uniforms.uGraze.value = GRAZE
    camera.setViewOffset(w, h, 0, place.shift, w, h)
    camera.updateMatrixWorld()
    brain.position.y = mark.y
    brain.scale.setScalar(mark.ring)
    brain.rotation.set(mark.tip, brain.rotation.y, 0, 'YXZ')
    brain.traverse((o) => {
      const px = o.material?.uniforms?.uPx
      if (px) px.value = mark.off
    })
  }
  led.onView(view)

  /* ── the markup, moved ── */
  const styled = new WeakMap()
  const put = (el, key, value) => {
    if (!el) return
    let had = styled.get(el)
    if (!had) {
      had = {}
      styled.set(el, had)
    }
    if (had[key] === value) return
    had[key] = value
    el.style[key] = value
  }
  const fade = (el, a) => {
    put(el, 'opacity', a <= 0.001 ? '0' : a >= 0.999 ? '1' : a.toFixed(3))
    put(el, 'visibility', a <= 0.001 ? 'hidden' : 'inherit')
  }
  const shift = (el, x, y) => put(el, 'transform', `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`)

  /* what is written, drawn or grown from one side: a window sliding over what stands still under it */
  const wipe = (name, share, axisName = 'X') => {
    const a = `${((clamp01(share) - 1) * 100).toFixed(2)}%`
    const b = `${((1 - clamp01(share)) * 100).toFixed(2)}%`
    put(parts[name], 'transform', axisName === 'X' ? `translate3d(${a}, 0, 0)` : `translate3d(0, ${a}, 0)`)
    put(parts[`${name}In`], 'transform', axisName === 'X' ? `translate3d(${b}, 0, 0)` : `translate3d(0, ${b}, 0)`)
  }

  /* what the display shows `x` seconds into each step, `left` seconds before it ends */
  const arrive = (name, x) => {
    /* the page forms from the top down, a line of light where it has got to */
    const k = move(clamp01((x - 0.12) / 0.72))
    wipe(name, k, 'Y')
    shift(parts[`${name}Edge`], 0, k * Number(parts[`${name}Edge`].dataset.tall))
    fade(parts[`${name}Edge`], smoothstep(0, 0.06, k) * (1 - smoothstep(0.86, 1, k)))
  }
  const show = [
    /* the first page waits for the display to open */
    (x) => arrive('pageA', x - 0.22),
    (x) => {
      /* typed line by line; the caret goes with it, and the review answers */
      let left = Math.floor(clamp01((x - 0.12) / 0.7) * Number(parts.face1.dataset.length))
      let caret = 0
      for (let i = 0; parts[`code${i}`]; i++) {
        const n = Number(parts[`code${i}`].dataset.length)
        const typed = Math.min(n, left)
        left -= typed
        wipe(`code${i}`, typed / n)
        fade(parts[`code${i}`], typed > 0 ? 1 : 0)
        fade(parts[`plus${i}`], typed > 0 ? 1 : 0)
        if (typed > 0) caret = i
        if (caret === i && parts.caret) {
          const { ch, row, lead } = parts.caret.dataset
          shift(parts.caret, (Number(lead) * (parts[`code${i}`].dataset.at ?? 0) + typed) * ch, i * row)
        }
      }
      fade(parts.caret, 1 - smoothstep(0.86, 0.94, x))
      fade(parts.review, smoothstep(0.84, 0.96, x))
      fade(parts.approved, smoothstep(0.98, 1.08, x))
    },
    (x) => {
      /* the branch leaves main, passes its checks on the way, and comes back to it */
      wipe('main', move(clamp01(x / 0.3)))
      const k = clamp01((x - 0.24) / 0.68)
      const hx = lerp(branch.from, branch.to, lerp(k, smoothstep(0, 1, k), 0.5))
      wipe('grown', hx / MACHINE.screen.w)
      shift(parts.head, hx, branchAt(hx, branch))
      const home = smoothstep(0.94, 1.08, x)
      fade(parts.head, smoothstep(0, 0.05, k) * (1 - home))
      let passed = 0
      branch.checks.forEach((at, i) => {
        const on = smoothstep(at - 2, at + 9, hx)
        fade(parts[`check${i}`], on)
        if (hx > at) passed = i + 1
      })
      for (let i = 0; i <= 3; i++) fade(parts[`passed${i}`], i === passed ? smoothstep(0.1, 0.25, x) * (1 - home) : 0)
      fade(parts.grown, 1 - home)
      fade(parts.merged, home)
      fade(parts.mergedMark, home)
      fade(parts.mergedWords, smoothstep(1.04, 1.18, x))
    },
    (x) => {
      fade(parts.finding, smoothstep(0.1, 0.34, x))
      for (let i = 0; i < 3; i++) fade(parts[`seen${i}`], smoothstep(0.42 + i * 0.11, 0.5 + i * 0.11, x))
      fade(parts.seen, smoothstep(0.42, 0.6, x))
    },
    (x) => arrive('pageB', x)
  ]
  /* each step's own pace on the display, so all it shows has come in its second; it starts a little before its step. The
     last one is off the display before it is on it, so two are never read at once, and the glass is bare for a blink */
  const PACE = [1.25, 1.3, 1.35, 1.25, 1.4]
  const EARLY = [0, 0.1, 0.1, 0.1, 0.17]
  const told = (t) => {
    const { steps } = beats
    const end = beats.shuts[0]
    steps.forEach(([from, to], i) => {
      const last = i === steps.length - 1
      const next = last ? end : to
      const gone = last ? smoothstep(end - 0.14, end, t) : smoothstep(next - 0.12, next - 0.02, t)
      const since = t - from + EARLY[i]
      const on = since >= 0 ? (i ? smoothstep(0.09, 0.17, since) : 1) * (1 - gone) : 0
      fade(parts[`face${i}`], on)
      if (on > 0) show[i](since * PACE[i])
      /* its name comes in the current's colour, and cools to the muted ink as the next one comes; the last one is
         lit until the five become one, and only with less motion asked for is it read cool first */
      const come = smoothstep(from - 0.08, from + 0.14, t)
      const cool = last ? Number(still) : clamp01((t - next + 0.1) / 0.36)
      fade(names[i].lit, come * (1 - smoothstep(0.35, 1, cool)))
      fade(names[i].said, come * smoothstep(0, 0.6, cool))
    })
    for (const { first, last, ends } of rows) {
      const off = (n) => (ends.at(-1) - ends[n]) / 2
      let x = off(0)
      for (let n = 1; n < ends.length; n++)
        x = lerp(x, off(n), move(within([steps[first + n][0] - 0.12, steps[first + n][0] + 0.36], t)))
      for (let i = first; i <= last; i++) shift(names[i].el, x, 0)
    }
  }
  /* the current in its groove, in turns of it: how far it has run, and where its head is, 0 at the top. It runs at one
     speed from its first moment. Over the last steps its tail grows until it is the groove's whole length, and as the
     display closes all of it burns alike; it dies down as the energy starts up out of the chimneys */
  const ranAt = (t) => place.rate * Math.max(0, t - beats.power[0])
  const headAt = (t) => ranAt(t) - ranAt(beats.shuts[1])
  const groove = (t) => {
    const { steps, shuts, rises } = beats
    uni.uHead.value = headAt(t)
    uni.uTail.value = Math.min(lerp(OWN.tail.landing, 1, smoothstep(steps[3][0], steps[4][1], t)), ranAt(t))
    uni.uRing.value = smoothstep(shuts[0] - 0.4, shuts[1], t)
    uni.uBurn.value = 1 - smoothstep(rises + 0.35, rises + 1.5, t)
  }

  const say = (value) => {
    if (hero.dataset.heroFactory !== value) hero.dataset.heroFactory = value
  }
  /* the hero's own scene, at the second of its opening that plays under `t`: at one pace all the way */
  const theirs = (t) => beats.joins + beats.pace * (t - beats.over[0])
  /* the mark is that opening's own, made faster: its outline, its lines and its brain in one go, and then, as there, what
     is left of the energy drawn up into it, and its light */
  const { mind } = led
  led.onMind(() => {
    const [from, whole] = beats.forms
    const x = clamp01((seen - from) / (whole - from))
    mind.form = 1 - (1 - clamp01(x / 0.55)) ** 2
    mind.mark = smoothstep(-0.12, 1, x) * smoothstep(0, 0.08, x)
    const y = clamp01((seen - whole) / DRAINS)
    mind.drain = 1.06 * (y < 0.5 ? 4 * y ** 3 : 1 - (2 - 2 * y) ** 3 / 2)
    mind.lit = clamp01((seen - whole - DRAINS) / LIGHTS)
  })
  const thread = led.fabric.material.uniforms.uOpacity
  let woven = thread.value
  let wove = -1
  let over = false
  let leftAt = 0
  const eye = new THREE.Vector3()
  const pose = (t) => {
    const { appear, power, opens, shuts, over: turns } = beats
    const u = t - turns[0]
    const w = t - beats.rises
    seen = t
    led.drive(theirs(t))
    const turning = u >= 0
    if (turning) say('over')
    /* the fabric comes with the turn; a theme change sets its strength anew */
    if (thread.value !== wove) woven = thread.value
    wove = woven * smoothstep(-0.4, 0.9, u)
    thread.value = wove
    led.fabric.mesh.visible = wove > 0
    dots.uniforms.uKeep.value = theirDots.uniforms.uKeep.value * (1 - smoothstep(beats.tilts[0], beats.tilts[2], t))
    nearer.visible = t < beats.tilts[2]
    told(t)
    if (gathered) gather(t)
    else iterate(words)
    /* once the view is level nothing of it is left in the frame */
    const standing = theirs(t) < LEVEL
    lean.visible = standing
    if (standing) {
      lean.rotation.x = SQUARE * (1 - move(within([0, 1.2], u)))
      lean.updateMatrixWorld(true)
      if (t < shuts[1]) lay()
      uni.uIn.value = smoothstep(appear[0], appear[1], t)
      groove(t)
      uni.uOpen.value = move(within(opens, t)) - move(within(shuts, t))
      uni.uScreen.value = smoothstep(power[0], power[1], t) * (1 - smoothstep(shuts[0], shuts[1], t))
      uni.uEye.value.copy(unit.worldToLocal(eye.copy(led.camera.position)))
      stacks.stand(
        COMES.map((from) => move(within([from, from + 0.16], w))),
        COMES.map((from) => move(within([from + 0.03, from + 0.7], w))),
        JOINS.map((from) => move(within([from, from + 0.28], w))),
        smoothstep(0, 0.6, w)
      )
    }
    fade(stage, t < shuts[1] ? 1 : 0)
    const shown = move(within(beats.settles, t))
    fade(ways, shown)
    shift(ways, 0, 12 * (1 - shown))
    stream(u)
    led.draw()
    /* what is laid over the hero's canvas goes with it as the page is scrolled (VinayaHeroEmblem.tsx) */
    put(root, 'opacity', heroCanvas.style.opacity || '1')
  }
  /* the energy: out of the stacks as they come to their height, three streams that lean into one, which is the hero's own,
     as tall as it is there, and drawn up into the mark as it is */
  const stream = (u) => {
    const { leaves } = beats
    const arrives = beats.forms[0] - beats.over[0]
    if (seen < leaves) {
      stacks.streams.visible = false
      return
    }
    const { energy, clock } = stacks
    /* as long as the hero's own, and as calm, hung from the mark's lowest point, wherever that is here */
    const { top, B, ring, R } = led.mark()
    const tall = B.y - ring - top.y
    const base = mark.y - Math.cos(mark.tip) * mark.ring - tall
    energy.uTop.value.set(top.x, base, top.z - Math.sin(mark.tip) * mark.ring)
    energy.uTall.value = tall
    energy.uHalf.value = R * 0.5 * WIDE
    energy.uJoin.value = lift + JOIN * size
    energy.uBore.value = size * BORE
    energy.uTime.value = clock.value
    /* and a little fuller, until the mark is about to form */
    energy.uBold.value = 1 + (FULL - 1) * (1 - smoothstep(arrives, arrives + 1.2, u))
    energy.uSpray.value = ((SPRAY * size) / tall) * move(within([leaves, leaves + SPRAY_IN], seen))
    /* how far up it is. What counts is how long it is on the screen, from the tallest stack's mouth to its tip: under the
       turning view the stacks go down the screen while it grows, so it is led by that length, which grows at one speed from
       the moment it leaves the mouth, and is there as the view comes to rest and the mark's first point is drawn */
    const [from] = energy.uFrom.value
    const mouth = (from.y - base) / tall
    /* the light in it runs as fast as the energy itself comes up, and goes on so into the mark until all of it is there */
    const speed = (1 - mouth) / (beats.forms[0] - leaves)
    energy.uRun.value = BEATS_ALONG * speed * (seen - leaves) - BEATS_SENT * clock.value
    const over = energy.uJoin.value
    const rising = within([leaves, beats.forms[0]], seen)
    let head = rising
    if (rising > 0 && rising < 1) {
      const rests = seenAt(beats.forms[0])
      /* its end is half thinned out where it is seen to end, which is just over the mark's first point at the last */
      const full = base + tall * (1 + THIN / 2)
      const long = rising * (rests(from.y, from.z) - rests(full, energy.uTop.value.z))
      const now = seenAt(seen)
      const at = (height) => now(height, lerp(from.z, energy.uTop.value.z, leans((height - from.y) / (over - from.y))))
      const tip = at(from.y) - long
      let [low, high] = [from.y, full]
      for (let i = 0; i < 20; i++) {
        const middle = (low + high) / 2
        if (at(middle) > tip) low = middle
        else high = middle
      }
      head = clamp01(((low - base) / tall + THIN / 2 - mouth) / (1 + THIN - mouth))
    }
    /* once the stacks are out of the frame, what of it is still in three is drawn up into the one */
    const one = (energy.uJoin.value - base) / tall + 0.05
    stacks.rise(head, mind.drain, lerp(-1, one, move(within([beats.tilts[3], beats.settles[0]], seen))))
    const dpr = heroCanvas.height / hero.clientHeight // as fine as the hero draws, whatever the screen
    const ceiling = (hero.clientHeight - place.ceiling) * dpr
    energy.uCeiling.value.set(ceiling - 90 * dpr, ceiling - 14 * dpr)
  }

  /* ── the clock ── */
  let raf = 0
  let gone = false
  let started = false
  let calm = 0
  let waited = 0
  let last = 0
  /* how long a frame usually takes, in seconds */
  let usual = 1 / 60
  let resized = true
  let near = true
  let stale = false
  /* CAPTURE ONLY (`&at=`): a frame of the story is drawn at once; a later one is played to, from where the hero's own
     scene is joined, so the page's own animations are where they would be */
  let t = still ? beats.over[1] : captureAt === undefined ? 0 : Math.min(captureAt, beats.over[0])
  /* with less motion asked for the five names are read first, and then become the one, over the end standing still */
  let words = beats.steps[4][1] - 1
  const draw = () => pose(t)
  const unseen = () => !near || heroCanvas.style.opacity === '0'
  const frame = (now) => {
    raf = requestAnimationFrame(frame)
    /* the time a hidden tab or a stalled frame took is not played: the story goes on from where it was, no further than
       at the frames' usual pace, so nothing that drifts is seen to leap */
    const took = last ? Math.max(0, Math.min(0.1, (now - last) / 1000)) : 0
    const dt = Math.min(took, usual * 1.15)
    usual = took ? lerp(usual, took, 0.08) : usual
    last = now
    if (unseen() && !resized) return
    if (still) {
      if (words < beats.iterate[1] + READ[1]) {
        words += took
        stale = true
      }
      if (resized || stale) draw()
      stale = false
      return
    }
    /* the story starts once the browser has drawn its first frames and frames come evenly, or after a second regardless */
    if (calm < 5 && waited < 1) {
      waited += took
      calm = took > 0 && took < 0.026 ? calm + 1 : 0
      return draw()
    }
    t = Math.min(t + dt, captureAt ?? Number.POSITIVE_INFINITY)
    draw()
    if (t === captureAt) {
      cancelAnimationFrame(raf)
      for (const a of document.getAnimations()) a.pause()
      for (const a of heroCanvas.parentElement?.getAnimations() ?? []) a.currentTime = captureAt * 1000
      hero.dataset.heroCaptured = 'on'
    } else if (t >= beats.over[1] && captureAt === undefined) {
      /* nothing of this is left but the way it frames the view */
      over = true
      leftAt = performance.now()
      cancelAnimationFrame(raf)
      led.release(now)
      free()
    }
  }
  const sized = new ResizeObserver(() => {
    resized = true
  })
  const watch = new IntersectionObserver((entries) => {
    near = entries.some((e) => e.isIntersecting)
  })
  /* a phone turned on its side redraws the display's lettering: its new parts are found again */
  const redrawn = new MutationObserver(collect)

  const start = () => {
    if (gone) return
    started = true
    paint()
    led.drive(0)
    /* everything the turn will need is drawn once now, unseen under the page, so nothing is left to build later */
    led.fabric.mesh.visible = true
    stacks.stand(
      PARTS.map(() => 1),
      PARTS.map(() => 1),
      PIPES.map(() => 1),
      0
    )
    stacks.rise(1, 0, -1)
    led.draw()
    draw()
    onFirstFrame()
    raf = requestAnimationFrame(frame)
    /* the hero has faded in over the page's sky, which may now show again behind it (hero-core.css) */
    window.setTimeout(() => !gone && hero.dataset.heroFactory === undefined && say('on'), 600)
  }

  /* the metal picked on the page, read again whenever another is; without a picture it is plain, never missing. The one
     before stays until the next is here */
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
  blank.needsUpdate = true
  uni.uGrain.value = blank
  const sheets = new Map()
  let freed = false
  let picked = null
  const dress = async () => {
    const { url, size: at } = materialSheet(root) ?? {}
    if (picked === (url ?? '')) return
    picked = url ?? ''
    if (url && !sheets.has(url))
      sheets.set(
        url,
        new THREE.TextureLoader().loadAsync(url).then((tex) => {
          tex.wrapS = THREE.RepeatWrapping
          tex.wrapT = THREE.RepeatWrapping
          tex.colorSpace = THREE.NoColorSpace
          tex.premultiplyAlpha = true
          tex.flipY = false
          tex.anisotropy = 8
          return tex
        })
      )
    const tex = url ? await sheets.get(url).catch(() => blank) : blank
    if (freed || picked !== (url ?? '')) return
    uni.uGrain.value = tex
    uni.uSoft.value = url ? 1 : 0
    if (at) uni.uSheet.value.set(...at)
    stale = true
  }
  const sheet = dress()
  /* the first frame waits for the sheet and the lettering, so nothing changes its face once it is on screen */
  Promise.allSettled([sheet, document.fonts.ready]).then(start)

  sized.observe(hero)
  watch.observe(hero)
  /* another theme, or another metal */
  const settle = onSurfaceChange(() => {
    if (started && !over) {
      paint()
      stale = true
    }
    dress()
  })
  /* the word of points stays when the rest of this has gone, and takes the theme's colours on its own */
  const recolour =
    gathered &&
    onSurfaceChange(() => {
      if (over) paint()
    })
  redrawn.observe(stage, { childList: true, subtree: true })

  /* everything this opening holds, let go once the hero's own scene plays alone */
  const free = () => {
    if (freed) return
    freed = true
    watch.disconnect()
    settle()
    redrawn.disconnect()
    led.scene.remove(lean, stacks.streams, nearer)
    dots.dispose()
    led.onMind(null)
    stacks.dispose()
    metal.geometry.dispose()
    metal.material.dispose()
    points.renderOrder = drawnAt
    for (const loading of sheets.values()) loading.then((tex) => tex.dispose()).catch(() => undefined)
    blank.dispose()
  }

  return {
    dispose() {
      gone = true
      cancelAnimationFrame(raf)
      sized.disconnect()
      delete hero.dataset.heroFactory
      free()
      recolour?.()
      if (gathered) {
        led.scene.remove(gathered.points)
        gathered.dispose()
      }
    }
  }
}
