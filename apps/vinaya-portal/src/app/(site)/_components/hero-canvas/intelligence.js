/* Vinaya's intelligence above the harness, for the portal test (hero-scene.js): a ring of light that is also the
   portal, and the energy that rises to it from main.

   The ring is thousands of points round a circle, gathered in clumps with gaps between them, thick enough to read as
   a body in depth. It lives: its points drift slowly round it at their own speeds, it breathes, and its thinking
   shows as light moving through it — a few sparks running round it each way, and, each time energy arrives at its
   lowest point, a pulse running up both sides to meet at the top. It forms out of that energy, from its lowest point
   round both ways. The host opens the portal inside it (portal-dive.js) and flies the camera through it.

   The energy is a few thin strands rising from main to the ring's lowest point, swaying, with pulses running up
   them. Colours are theme variables only: the ring's points in the ink (--foreground), the energy and the ring's
   light in --ring, read through tokenHex and repainted by retheme(). Ring-local units: radius 1, in the xy plane,
   facing +z; the host scales and places both groups. */
import { tokenHex } from '@vinaya/ui'

const isDark = () => document.documentElement.dataset.theme === 'dark'

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* the ring's points: an angle round it (clumped: denser in some places, thin in the gaps between), an offset from the
   circle out and in depth (most close to it, a few strays), and a seed */
const RING_POINTS = 9000
function ringPoints(seed = 11) {
  const rnd = mulberry32(seed)
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())
  const density = (a) =>
    0.03 + 0.97 * ((0.5 + 0.5 * Math.sin(a * 3 + 1.3)) * (0.6 + 0.4 * Math.sin(a * 7 - 0.4))) ** 2.5
  const theta = []
  const rad = []
  const depth = []
  const seeds = []
  const tight = []
  while (theta.length < RING_POINTS) {
    const a = rnd() * Math.PI * 2
    if (rnd() > density(a)) continue
    const stray = rnd() < 0.08
    theta.push(a)
    rad.push(gauss() * (stray ? 0.14 : 0.045))
    depth.push(gauss() * (stray ? 0.14 : 0.05))
    seeds.push(rnd())
    tight.push(gauss() * 0.022)
  }
  /* where each point sits once the ring has become the mark: the same order round it, spread evenly, so the clumps
     slide apart and close the gaps into one unbroken outline */
  const order = theta.map((a, i) => [a, i]).sort((x, y) => x[0] - y[0])
  const even = new Array(theta.length)
  for (const [k, [, i]] of order.entries()) even[i] = ((k + 0.5) / theta.length) * Math.PI * 2
  return { theta, rad, depth, seeds, even, tight }
}

const SPARKS = 4
const RING_VS = `
  attribute float aTheta; attribute float aRad; attribute float aZ; attribute float aSeed;
  attribute float aEven; attribute float aTight;
  uniform float uTime; uniform float uDpr; uniform float uForm; uniform float uPx; uniform float uMark;
  uniform float uFrom; uniform float uSpin; uniform float uAccent; uniform float uScatter; uniform float uFollow;
  uniform float uPulse; uniform float uPulseOn; uniform vec2 uSparks[${SPARKS}];
  varying float vA; varying float vLit;
  const float PI = 3.14159265;
  float angDist(float a, float b) { return abs(mod(a - b + PI, 2.0 * PI) - PI); }
  /* the radius of a pointy-top hexagon of circumradius 1 at angle a: a corner at the top and one at the bottom */
  float hexR(float a) { return 0.8660254 / cos(mod(a + PI / 6.0, PI / 3.0) - PI / 6.0); }
  void main() {
    float th = aTheta + uTime * 0.05 * uSpin + 0.04 * sin(uTime * 0.3 + aSeed * 20.0);
    float rad = (1.0 + aRad) * (1.0 + 0.03 * sin(uTime * 1.05 + sin(th * 3.0) * 0.6));
    /* becoming the mark: the points spread out round it into a thin outline — still turning and breathing as the ring
       does, its clumps softened rather than gone, so it stays alive */
    float evenTh = aEven + PI * 0.5 + uTime * 0.05 * uSpin;
    float dth = mod(evenTh + 0.004 * sin(uTime * 0.9 + aSeed * 30.0) - th + PI, 2.0 * PI) - PI;
    th += dth * uMark * 0.7;
    float breathe = 1.0 + 0.03 * sin(uTime * 1.05 + sin(th * 3.0) * 0.6);
    rad = mix(rad, (1.0 + aTight * 1.4) * breathe, uMark);
    rad *= hexR(th);
    vec3 p = vec3(cos(th) * rad, sin(th) * rad, aZ * (1.0 - 0.6 * uMark));
    p += 0.01 * vec3(sin(uTime * 0.8 + aSeed * 40.0), cos(uTime * 0.7 + aSeed * 31.0), sin(uTime * 0.6 + aSeed * 17.0));
    /* forming out of the energy, from the corner it arrives at (uFrom: -1 the lowest, 1 the highest) round both ways */
    float fromBottom = angDist(aTheta, uFrom * 0.5 * PI) / PI;
    float delay = fromBottom * 0.7 + aSeed * 0.25;
    float f = smoothstep(delay, delay + 0.25, uForm * 1.2);
    p = mix(vec3(0.0, uFrom, 0.0) + (vec3(aSeed, fract(aSeed * 7.0), fract(aSeed * 13.0)) - 0.5) * 0.05, p, f);
    /* its thinking: the pulse up both sides, and the sparks running round */
    float lit = uPulseOn * exp(-pow((fromBottom - uPulse) / 0.05, 2.0));
    for (int i = 0; i < ${SPARKS}; i++) lit += uSparks[i].y * exp(-pow(angDist(th, uSparks[i].x) / 0.06, 2.0));
    vLit = clamp(lit * f * uAccent, 0.0, 1.0);
    float core = exp(-pow(aRad / 0.05, 2.0));
    vA = f * (0.25 + 0.55 * core) * (0.7 + 0.3 * sin(uTime * 2.0 + aSeed * 60.0));
    /* as the mark, quieter: as fine as the rest of the hero, not a white block */
    vA = mix(vA, f * (0.3 + 0.12 * sin(uTime * 1.5 + aSeed * 60.0)), uMark);
    /* dissolving into the sky (uScatter): each point lets go at its own moment and drifts away from the mark, fast
       then slower, dimming to the faint light of the points of the sky round it */
    float go = smoothstep(aSeed * 0.55, aSeed * 0.55 + 0.45, uScatter);
    vec3 away = normalize(vec3(p.xy, 0.0) + (vec3(fract(aSeed * 7.0), fract(aSeed * 13.0), fract(aSeed * 29.0)) - 0.5) * 2.4 + 0.0001);
    p += away * (1.0 - (1.0 - go) * (1.0 - go)) * (1.5 + 5.0 * fract(aSeed * 17.0));
    /* and sinks as the page scrolls on (uFollow, in screens), each point at its own depth, so the cloud stays with
       the reader a while instead of leaving with the hero */
    p.y -= go * uFollow * (0.7 + 1.6 * fract(aSeed * 23.0));
    vA = mix(vA, 0.2 * (0.6 + 0.4 * sin(uTime * 1.5 + aSeed * 60.0)), go);
    /* the mark's colour goes as soon as it starts to dissolve: every point in the ink */
    vLit *= 1.0 - smoothstep(0.0, 0.06, uScatter);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uDpr * (1.3 + 0.8 * core) * (1.0 + vLit * 1.2) * clamp(uPx / -mv.z, 0.6, 3.0);
    gl_Position = projectionMatrix * mv;
  }`
