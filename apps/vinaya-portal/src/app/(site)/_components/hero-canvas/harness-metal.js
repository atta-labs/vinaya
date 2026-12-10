/* The harness as real metal: its plates lit by a neutral studio room (three's RoomEnvironment) instead of flat fills,
   worn (roughness varying over the surface at two scales, with fine streaks along the parts, laid in world space so it
   runs on across a part's faces), its drawn lines switched off and its ink marks faded. The metal's colour is a theme
   variable (tokenHex), so a theme's tint carries into the metal and, metal reflecting in its own colour, into its
   highlights; the room's light is neutral. Used by the portal test (hero-scene.js) and /test/harness. */
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { colorHex, tokenHex } from '@vinaya/ui'

/* the light harness's beige: the warm off-white mixed in oklch with a little over a quarter of the theme's amber (a
   light tan; mixing in linear light instead drifts to yellow or copper) */
export const BEIGE = { from: '--hero-secondary', to: '--chart-4', share: 28 }

/* The light scheme's finishes for the harness and main's ball, one picked by LIGHT_FINISH. A colour is a theme variable
   or a CSS color-mix in oklch of two ({ from, to, share }); `lit` is how much of the room's light the harness shows
   (0: its own colour only, at every angle) and `cap` holds that light to a multiple of its own colour (0: no cap). */
export const LIGHT_FINISHES = {
  /* near-black metal in the theme's ink */
  carbon: {
    harness: { colour: { from: '--foreground', to: '--muted-foreground', share: 50 }, lit: 1, cap: 0 },
    sphere: {
      colour: { from: '--foreground', to: '--muted-foreground', share: 15 },
      metal: 1,
      rough: 0.32,
      mark: '--background'
    }
  },
  /* matte, a step darker than the page */
  warmWhite: {
    harness: { colour: '--hero-muted', lit: 0, cap: 0 },
    sphere: { colour: '--hero-muted', metal: 0, rough: 1, mark: '--foreground' }
  },
  /* matte beige */
  beigeMatte: {
    harness: { colour: BEIGE, lit: 0, cap: 0 },
    sphere: { colour: BEIGE, metal: 0, rough: 1, mark: '--foreground' }
  },
  /* light neutral grey metal, its light held so a face turned up to the room's ceiling never turns white */
  greyMetal: {
    harness: { colour: { from: '--hero-muted', to: '--muted-foreground', share: 45 }, lit: 1, cap: 1.2 },
    sphere: {
      colour: { from: '--hero-muted', to: '--muted-foreground', share: 20 },
      metal: 1,
      rough: 0.45,
      mark: '--foreground'
    }
  }
}
/* the chosen light finish: 70% the matte warm white, 15% the matte beige, 15% the light grey metal, in colour (mixed
   in oklch) and in finish (how much of the room's light it shows, how metal the ball is) */
LIGHT_FINISHES.blend = {
  harness: {
    colour: {
      from: LIGHT_FINISHES.warmWhite.harness.colour,
      to: { from: LIGHT_FINISHES.beigeMatte.harness.colour, to: LIGHT_FINISHES.greyMetal.harness.colour, share: 50 },
      share: 30
    },
    lit: 0.15,
    cap: 1.2
  },
  sphere: {
    colour: {
      from: LIGHT_FINISHES.warmWhite.sphere.colour,
      to: { from: LIGHT_FINISHES.beigeMatte.sphere.colour, to: LIGHT_FINISHES.greyMetal.sphere.colour, share: 50 },
      share: 30
    },
    metal: 0.15,
    rough: 0.93,
    mark: '--foreground'
  }
}
/* graphite, the ink lifted toward the page, a step lighter than carbon */
LIGHT_FINISHES.graphite = {
  harness: { colour: { from: '--foreground', to: '--hero-muted', share: 35 }, lit: 0.3, cap: 1.2 },
  sphere: LIGHT_FINISHES.carbon.sphere
}
/* gunmetal, the ink and the page mixed in oklab so their hues cancel to a neutral graphite (oklch turns
   the violet ink and the warm page pink), lit by the room in full with its highlights held short of white */
