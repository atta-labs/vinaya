import * as THREE from 'three'
import { tokenHex } from '@vinaya/ui'

/* Small neurons floating in space, behind the Brain page's hero. It starts from the Brain's own model
   (hero-canvas/brain-model.js): neurons as points, the energy between them as straight lines, firing walks that hop
   from neuron to neuron. Here the neurons drift loosely in a wide, shallow box, each joined to its nearest few by a
   thin line; a fired neuron sends a signal down each of its lines, and a signal that arrives fires the next neuron,
   so many paths light at once and fade. Lines and neurons rest close to the page's fill and brighten toward the ink;
   a travelling signal and a fired neuron take the accent. Colours are theme variables only, read through `tokenHex`
   and repainted by `retheme()`. */

const COUNT = 90
const LINKS = 3
/* the box the neurons float in: wide and shallow, in world units */
const BOX = [16, 9, 4]
const DRIFT = 0.06
/* how long a signal takes down one line, and how long a neuron rests after it fires, in seconds */
const TRAVEL = 0.9
const REST = 2.6
/* the chance an arriving signal fires the next neuron, and how often a quiet field starts a new walk */
const PASS_ON = 0.62
const SPARK_EVERY = 0.7
const MAX_SIGNALS = 60

/** A shade of `to` over `from`: `share` 0 is `from`, 1 is `to`. */
const mix = (out, from, to, share) => out.copy(from).lerp(to, share)