const RING_FS = `
  uniform vec3 uInk; uniform vec3 uFire; uniform float uAlpha;
  varying float vA; varying float vLit;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float a = (vA * uAlpha + vLit) * (1.0 - smoothstep(0.3, 0.5, d));
    gl_FragColor = vec4(mix(uInk, uFire, clamp(vLit * 1.5, 0.0, 1.0)), clamp(a, 0.0, 1.0));
  }`

/* the mark (the logo the top bar shows, drawn in a 512 box: outline hexagon of circumradius 236 round 256,256): two
   wings that meet at the bottom corner, a small hexagon in the ink and, inside it, the core in --ring. Ring-local
   units: the outline's circumradius is 1, y up. Each point has where it ends up, which part it is (0 ink, 1 core) and
   a seed. The wings grow up from the bottom corner, where the energy arrives; the hexagons light last. */
const MARK_BOX = 236
const toRing = (x, y) => [(x - 256) / MARK_BOX, -(y - 256) / MARK_BOX]
const quad = (a, c, b, t) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b
const WING_POINTS = 5200
const HEX_POINTS = 1300
const CORE_POINTS = 1100
function markPoints(seed = 23) {
  const rnd = mulberry32(seed)
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())
  const pos = []
  const part = []
  const seeds = []
  /* a wing: the band between its outer curve (from the outline's upper edge down to the bottom corner) and its inner
     curve (from the outline's upper corner down to it); mirrored for the right one */
  for (const side of [1, -1]) {
    let made = 0
    while (made < WING_POINTS) {
      const t = rnd()
      const mx = (x) => (side > 0 ? x : 512 - x)
      const ax = quad(mx(134.6), mx(172), mx(262), t)
      const ay = quad(105.1, 300, 458, t)
      const bx = quad(mx(64.6), mx(118), mx(256), t)
      const by = quad(145.5, 298, 477, t)
      const width = Math.hypot(ax - bx, ay - by)
      if (rnd() * 80 > width) continue
      const u = rnd()
      const [x, y] = toRing(ax + (bx - ax) * u, ay + (by - ay) * u)
      pos.push(x, y, gauss() * 0.01)
      part.push(0)
      seeds.push(rnd())
      made++
    }
  }
  /* a hexagon's outline, pointy-top, of circumradius r (in the 512 box), a band w wide */
  const hexagon = (count, r, w, which) => {
    for (let i = 0; i < count; i++) {
      const side = Math.floor(rnd() * 6)
      const a0 = Math.PI / 2 + (side * Math.PI) / 3
      const a1 = a0 + Math.PI / 3
      const t = rnd()
      const rr = r + gauss() * w * 0.3
      const x = 256 + rr * (Math.cos(a0) * (1 - t) + Math.cos(a1) * t)
      const y = 256 - rr * (Math.sin(a0) * (1 - t) + Math.sin(a1) * t)
      const [px, py] = toRing(x, y)
      pos.push(px, py, gauss() * 0.01)
      part.push(which)
      seeds.push(rnd())
    }
  }
  hexagon(HEX_POINTS, 42, 13, 0)
  hexagon(CORE_POINTS, 24, 18, 1)
  return { pos, part, seeds }
}

const MARK_VS = `
  attribute float aPart; attribute float aSeed;
  uniform float uTime; uniform float uDpr; uniform float uMark; uniform float uPx; uniform float uScatter; uniform float uFollow;
  varying float vA; varying float vPart; varying float vFlow;
  void main() {
    vec3 target = position;
    /* each point leaves the bottom corner, where the energy arrives, and flies to its place. The mark fills from left
       to right, the left wing first, its front uneven like a flame rather than a line: bent by the height and a slow
       ripple, and frayed point by point. The hexagons in the middle come last. */
    float across = (target.x + 1.0) * 0.5;
    float ripple = 0.08 * sin(target.y * 6.0 + 1.3) + 0.05 * sin(target.y * 13.0 - target.x * 4.0);
    float order = across * 0.78 + (1.0 - (target.y + 1.0) * 0.5) * 0.12 + ripple;
    if (aPart > 0.5 || length(target.xy) < 0.25) order = 0.72 + 0.1 * across;
    float delay = clamp(order, 0.0, 1.0) * 0.86 + aSeed * 0.1;
    float f = smoothstep(delay, delay + 0.18, uMark * 1.15);
    vec3 from = vec3(0.0, -1.0, 0.0) + (vec3(aSeed, fract(aSeed * 7.0), fract(aSeed * 13.0)) - 0.5) * 0.04;
    /* alive once made: it breathes, each point drifts on its own, and the energy it is fed by keeps arriving — pulses
       of light climbing the wings from the bottom corner, now and then, never quite alike */
    float breath = 1.0 + 0.012 * sin(uTime * 0.7);
    vec3 p = mix(from, target * breath, f);
    p += 0.011 * vec3(sin(uTime * 0.6 + aSeed * 40.0), cos(uTime * 0.5 + aSeed * 31.0), sin(uTime * 0.4 + aSeed * 17.0));
    float h = (target.y + 1.0) * 0.5;
    float flow = 0.0;
    for (int i = 0; i < 2; i++) {
      float ph = fract(uTime * (0.17 + 0.05 * float(i)) + float(i) * 0.47);
      flow += exp(-pow((h - ph * 1.1) / 0.05, 2.0)) * (1.0 - ph);
    }
    flow *= (aPart > 0.5 ? 0.0 : 1.0) * f;
    float beat = aPart > 0.5 ? 0.35 * pow(0.5 + 0.5 * sin(uTime * 2.2), 6.0) : 0.0;
    vFlow = clamp(flow, 0.0, 1.0);
    vPart = aPart;
    vA = f * (0.3 + 0.13 * sin(uTime * 1.6 + aSeed * 60.0)) * (aPart > 0.5 ? 1.6 : 1.0) + flow * 0.45 + beat * f;
    /* dissolving into the sky (uScatter): each point lets go at its own moment and drifts away from the mark, fast
       then slower, dimming to the faint light of the points of the sky round it */
    float go = smoothstep(aSeed * 0.55, aSeed * 0.55 + 0.45, uScatter);
    vec3 away = normalize(vec3(p.xy, 0.0) + (vec3(fract(aSeed * 7.0), fract(aSeed * 13.0), fract(aSeed * 29.0)) - 0.5) * 2.4 + 0.0001);
    p += away * (1.0 - (1.0 - go) * (1.0 - go)) * (1.5 + 5.0 * fract(aSeed * 17.0));
    /* and sinks as the page scrolls on (uFollow, in screens), each point at its own depth, so the cloud stays with
       the reader a while instead of leaving with the hero */
    p.y -= go * uFollow * (0.7 + 1.6 * fract(aSeed * 23.0));
    vA = mix(vA, 0.2 * (0.6 + 0.4 * sin(uTime * 1.5 + aSeed * 60.0)), go);
    /* and lose their colour: the core's points and the light climbing the wings go to the ink, like the rest */
    vFlow *= 1.0 - smoothstep(0.0, 0.06, uScatter);
    vPart *= 1.0 - smoothstep(0.0, 0.06, uScatter);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uDpr * (1.2 + aPart * 0.6 + vFlow * 1.0) * clamp(uPx / -mv.z, 0.6, 3.0);
    gl_Position = projectionMatrix * mv;
  }`
