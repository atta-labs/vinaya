/* what comes up through the factory opening's unit as the view turns (factory-scene.js): its stacks, tanks and pipes
   (factory-parts.js), each through a round opening of its own in the plain face (drawn in factory-hexagon.js), and the
   energy that rises out of the three tallest stacks. It is the hero's own stream (intelligence.js ENERGY_VS) taken
   apart: each of its three strands leaves by one stack, straight up, and a short way over them the three lean together
   and are that stream, fuller, on up to the mark. Measured in the unit's own pixels, as factory-hexagon.js
   is; the energy is in the scene's. */
import * as THREE from 'three'
import { smoothstep } from '@vinaya/ui'
import { STRAND_GLSL } from './intelligence'
import { MOUTHS, PART_FS, PART_VS, PARTS, PIPES, partShape, pipeShape } from './factory-parts'

/* the stream is measured along the hero's own, 0 where that starts and 1 at the mark's lowest point. The stacks' mouths
   are a little under its start, so it runs on down as far as this, as dense there as above */
const DEEP = 2
/* and how many times as many points again the three have before they are one */
const MORE = 2
/* and the share of those still there once they are one, so the energy is denser than the hero's own */
const KEPT = 0.35
/* how much of the stream its ends thin out over */
export const THIN = 0.06
/* how much of the way from a mouth to the join is straight up, before that stream leans in: as a share of it */
const STRAIGHT = 0.16
/** How far one of the three has leaned from over its own mouth to over the one they make, `near` of the way up to it. */
export const leans = (near) => smoothstep(STRAIGHT, 1, near)

/* a point's place on the stream is the hero's own (STRAND_GLSL); under the join it is on its stack's thread instead */
const STREAM_VS = `
  attribute float aS; attribute float aStrand; attribute float aSeed; attribute float aMore;
  uniform vec3 uFrom[3]; uniform vec3 uTop; uniform float uTall; uniform float uHalf; uniform float uJoin;
  uniform float uTime; uniform float uRun; uniform float uDpr; uniform float uPx; uniform float uBore; uniform float uBold;
  uniform float uHead; uniform float uSpray; uniform float uDrain; uniform float uLow;
  varying float vA; varying float vPale;${STRAND_GLSL}
  void main() {
    float s = aS;
    float y = uTop.y + s * uTall;
    float ph = strandPhase(aStrand);
    vec2 loose = strandLoose(aSeed);
    vec2 one = (strandAt(s, aStrand, ph, uTime) + loose * 0.02) * uHalf;
    /* the strand as it leaves its stack: three threads, no wider than the mouth */
    vec3 from = aStrand < 0.5 ? uFrom[0] : aStrand < 1.5 ? uFrom[1] : uFrom[2];
    float up = (y - from.y) / uTall;
    float thread = floor(fract(aSeed * 31.0) * 3.0);
    float own = thread * 2.1 + aStrand * 1.7;
    vec2 apart = vec2(sin(up * 13.0 - uTime * 1.6 + own), cos(up * 11.0 - uTime * 1.3 + own) * 0.8) * uBore;
    apart += loose * 0.06 * uBore;
    float near = (y - from.y) / (uJoin - from.y);
    float t = clamp(near, 0.0, 1.0);
    /* the stretch where they meet, drawn quieter, as many points share it */
    float meet = exp(-pow((near - 0.92) / 0.17, 2.0));
    /* straight up out of its mouth first */
    float joined = smoothstep(${STRAIGHT}, 1.0, t);
    /* each loosens into its strand of the one stream as it nears it, so they pass round each other and never pinch */
    vec2 at = mix(from.xz, uTop.xz, joined) + apart * (1.0 - smoothstep(0.55, 1.0, t)) + one * smoothstep(0.4, 1.0, t);
    vec3 p = vec3(at, y).xzy;
    float pulse = strandPulse(s, ph, uTime, uRun);
    /* each leaves its mouth at the same moment, however tall its stack, and all are at the top at one too; the end of it
       thins out, and that is gone by then */
    float mouth = (from.y - uTop.y) / uTall;
    float head = mix(mouth, 1.0 + ${THIN}, uHead);
    /* sparks run on ahead of it, fewer the further, so it has no blunt end while it rises; the last of them is let in by
       the end itself. They fly a little wider than the thread they left */
    float lone = fract(aSeed * 57.0);
    lone *= lone * lone;
    float ahead = lone * uSpray * (1.0 - uHead);
    float loosed = smoothstep(head - 0.03, head + 0.05, s) * step(0.001, ahead);
    p.xz += loose * smoothstep(head, head + 0.3, s) * uHalf * 0.16;
    head += ahead;
    float reach = (1.0 - smoothstep(head - ${THIN}, head, s)) * step(from.y, y) * smoothstep(uLow - ${THIN}, uLow, s);
    reach *= mix(1.0, smoothstep(uDrain - ${THIN}, uDrain, s), step(0.0001, uDrain));
    /* apart, each has points of its own to be as full as the one they make; most of those are gone where they are one */
    reach *= mix(1.0, 1.0 - ${1 - KEPT} * smoothstep(0.25, 0.8, t), aMore) * (1.0 - 0.6 * meet * (1.0 - loosed));
    float base = mix(0.42, 0.22, joined) * uBold;
    vA = (base + (1.0 - base) * pulse) * reach * (1.0 - mix(thread * 0.2, aStrand * 0.25, joined));
    vPale = 0.22 * pulse * (1.0 - joined);
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_PointSize = uDpr * uBold * strandSize(pulse, uPx, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`
const STREAM_FS = `
  uniform vec3 uFire; uniform vec3 uPale; uniform vec2 uCeiling; uniform float uAlpha;
  varying float vA; varying float vPale;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    /* it goes quiet before it reaches the words over it */
    float a = vA * uAlpha * (1.0 - smoothstep(0.2, 0.5, d)) * (1.0 - smoothstep(uCeiling.x, uCeiling.y, gl_FragCoord.y));
    gl_FragColor = vec4(mix(uFire, uPale, vPale), clamp(a, 0.0, 1.0));
  }`

