/* the factory opening's last word, "Iterate" (hero-timeline.ts `iterate`): the five names of the row come apart into
   points, which gather again as the one, as the mark is made of points. The lettering is the page's own, read from its
   markup; colours are the scene's uniforms (factory-scene.js). */
import * as THREE from 'three'

/* the face of a piece of the page's lettering, as a canvas writes it, at `size` pixels */
const written = (ctx, el, size) => {
  const face = getComputedStyle(el)
  const own = Number.parseFloat(face.fontSize)
  ctx.font = `${face.fontWeight} ${size}px ${face.fontFamily}`
  const spaced = Number.parseFloat(face.letterSpacing)
  if (Number.isFinite(spaced)) ctx.letterSpacing = `${(spaced * size) / own}px`
  ctx.textBaseline = 'alphabetic'
  const line = ctx.measureText(el.textContent)
  return { wide: line.width, up: line.fontBoundingBoxAscent, down: line.fontBoundingBoxDescent }
}
const canvasOf = (w, h) => {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  return canvas.getContext('2d', { willReadFrequently: true })
}

/* how far apart the points of a letter are, in the page's pixels, and how much finer the lettering is read */
const GAP = 0.55
const FINE = 4
/* how far inside a letter's edge its points keep, so the edge is clean */
const INSIDE = 0.4
/* how long the running light takes from one end of the word to the other and round again, in seconds */
const ROUND = 4.2

const GATHERED_VS = `
  attribute vec2 aTo; attribute float aAlong; attribute float aSeed; attribute float aHot;
  uniform vec2 uPage; uniform float uDpr; uniform float uTime; uniform float uGo; uniform float uCool; uniform float uIn;
  varying float vA; varying float vHot; varying float vPale;
  void main() {
    /* the left of the word is there first, and each point in its own time */
    float late = aAlong * 0.3 + fract(aSeed * 7.0) * 0.18;
    float x = clamp((uGo - late) / 0.52, 0.0, 1.0);
    float k = x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
    float loose = sin(3.14159 * x);
    /* on the way they run in three threads that pass round each other, as the energy does */
    float thread = floor(fract(aSeed * 31.0) * 3.0);
    vec2 p = mix(position.xy, aTo, k);
    float wave = sin(p.x * 0.026 + thread * 2.0944 - uGo * 5.0);
    float mid = mix(position.y, aTo.y, 0.5);
    p.y = mix(p.y, mid + wave * 13.0 + (fract(aSeed * 13.0) - 0.5) * 2.5, smoothstep(0.0, 0.75, loose));
    p.x += loose * (fract(aSeed * 17.0) - 0.5) * 36.0;
    /* and are never quite still after it */
    p += k * 0.22 * vec2(sin(uTime * 1.1 + aSeed * 40.0), cos(uTime * 0.9 + aSeed * 31.0));
    float at = fract(uTime / ${ROUND.toFixed(1)}) * 1.7 - 0.2;
    float run = exp(-pow((aAlong - at) / 0.1, 2.0));
    vHot = max(aHot, smoothstep(0.0, 0.35, x));
    vHot = mix(vHot, run, uCool);
    vPale = loose * 0.35;
    vA = uIn * mix(1.0, 0.72, loose);
    gl_PointSize = uDpr * (1.05 + 0.6 * loose + 0.35 * run * uCool + 0.25 * fract(aSeed * 23.0));
    gl_Position = vec4(p.x / uPage.x * 2.0 - 1.0, 1.0 - p.y / uPage.y * 2.0, 0.0, 1.0);
  }`
const GATHERED_FS = `
  uniform vec3 uFire; uniform vec3 uPale; uniform vec3 uInk;
  varying float vA; varying float vHot; varying float vPale;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(mix(uInk, mix(uFire, uPale, vPale), clamp(vHot, 0.0, 1.0)), vA * (1.0 - smoothstep(0.32, 0.5, d)));
  }`