const MARK_FS = `
  uniform vec3 uInk; uniform vec3 uFire; uniform float uAlpha;
  varying float vA; varying float vPart; varying float vFlow;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    vec3 col = mix(uInk, uFire, max(vPart, vFlow * 0.85));
    gl_FragColor = vec4(col, clamp(vA * uAlpha * (1.0 - smoothstep(0.3, 0.5, d)), 0.0, 1.0));
  }`

/* the portal: a tunnel of points behind the ring, narrowing a little as it goes, turning and flowing away from the
   ring, so the inside of the ring opens into depth; it comes up as the camera comes to the ring (uOpen) */
const TUNNEL_POINTS = 24000
const TUNNEL_ARMS = 6
const TUNNEL_DEPTH = 7
const RIB_GAP = 0.7
const VISTA_AT = 0.68
/* a closed tunnel's turn halfway down, radians a second of its own time */
const TUNNEL_SPIN = 0.3
const TUNNEL_VS = `
  attribute float aA; attribute float aZ0; attribute float aSeed;
  uniform float uTime; uniform float uDpr; uniform float uOpen; uniform float uPx; uniform float uDeep;
  uniform float uWater; uniform float uSparkle; uniform float uRibs; uniform float uEnd; uniform float uDraw;
  varying float vA; varying float vLit;
  const float PI = 3.14159265;
  float hexR(float a) { return 0.8660254 / cos(mod(a + PI / 6.0, PI / 3.0) - PI / 6.0); }
  void main() {
    /* ribs (uRibs): that share of the points gathers into rings across the channel, RIB_GAP apart, flowing away with
       it, so its walls read as a passage going back rather than a flat spiral */
    float rib = step(fract(aSeed * 7.0), uRibs);
    float z0 = mix(aZ0, (floor(aZ0 / ${RIB_GAP.toFixed(2)}) + 0.5 + (fract(aSeed * 31.0) - 0.5) * 0.06) * ${RIB_GAP.toFixed(2)}, rib);
    float z = mod(z0 + uTime * 0.35, ${TUNNEL_DEPTH.toFixed(1)});
    float k = z / ${TUNNEL_DEPTH.toFixed(1)};
    /* closed by a land (uEnd < 1): it turns slowly at the door, quickest halfway down and not at all at the end. A
       point's angle is the turn it has gathered on its way down (the integral of that speed over its path), so each
       turns at the speed of where it is now and none ever turns faster as time goes on */
    float closed = step(uEnd, 0.99);
    float u = clamp(k / uEnd, 0.0, 1.0);
    float gathered = ${TUNNEL_SPIN.toFixed(2)} * uEnd * ${TUNNEL_DEPTH.toFixed(1)} / 0.35 * (1.0 - cos(PI * u)) / PI;
    float a = mix(aA + uTime * (0.15 + 0.25 * k) + k * 2.5, aA + uTime * 0.03 + gathered, closed);
    /* deep (uDeep): it narrows further and runs on, fading as it goes, so it reads as a passage into the distance */
    float rad = 0.9 * (1.0 - mix(0.18, 0.5, uDeep) * k) * (1.0 + (aSeed - 0.5) * 0.08) * hexR(a);
    /* watery (uWater): its walls soften toward round and ripple, the ripples running down it as it flows */
    float swell = 1.0 + 0.06 * sin(a * 3.0 + uTime * 0.6 + k * 5.0) + 0.04 * sin(a * 5.0 - uTime * 0.45 + k * 3.0);
    rad = mix(rad, rad * mix(1.0, 0.93 / hexR(a), 0.35) * swell, uWater);
    vec3 p = vec3(cos(a) * rad, sin(a) * rad, -z);
    vLit = uSparkle * step(0.97, aSeed) * (0.5 + 0.5 * sin(uTime * 3.0 + aSeed * 50.0));
    /* the tunnel ends well before its far end, so its mouth stays wide open */
    float reach = mix(1.0 - smoothstep(0.4, 0.7, k), (1.0 - smoothstep(0.8, 1.0, k)) * pow(1.0 - k, 1.4), uDeep);
    /* a land at its end (uEnd, of its depth) closes it: nothing of it is drawn beyond */
    reach *= 1.0 - smoothstep(uEnd - 0.06, uEnd, k);
    /* closed, it lives in its depth: nothing at the door, the most of it halfway down, thinning to the land */
    reach = mix(reach, smoothstep(0.08, 0.4, u) * (1.0 - smoothstep(0.7, 1.0, u)), closed);
    /* drawn (uDraw, 0 to past 1): how far back from the mouth the tunnel has come in, so it can build from the door
       into its depth; a soft front, never a cut */
    float along = mix(k, u, closed);
    reach *= 1.0 - smoothstep(uDraw - 0.18, uDraw, along);
    vA = uOpen * reach * smoothstep(0.0, 0.3, z) * (0.6 + 0.4 * fract(aSeed * 11.0)) * (1.0 + rib * 0.6);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uDpr * (1.6 + vLit) * clamp(uPx / -mv.z, 0.9, mix(4.0, 2.2, closed));
    gl_Position = projectionMatrix * mv;
  }`

/* the door: a sheet of liquid light across the portal's mouth, so crossing it feels like going through something. It
   is mostly clear — the tunnel shows through it — and alive: a slow, warped flow of light, thin bright veins drifting
   over it, ripples running out from the middle, brightest near the rim and clearest in the middle. Ring-local units,
   the mouth's hexagon (the tunnel's own, radius 0.9). */
const MEMBRANE_VS = `
  varying vec2 vPos;
  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`