/** The parts, to stand in `unit`, and the energy, to stand in the scene. `uni` is the unit's own uniforms,
 * `theirs` the hero's own stream: its points are these, and its colour. */
export function buildStacks(uni, theirs) {
  const group = new THREE.Group()
  const metal = (geometry, defines, own) => {
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        defines,
        uniforms: { ...uni, uHeat: { value: 0 }, uTop: { value: 0 }, uFoot: { value: 0 }, ...own },
        vertexShader: PART_VS,
        fragmentShader: PART_FS,
        side: THREE.DoubleSide,
        transparent: true
      })
    )
    /* drawn after the face, which hides what has not come up through it yet */
    mesh.renderOrder = 1.6
    mesh.frustumCulled = false
    group.add(mesh)
    return mesh
  }
  const parts = PARTS.map((part, i) => {
    const mesh = metal(partShape(part), part.tank ? { TANK: 1 } : {}, {
      uRad: { value: part.r },
      uTop: { value: part.tall },
      uSeed: { value: 0.21 + i * 0.27 }
    })
    mesh.position.set(part.x, 0, part.z)
    return mesh
  })
  const pipes = PIPES.map((pipe, i) => {
    const { geo, long } = pipeShape(pipe)
    const mesh = metal(
      geo,
      { PIPE: 1 },
      {
        uRad: { value: pipe.r },
        uGrown: { value: 0 },
        uSeed: { value: 0.37 + i * 0.31 }
      }
    )
    return { mesh, long }
  })

  const has = theirs.geometry.attributes
  const count = has.aS.count
  const once = count * (1 + DEEP)
  const n = once * (1 + MORE)
  const [along, strand, seeds, more] = Array.from({ length: 4 }, () => new Float32Array(n))
  /* each stretch below is the hero's own points again, each at another place along it */
  for (let i = 0; i < n; i++) {
    const again = Math.floor(i / once)
    const down = Math.floor((i % once) / count)
    const k = i % count
    const moved = down * 0.371 + again * 0.283
    along[i] = moved ? ((has.aS.array[k] + moved) % 1) - down : has.aS.array[k]
    strand[i] = has.aStrand.array[k]
    seeds[i] = (has.aSeed.array[k] + again * 0.417) % 1
    more[i] = again ? 1 : 0
  }
  const line = new THREE.BufferGeometry()
  line.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  line.setAttribute('aS', new THREE.BufferAttribute(along, 1))
  line.setAttribute('aStrand', new THREE.BufferAttribute(strand, 1))
  line.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1))
  line.setAttribute('aMore', new THREE.BufferAttribute(more, 1))
  const { uTime, uDpr, uPx, uFire, uAlpha } = theirs.material.uniforms
  const own = {
    uFrom: { value: Array.from({ length: MOUTHS }, () => new THREE.Vector3()) },
    uTop: { value: new THREE.Vector3() },
    uTall: { value: 1 },
    uHalf: { value: 1 },
    uJoin: { value: 1 },
    uTime: { value: 0 },
    uRun: { value: 0 },
    uBore: { value: 0.1 },
    uBold: { value: 1 },
    uHead: { value: 0 },
    uSpray: { value: 0 },
    uDrain: { value: 0 },
    uLow: { value: -DEEP },
    uCeiling: { value: new THREE.Vector2(1e6, 1e6 + 1) }
  }
  const streams = new THREE.Points(
    line,
    new THREE.ShaderMaterial({
      uniforms: { ...own, uDpr, uPx, uFire, uAlpha, uPale: uni.uPale },
      vertexShader: STREAM_VS,
      fragmentShader: STREAM_FS,
      transparent: true,
      depthWrite: false
    })
  )
  streams.frustumCulled = false
  streams.renderOrder = 10

  return {
    group,
    streams,
    energy: own,
    /* the hero's own clock for it */
    clock: uTime,
    /** how far each opening is open, each part up through it, each pipe grown and how hot it is, 0 to 1; the openings' own
     * look follows, and the shadows (factory-hexagon.js) */
    stand(open, up, grown, heat) {
      parts.forEach((mesh, i) => {
        const { x, z, r, tall } = PARTS[i]
        const y = (up[i] - 1) * (tall + 6)
        mesh.visible = up[i] > 0
        mesh.position.y = y
        mesh.material.uniforms.uFoot.value = -y
        mesh.material.uniforms.uHeat.value = heat
        uni.uPort.value[i].set(x, z, r, open[i])
        uni.uPortUp.value[i].set(Math.max(0, tall + y), heat)
        if (i >= MOUTHS) return
        own.uFrom.value[i].set(x, tall + y - 5, z)
        group.localToWorld(own.uFrom.value[i])
      })
      pipes.forEach(({ mesh, long }, i) => {
        mesh.visible = grown[i] > 0
        mesh.material.uniforms.uGrown.value = grown[i] * (long + 1)
        uni.uPiped.value[i] = grown[i]
      })
    },
    retheme(dark) {
      streams.material.blending = dark ? THREE.AdditiveBlending : THREE.NormalBlending
      streams.material.needsUpdate = true
    },
    dispose() {
      for (const mesh of [...parts, ...pipes.map((pipe) => pipe.mesh)]) {
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
      line.dispose()
      streams.material.dispose()
    },
    /** how far the energy has come from the stacks' mouths to the mark, 0 to 1, and how far it has been drawn in from below,
     * along the hero's own stream; and the foot of what is left of it under that one, -DEEP to 0 */
    rise(head, drain, foot) {
      own.uHead.value = head
      own.uDrain.value = drain
      own.uLow.value = foot < 0 ? foot * DEEP : foot
      streams.visible = drain < 1.06
    }
  }
}