export function startNeuronField(canvas, { reduced }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100)
  camera.position.set(0, 0, 13)

  /* the neurons and where they drift */
  const pos = new Float32Array(COUNT * 3)
  const vel = new Float32Array(COUNT * 3)
  for (let i = 0; i < COUNT; i++) {
    for (let a = 0; a < 3; a++) {
      pos[i * 3 + a] = (Math.random() - 0.5) * BOX[a]
      vel[i * 3 + a] = (Math.random() - 0.5) * DRIFT
    }
  }

  /* each neuron's nearest few, as lines; no line twice */
  const seen = new Set()
  const edges = []
  for (let i = 0; i < COUNT; i++) {
    const near = []
    for (let j = 0; j < COUNT; j++) {
      if (j === i) continue
      const dx = pos[i * 3] - pos[j * 3]
      const dy = pos[i * 3 + 1] - pos[j * 3 + 1]
      const dz = pos[i * 3 + 2] - pos[j * 3 + 2]
      near.push([dx * dx + dy * dy + dz * dz, j])
    }
    near.sort((p, q) => p[0] - q[0])
    for (const [, j] of near.slice(0, LINKS)) {
      const key = i < j ? `${i}:${j}` : `${j}:${i}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push([i, j])
    }
  }
  const linksOf = Array.from({ length: COUNT }, () => [])
  edges.forEach(([a, b], e) => {
    linksOf[a].push(e)
    linksOf[b].push(e)
  })

  const colours = { fill: new THREE.Color(), ink: new THREE.Color(), fire: new THREE.Color() }
  const retheme = () => {
    colours.fill.setHex(tokenHex('--muted'), THREE.SRGBColorSpace)
    colours.ink.setHex(tokenHex('--foreground'), THREE.SRGBColorSpace)
    colours.fire.setHex(tokenHex('--ring'), THREE.SRGBColorSpace)
  }
  retheme()

  const pointGeo = new THREE.BufferGeometry()
  pointGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  const pointCol = new Float32Array(COUNT * 3)
  pointGeo.setAttribute('color', new THREE.BufferAttribute(pointCol, 3))
  const points = new THREE.Points(
    pointGeo,
    new THREE.PointsMaterial({ size: 0.09, vertexColors: true, sizeAttenuation: true })
  )

  const linePos = new Float32Array(edges.length * 6)
  const lineCol = new Float32Array(edges.length * 6)
  const lineGeo = new THREE.BufferGeometry()
  lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3))
  lineGeo.setAttribute('color', new THREE.BufferAttribute(lineCol, 3))
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ vertexColors: true }))
  scene.add(lines, points)

  /* the signals in flight, each down one line from one end, and when each neuron last fired */
  const signals = []
  const fired = new Float32Array(COUNT).fill(-1e3)
  const lit = new Float32Array(edges.length)
  const fire = (n, now) => {
    if (now - fired[n] < REST) return
    fired[n] = now
    for (const e of linksOf[n]) {
      if (signals.length >= MAX_SIGNALS) break
      const [a, b] = edges[e]
      signals.push({ e, from: n, to: a === n ? b : a, start: now })
    }
  }

  const tmp = new THREE.Color()
  const paint = (now) => {
    for (let i = 0; i < COUNT; i++) {
      const glow = Math.max(0, 1 - (now - fired[i]) / 1.2)
      mix(tmp, colours.fill, colours.ink, 0.45)
      tmp.lerp(colours.fire, glow)
      tmp.toArray(pointCol, i * 3)
    }
    lit.fill(0)
    for (const s of signals) lit[s.e] = Math.max(lit[s.e], 1 - Math.abs((now - s.start) / TRAVEL - 0.5) * 2)
    edges.forEach(([a, b], e) => {
      linePos.set(pos.subarray(a * 3, a * 3 + 3), e * 6)
      linePos.set(pos.subarray(b * 3, b * 3 + 3), e * 6 + 3)
      mix(tmp, colours.fill, colours.ink, 0.12)
      tmp.lerp(colours.fire, lit[e] * 0.9)
      tmp.toArray(lineCol, e * 6)
      tmp.toArray(lineCol, e * 6 + 3)
    })
    pointGeo.attributes.position.needsUpdate = true
    pointGeo.attributes.color.needsUpdate = true
    lineGeo.attributes.position.needsUpdate = true
    lineGeo.attributes.color.needsUpdate = true
  }

  const resize = () => {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (w === 0 || h === 0) return
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  /* reduced motion: one quiet frame, nothing firing, nothing drifting */
  const still = () => {
    paint(1e6)
    renderer.render(scene, camera)
  }

  const sized = new ResizeObserver(() => {
    resize()
    if (reduced) still()
  })
  sized.observe(canvas)
  resize()

  let raf = 0
  let last = performance.now()
  let sparkAt = 0
  const frame = (ms) => {
    raf = requestAnimationFrame(frame)
    const now = ms / 1000
    const dt = Math.min(0.05, (ms - last) / 1000)
    last = ms
    for (let i = 0; i < COUNT * 3; i++) {
      pos[i] += vel[i] * dt
      const half = BOX[i % 3] / 2
      if (pos[i] > half || pos[i] < -half) vel[i] = -vel[i]
    }
    for (let k = signals.length - 1; k >= 0; k--) {
      const s = signals[k]
      if (now - s.start < TRAVEL) continue
      signals.splice(k, 1)
      if (Math.random() < PASS_ON) fire(s.to, now)
    }
    if (now > sparkAt) {
      sparkAt = now + SPARK_EVERY * (0.5 + Math.random())
      fire(Math.floor(Math.random() * COUNT), now)
    }
    paint(now)
    renderer.render(scene, camera)
  }

  const themed = new MutationObserver(() => {
    retheme()
    if (reduced) still()
  })
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  if (reduced) still()
  else raf = requestAnimationFrame(frame)

  return {
    /* off screen the field holds still and draws nothing; back on screen it carries on */
    setRunning(on) {
      if (reduced) return
      if (on && !raf) {
        last = performance.now()
        raf = requestAnimationFrame(frame)
      } else if (!on && raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    },
    dispose() {
      cancelAnimationFrame(raf)
      sized.disconnect()
      themed.disconnect()
      pointGeo.dispose()
      lineGeo.dispose()
      points.material.dispose()
      lines.material.dispose()
      renderer.dispose()
    }
  }
}