const MEMBRANE_FS = `
  uniform float uTime; uniform float uOpen; uniform float uAlpha; uniform vec3 uInk; uniform vec3 uFire;
  varying vec2 vPos;
  const float PI = 3.14159265;
  float hexR(float a) { return 0.8660254 / cos(mod(a + PI / 6.0, PI / 3.0) - PI / 6.0); }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0; float a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 3.1; a *= 0.5; }
    return v;
  }
  void main() {
    /* watery, not cut: the sheet's edge is a softened hexagon whose rim wobbles and swells as if held by surface
       tension, and the whole surface is pushed about by a slow flow before anything is drawn on it */
    vec2 w = vec2(fbm(vPos * 1.6 + uTime * 0.05), fbm(vPos * 1.6 + vec2(3.7, 8.1) - uTime * 0.05)) - 0.5;
    vec2 pos = vPos + w * 0.12;
    /* the middle is alive: the sheet turns slowly round it, and swirls a little more near it, one way and back, like
       water round a drain (a twist that swings rather than winds on, so it never coils up) */
    float r0 = length(pos);
    float turn = uTime * 0.12 + 0.9 * (1.0 - smoothstep(0.0, 0.85, r0)) * sin(uTime * 0.25);
    pos = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * pos;
    float r = length(pos);
    float ang = atan(pos.y, pos.x);
    float wobble = 1.0 + 0.09 * (fbm(vec2(cos(ang), sin(ang)) * 1.8 + uTime * 0.12) - 0.5) * 2.0
      + 0.025 * sin(ang * 5.0 + uTime * 0.7);
    float hd = r / (0.9 * mix(hexR(ang), 0.92, 0.35) * wobble);
    if (hd > 1.0) discard;
    vec2 q = vec2(fbm(pos * 2.2 + uTime * 0.07), fbm(pos * 2.2 + vec2(5.2, 1.3) - uTime * 0.06));
    float n = fbm(pos * 2.6 + q * 1.8 + uTime * 0.04);
    float veins = pow(1.0 - abs(n * 2.0 - 1.0), 7.0);
    float ripple = 0.5 + 0.5 * sin(r * 16.0 - uTime * 1.1 + n * 7.0);
    float rim = smoothstep(0.55, 0.98, hd);
    float a = 0.03 + 0.1 * smoothstep(0.4, 0.8, n) + 0.2 * veins * (0.5 + 0.5 * ripple) + 0.16 * rim;
    /* a thin film held at the door: thickest round its rim, its middle clear, so the channel and the land at its end
       show through; the clear middle breathes, opening and closing a little, never still */
    float hole = 0.5 + 0.1 * sin(uTime * 0.5) + 0.05 * sin(uTime * 1.3 + n * 4.0);
    a *= mix(0.12, 1.0, smoothstep(hole * 0.5, hole, hd)) * (1.0 - smoothstep(0.82, 1.0, hd));
    /* the ink alone, dark and quiet: no accent */
    vec3 col = uInk;
    gl_FragColor = vec4(col, clamp(a * uOpen * uAlpha, 0.0, 1.0));
  }`

/* the far end: a land seen down the channel, where it ends — a sky lit low over the horizon, two ridges of hills
   against it, mist drifting along them and a few stars — ink only, faint, and alive: the light swells and fades, the
   mist and the far ridge drift. Ring-local units, a softened hexagon of radius 1 (scaled to the channel's end). */