LIGHT_FINISHES.gunmetal = {
  harness: { colour: { from: '--foreground', to: '--hero-muted', share: 40, space: 'oklab' }, lit: 1, cap: 2.4 },
  sphere: LIGHT_FINISHES.carbon.sphere
}
/* carbon fibre, the light default: near-black neutral twill under a clear coat (injectCarbon) */
LIGHT_FINISHES.fibre = {
  harness: { colour: { from: '--foreground', to: '--hero-muted', share: 16, space: 'oklab' }, lit: 1, cap: 1.8 },
  sphere: LIGHT_FINISHES.carbon.sphere,
  fibre: true
}
/* ink, carbon held off the room's light so it stays near black instead of turning slate */
LIGHT_FINISHES.ink = {
  harness: { colour: { from: '--foreground', to: '--muted-foreground', share: 25 }, lit: 0.25, cap: 1.2 },
  sphere: LIGHT_FINISHES.carbon.sphere
}
/* ?harness= picks another light finish to compare (any key of LIGHT_FINISHES: fibre, the default, blend, carbon,
   graphite, gunmetal, ink, greyMetal, warmWhite, beigeMatte); only the object's own keys count, so a name such as
   `constructor` falls back to the default */
const pickedFinish = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('harness')
export const LIGHT_FINISH = pickedFinish && Object.hasOwn(LIGHT_FINISHES, pickedFinish) ? pickedFinish : 'fibre'
export const lightFinish = () => LIGHT_FINISHES[LIGHT_FINISH]

export const METAL_LOOKS = {
  gunmetal: { token: '--hero-secondary', metalness: 0.95, roughness: 0.42, wear: 0.3, streak: 0.18 },
  blacksteel: { token: '--background', metalness: 1, roughness: 0.28, wear: 0.22, streak: 0.12 },
  /* volcanic glass: one dark tone, not lit by the room at all, so it never brightens or darkens by what the room
     happens to show it; the only light on it is a soft sheen that grows as a face is seen more at a slant, so the
     harness is at its darkest seen from above and catches a little more light, smoothly, the lower the view goes;
     the sheen stays on the steepest faces, like a glossy rim, so the stone stays near black.
     When dark its colour is near black yet stands off the page (the card), its sheen the ink. When light it takes the
     light finish (LIGHT_FINISHES): its colour, how much of the room's light it shows and how high that light may go.
     Barely worn. */
  obsidian: {
    /* dark: the card with a breath of the ink, so the stone seen from above reads as dark stone, not a hole */
    token: { dark: { from: '--hero-card', to: '--foreground', share: 9 }, light: lightFinish().harness.colour },
    cap: { dark: 0, light: lightFinish().harness.cap },
    metalness: 1,
    roughness: 0.2,
    wear: 0.06,
    streak: 0.04,
    sheen: {
      token: { dark: '--foreground', light: '--background' },
      lit: { dark: 0, light: lightFinish().harness.lit },
      base: 1,
      amount: 0.04,
      power: 3
    }
  }
}

const WEAR = `
  float wHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float wNoise(vec3 p) {
    vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(wHash(i), wHash(i + vec3(1, 0, 0)), f.x), mix(wHash(i + vec3(0, 1, 0)), wHash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(wHash(i + vec3(0, 0, 1)), wHash(i + vec3(1, 0, 1)), f.x), mix(wHash(i + vec3(0, 1, 1)), wHash(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }`

const lin = (hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace)
/* a colour as the page would mix it: CSS color-mix in oklch of two theme variables (their values in this scheme) */
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
/* a colour as CSS: a theme variable's value, or a mix of two colours, each of which may itself be a mix */
const colourCss = (colour) =>
  typeof colour === 'string'
    ? cssVar(colour)
    : `color-mix(in ${colour.space ?? 'oklch'}, ${colourCss(colour.from)}, ${colourCss(colour.to)} ${colour.share}%)`
