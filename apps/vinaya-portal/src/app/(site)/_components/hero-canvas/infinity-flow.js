import { smoothstep, tokenHex } from '@vinaya/ui'

/* The infinity: a subtle current that leaves main with the shock wave, runs up the north-east
   column and traces a figure-eight around the harness. Outside the harness it is a few hairline
   strands with packets running along them (orange → red → green), lying on the fabric and
   riding its waves; inside it is never drawn — it never crosses main — and the columns carry
   it instead. One speed from first to last: the current is never drawn out faster than it
   flows.

   Plan view: screen-up is world −z, so the screen angle `deg` lands at (cos, 0, −sin), the
   same mapping harness-model.js's plates use. Runs on the scene clock, not the scroll. */

const SAMPLES = 900
const PACKETS = 3
/* world units per second, for the current's front and for its packets alike: a touch faster
   than the shock wave's leading front (field-3d.js FRONTS[0].speed, 2.2), so the light keeps
   up with the wave it leaves with */
const FLOW_U = 2.6
const RIDE = 0.07 // how far above the fabric's live surface a strand lies
const COLUMN_DEG = [45, 135, 225, 315]
const LOBE = 2.6 // lemniscate half-width in ring radii
const SQUASH = 1.28 // fattens the lobes vertically, like the sketch

const STRANDS = [
  { a: 1, ys: 1, rot: 0, width: 1.4, phase: 0, alpha: 1 },
  { a: 0.988, ys: 0.975, rot: 0.006, width: 1.0, phase: 0.04, alpha: 0.7 },
  { a: 1.01, ys: 1.02, rot: -0.005, width: 0.8, phase: 0.08, alpha: 0.5 }
]

const hexRGB = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]
const toHex = (h) => (typeof h === 'number' ? h : Number.parseInt(String(h).replace('#', ''), 16))

function sampleStrand({ a, ys, rot }, rOut) {
  const A = a * LOBE * rOut
  const pts = []
  let len = 0
  const c = Math.cos(rot)
  const s = Math.sin(rot)
  for (let i = 0; i <= SAMPLES; i++) {
    const t = Math.PI / 2 - 2 * Math.PI * (i / SAMPLES)
    const d = 1 + Math.sin(t) ** 2
    const x0 = (A * Math.cos(t)) / d
    const y0 = ((A * Math.sin(t) * Math.cos(t)) / d) * ys * SQUASH
    // plan XY (y = screen-up) → world x, z = −y
    const x = x0 * c - y0 * s
    const z = -(x0 * s + y0 * c)
    if (i > 0) len += Math.hypot(x - pts[i - 1].x, z - pts[i - 1].z)
    pts.push({ x, z, len, r: Math.hypot(x, z), deg: ((Math.atan2(-z, x) * 180) / Math.PI + 360) % 360 })
  }
  for (const p of pts) p.u = p.len / len
  return pts
}

const columnOf = (deg) => {
  for (let i = 0; i < 4; i++) if (Math.abs(((deg - COLUMN_DEG[i] + 540) % 360) - 180) < 20) return i
  return -1
}