const VISTA_FS = `
  uniform float uTime; uniform float uOpen; uniform float uAlpha; uniform float uSeed; uniform float uDark;
  uniform float uShow; uniform vec3 uInk;
  varying vec2 vPos;
  const float PI = 3.14159265;
  float hexR(float a) { return 0.8660254 / cos(mod(a + PI / 6.0, PI / 3.0) - PI / 6.0); }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0; float a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 3.1; a *= 0.5; }
    return v;
  }
  /* distance from p to the segment ab, and how far along it (0..1) the nearest point is */
  vec2 seg(vec2 p, vec2 a, vec2 b) {
    vec2 ab = b - a;
    float h = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
    return vec2(length(p - a - ab * h), h);
  }
  /* the loop's figure of eight (a lemniscate), centred at c, half as wide as w */
  vec2 eight(float t, vec2 c, float w) {
    float d = 1.0 + sin(t) * sin(t);
    return c + w * vec2(cos(t), sin(t) * cos(t)) / d;
  }
  /* the Brain, as the hero's brain is seen from above, front up: a rounded oval, a little narrower at the front, split
     down the middle into its two hemispheres. Its half-length and widest half-width, and the split's half-gap */
  const float BRAIN_LONG = 0.37;
  const float BRAIN_WIDE = 0.3;
  const float BRAIN_GAP = 0.012;
  /* a point on one hemisphere's outer edge, s from 0 (the back of the split) round to 1 (its front) */
  vec2 brainRim(float s, float side) {
    float th = -1.5707963 + 3.1415927 * s;
    float t = sin(th);
    return vec2(side * max(BRAIN_GAP + 0.004, BRAIN_WIDE * (1.0 - 0.14 * t) * cos(th)), t * BRAIN_LONG * 0.985);
  }
  /* 1 inside a hemisphere, clear of its rim and of the split */
  float inBrain(vec2 q) {
    float t = clamp(q.y / BRAIN_LONG, -1.0, 1.0);
    float wide = BRAIN_WIDE * (1.0 - 0.14 * t) * sqrt(max(1.0 - t * t, 0.0));
    float ax = abs(q.x);
    return step(BRAIN_GAP + 0.014, ax) * step(ax, wide - 0.012) * step(abs(q.y), BRAIN_LONG - 0.01);
  }
  /* smooth gradient noise, signed: its zero line meanders like the brain's folds */
  float gnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float a00 = hash(i) * 6.2831853;
    float a10 = hash(i + vec2(1.0, 0.0)) * 6.2831853;
    float a01 = hash(i + vec2(0.0, 1.0)) * 6.2831853;
    float a11 = hash(i + vec2(1.0, 1.0)) * 6.2831853;
    float n00 = dot(vec2(cos(a00), sin(a00)), f);
    float n10 = dot(vec2(cos(a10), sin(a10)), f - vec2(1.0, 0.0));
    float n01 = dot(vec2(cos(a01), sin(a01)), f - vec2(0.0, 1.0));
    float n11 = dot(vec2(cos(a11), sin(a11)), f - vec2(1.0, 1.0));
    return mix(mix(n00, n10, u.x), mix(n01, n11, u.x), u.y);
  }
  /* how lit the brain is at q: three spots fire in turn, and the current spreads out from each as a ring, dimming
     as it goes */
  float firing(vec2 q) {
    float a = 0.0;
    for (int k = 0; k < 3; k++) {
      float beat = uTime * 0.35 + float(k) / 3.0;
      float s = floor(beat) * 3.0 + float(k);
      float ph = fract(beat);
      vec2 src = vec2(sin(s * 12.9) * 0.25, cos(s * 7.7) * 0.3);
      a += exp(-abs(length(q - src) - ph * 0.7) * 28.0) * pow(1.0 - ph, 1.5);
    }
    return a;
  }
  void main() {
    vec2 p = vPos;
    float ang = atan(p.y, p.x);
    float edge = length(p) / mix(hexR(ang), 0.92, 0.5);
    if (edge > 1.0) discard;
    float horizon = -0.12 + 0.03 * sin(uTime * 0.06 + uSeed);
    float far = horizon + 0.05 + 0.26 * (fbm(vec2(p.x * 1.4 + uSeed * 9.0 + uTime * 0.015, uSeed)) - 0.5);
    float near = horizon - 0.16 + 0.3 * (fbm(vec2(p.x * 2.1 - uSeed * 5.0, uSeed + 4.0)) - 0.5);
    float above = max(p.y - horizon, 0.0);
    float glow = exp(-above * 3.2) * (0.85 + 0.15 * sin(uTime * 0.35 + uSeed * 3.0));
    float sky = 0.04 + 0.45 * glow;
    float mist = fbm(vec2(p.x * 2.4 - uTime * 0.04 + uSeed, p.y * 7.0));
    sky += 0.16 * smoothstep(0.5, 0.85, mist) * glow;
    vec2 g = floor(p * 26.0);
    float h = hash(g + uSeed * 17.0);
    float star = step(0.955, h) * (0.45 + 0.55 * sin(uTime * (0.8 + h * 2.5) + h * 40.0));
    star *= smoothstep(0.28, 0.0, length(fract(p * 26.0) - 0.5)) * smoothstep(horizon + 0.1, horizon + 0.45, p.y);
    float a = sky + 0.6 * max(star, 0.0);
    /* the hills are dark against the lit sky: the far ridge a little lit by it, the near one almost black */
    float farHill = smoothstep(far + 0.01, far - 0.01, p.y);
    float nearHill = smoothstep(near + 0.01, near - 0.01, p.y);
    a = mix(a, 0.05 + 0.12 * glow, farHill);
    a = mix(a, 0.02, nearHill);
    /* on a light page the ink is dark, so the land is drawn the other way round: a clear sky, the hills inked in */
    float inked = 0.06 * smoothstep(0.5, 0.85, mist) * glow + 0.16 * farHill + 0.18 * nearHill;
    a = mix(inked, a, uDark);
    float shown = 0.0;
    /* what the portal holds, shown in its land (uShow). 1, the Log: lines of a log falling from the top to the bottom,
       each a short stamp, then words of tiny characters, some lines longer than others; over the hills they dim */
    if (uShow > 0.5 && uShow < 1.5) {
      float rowH = 0.1;
      float y = (p.y + uTime * 0.09) / rowH;
      float row = floor(y);
      float fy = fract(y);
      float x = (p.x + 0.74) / 0.036;
      float ci = floor(x);
      float fx = fract(x);
      float rs = hash(vec2(row, uSeed * 7.0));
      float len = 12.0 + 28.0 * rs;
      float space = step(hash(vec2(ci, row + uSeed * 3.0)), 0.17) + step(abs(ci - 5.0), 0.5);
      vec2 cellDot = floor(vec2(fx * 2.0, (fy - 0.25) / 0.5 * 3.0));
      float lit = step(0.35, hash(cellDot + vec2(ci * 3.1, row * 5.7)));
      float cell = step(0.12, fx) * step(fx, 0.88) * step(0.25, fy) * step(fy, 0.75) * lit;
      float on = cell * (1.0 - min(space, 1.0)) * step(0.0, ci) * step(ci, len);
      float tone = (ci < 5.0 ? 0.55 : 1.0) * (0.55 + 0.45 * hash(vec2(row, 9.1)));
      float logs = on * tone * smoothstep(0.95, 0.4, abs(p.y)) * mix(1.0, 0.35, farHill);
      shown = logs;
    }
    /* 2, the harness: its loop, the hero's infinity (hero-core.css's .hero-loop), with the harness drawn in lines at
       its crossing, in the middle of the view: a faint
       figure of eight with three packets of energy running round it, a third of the way apart, a lap in about 14s as
       the hero's do, each a bright head trailing a fading path of the light it has left */
    if (uShow > 1.5 && uShow < 2.5) {
      vec2 c = vec2(0.0, 0.04);
      float w = 0.52;
      float head = uTime * 0.8;
      float best = 1e3;
      float bt = 0.0;
      vec2 prev = eight(0.0, c, w);
      for (int j = 1; j <= 64; j++) {
        float t1 = float(j) / 64.0 * 6.2831853;
        vec2 next = eight(t1, c, w);
        vec2 d = seg(p, prev, next);
        if (d.x < best) { best = d.x; bt = t1 - (1.0 - d.y) * 6.2831853 / 64.0; }
        prev = next;
      }
      float trail = 0.0;
      float halo = 0.0;
      for (int k = 0; k < 3; k++) {
        float hk = head + float(k) * 2.0943951;
        float behind = mod(hk - bt, 6.2831853);
        /* the hero's packet: a long dim tail, a shorter brighter middle, a short bright head */
        trail = max(trail, 0.25 * smoothstep(1.3, 1.0, behind) + 0.25 * smoothstep(0.75, 0.5, behind)
          + 0.45 * smoothstep(0.34, 0.2, behind) * smoothstep(0.0, 0.03, behind));
        halo += smoothstep(0.08, 0.0, length(p - eight(hk, c, w)));
      }
      float line = smoothstep(0.016, 0.004, best);
      float loopInk = line * (0.2 + 0.8 * trail) + 0.3 * halo;
      /* the harness at the loop's crossing, as the hero has it, drawn as a few plain lines: main, a circle the loop
         runs under, and its four arms on the diagonals, each ending in a hexagon foot */
      vec2 q = p - c;
      float hd = abs(length(q) - 0.065);
      for (int k = 0; k < 4; k++) {
        float a0 = 0.7853982 + float(k) * 1.5707963;
        vec2 dir = vec2(cos(a0), sin(a0));
        hd = min(hd, seg(q, dir * 0.065, dir * 0.19).x);
        vec2 f = q - dir * 0.215;
        hd = min(hd, abs(length(f) - 0.028 * hexR(atan(f.y, f.x))));
      }
      loopInk *= smoothstep(0.055, 0.07, length(q));
      shown = max(loopInk, 0.75 * smoothstep(0.012, 0.004, hd));
    }
    /* 3, the Brain: the hero's brain seen from above, drawn in lines as the harness's loop is: each hemisphere's edge
       a faint line with two packets of energy running round it, a bright head trailing a fading path, and inside the
       folds, faint, lit where the current spreading from a firing spot passes */
    if (uShow > 2.5) {
      vec2 q = p - vec2(0.0, 0.04);
      float side = q.x < 0.0 ? -1.0 : 1.0;
      /* the hemisphere's edge: its outer curve, then back along the split; u, 0..1 round it */
      float best = 1e3;
      float bu = 0.0;
      vec2 prev = brainRim(0.0, side);
      for (int j = 1; j <= 48; j++) {
        vec2 next = brainRim(float(j) / 48.0, side);
        vec2 d = seg(q, prev, next);
        if (d.x < best) { best = d.x; bu = (float(j) - 1.0 + d.y) / 56.0; }
        prev = next;
      }
      vec2 d = seg(q, prev, brainRim(0.0, side));
      if (d.x < best) { best = d.x; bu = (48.0 + 8.0 * d.y) / 56.0; }
      float trail = 0.0;
      for (int k = 0; k < 2; k++) {
        float head = fract(uTime * 0.12 + float(k) * 0.5 + (side > 0.0 ? 0.25 : 0.0));
        float behind = fract(head - bu);
        trail = max(trail, 0.25 * smoothstep(0.2, 0.15, behind) + 0.25 * smoothstep(0.11, 0.07, behind)
          + 0.45 * smoothstep(0.05, 0.03, behind) * smoothstep(0.0, 0.005, behind));
      }
      float rim = smoothstep(0.016, 0.004, best) * (0.2 + 0.8 * trail);
      /* the folds: where the warped noise crosses zero, drawn an even width whatever its slope */
      vec2 warp = vec2(fbm(q * 3.0 + vec2(1.3, 0.0)), fbm(q * 3.0 + vec2(0.0, 5.1))) - 0.5;
      vec2 at = vec2(q.x * 13.0, q.y * 10.0) + warp * 2.5;
      float f = gnoise(at);
      vec2 grad = vec2(gnoise(at + vec2(0.0195, 0.0)) - f, gnoise(at + vec2(0.0, 0.015)) - f) / 0.0015;
      float fold = smoothstep(0.011, 0.003, abs(f) / (length(grad) + 1e-4)) * inBrain(q);
      shown = max(rim, fold * (0.22 + 1.1 * firing(q)));
    }
    /* the Brain's fine lines are inked a little harder on a light page, where the hills behind would drown them */
    float weight = uShow > 2.5 ? mix(0.6, 0.55, uDark) : mix(0.22, 0.55, uDark);
    a += shown * smoothstep(0.95, 0.5, edge) * weight;
    a *= 1.0 - smoothstep(0.62, 1.0, edge);
    gl_FragColor = vec4(uInk, clamp(a * uOpen * uAlpha, 0.0, 1.0));
  }`