/* a colour named by a look: a theme variable, or a mix of two ({ from, to, share }), mixes nesting */
export const lookHex = (colour) => (typeof colour === 'string' ? tokenHex(colour) : colorHex(colourCss(colour)))
/* a look's colour variable: one name, or one per colour scheme ({ dark, light }) */
const isDark = () => document.documentElement.dataset.theme === 'dark'
const lookToken = (token) => (typeof token === 'string' ? token : isDark() ? token.dark : token.light)
/* a look's colour in this scheme: its variable, leaning toward another where the look says so (`lean`) */
const lookColor = ({ token, lean }) => {
  const colour = lin(lookHex(lookToken(token)))
  const to = lean ? (isDark() ? lean.dark : lean.light) : null
  return to ? colour.lerp(lin(tokenHex(to.token)), to.share) : colour
}
/* a look's sheen colour, and how much the room lights it in this scheme (0 when it names none: the sheen alone) */
const sheenColor = (sheen) => lin(tokenHex(lookToken(sheen.token)))
const sheenLit = (sheen) => (sheen?.lit ? (isDark() ? sheen.lit.dark : sheen.lit.light) : 0)
/* how high the room's light on a look may go, as a multiple of its own colour, in this scheme (0: no cap) */
const lookCap = (cap) => (cap ? (isDark() ? cap.dark : cap.light) : 0)

/* Carbon fibre. A 2x2 twill of rounded tows laid in world space on whichever plane a face looks along
   (warp and weft alternate in a diagonal staircase), each tow's normal rolled across its width so the room's light
   catches the tows of one direction and not the other, fine fibres along each tow, and a clear coat over it all
   (the material's clearcoat, set where it is on). uCarbon 0 leaves the material as it was. */
const CARBON_VERT_HEAD = 'varying vec3 vCfPos;\nvarying vec3 vCfNrm;\n'
const CARBON_VERT_BODY =
  '  vCfPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vCfNrm = normalize(mat3(modelMatrix) * objectNormal);\n'
const CARBON_FRAG_HEAD = `varying vec3 vCfPos;
varying vec3 vCfNrm;
uniform float uCarbon;
uniform float uWeave;
float cfHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float cfNoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(cfHash(i), cfHash(i + vec3(1, 0, 0)), f.x), mix(cfHash(i + vec3(0, 1, 0)), cfHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(cfHash(i + vec3(0, 0, 1)), cfHash(i + vec3(1, 0, 1)), f.x), mix(cfHash(i + vec3(0, 1, 1)), cfHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
vec2 cfWeave(vec3 p, vec3 nW, out vec3 tilt) {
  vec3 a = abs(nW);
  vec2 q; vec3 ax; vec3 ay;
  if (a.x >= a.y && a.x >= a.z) { q = p.yz; ax = vec3(0.0, 1.0, 0.0); ay = vec3(0.0, 0.0, 1.0); }
  else if (a.y >= a.z) { q = p.xz; ax = vec3(1.0, 0.0, 0.0); ay = vec3(0.0, 0.0, 1.0); }
  else { q = p.xy; ax = vec3(1.0, 0.0, 0.0); ay = vec3(0.0, 1.0, 0.0); }
  q *= uWeave;
  /* band-limit: where a tow covers only a few pixels the weave would alias into jagged pixels, so it fades to its own
     average as it nears the pixel size (fwidth: how many tows one pixel spans) */
  vec2 dq = fwidth(q);
  float fade = 1.0 - smoothstep(0.12, 0.45, max(dq.x, dq.y));
  vec2 c = floor(q); vec2 f = fract(q);
  bool warp = mod(c.x + c.y, 4.0) < 2.0;
  float across = warp ? f.y : f.x;
  float along = warp ? f.x : f.y;
  /* rounded across its width; a tow floats on unbroken over its two cells (the twill), so nothing marks the cell */
  float prof = sin(3.14159 * across);
  /* fine fibres running along the tow: streaks across its width, long along it */
  float fib = 0.96 + 0.04 * cfNoise(vec3((warp ? q.x : q.y) * 1.5, (warp ? q.y : q.x) * 24.0, warp ? 0.0 : 5.0));
  tilt = (warp ? ay : ax) * cos(3.14159 * across) * 0.08 * fade;
  float tone = mix(0.86, 1.0, prof) * fib * (warp ? 1.0 : 0.93);
  return vec2(mix(0.93, tone, fade), mix(0.5, warp ? 0.48 : 0.53, fade));
}
`
const CARBON_ROUGH = `
  vec3 cfTilt = vec3(0.0);
  vec2 cf = cfWeave(vCfPos, normalize(vCfNrm), cfTilt);
  diffuseColor.rgb *= mix(1.0, cf.x, uCarbon);
  roughnessFactor = mix(roughnessFactor, cf.y, uCarbon);`
