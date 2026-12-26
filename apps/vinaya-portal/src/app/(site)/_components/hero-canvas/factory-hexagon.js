/* the factory opening's object (factory-scene.js), a low hexagonal unit of the site's own metal: a face with
   a groove inside its edge, a broken edge, and a side wall with two seams and its vents. A display of
   its own shape opens in the face while there is something to show, and closes to plain metal; round openings
   come in its middle for what stands on it (factory-parts.js). Worked out per pixel, so it is as fine at any size. It is measured in the stage's own pixels from
   the middle of its face: x right, z down the face, y up out of it. Colours are the theme's, handed in as uniforms. */
import * as THREE from 'three'
import { HEXAGON_GLSL } from '../hero-spec/hexagon'
import { CORNER, FIRE, LIGHT_FROM, MACHINE, METAL, OWN } from '../hero-spec/metal'
import { PARTS, PIPES } from './factory-parts'

const APOTHEM = MACHINE.w / 2
const ROUND = Math.round(CORNER * MACHINE.w)
const BROKEN = METAL.edge.width // the broken edge between the face and the wall
const f = (n) => n.toFixed(4)
/* the shared numbers (hero-spec/metal.ts) as this shader writes them: a pair by the page's scheme, a place, and how far
   along the way the light comes from something looks */
const by = ([onDark, onLight]) => `mix(${f(onLight)}, ${f(onDark)}, uDark)`
const at2 = (x, y, digits = 4) => `vec2(${x.toFixed(digits)}, ${y.toFixed(digits)})`
const TOWARDS = at2(...LIGHT_FROM)
const AWAY = at2(-LIGHT_FROM[0], -LIGHT_FROM[1])
const { light: SOFT, groove: GROOVE } = METAL
const { wash: WASH, rim: RIM } = FIRE
const { edge: EDGE } = METAL
const { grain: GRAIN } = OWN

/** The unit's surface: the face, the broken edge round it and the wall, each knowing which it is (aPart 0, 1, 2), which
 * way it looks across the plan (aOut) and how far along its side it is from that side's middle (aAlong). */
export function buildUnit() {
  const at = []
  const out = []
  const along = []
  const part = []
  const index = []
  const ring = []
  const CURVE = 10
  for (let i = 0; i < 6; i++) {
    const turn = (i * Math.PI) / 3
    for (let k = 0; k <= CURVE; k++) {
      /* round the corner between side i and the next, its middle ROUND in from both */
      const a = turn + (k / CURVE) * (Math.PI / 3)
      const c = turn + Math.PI / 6
      const reach = (APOTHEM - ROUND) / Math.cos(Math.PI / 6)
      const side = k < CURVE / 2 ? 0 : -1
      const half = reach * Math.sin(Math.PI / 6)
      const arc = ROUND * (side === 0 ? a - turn : a - turn - Math.PI / 3)
      ring.push({
        n: [Math.cos(a), Math.sin(a)],
        c: [reach * Math.cos(c), reach * Math.sin(c)],
        u: side === 0 ? half + arc : -half + arc
      })
    }
  }
  const put = (p, inset, y, kind, u = p.u) => {
    at.push(p.c[0] + p.n[0] * (ROUND - inset), y, p.c[1] + p.n[1] * (ROUND - inset))
    out.push(...p.n)
    along.push(u)
    part.push(kind)
    return part.length - 1
  }
  const mid = put({ n: [0, 0], c: [0, 0], u: 0 }, ROUND, 0, 0)
  const rims = ring.map((p) => put(p, BROKEN, 0, 0))
  for (const [i, a] of rims.entries()) index.push(mid, rims[(i + 1) % rims.length], a)
  const band = (kind, [in0, y0], [in1, y1]) => {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]
      /* the distance along a side runs through zero at its middle, so a side's two ends never share a point */
      const flat = p.u > 0 && q.u < 0 && i % (CURVE + 1) === CURVE / 2 - 1
      const [a, b] = [put(p, in0, y0, kind), put(q, in0, y0, kind, flat ? p.u : q.u)]
      const [c, d] = [put(p, in1, y1, kind), put(q, in1, y1, kind, flat ? p.u : q.u)]
      index.push(a, b, c, b, d, c)
    })
  }
  band(1, [BROKEN, 0], [0, -BROKEN])
  band(2, [0, -BROKEN], [0, -MACHINE.deep])
  const geo = new THREE.BufferGeometry()
  const attribute = (name, list, size) =>
    geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(list), size))
  attribute('position', at, 3)
  attribute('aOut', out, 2)
  attribute('aAlong', along, 1)
  attribute('aPart', part, 1)
  geo.setIndex(index)
  return geo
}