/* the energy: STRANDS strands of points from main (y 0) to the ring's lowest point (y 1) */
const STRANDS = 3
const STRAND_POINTS = 900
const ENERGY_VS = `
  attribute float aS; attribute float aStrand; attribute float aSeed;
  uniform float uTime; uniform float uDpr; uniform float uGrow; uniform float uPx; uniform float uDrain;
  uniform float uHead; uniform float uHeadStagger;
  varying float vA;
  void main() {
    float s = aS;
    float ph = aStrand * 2.1;
    float amp = (0.18 + aStrand * 0.07) * (1.0 - s * 0.85);
    vec3 p = vec3(
      sin(s * 9.0 + uTime * 1.6 + ph) * amp + sin(s * 23.0 - uTime * 2.4 + ph * 2.0) * amp * 0.35,
      s,
      cos(s * 7.0 + uTime * 1.3 + ph) * amp * 0.8);
    p.xz += (vec2(fract(aSeed * 7.0), fract(aSeed * 13.0)) - 0.5) * 0.02;
    float pulse = pow(max(0.0, sin((s * 5.0 - uTime * 1.1 + ph) * 3.1416)), 10.0);
    float reach = 1.0 - smoothstep(uGrow - 0.06, uGrow, s);
    /* drawn up into the ring: its lower end rises to the top, and it is gone */
    reach *= mix(1.0, smoothstep(uDrain - 0.06, uDrain, s), step(0.0001, uDrain));
    /* its start fades in over uHead of its length, so a strand that begins in open space comes out of nothing; with a
       stagger (uHeadStagger, of its length) each strand comes in that much further down than the one before, so one
       thread appears first and the others join it */
    float head = aStrand * uHeadStagger;
    vA = (0.22 + 0.78 * pulse) * reach * smoothstep(head, head + uHead, s) * (1.0 - aStrand * 0.25);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uDpr * (1.4 + pulse * 1.2) * clamp(uPx / -mv.z, 0.6, 3.0);
    gl_Position = projectionMatrix * mv;
  }`
const ENERGY_FS = `
  uniform vec3 uFire; uniform float uAlpha;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(uFire, clamp(vA * uAlpha * (1.0 - smoothstep(0.2, 0.5, d)), 0.0, 1.0));
  }`

/* a pulse up the ring every PULSE_EVERY seconds, PULSE_DUR long; the sparks' speeds round it (radians a second) */
const PULSE_EVERY = 3
const PULSE_DUR = 1.4
const SPARK_SPEED = [0.6, -0.45, 0.8, -0.7]

/* fromTop: the energy arrives at the ring's top corner (it comes down from above) and the ring forms from there.
   variant: 0 is the hero's own ring; any other number gives a ring of its own — its clumps, tunnel arms and strands
   drawn from other seeds, its life shifted in time, turning its own way at its own pace — so rings side by side never
   move alike. tunnelPace: how fast the tunnel flows and turns, against the hero's (1). membrane: a sheet of liquid
   light across the open portal (MEMBRANE_FS), the door itself, doorAlpha times as dense. deep: the tunnel runs on into
   the distance (TUNNEL_VS); water: its walls soften and ripple like a liquid; sparkle: how
   strongly its few lit points glow in the accent, against the hero's (1); accent the same for the ring's sparks and
   pulse. veil: how strongly the ring's points show, against the hero's (1); tunnelVeil the same for
   the tunnel's, and tunnelShare how many of them are drawn. ribs: the share of the tunnel's points gathered into
   rings across it; vista: a land at its end (VISTA_FS); show: what that land shows of the product behind it — 1 a log's lines
   falling, 2 the harness's loop round its harness, 3 the Brain's folds lit by firing (0 nothing). */