const CARBON_NORMAL = `
  normal = normalize(normal + uCarbon * (viewMatrix * vec4(cfTilt, 0.0)).xyz);`

/* add the carbon fibre to a standard or physical material's shader (uniforms: uCarbon, uWeave) */
export function injectCarbon(shader, uniforms) {
  shader.uniforms.uCarbon = uniforms.uCarbon
  shader.uniforms.uWeave = uniforms.uWeave
  shader.vertexShader = shader.vertexShader
    .replace('void main() {', `${CARBON_VERT_HEAD}void main() {`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${CARBON_VERT_BODY}`)
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', `${CARBON_FRAG_HEAD}void main() {`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${CARBON_ROUGH}`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${CARBON_NORMAL}`)
}
/* the weave's density: tows per world unit, 40 unless ?weave= asks for another positive number */
export const WEAVE = (() => {
  const w = typeof location === 'undefined' ? Number.NaN : Number(new URLSearchParams(location.search).get('weave'))
  return w > 0 ? w : 40
})()
export const carbonOn = () => !isDark() && !!lightFinish().fibre

function wornMetal({ token, lean, metalness, roughness, wear, streak, sheen = null, cap = null }) {
  const mat = new THREE.MeshPhysicalMaterial({
    name: 'harness-worn-metal',
    color: lookColor({ token, lean }),
    metalness,
    roughness,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1
  })
  /* each look compiles its own program: the shader text below differs by look */
  mat.customProgramCacheKey = () =>
    `worn|${wear}|${streak}|${sheen ? `${sheen.base}|${sheen.amount}|${sheen.power}` : ''}`
  /* the sheen's colour, re-read on a theme change (retheme) */
  const uSheen = { value: sheen ? sheenColor(sheen) : new THREE.Color() }
  mat.userData.sheen = sheen
  mat.userData.uSheen = uSheen
  const uLit = { value: sheenLit(sheen) }
  mat.userData.uLit = uLit
  const uCap = { value: lookCap(cap) }
  mat.userData.uCap = uCap
  const carbon = { uCarbon: { value: carbonOn() ? 1 : 0 }, uWeave: { value: WEAVE } }
  mat.userData.carbon = carbon
  mat.clearcoat = carbonOn() ? 0.12 : 0
  mat.clearcoatRoughness = 0.35
  mat.onBeforeCompile = (shader) => {
    injectCarbon(shader, carbon)
    shader.uniforms.uSheen = uSheen
    shader.uniforms.uLit = uLit
    shader.uniforms.uCap = uCap
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'varying vec3 vWear;\nvoid main() {')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vWear = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `varying vec3 vWear;\nuniform vec3 uSheen;\nuniform float uLit;\nuniform float uCap;\n${WEAR}\nvoid main() {`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
  float wear = 0.6 * wNoise(vWear * 6.0) + 0.4 * wNoise(vWear * 30.0);
  float streak = wNoise(vec3((vWear.x + vWear.z) * 900.0, vWear.y * 40.0, (vWear.x - vWear.z) * 6.0));
  roughnessFactor = clamp(roughnessFactor + (wear - 0.5) * ${wear.toFixed(2)} + (streak - 0.5) * ${streak.toFixed(2)}, 0.04, 1.0);`
      )
      /* a face seen almost edge-on turns mirror-bright on metal and reads as a thin drawn line: it falls to shade */
      .replace(
        '#include <opaque_fragment>',
        `float ndv = abs(dot(normalize(normal), normalize(vViewPosition)));
  ${
    sheen
      ? `/* its own tone, faintly mottled by the wear, and the sheen: nothing from the room; or, where the scheme asks
     (uLit), the room's light on it as on any metal */
  vec3 stone = diffuseColor.rgb * ${(sheen.base ?? 1).toFixed(2)} * (0.9 + 0.2 * wear)
    + uSheen * ${sheen.amount.toFixed(3)} * pow(1.0 - ndv, ${sheen.power.toFixed(1)}) * smoothstep(0.03, 0.25, ndv);
  vec3 lit = outgoingLight * mix(0.12, 1.0, smoothstep(0.04, 0.4, ndv));
  if (uCap > 0.0) lit = min(lit, stone * uCap);
  outgoingLight = mix(stone, lit, uLit);`
      : 'outgoingLight *= mix(0.12, 1.0, smoothstep(0.04, 0.4, ndv));'
  }
  #include <opaque_fragment>`
      )
  }
  return mat
}

/* every mesh drawn in the harness's metal (its faces) or metal-side (its walls) */
export function harnessPlates(group, { metal, metalSide }) {
  const out = []
  group.traverse((o) => {
    if (!o.isMesh) return
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    if (mats.some((m) => m === metal || m === metalSide)) out.push(o)
  })
  return out
}

/* No drawn lines at all: every outline, joint line and wire of the old line drawing is switched off (by its material,
   so the harness's own updates, which show and hide parts, never bring one back), and so are the stripes in the
   same ink; the ink marks are faded */
export function hideHarnessLines({ materials, group }) {
  group.traverse((o) => {
    if (o.isLine || o.isLineSegments2)
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.visible = false
    /* the stripes across the columns and the clamp bolts, drawn in the outlines' ink: lines too, so off */
    if (o.material?.name === 'quiet-ink') o.material.visible = false
  })
  materials.ink.transparent = true
  materials.ink.opacity = 0.15
  materials.ink.needsUpdate = true
}

/* Dress a built harness (harness-model.js) as `look`, lighting `scene` with the studio room. Returns retheme() (re-read
   the metal's colour after a theme change) and dispose(). */
export function dressHarness(harness, { renderer, scene, look = 'gunmetal' }) {
  const spec = METAL_LOOKS[look]
  hideHarnessLines(harness)
  const mat = wornMetal(spec)
  for (const m of harnessPlates(harness.group, harness.materials)) m.material = mat
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = pmrem.fromScene(new RoomEnvironment(), 0.04)
  scene.environment = room.texture
  scene.environmentIntensity = 0.7
  return {
    retheme() {
      mat.color.copy(lookColor(spec))
      const fibre = carbonOn()
      mat.userData.carbon.uCarbon.value = fibre ? 1 : 0
      mat.clearcoat = fibre ? 0.12 : 0
      mat.clearcoatRoughness = 0.35
      if (spec.sheen) mat.userData.uSheen.value.copy(sheenColor(spec.sheen))
      mat.userData.uLit.value = sheenLit(spec.sheen)
      mat.userData.uCap.value = lookCap(spec.cap)
    },
    dispose() {
      if (scene.environment === room.texture) scene.environment = null
      mat.dispose()
      room.dispose()
      pmrem.dispose()
    }
  }
}

/* A little energy through a bolt that is already there, dark: the line cut across the top of its head (its slot)
   lights up in the energy's colour (the theme variable `token`), holds a while and fades back to the faint ink it is
   drawn in; nothing else on the bolt lights. While it runs the slot draws with its own copy of its material; before
   and after, the shared one is back. set(c) with c from 0 to 1; any c outside that range is the bolt at rest. */
export function boltCharge(bolt, { token = '--ring' } = {}) {
  const slots = []
  bolt.traverse((o) => {
    if (!o.isMesh || !/^screw-slot-/.test(o.name)) return
    const lit = o.material.clone()
    lit.transparent = true
    lit.userData.fire = new THREE.Color().setHex(tokenHex(token))
    slots.push({ o, original: o.material, lit })
  })
  let resting = true
  return {
    set(c) {
      if (!(c > 0 && c < 1)) {
        if (!resting) for (const { o, original } of slots) o.material = original
        resting = true
        return
      }
      resting = false
      /* up quickly, held a while, then a slow fade */
      const glow = c < 0.15 ? c / 0.15 : c < 0.55 ? 1 : (1 - c) / 0.45
      for (const { o, original, lit } of slots) {
        lit.opacity = original.opacity + (1 - original.opacity) * glow
        lit.color.copy(original.color).lerp(lit.userData.fire, glow)
        o.material = lit
      }
    },
    retheme() {
      for (const { lit } of slots) lit.userData.fire.setHex(tokenHex(token))
    },
    dispose() {
      for (const { lit } of slots) lit.dispose()
    }
  }
}