export function buildInfinityFlow(THREE, { dims, seatY, dishDepth, dishR, colors, fabric, pace = 1, hubR }) {
  const { rOut, rIn, k, gripR } = dims
  /* COMPARISON VARIANT ONLY (hero-timeline.ts RETRACT_TIMELINE, a harness with no arms): `hubR` moves the points the
     current plugs into from the corner bolts (dims.rMid) in to that radius round the centre, draws each strand in to
     there, and never shows the column currents (there are no columns). Absent, everything is as it always was. */
  const plugR = hubR ?? dims.rMid
  // its plugs' outer faces (a bolt head's apothem out from its centre); the strands are drawn from there out
  const hubFace = plugR + 20 * k * Math.cos(Math.PI / 6)
  const drawFrom = hubR === undefined ? rOut * 0.9 : hubFace
  // packets run at FLOW_U along the lead strand's own length, times `pace` (the portal test runs a little slower)
  const loopLen = sampleStrand(STRANDS[0], rOut).at(-1).len
  const SPEED = (FLOW_U * pace) / loopLen // loops per second
  const group = new THREE.Group()
  group.name = 'infinity-flow'

  /* a hair above the fabric's well (field-3d.js: −dishDepth·e^(−1.35(d/dishR)²)), never
     below the ring's top face where it leaves the harness */
  const ringTop = seatY + 0.05
  const heightAt = (r) =>
    Math.max(-dishDepth * Math.exp(-1.35 * (r / dishR) ** 2) + 0.07, ringTop - 0.25 * smoothstep(rOut, rOut * 1.3, r))

  const shared = {
    uRes: { value: new THREE.Vector2(1, 1) },
    uPr: { value: 1 },
    uTime: { value: 0 },
    uHead: { value: 0 },
    uBorn: { value: 0 },
    uROut: { value: rOut },
    uDrawFrom: { value: drawFrom },
    uC1: { value: new THREE.Vector3() },
    uC2: { value: new THREE.Vector3() },
    uC3: { value: new THREE.Vector3() }
  }
  /* The bolts the current passes through: each strand is cut where it meets a bolt head's hex and plugs into a socket
     there (below). Same plan mapping as the strands: (cos, −sin). */
  const BOLT_A = 20 * k * Math.cos(Math.PI / 6) + 0.002 // the bolt head's apothem (harness-model.js: hex r 20k)
  const bolts = COLUMN_DEG.map(
    (deg) => new THREE.Vector2(Math.cos((deg * Math.PI) / 180) * plugR, -Math.sin((deg * Math.PI) / 180) * plugR)
  )
  /* signed distance (plan) from a point to the nearest bolt head's hex: negative inside. The hex's flat faces sit at
     its radial direction and every 60° from it. */
  const boltDist = (x, z) => {
    let best = Number.POSITIVE_INFINITY
    for (const b of bolts) {
      const dx = x - b.x
      const dz = z - b.y
      const a = Math.atan2(dz, dx) - Math.atan2(b.y, b.x)
      const m = ((((a + Math.PI / 6) % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3)) - Math.PI / 6
      best = Math.min(best, Math.hypot(dx, dz) - BOLT_A / Math.cos(m))
    }
    return best
  }
  shared.uBolt = { value: bolts }
  shared.uBoltA = { value: BOLT_A }
  /* the heads' height, world: they stand on the harness's ring plane (seatY), 12k tall (harness-model.js) */
  shared.uBoltY = { value: new THREE.Vector2(seatY, seatY + 13 * k) }

  /* ── where the current goes into the harness. Each bolt takes it through the outer face of its head, the one looking
     straight out along its column: three sockets sit centred on that face, side by side at its mid-height, one per
     strand, in the order the strands arrive so none crosses another. The last stretch of each strand eases off its own
     path into its socket along one smooth curve, rising to the socket's height. ── */
  const strandPts = STRANDS.map((cfg) => sampleStrand(cfg, rOut))
  const FACE_Y = seatY + 6 * k // the head's mid-height (12k tall, standing on the ring plane)
  const SOCKET_GAP = 4.2 * k
  const BLEND = 1.1 // how far back along its path a strand starts easing toward its socket
  const nearestBolt = (x, z) => {
    let best = 0
    for (let b = 1; b < bolts.length; b++) {
      if (Math.hypot(x - bolts[b].x, z - bolts[b].y) < Math.hypot(x - bolts[best].x, z - bolts[best].y)) best = b
    }
    return best
  }
  /* a strand's outer crossings of the bolt heads: the last point outside, which way is outward along the strand, the
     bolt, and the crossing point */
  const outerCrossings = (pts) => {
    const out = []
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i]
      const q = pts[i + 1]
      const dp = boltDist(p.x, p.z)
      const dq = boltDist(q.x, q.z)
      if (dp < 0 === dq < 0) continue
      if (Math.hypot(p.x, p.z) < plugR) continue // the inner crossing is under the column
      const f = dp / (dp - dq)
      const x = p.x + (q.x - p.x) * f
      const z = p.z + (q.z - p.z) * f
      out.push({
        i: dp >= 0 ? i : i + 1,
        inner: dp >= 0 ? i + 1 : i,
        back: dp >= 0 ? -1 : 1,
        b: nearestBolt(x, z),
        x,
        z,
        u: p.u + (q.u - p.u) * f
      })
    }
    return out
  }
  const crossings = strandPts.map(outerCrossings)
  /* each bolt's entry face: its outer face, the one looking straight out along its column, away from main */
  const faceOf = bolts.map((bolt) => {
    const na = Math.atan2(bolt.y, bolt.x)
    return { nx: Math.cos(na), nz: Math.sin(na) }
  })
  const socketPlan = []
  bolts.forEach((bolt, b) => {
    const { nx, nz } = faceOf[b]
    const arriving = crossings
      .map((list, si) => ({ si, c: list.find((cr) => cr.b === b) }))
      .filter((e) => e.c)
      .sort(
        (e1, e2) =>
          (e1.c.x - bolt.x) * -nz + (e1.c.z - bolt.y) * nx - ((e2.c.x - bolt.x) * -nz + (e2.c.z - bolt.y) * nx)
      )
    arriving.forEach((e, slot) => {
      const off = (slot - (arriving.length - 1) / 2) * SOCKET_GAP
      const tx = bolt.x + nx * BOLT_A - nz * off
      const tz = bolt.y + nz * BOLT_A + nx * off
      socketPlan.push({ si: e.si, b, u: e.c.u, x: tx, z: tz, nx, nz })
      /* The strand's end: one smooth curve from a point BLEND back along its own path to the socket. It leaves that
         point in the loop's own direction and arrives at the socket halfway between the loop's direction and square to
         the face, so the loop never kinks on its way in. */
      const pts = strandPts[e.si]
      const N = pts.length - 1 // the loop is closed: pts[N] repeats pts[0]
      const run = [] // indices from the crossing outward, with their arclength from it
      let idx = e.c.i
      let px = e.c.x
      let pz = e.c.z
      let walked = 0
      for (let guard = 0; guard < 600 && walked < BLEND; guard++) {
        const p = pts[idx]
        walked += Math.hypot(p.x - px, p.z - pz)
        px = p.x
        pz = p.z
        run.push({ idx, s: walked })
        idx = (idx + e.c.back + N) % N
      }
      const start = pts[run[run.length - 1].idx]
      const before = pts[(run[run.length - 1].idx + e.c.back + N) % N]
      const total = walked
      /* the loop's direction at the start of the curve and where it meets the bolt, both heading in */
      let sdx = start.x - before.x
      let sdz = start.z - before.z
      const sl = Math.hypot(sdx, sdz) || 1
      sdx /= sl
      sdz /= sl
      let edx = pts[e.c.inner].x - pts[e.c.i].x
      let edz = pts[e.c.inner].z - pts[e.c.i].z
      const el = Math.hypot(edx, edz) || 1
      edx = edx / el - nx
      edz = edz / el - nz
      const ee = Math.hypot(edx, edz) || 1
      edx /= ee
      edz /= ee
      const x0 = start.x
      const z0 = start.z
      const y0 = heightAt(start.r)
      for (const { idx: j, s } of run) {
        const t = 1 - s / total // 0 at the curve's start, 1 at the socket
        const h00 = 2 * t ** 3 - 3 * t ** 2 + 1
        const h10 = t ** 3 - 2 * t ** 2 + t
        const h01 = -2 * t ** 3 + 3 * t ** 2
        const h11 = t ** 3 - t ** 2
        const p = pts[j]
        p.x = h00 * x0 + h10 * sdx * total + h01 * tx + h11 * edx * total * 0.6
        p.z = h00 * z0 + h10 * sdz * total + h01 * tz + h11 * edz * total * 0.6
        p.y = y0 + (FACE_Y - y0) * smoothstep(0, 1, t)
        p.r = Math.hypot(p.x, p.z)
      }
      const inner = pts[e.c.inner]
      inner.x = tx + edx * 0.03
      inner.z = tz + edz * 0.03
      inner.y = FACE_Y
      inner.r = Math.hypot(inner.x, inner.z)
      Object.assign(pts[N], { x: pts[0].x, z: pts[0].z, y: pts[0].y, r: pts[0].r })
    })
  })

  const strands = STRANDS.map((cfg, si) => {
    const pts = strandPts[si]
    const n = pts.length
    const pos = new Float32Array(n * 2 * 3)
    const next = new Float32Array(n * 2 * 3)
    const side = new Float32Array(n * 2)
    const uu = new Float32Array(n * 2)
    const rr = new Float32Array(n * 2)
    for (let i = 0; i < n; i++) {
      const p = pts[i]
      const q = pts[i === n - 1 ? 1 : i + 1]
      for (let j = 0; j < 2; j++) {
        const o = i * 2 + j
        pos.set([p.x, p.y ?? heightAt(p.r), p.z], o * 3)
        next.set([q.x, q.y ?? heightAt(q.r), q.z], o * 3)
        side[o] = j ? 1 : -1
        uu[o] = p.u
        rr[o] = p.r
      }
    }
    const index = []
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('nextPos', new THREE.BufferAttribute(next, 3))
    geo.setAttribute('side', new THREE.BufferAttribute(side, 1))
    geo.setAttribute('u', new THREE.BufferAttribute(uu, 1))
    geo.setAttribute('rad', new THREE.BufferAttribute(rr, 1))
    geo.setIndex(index)
    const mat = new THREE.ShaderMaterial({
      name: `infinity-strand-${si}`,
      transparent: true,
      depthWrite: false,
      depthTest: false, // a shock-wave crest lifts the sheet toward the strand: it must never cut the light
      side: THREE.DoubleSide,
      uniforms: {
        ...shared,
        uWidth: { value: cfg.width },
        uPhase: { value: cfg.phase },
        uAlpha: { value: cfg.alpha },
        uExit: { value: 0 }
      },
      vertexShader: `
        uniform vec2 uRes; uniform float uWidth; uniform float uPr;
        attribute vec3 nextPos; attribute float side; attribute float u; attribute float rad;
        varying float vU; varying float vR; varying float vSide; varying vec2 vXZ; varying vec3 vW;
        void main() {
          vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec4 n = projectionMatrix * modelViewMatrix * vec4(nextPos, 1.0);
          vec2 a = c.xy / c.w * uRes * 0.5;
          vec2 b = n.xy / n.w * uRes * 0.5;
          vec2 d = b - a;
          d = length(d) < 1e-5 ? vec2(1.0, 0.0) : normalize(d);
          vec2 nrm = vec2(-d.y, d.x);
          // half-width in device px, plus a px of falloff on each side
          c.xy += nrm * side * (uWidth * 0.5 + 1.0) * uPr * 2.0 / uRes * c.w;
          gl_Position = c;
          vU = u; vR = rad; vSide = side; vXZ = position.xz; vW = position;
        }`,
      fragmentShader: `
        uniform float uTime; uniform float uHead; uniform float uBorn; uniform float uPhase;
        uniform float uAlpha; uniform float uExit; uniform float uROut; uniform float uDrawFrom;
        uniform vec3 uC1; uniform vec3 uC2; uniform vec3 uC3;
        uniform vec2 uBolt[4]; uniform float uBoltA; uniform vec2 uBoltY;
        varying float vU; varying float vR; varying float vSide; varying vec2 vXZ; varying vec3 vW;
        /* The strands ignore depth (a wave crest must never cut the light), so a bolt head standing between the
           camera and a strand hides it here: the sight line is tested against each head as an upright cylinder of
           the hex's inner radius. */
        bool behindBolt(vec3 p) {
          vec3 o = cameraPosition;
          vec3 d = p - o;
          for (int i = 0; i < 4; i++) {
            vec2 oc = o.xz - uBolt[i];
            float a = dot(d.xz, d.xz);
            float b = 2.0 * dot(oc, d.xz);
            float c = dot(oc, oc) - uBoltA * uBoltA;
            float disc = b * b - 4.0 * a * c;
            if (disc < 0.0) continue;
            float sq = sqrt(disc);
            float ta = max((-b - sq) / (2.0 * a), 0.0);
            float tb = min((-b + sq) / (2.0 * a), 0.995);
            if (ta >= tb) continue;
            float ya = o.y + d.y * ta;
            float yb = o.y + d.y * tb;
            if (max(ya, yb) >= uBoltY.x && min(ya, yb) <= uBoltY.y) return true;
          }
          return false;
        }
        float boltDist(vec2 p) {
          float best = 1.0;
          for (int i = 0; i < 4; i++) {
            vec2 d = p - uBolt[i];
            float a = atan(d.y, d.x) - atan(uBolt[i].y, uBolt[i].x);
            float m = mod(a + 0.5235988, 1.0471976) - 0.5235988;
            best = min(best, length(d) - uBoltA / cos(m));
          }
          return best;
        }
        vec3 ramp(float x) {
          float s = fract(x) * 3.0;
          if (s < 1.0) return mix(uC1, uC2, s);
          if (s < 2.0) return mix(uC2, uC3, s - 1.0);
          return mix(uC3, uC1, s - 2.0);
        }
        void main() {
          if (vR < uDrawFrom) discard; // never drawn inside the ring: the columns carry it there
          float hb = boltDist(vXZ);
          if (hb < 0.0) discard; // it goes into the bolt, through a socket on its face
          if (behindBolt(vW)) discard;
          float edge = smoothstep(0.0, 0.006, hb);
          float rel = fract(vU - uExit);
          float I = 0.12;
          if (uBorn < 0.5) {
            if (rel > uHead) discard;
            float d = uHead - rel;
            I += max(0.0, 1.0 - d / 0.035) * 0.55; // a short soft tip on the line, never a glow ahead of it
          }
          for (int k = 0; k < ${PACKETS}; k++) {
            float f = 1.0 - fract(vU - uTime * ${SPEED.toFixed(4)} - uPhase - float(k) / ${PACKETS}.0);
            if (f < 0.24) { float q = 1.0 - f / 0.24; I += q * q * q * 1.1; }
          }
          float soft = 1.0 - smoothstep(0.35, 1.0, abs(vSide));
          float a = min(1.0, I * uAlpha * edge) * soft;
          if (a <= 0.003) discard;
          gl_FragColor = vec4(ramp(vU + uTime * 0.03), a);
        }`
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = 6
    mesh.visible = false
    group.add(mesh)
    /* where the strand first shows: past the ring, or (hubR) just past the collar the current leaves */
    const exit = pts.find((p) => p.u > 0 && p.r > (hubR === undefined ? rOut : hubFace)).u
    mat.uniforms.uExit.value = exit
    // u → sample lookup, for where a packet head is inside the harness
    const lut = new Int32Array(1001)
    for (let b = 0, i = 0; b <= 1000; b++) {
      while (i < n - 1 && pts[i].u < b / 1000) i++
      lut[b] = i
    }
    /* rest heights, kept so riding the fabric can only ever lift a strand above them */
    const restY = Float32Array.from(pts, (p) => p.y ?? heightAt(p.r))
    const rideY = new Float32Array(n)
    const rideX = new Float32Array(n)
    const rideZ = new Float32Array(n)
    return { cfg, pts, mesh, mat, exit, lut, restY, rideX, rideY, rideZ }
  })

  const lead = strands[0]

  /* ── the sockets (socketPlan, above): a small hex socket, an ink rim round a core that glows in the current's own
     colours, so the current visibly goes into the harness ── */
  const SOCKET_R = 1.5 * k
  const hexRing = (r) => {
    const out = []
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6
      out.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0))
    }
    return out
  }
  const socketGeo = new THREE.CircleGeometry(SOCKET_R, 6)
  const rimGeo = new THREE.BufferGeometry().setFromPoints(hexRing(SOCKET_R * 1.5))
  const rimMat = new THREE.LineBasicMaterial({ name: 'socket-rim' })
  const sockets = []
  for (const plan of socketPlan) {
    const st = strands[plan.si]
    const si = plan.si
    const { u, nx, nz } = plan
    const sx = plan.x + nx * 0.002
    const sz = plan.z + nz * 0.002
    const y = FACE_Y
    {
      const mat = new THREE.ShaderMaterial({
        name: `socket-${si}`,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: shared.uTime,
          uHead: shared.uHead,
          uBorn: shared.uBorn,
          uC1: shared.uC1,
          uC2: shared.uC2,
          uC3: shared.uC3,
          uU: { value: u },
          uPhase: { value: st.cfg.phase },
          uExit: { value: st.exit }
        },
        vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `
          uniform vec3 uC1; uniform vec3 uC2; uniform vec3 uC3;
          uniform float uTime; uniform float uHead; uniform float uBorn; uniform float uU; uniform float uPhase;
          uniform float uExit;
          vec3 ramp(float x) {
            float s = fract(x) * 3.0;
            if (s < 1.0) return mix(uC1, uC2, s);
            if (s < 2.0) return mix(uC2, uC3, s - 1.0);
            return mix(uC3, uC1, s - 2.0);
          }
          void main() {
            if (uBorn < 0.5 && fract(uU - uExit) > uHead) discard; // dark until the current reaches it
            float I = 0.55;
            for (int k = 0; k < ${PACKETS}; k++) {
              float f = 1.0 - fract(uU - uTime * ${SPEED.toFixed(4)} - uPhase - float(k) / ${PACKETS}.0);
              if (f < 0.24) { float q = 1.0 - f / 0.24; I += q * q * q * 1.1; }
            }
            gl_FragColor = vec4(ramp(uU + uTime * 0.03), min(1.0, I));
          }`
      })
      const core = new THREE.Mesh(socketGeo, mat)
      const rim = new THREE.LineLoop(rimGeo, rimMat)
      const socket = new THREE.Group()
      socket.name = `socket-${si}`
      socket.add(core, rim)
      socket.position.set(sx, y, sz)
      socket.lookAt(sx + nx, y, sz + nz)
      socket.renderOrder = 8
      core.renderOrder = 8
      rim.renderOrder = 8
      group.add(socket)
      sockets.push(socket)
    }
  }
  /* Inside the ring the infinity is carried by the columns: on each shaft's top face, the
     same three hairlines as outside, close together, running the same flow — each column
     point takes the loop position (u) the infinity has where it passes that column, so the
     packets slide from the strands into the column and out again without a seam. Nothing
     static: the faint base and the soft packets are the outside strands' own. */
  const outer = rIn - 1 * k
  const colTop = seatY + 0.049
  const LANE = 1.7 * k
  const columns = COLUMN_DEG.map((deg, ci) => {
    const inside = lead.pts.filter((p) => p.r < rIn && p.r > gripR * 0.9 && columnOf(p.deg) === ci)
    const near = (r) => inside.reduce((m, p) => (Math.abs(p.r - r) < Math.abs(m.r - r) ? p : m))
    const u0 = near(gripR).u
    const u1 = near(outer).u
    const len = outer - gripR
    const geo = new THREE.PlaneGeometry(len, 10 * k, 1, 1)
    geo.rotateX(-Math.PI / 2)
    geo.translate(gripR + len / 2, 0, 0)
    const mat = new THREE.ShaderMaterial({
      name: `column-current-${deg}`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: shared.uTime,
        uHead: shared.uHead,
        uBorn: shared.uBorn,
        uC1: shared.uC1,
        uC2: shared.uC2,
        uC3: shared.uC3,
        uExit: { value: lead.exit },
        uU0: { value: u0 },
        uU1: { value: u1 },
        uFill: { value: 0 },
        uStart: { value: ci === 0 ? 1 : 0 },
        uIn: { value: gripR },
        uOut: { value: outer }
      },
      vertexShader: `
        varying vec2 vP;
        void main() { vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 uC1; uniform vec3 uC2; uniform vec3 uC3;
        uniform float uTime; uniform float uHead; uniform float uBorn; uniform float uExit;
        uniform float uU0; uniform float uU1; uniform float uFill; uniform float uStart;
        uniform float uIn; uniform float uOut;
        varying vec2 vP;
        vec3 ramp(float x) {
          float s = fract(x) * 3.0;
          if (s < 1.0) return mix(uC1, uC2, s);
          if (s < 2.0) return mix(uC2, uC3, s - 1.0);
          return mix(uC3, uC1, s - 2.0);
        }
        void main() {
          float s = (vP.x - uIn) / (uOut - uIn);
          float u = mix(uU0, uU1, s);
          float boost = 0.0;
          if (uBorn < 0.5) {
            if (uStart > 0.5) {
              // the north-east column fills from main outward before the current leaves it
              if (uHead <= 0.0) {
                if (s > uFill) discard;
                boost = max(0.0, 1.0 - (uFill - s) / 0.35) * 0.32;
              }
            } else {
              float rel = fract(u - uExit);
              if (rel > uHead) discard;
              boost = max(0.0, 1.0 - (uHead - rel) / 0.07) * 1.3;
            }
          }
          float ends = smoothstep(0.0, 0.12, s) * (1.0 - smoothstep(0.88, 1.0, s));
          float aa = fwidth(vP.y);
          vec3 col = vec3(0.0);
          float alpha = 0.0;
          for (int i = 0; i < 3; i++) {
            float fi = float(i);
            float phase = fi * 0.04;
            float weight = 1.0 - fi * 0.25;
            float y = (fi - 1.0) * ${LANE.toFixed(4)};
            float line = 1.0 - smoothstep(aa * 0.15, aa * 1.1, abs(vP.y - y));
            float I = 0.24 + boost; // a touch above the strands: the columns hold the charge
            for (int k = 0; k < ${PACKETS}; k++) {
              float f = 1.0 - fract(u - uTime * ${SPEED.toFixed(4)} - phase - float(k) / ${PACKETS}.0);
              if (f < 0.24) { float q = 1.0 - f / 0.24; I += q * q * q * 1.1; }
            }
            float a = line * min(1.0, I * weight) * ends;
            col += ramp(u + uTime * 0.03) * a;
            alpha += a;
          }
          if (alpha <= 0.003) discard;
          gl_FragColor = vec4(col / alpha, min(1.0, alpha));
        }`
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.y = colTop
    mesh.rotation.y = (deg * Math.PI) / 180 // local +x → (cos, 0, −sin)
    mesh.renderOrder = 7
    mesh.visible = false
    group.add(mesh)
    return { mesh, mat, u1, len }
  })

  function retheme(next) {
    rimMat.color.setHex(tokenHex('--primary'), THREE.SRGBColorSpace) // the harness's own ink
    const [c1, c2, c3] = [next.warning, next.destructive, next.success].map((h) => hexRGB(toHex(h)))
    shared.uC1.value.set(...c1)
    shared.uC2.value.set(...c2)
    shared.uC3.value.set(...c3)
  }
  retheme(colors)

  /* One clock for the whole current. From its release it has travelled d = FLOW_U · age:
     first up the north-east column, from main outward; then the stretch under the bolt, from
     the column's end to where the strand first shows; then round the loop. The column fill and
     the strands' head are both read off d, so the front never changes speed on the way out. */
  const lead0 = strands[0]
  const ne = columns[0]
  const underBolt = Math.max(0, lead0.exit - ne.u1) * loopLen

  /* Every strand point lies on the fabric's live surface: the sheet's in-plane push and its
     height under the point, never below the point's rest height. A shock wave passing under a
     strand bends it outward and lifts it, then lets it go. */
  const disp = [0, 0, 0]
  function ride() {
    for (const st of strands) {
      if (!st.mesh.visible) continue
      const { pts, restY, rideX, rideY, rideZ } = st
      const n = pts.length
      for (let i = 0; i < n; i++) {
        const p = pts[i]
        fabric.sample(p.x, p.z, disp)
        if (hubR === undefined) {
          rideX[i] = p.x + disp[0]
          rideY[i] = Math.max(restY[i], disp[1] + RIDE)
          rideZ[i] = p.z + disp[2]
        } else {
          /* (hubR) inside the ring a strand runs to the collar beside main: a wave lifting it there would throw it
             across main, so it rides the waves less the nearer main it lies */
          const w = smoothstep(hubFace, rOut, p.r)
          rideX[i] = p.x + disp[0] * w
          rideY[i] = Math.max(restY[i], restY[i] + (disp[1] + RIDE - restY[i]) * w)
          rideZ[i] = p.z + disp[2] * w
        }
      }
      const pos = st.mesh.geometry.attributes.position
      const next = st.mesh.geometry.attributes.nextPos
      for (let i = 0; i < n; i++) {
        const q = i === n - 1 ? 1 : i + 1
        for (let j = 0; j < 2; j++) {
          const o = (i * 2 + j) * 3
          pos.array[o] = rideX[i]
          pos.array[o + 1] = rideY[i]
          pos.array[o + 2] = rideZ[i]
          next.array[o] = rideX[q]
          next.array[o + 1] = rideY[q]
          next.array[o + 2] = rideZ[q]
        }
      }
      pos.needsUpdate = true
      next.needsUpdate = true
    }
  }

  /* t: scene seconds; start: when the current is released (null = not yet); settled: show the
     current already round the whole loop (reduced motion); rush: how many times faster than its own pace the current
     first runs out round the loop (the packets that follow keep their pace) */
  function update(t, start, settled = false, rush = 1) {
    if (start == null || t < start) {
      group.visible = false
      return
    }
    group.visible = true
    const d = settled ? Number.POSITIVE_INFINITY : (t - start) * FLOW_U * rush
    const fill = Math.min(1, d / ne.len)
    /* with no columns (hubR) the front leaves the collar at the release itself */
    const head = Math.max(0, (hubR === undefined ? d - ne.len - underBolt : d) / loopLen)
    const born = head >= 1
    for (const s of strands) s.mesh.visible = head > 0
    shared.uTime.value = t
    shared.uHead.value = Math.min(1, head)
    shared.uBorn.value = born ? 1 : 0

    for (const col of columns) {
      col.mat.uniforms.uFill.value = fill
      col.mesh.visible = hubR === undefined
    }
    if (fabric) ride()
  }

  function setResolution(w, h, pr) {
    shared.uRes.value.set(w * pr, h * pr)
    shared.uPr.value = pr
  }

  /* The bolts' slots carry the current too: each becomes a channel in the loop's colours that keeps a quiet glow and
     flares, flickering, while a packet of the current passes its bolt, then settles again, in step with the strands
     and sockets. A slot stays dark until the current first reaches its bolt, as its sockets do. */
  const leadAt = (b) => socketPlan.find((p) => p.si === 0 && p.b === b)
  const world = new THREE.Vector3()
  function electrify(meshes) {
    meshes.forEach((mesh, i) => {
      mesh.geometry.computeBoundingBox()
      const box = mesh.geometry.boundingBox
      mesh.updateWorldMatrix(true, false)
      mesh.getWorldPosition(world)
      const at = leadAt(nearestBolt(world.x, world.z))
      mesh.material = new THREE.ShaderMaterial({
        name: 'slot-current',
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: shared.uTime,
          uHead: shared.uHead,
          uBorn: shared.uBorn,
          uC1: shared.uC1,
          uC2: shared.uC2,
          uC3: shared.uC3,
          uSeed: { value: i * 0.37 },
          uU: { value: at ? at.u : 0 },
          uExit: { value: lead.exit },
          uMin: { value: box.min.x },
          uLen: { value: box.max.x - box.min.x }
        },
        vertexShader:
          'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `
          uniform vec3 uC1; uniform vec3 uC2; uniform vec3 uC3;
          uniform float uTime; uniform float uHead; uniform float uBorn; uniform float uSeed;
          uniform float uU; uniform float uExit; uniform float uMin; uniform float uLen;
          varying vec3 vP;
          vec3 ramp(float x) {
            float s = fract(x) * 3.0;
            if (s < 1.0) return mix(uC1, uC2, s);
            if (s < 2.0) return mix(uC2, uC3, s - 1.0);
            return mix(uC3, uC1, s - 2.0);
          }
          float hash(float n) { return fract(sin(n) * 43758.5453); }
          void main() {
            if (uBorn < 0.5 && fract(uU - uExit) > uHead) discard; // dark until the current first reaches this bolt
            float x = (vP.x - uMin) / uLen;
            // the current's own packets, as they pass this bolt (the strands' and sockets' formula), a little later
            // across the slot so the flare travels through it with the flow
            float u = uU + (x - 0.5) * 0.012;
            float P = 0.0;
            for (int k = 0; k < ${PACKETS}; k++) {
              float f = 1.0 - fract(u - uTime * ${SPEED.toFixed(4)} - float(k) / ${PACKETS}.0);
              if (f < 0.24) { float q = 1.0 - f / 0.24; P += q * q * q; }
            }
            // while a packet is in it the channel flickers, cut into short pieces switching many times a second
            float flick = step(0.35, hash(floor(x * 26.0) * 1.7 + floor(uTime * 16.0) * 3.1 + uSeed * 11.0));
            float I = 0.1 + P * (0.55 + 0.6 * flick);
            gl_FragColor = vec4(ramp(x * 0.35 + uTime * 0.03 + uSeed), clamp(I, 0.0, 1.0));
          }`
      })
    })
  }

  return { group, update, retheme, setResolution, electrify }
}