export function buildIntelligence(
  THREE,
  {
    fromTop = false,
    variant = 0,
    tunnelPace = 1,
    membrane = false,
    deep = false,
    water = false,
    sparkle = 1,
    accent = 1,
    veil = 1,
    tunnelVeil = veil,
    tunnelShare = 1,
    doorAlpha = 1,
    ribs = 0,
    vista = false,
    show = 0
  } = {}
) {
  const vr = mulberry32(1000 + variant * 7919)
  const shift = variant ? vr() * 40 : 0
  const spin = variant ? (vr() < 0.5 ? -1 : 1) * (0.6 + vr() * 0.9) : 1
  const palette = () => ({
    dark: isDark(),
    ink: new THREE.Color().setHex(tokenHex('--foreground'), THREE.SRGBColorSpace),
    fire: new THREE.Color().setHex(tokenHex('--ring'), THREE.SRGBColorSpace)
  })
  let pal = palette()

  const r = ringPoints(11 + variant * 101)
  const rg = new THREE.BufferGeometry()
  rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RING_POINTS * 3), 3))
  rg.setAttribute('aTheta', new THREE.Float32BufferAttribute(r.theta, 1))
  rg.setAttribute('aRad', new THREE.Float32BufferAttribute(r.rad, 1))
  rg.setAttribute('aZ', new THREE.Float32BufferAttribute(r.depth, 1))
  rg.setAttribute('aSeed', new THREE.Float32BufferAttribute(r.seeds, 1))
  rg.setAttribute('aEven', new THREE.Float32BufferAttribute(r.even, 1))
  rg.setAttribute('aTight', new THREE.Float32BufferAttribute(r.tight, 1))
  const ringMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uForm: { value: 0 },
      uMark: { value: 0 },
      uFrom: { value: fromTop ? 1 : -1 },
      uScatter: { value: 0 },
      uFollow: { value: 0 },
      uSpin: { value: spin },
      uAccent: { value: accent },
      uPx: { value: 6 },
      uPulse: { value: 0 },
      uPulseOn: { value: 0 },
      uSparks: { value: Array.from({ length: SPARKS }, () => new THREE.Vector2()) },
      uInk: { value: pal.ink.clone() },
      uFire: { value: pal.fire.clone() },
      uAlpha: { value: 1 }
    },
    vertexShader: RING_VS,
    fragmentShader: RING_FS,
    transparent: true,
    depthWrite: false
  })
  const ringPts = new THREE.Points(rg, ringMat)
  ringPts.frustumCulled = false
  ringPts.name = 'intelligence-ring'
  const ring = new THREE.Group()
  ring.add(ringPts)

  const m = markPoints()
  const mg = new THREE.BufferGeometry()
  mg.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3))
  mg.setAttribute('aPart', new THREE.Float32BufferAttribute(m.part, 1))
  mg.setAttribute('aSeed', new THREE.Float32BufferAttribute(m.seeds, 1))
  const markMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uMark: { value: 0 },
      uScatter: { value: 0 },
      uFollow: { value: 0 },
      uPx: { value: 6 },
      uInk: { value: pal.ink.clone() },
      uFire: { value: pal.fire.clone() },
      uAlpha: { value: 1 }
    },
    vertexShader: MARK_VS,
    fragmentShader: MARK_FS,
    transparent: true,
    depthWrite: false
  })
  const markPts = new THREE.Points(mg, markMat)
  markPts.frustumCulled = false
  markPts.name = 'intelligence-mark'
  /* a child of the ring's points, so it sways with the outline */
  ringPts.add(markPts)
  /* after the fabric's sheet (field-3d.js), which paints the background colour and would veil the lower half */
  ringPts.renderOrder = 10
  markPts.renderOrder = 10

  const tg = new THREE.BufferGeometry()
  const tA = new Float32Array(TUNNEL_POINTS)
  const tZ = new Float32Array(TUNNEL_POINTS)
  const tSeed = new Float32Array(TUNNEL_POINTS)
  const trnd = mulberry32(17 + variant * 131)
  for (let i = 0; i < TUNNEL_POINTS; i++) {
    /* gathered into arms, which the tunnel's twist turns into spirals */
    const g = Math.sqrt(-2 * Math.log(1 - trnd())) * Math.cos(2 * Math.PI * trnd())
    tA[i] = (Math.floor(trnd() * TUNNEL_ARMS) * 2 * Math.PI) / TUNNEL_ARMS + g * 0.13
    tZ[i] = trnd() * TUNNEL_DEPTH
    tSeed[i] = trnd()
  }
  tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TUNNEL_POINTS * 3), 3))
  tg.setAttribute('aA', new THREE.BufferAttribute(tA, 1))
  tg.setAttribute('aZ0', new THREE.BufferAttribute(tZ, 1))
  tg.setAttribute('aSeed', new THREE.BufferAttribute(tSeed, 1))
  const tunnelMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uOpen: { value: 0 },
      uPx: { value: 6 },
      uDeep: { value: deep ? 1 : 0 },
      uWater: { value: water ? 1 : 0 },
      uSparkle: { value: sparkle },
      uRibs: { value: ribs },
      uEnd: { value: vista ? VISTA_AT : 1 },
      uDraw: { value: 2 },
      uInk: { value: pal.ink.clone() },
      uFire: { value: pal.fire.clone() },
      uAlpha: { value: 1 }
    },
    vertexShader: TUNNEL_VS,
    fragmentShader: RING_FS,
    transparent: true,
    depthWrite: false
  })
  /* the points are in no order, so drawing the first share of them thins the tunnel evenly */
  tg.setDrawRange(0, Math.round(TUNNEL_POINTS * tunnelShare))
  const tunnel = new THREE.Points(tg, tunnelMat)
  tunnel.frustumCulled = false
  tunnel.name = 'intelligence-tunnel'
  ring.add(tunnel)

  const membraneMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpen: { value: 0 },
      uAlpha: { value: 1 },
      uInk: { value: pal.ink.clone() },
      uFire: { value: pal.fire.clone() }
    },
    vertexShader: MEMBRANE_VS,
    fragmentShader: MEMBRANE_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  })
  const membraneGeo = new THREE.PlaneGeometry(2, 2)
  const door = new THREE.Mesh(membraneGeo, membraneMat)
  door.name = 'intelligence-door'
  /* drawn after the tunnel behind it, which shows through */
  door.renderOrder = 11
  door.visible = false
  if (membrane) ring.add(door)

  /* the land at the channel's end: where the deep channel's walls fade (VISTA_AT of its depth), as wide as it is there */
  const vistaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpen: { value: 0 },
      uAlpha: { value: 1 },
      uSeed: { value: variant * 1.37 },
      uDark: { value: pal.dark ? 1 : 0 },
      uShow: { value: show },
      uInk: { value: pal.ink.clone() }
    },
    vertexShader: MEMBRANE_VS,
    fragmentShader: VISTA_FS,
    transparent: true,
    depthWrite: false
  })
  const vistaGeo = new THREE.PlaneGeometry(2, 2)
  const land = new THREE.Mesh(vistaGeo, vistaMat)
  land.name = 'intelligence-vista'
  const vistaZ = TUNNEL_DEPTH * VISTA_AT
  land.position.z = -vistaZ
  land.scale.setScalar(0.9 * (1 - (deep ? 0.5 : 0.18) * VISTA_AT) * 1.02)
  land.visible = false
  if (vista) ring.add(land)

  const eg = new THREE.BufferGeometry()
  const n = STRANDS * STRAND_POINTS
  const eS = new Float32Array(n)
  const eStrand = new Float32Array(n)
  const eSeed = new Float32Array(n)
  const rnd = mulberry32(5 + variant * 151)
  for (let i = 0; i < n; i++) {
    eS[i] = rnd()
    eStrand[i] = Math.floor(i / STRAND_POINTS)
    eSeed[i] = rnd()
  }
  eg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  eg.setAttribute('aS', new THREE.BufferAttribute(eS, 1))
  eg.setAttribute('aStrand', new THREE.BufferAttribute(eStrand, 1))
  eg.setAttribute('aSeed', new THREE.BufferAttribute(eSeed, 1))
  const energyMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uGrow: { value: 0 },
      uDrain: { value: 0 },
      uHead: { value: 0.04 },
      uHeadStagger: { value: 0 },
      uPx: { value: 6 },
      uFire: { value: pal.fire.clone() },
      uAlpha: { value: 1 }
    },
    vertexShader: ENERGY_VS,
    fragmentShader: ENERGY_FS,
    transparent: true,
    depthWrite: false
  })
  const energyPts = new THREE.Points(eg, energyMat)
  energyPts.frustumCulled = false
  energyPts.name = 'intelligence-energy'
  energyPts.renderOrder = 10
  const energy = new THREE.Group()
  energy.add(energyPts)

  const blend = () => {
    for (const m of [ringMat, energyMat, tunnelMat, markMat, membraneMat, vistaMat]) {
      m.blending = pal.dark ? THREE.AdditiveBlending : THREE.NormalBlending
      m.needsUpdate = true
    }
    ringMat.uniforms.uAlpha.value = (pal.dark ? 0.9 : 0.8) * veil
    tunnelMat.uniforms.uAlpha.value = (pal.dark ? 1 : 0.9) * tunnelVeil
    markMat.uniforms.uAlpha.value = pal.dark ? 0.95 : 0.9
    membraneMat.uniforms.uAlpha.value = (pal.dark ? 1 : 0.7) * doorAlpha
    vistaMat.uniforms.uAlpha.value = pal.dark ? 1 : 0.8
    vistaMat.uniforms.uDark.value = pal.dark ? 1 : 0
    energyMat.uniforms.uAlpha.value = pal.dark ? 1 : 0.85
  }
  blend()

  return {
    ring,
    energy,
    /* t: seconds; grow: how far up the energy has reached (0..1); form: how far the ring has formed (0..1); px: the
       distance (world) at which a point is drawn at its base size; drain: how far the energy has been drawn up into
       the ring, its lower end rising (0 none, past 1 gone); lit: how strongly the ring's thinking shows, its pulse
       and its sparks (0..1); scatter: how far the ring and the mark have dissolved into the sky, point by point (0..1); follow: how far the page has scrolled on, in screens, which the scattered points sink by */
    /* open drives the whole inside at once; a page that wants it to build instead passes its three parts: sheet (the
       door's liquid light across the mouth), depth (how far back from the mouth the tunnel has come, 0 to 1) and land
       (the land at its end), each 0 to 1 */
    update({
      t: t0,
      grow,
      form,
      open = 0,
      sheet = open,
      depth = 1,
      land: landOpen = open,
      mark = 0,
      px,
      drain = 0,
      lit = 1,
      scatter = 0,
      follow = 0
    }) {
      const t = t0 + shift
      const u = ringMat.uniforms
      u.uTime.value = t
      u.uForm.value = form
      u.uMark.value = mark
      u.uScatter.value = scatter
      u.uFollow.value = follow
      const mu = markMat.uniforms
      mu.uTime.value = t
      mu.uMark.value = mark
      mu.uScatter.value = scatter
      mu.uFollow.value = follow
      mu.uPx.value = px
      markPts.visible = mark > 0
      u.uPx.value = px
      const k = Math.floor(t / PULSE_EVERY)
      const local = (t - k * PULSE_EVERY) / PULSE_DUR
      u.uPulse.value = Math.min(1, local)
      u.uPulseOn.value = form >= 1 && local < 1 ? lit * Math.sin(Math.min(1, local) * Math.PI) : 0
      for (const [i, s] of u.uSparks.value.entries())
        s.set(i * 1.7 + t * SPARK_SPEED[i], lit * form * (0.35 + 0.35 * Math.sin(t * 0.7 + i * 2.1)))
      const tu = tunnelMat.uniforms
      tu.uTime.value = t * tunnelPace
      tu.uOpen.value = open
      tu.uDraw.value = depth >= 1 ? 2 : depth * 1.18
      tu.uPx.value = px
      tunnel.visible = open > 0 && depth > 0
      membraneMat.uniforms.uTime.value = t * tunnelPace
      membraneMat.uniforms.uOpen.value = sheet
      door.visible = membrane && sheet > 0
      vistaMat.uniforms.uTime.value = t * tunnelPace
      vistaMat.uniforms.uOpen.value = landOpen
      land.visible = vista && landOpen > 0
      const e = energyMat.uniforms
      e.uTime.value = t
      e.uGrow.value = grow
      e.uDrain.value = drain
      e.uPx.value = px
      ring.visible = form > 0
      energy.visible = grow > 0 && drain < 1.06
    },
    /* turn the ring's points a little round the upright, the tunnel staying on its axis */
    sway(angle) {
      ringPts.rotation.y = angle
    },
    setPixelRatio(dpr) {
      ringMat.uniforms.uDpr.value = dpr
      energyMat.uniforms.uDpr.value = dpr
      markMat.uniforms.uDpr.value = dpr
      tunnelMat.uniforms.uDpr.value = dpr
    },
    retheme() {
      pal = palette()
      ringMat.uniforms.uInk.value.copy(pal.ink)
      ringMat.uniforms.uFire.value.copy(pal.fire)
      tunnelMat.uniforms.uInk.value.copy(pal.ink)
      tunnelMat.uniforms.uFire.value.copy(pal.fire)
      membraneMat.uniforms.uInk.value.copy(pal.ink)
      membraneMat.uniforms.uFire.value.copy(pal.fire)
      vistaMat.uniforms.uInk.value.copy(pal.ink)
      energyMat.uniforms.uFire.value.copy(pal.fire)
      markMat.uniforms.uInk.value.copy(pal.ink)
      markMat.uniforms.uFire.value.copy(pal.fire)
      blend()
    },
    dispose() {
      rg.dispose()
      mg.dispose()
      markMat.dispose()
      tg.dispose()
      membraneGeo.dispose()
      membraneMat.dispose()
      vistaGeo.dispose()
      vistaMat.dispose()
      tunnelMat.dispose()
      eg.dispose()
      ringMat.dispose()
      energyMat.dispose()
    }
  }
}