/* where the points of one piece of lettering are on the hero, the first of the page's pixels at its corner */
const dotted = (el, left, top, high) => {
  const size = Number.parseFloat(getComputedStyle(el).fontSize)
  const ctx = canvasOf(1, 1)
  const { wide, up, down } = written(ctx, el, size * FINE)
  ctx.canvas.width = Math.ceil(wide) + FINE * 2
  ctx.canvas.height = Math.ceil(high * FINE)
  written(ctx, el, size * FINE)
  ctx.fillText(el.textContent, 0, (ctx.canvas.height - up - down) / 2 + up)
  const { data, width, height } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height)
  const found = []
  const step = GAP * FINE
  for (let y = 0; y < height; y += step)
    for (let x = 0; x < width; x += step) {
      const [px, py] = [x + (Math.random() - 0.5) * step * 0.5, y + (Math.random() - 0.5) * step * 0.5]
      const inked = (dx, dy) => data[(Math.round(py + dy) * width + Math.round(px + dx)) * 4 + 3] > 127
      const r = INSIDE * FINE
      if (px >= r && px < width - r && inked(-r, 0) && inked(r, 0) && inked(0, -r) && inked(0, r))
        found.push([left + px / FINE, top + py / FINE])
    }
  return found
}

/** The word made of the points of the five names. `uni`: the unit's own uniforms, for their colours. */
export function gatherWord(uni) {
  const own = {
    uPage: { value: new THREE.Vector2(1, 1) },
    uDpr: { value: 1 },
    uTime: { value: 0 },
    uGo: { value: 0 },
    uCool: { value: 0 },
    uIn: { value: 0 }
  }
  const { uFire, uPale, uInk } = uni
  const points = new THREE.Points(
    new THREE.BufferGeometry(),
    new THREE.ShaderMaterial({
      uniforms: { ...own, uFire, uPale, uInk },
      vertexShader: GATHERED_VS,
      fragmentShader: GATHERED_FS,
      transparent: true,
      depthTest: false,
      depthWrite: false
    })
  )
  points.frustumCulled = false
  /* over all else there is */
  points.renderOrder = 9
  return {
    points,
    /** finds the points anew. Each piece of lettering: its element, where it is on the hero, and whether it is lit */
    lay(from, to, page, dpr) {
      own.uPage.value.set(...page)
      own.uDpr.value = dpr
      const ends = dotted(to.el, to.left, to.top, to.high).sort((a, b) => a[0] - b[0])
      const starts = from
        .flatMap(({ el, left, top, high, lit }) => dotted(el, left, top, high).map((p) => [...p, lit ? 1 : 0]))
        .sort((a, b) => a[0] - b[0])
      const n = ends.length
      if (!n || !starts.length) return
      const [first, last] = [ends[0][0], ends[n - 1][0]]
      const lists = { position: [], aTo: [], aAlong: [], aSeed: [], aHot: [] }
      for (const [i, end] of ends.entries()) {
        /* left to left and right to right, so no two streams cross */
        const start = starts[Math.floor(((i + Math.random()) / n) * starts.length)]
        lists.position.push(start[0], start[1], 0)
        lists.aTo.push(...end)
        lists.aAlong.push((end[0] - first) / (last - first))
        lists.aSeed.push(Math.random())
        lists.aHot.push(start[2])
      }
      points.geometry.dispose()
      points.geometry = new THREE.BufferGeometry()
      for (const [name, size] of [
        ['position', 3],
        ['aTo', 2],
        ['aAlong', 1],
        ['aSeed', 1],
        ['aHot', 1]
      ])
        points.geometry.setAttribute(name, new THREE.Float32BufferAttribute(lists[name], size))
    },
    /** how much of it is there, how far it has gathered, how far it has cooled to the muted ink, and the seconds */
    pose(there, go, cool, time) {
      own.uIn.value = there
      own.uGo.value = go
      own.uCool.value = cool
      own.uTime.value = time
      points.visible = there > 0
    },
    dispose() {
      points.geometry.dispose()
      points.material.dispose()
    }
  }
}