export const HEX_VS = `
  attribute vec2 aOut; attribute float aAlong; attribute float aPart;
  varying vec3 vAt; varying vec2 vOut; varying float vAlong; varying float vPart;
  void main() {
    vAt = position; vOut = aOut; vAlong = aAlong; vPart = aPart;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`
export const HEX_FS = `
  uniform vec3 uMetal; uniform vec3 uInk; uniform vec3 uFire; uniform vec3 uPale;
  uniform vec3 uCard; uniform vec3 uGlass; uniform vec3 uGlassLow; uniform vec3 uSpill; uniform vec3 uShade;
  uniform sampler2D uGrain; uniform vec2 uSheet; uniform float uSoft;
  varying vec3 vAt; varying vec2 vOut; varying float vAlong; varying float vPart;
  uniform float uDark; uniform float uIn; uniform vec2 uFloor; uniform float uHead; uniform float uTail; uniform float uScreen; uniform float uOpen; uniform float uRing; uniform float uBurn;
  uniform vec4 uPort[${PARTS.length}]; uniform vec2 uPortUp[${PARTS.length}]; uniform float uPiped[${PIPES.length}]; uniform vec3 uEye;
  float rnd(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
  /* light of the fire's colour: added on a dark page, stained into a light one */
  vec3 fired(vec3 c, float a) { return mix(mix(c, uFire, clamp(a * 0.8, 0.0, 1.0)), c + uFire * a, uDark); }
${HEXAGON_GLSL}
  float box(vec2 p, vec2 half_, float r) {
    vec2 q = abs(p) - half_ + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  /* what share of a pixel a line covers, and a shape; both go quiet, never jagged, as they get finer than a pixel */
  float line(float d, float w, float aa) { return clamp((w + 0.5 * aa - abs(d)) / aa, 0.0, 1.0) * min(1.0, 2.0 * w / aa); }
  float fill(float d, float aa) { return clamp(0.5 - d / aa, 0.0, 1.0); }
  vec3 shaded(vec3 c, float a) { return mix(c, uShade, a * ${by(METAL.shadeStrength)}); }
  vec3 lipped(vec3 c, float a) { return mix(c, mix(uCard, uInk, uDark), clamp(a * ${by(GROOVE.lipStrength)}, 0.0, 1.0)); }
  /* how far round the groove a point is, 0 to 1 clockwise from the top, at one speed along its sides */
  float around(vec2 p) {
    float turn = fract(atan(p.x, -p.y) / 6.2831853 + 1.0) * 6.0;
    float side = floor(turn);
    return (side + 0.5 + 0.5 * tan((turn - side - 0.5) * 1.0471976) / 0.5773503) / 6.0;
  }

  /* the current's light, as strong as it is thrown at a point round the unit */
  float thrownAt(float at) {
    float ahead = fract(uHead + ${f(FIRE.lead)} - at);
    float thrown = smoothstep(0.0, 0.07, ahead) * pow(clamp(1.0 - (ahead - 0.07) / max(uTail, 0.001), 0.0, 1.0), 1.25) * step(0.0005, uTail);
    return mix(thrown * min(1.0, uTail * 7.0), 0.62, uRing) * uBurn;
  }
  /* the broken edge, and the wall under it: w is how far along its side a point is and how far down */
  vec3 wall(vec2 q, vec2 w, vec2 wx, vec2 wy) {
    vec2 uv = (w + vec2(700.0 + 311.0 * vOut.x, 420.0 + 97.0 * vOut.y)) / uSheet;
    vec4 t = textureGrad(uGrain, uv, wx / uSheet, wy / uSheet);
    vec3 c = t.rgb + uMetal * (1.0 - t.a);
    vec3 light = mix(uCard, uInk, uDark);
    float a = 0.5 * (length(wx) + length(wy));
    float glow = thrownAt(around(q));
    float deep = clamp(w.y / ${f(MACHINE.deep)}, 0.0, 1.0);
    if (vPart < 1.5) {
      /* the edge takes the most light, on the side the light comes from and a little all round */
      float lit = max(dot(vOut, ${TOWARDS}), 0.0);
      c = mix(c, light, ${f(EDGE.round)} + ${f(EDGE.towards)} * lit + ${f(EDGE.near)} * max(vOut.y, 0.0));
      return fired(c, glow * ${f(FIRE.edge)});
    }
    float lit = clamp(dot(vOut, vec2(-0.774, 0.633)), 0.0, 1.0);
    c = shaded(c, mix(0.44, 0.12, lit));
    c = mix(c, light, 0.13 * lit * (1.0 - deep));
    c = shaded(c, 0.6 * smoothstep(0.35, 1.0, deep));
    c = fired(c, glow * exp(-w.y / 9.0) * 0.34);
    /* two seams: the lid's, and the base's */
    for (int i = 0; i < 2; i++) {
      float s = w.y - (i == 0 ? 18.0 : 74.0);
      c = lipped(c, line(s - 1.5, 0.45, a) * 0.2 * (0.35 + 0.65 * lit));
      c = shaded(c, line(s, 0.95, a) * 0.9);
    }
    /* the vents between them, in the middle of each side */
    float n = clamp(floor(w.x / 9.0 + 0.5), -7.0, 7.0);
    vec2 slot = vec2(w.x - n * 9.0, w.y - 46.0);
    float vent = box(slot, vec2(1.8, 13.0), 1.8);
    c = lipped(c, line(box(slot - vec2(0.5, 0.7), vec2(1.8, 13.0), 1.8), 0.5, a) * 0.22 * (0.35 + 0.65 * lit));
    vec3 hollow = fired(uShade, 0.2 * uScreen * smoothstep(-13.0, 13.0, slot.y));
    return mix(c, hollow, fill(vent, a) * 0.94);
  }

  /* the soft shadow a pipe throws on the face under it, as far as it has grown: thrown further the higher it runs */
  float under(vec2 q, vec2 a, vec2 b, float high, float r) {
    vec2 off = ${AWAY} * high * 0.36;
    vec2 p = q - a - off; vec2 d = b - a;
    float away = length(p - d * clamp(dot(p, d) / dot(d, d), 0.0, 1.0));
    return 1.0 - smoothstep(r * 0.4, r + 3.0 + high * 0.14, away);
  }
  /* the openings: each its place, its radius and how far it has opened; how far its part is up out of it, and how hot */
  vec3 ports(vec3 c, vec2 q, float ai) {
${PIPES.map(({ r, way }, i) => {
  const [a, b] = way.slice(-2)
  const on = ([x, , z]) => `vec2(${f(x)}, ${f(z)})`
  return `    c = shaded(c, uPiped[${i}] * ${f(0.42 - a[1] * 0.002)} * under(q, ${on(a)}, ${on(b)}, ${f(a[1])}, ${f(r)}));`
}).join('\n')}
    for (int i = 0; i < ${PARTS.length}; i++) {
      float open = uPort[i].w; float tall = uPortUp[i].x; float heat = uPortUp[i].y;
      if (open < 0.001) continue;
      float r = uPort[i].z * open;
      vec2 p = q - uPort[i].xy; float l = length(p); vec2 n = p / max(l, 0.001);
      if (tall > 0.0) {
        /* the part's own soft shadow, away from the light */
        vec2 d = ${AWAY}; float len = min(tall * 0.42, 60.0);
        float t = clamp(dot(p, d) / len, 0.0, 1.0);
        c = shaded(c, (1.0 - smoothstep(r * 0.5, r * (1.2 + t * 0.9), length(p - d * t * len))) * (1.0 - t) * 0.5);
        c = shaded(c, 0.5 * exp(-max(l - r, 0.0) / 4.0));
      }
      /* a little of the warmth inside on the metal round it */
      c = fired(c, heat * open * exp(-max(l - r - 1.0, 0.0) / 6.0) * 0.3);
      float lit = dot(n, ${TOWARDS});
      c = lipped(c, line(l - r - 1.0, 0.45, ai) * 0.3 * max(0.2 - lit, 0.0) * open);
      /* down the bore, as deep as the view sees */
      vec3 ray = normalize(vec3(q.x, 0.0, q.y) - uEye); vec2 dv = ray.xz;
      float A = dot(dv, dv); float B = dot(p, dv); float C = l * l - r * r;
      float t = (-B + sqrt(max(B * B - A * C, 0.0))) / max(A, 1e-4);
      float deep = -ray.y * t; float floor_ = uPort[i].z * 1.35;
      vec3 bore = fired(uShade, heat * (0.12 + 0.6 * pow(clamp(deep / floor_, 0.0, 1.0), 1.1)));
      c = mix(c, bore, fill(l - r, ai));
      c = shaded(c, line(l - r, 0.55, ai) * 0.9);
    }
    return c;
  }

  void main() {
    vec2 q = vAt.xz;
    vec2 gx = dFdx(q); vec2 gy = dFdy(q);
    vec2 w = vec2(vAlong, -vAt.y);
    vec2 wx = dFdx(w); vec2 wy = dFdy(w);
    if (vPart > 0.5) {
      gl_FragColor = vec4(wall(q, w, wx, wy) + (rnd(gl_FragCoord.xy) - 0.5) * 1.8 / 255.0, uIn * smoothstep(uFloor.x, uFloor.y, gl_FragCoord.y));
      return;
    }
    float ai = 0.5 * (length(gx) + length(gy));
    float aa = ai;
    float edge = hexagon(q, ${f(APOTHEM - BROKEN)}, ${f(ROUND - BROKEN)});
    {
      vec2 k = abs(q);
      float slant = dot(k, vec2(0.5, 0.8660254));
      vec2 n = k.x > slant ? vec2(sign(q.x), 0.0) : vec2(sign(q.x) * 0.5, sign(q.y) * 0.8660254);
      float groove = hexagon(q, ${f(APOTHEM - GROOVE.inset)}, ${f(GROOVE.corner)});
      float lit = max(dot(n, ${TOWARDS}), 0.0);
      /* the sheet it is cut from */
      vec2 uv = (q + ${at2(GRAIN.landing.x, GRAIN.landing.y)}) / uSheet;
      vec4 t = textureGrad(uGrain, uv, gx / uSheet, gy / uSheet);
      float grain = t.r - t.a * ${f(WASH.middle)};
      vec3 metal = uMetal;
      metal = t.rgb + metal * (1.0 - t.a);
      /* one soft light from the top left */
      float soft = 1.0 - smoothstep(0.0, ${f(SOFT.end)}, length((q - ${at2(SOFT.x * MACHINE.w, SOFT.y * MACHINE.h, 1)}) / ${at2(Math.round(SOFT.rx * MACHINE.w), Math.round(SOFT.ry * MACHINE.h))}));
      metal = mix(metal, mix(uCard, uInk, uDark), soft * uSoft * ${by(SOFT.strength)});
      vec3 c = metal;

      /* the current in the groove: a bright head, a long tail dying away behind it, and its light on the metal */
      float at = around(q);
      float behind = fract(uHead - at);
      float tail = mix(clamp(1.0 - behind / max(uTail, 0.001), 0.0, 1.0) * step(0.0005, uTail), 0.72, uRing) * uBurn;
      float thrown = thrownAt(at);
      float inside = fill(groove, ai);

      /* the display's own light on the metal round it */
      const float GLASS = ${f(MACHINE.screen.w / 2)};
      const float HALF = ${f(MACHINE.screen.h / 2)};
      /* it opens from the middle of the face out to its own size, and the metal comes back over it from its edge in: always
         the machine's own shape, and nothing of it is left once it is closed */
      float wide = GLASS * uOpen;
      float glass = hexagon(q, wide, min(9.0, wide));
      float there = smoothstep(0.0, 0.1, uOpen);
      {
        float spill = 1.0 / (1.0 + exp((glass - 9.0) / 8.0)) * inside * uScreen * there;
        c = mix(c, 1.0 - (1.0 - c) * (1.0 - mix(uSpill, vec3(dot(uSpill, vec3(0.333))), 0.45) * 0.2 * spill), uDark);
        c = mix(c, uSpill, 0.1 * spill * (1.0 - uDark));
        float wash = exp(-groove * groove / ${f(WASH.wide)}) * ${f(WASH.wideStrength)} + exp(-groove * groove / ${f(WASH.near)}) * ${f(WASH.nearStrength)};
        float caught = clamp(0.5 + grain * ${f(WASH.grain)}, 0.0, 1.8);
        c = fired(c, thrown * wash * (${f(WASH.plain)} + ${f(WASH.caught)} * caught) * ${by(FIRE.strength)});
        c = fired(c, thrown * exp(-abs(groove) / ${f(RIM.reach)}) * ${f(RIM.strength)});
      }

      /* the broken edge, and the groove: its floor, and the lip that takes the light */
      c = lipped(c, line(edge + ${EDGE.line}, ${EDGE.line}, aa) * (${EDGE.lineRound} + ${EDGE.lineTowards} * lit));
      float cut = line(groove, ${f(GROOVE.width / 2)}, aa);
      float lip = line(hexagon(q - ${at2(GROOVE.lipX, GROOVE.lipY)}, ${f(APOTHEM - GROOVE.inset)}, ${f(GROOVE.corner)}), ${f(GROOVE.width / 2)}, aa);
      c = lipped(c, max(0.0, lip - cut) * ${f(GROOVE.lip)});
      c = shaded(c, cut * ${f(GROOVE.dark)});
      {
        vec3 heat = mix(uFire * ${by(FIRE.ember)}, mix(uFire, uPale, ${f(FIRE.hot)}), smoothstep(0.1, 0.65, tail));
        heat = mix(heat, uPale, 0.75 * smoothstep(0.7, 0.93, tail) + 0.25 * smoothstep(0.93, 1.0, tail));
        c = mix(c, heat, line(groove, ${f(FIRE.width / 2)}, aa) * smoothstep(0.0, 0.3, tail) * max(uRing, smoothstep(0.0, 0.007, behind)));

        /* the display: the metal's own edge broken round it, no frame laid on, and the glass, flush */
        if (uOpen > 0.0) {
          float high = clamp(q.y / (2.0 * HALF) + 0.5, 0.0, 1.0);
          float top = clamp(q.y / max(2.0 * HALF * uOpen, 0.001) + 0.5, 0.0, 1.0);
          float frame = hexagon(q, wide + 2.0, min(11.0, wide + 2.0));
          vec3 rim = mix(metal, mix(uCard, uInk, uDark), mix(0.06, 0.09, uDark) * (1.0 - smoothstep(0.0, 0.5, top)) + 0.02);
          c = mix(c, rim, fill(frame, ai) * there);
          c = shaded(c, fill(hexagon(q, wide + 0.6, min(9.6, wide + 0.6)), ai) * 0.55 * there);
          vec3 lamp = mix(uGlass, uGlassLow, high);
          lamp += uSpill * 0.07 * (1.0 - smoothstep(0.0, 1.0, length((q + vec2(0.0, 50.0)) / vec2(230.0, 230.0))));
          lamp += uSpill * 0.045 * exp(glass / 10.0);
          vec3 g = mix(uGlassLow * 0.6, lamp, uScreen);
          float slope = dot(q, vec2(0.8829, 0.4695)) / 420.0 + 0.5;
          float shine = mix(0.13, 0.055, smoothstep(0.0, 0.3, slope)) * step(slope, 0.3) + mix(0.055, 0.03, smoothstep(0.3, 0.43, slope)) * step(0.3, slope);
          float slant2 = length(vec2(dot(gx, vec2(0.8829, 0.4695)), dot(gy, vec2(0.8829, 0.4695)))) / 420.0;
          shine *= 1.0 - smoothstep(0.434, 0.434 + slant2 * 1.5, slope);
          g += (uSpill * 0.5 + 0.5) * shine * mix(0.45, 1.0, uScreen) * 0.8;
          g += (uSpill * 0.4 + 0.6) * line(glass + 0.5, 0.45, ai) * mix(0.05, 0.18, 1.0 - smoothstep(0.0, 0.06, top)) * mix(0.5, 1.0, uScreen);
          /* what the face throws on the glass as it comes over it */
          g = mix(g, uShade, exp(min(glass, 0.0) / 7.0) * 0.6 * (1.0 - smoothstep(0.9, 1.0, uOpen)));
          c = mix(c, g, fill(glass, ai) * there);
        }
      }
      c = ports(c, q, ai);

      gl_FragColor = vec4(c + (rnd(gl_FragCoord.xy) - 0.5) * 1.8 / 255.0, uIn * smoothstep(uFloor.x, uFloor.y, gl_FragCoord.y));
    }
  }`
