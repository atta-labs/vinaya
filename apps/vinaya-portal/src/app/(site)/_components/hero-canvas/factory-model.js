/* The hero's factory, whole and at work, for a scene that shows it from far off (product-portals.js): the same metal
   unit (factory-hexagon.js) with its stacks, tanks and pipes up (factory-parts.js), the current running round its groove,
   and the energy rising out of its three tallest stacks (factory-stacks.js). Measured in the unit's own pixels, as those
   are: `group` is to be placed and scaled; `streams` stands in the scene itself, as the energy is in the scene's units. */
import * as THREE from 'three'
import { onSurfaceChange } from '@vinaya/ui'
import { OWN } from '../hero-spec/metal'
import { buildUnit, HEX_FS, HEX_VS } from './factory-hexagon'
import { buildMetal } from './factory-metal'
import { PARTS, PIPES } from './factory-parts'
import { buildStacks } from './factory-stacks'

/* how many turns of the groove the current runs in a second: calmer than the hero's, as it is far off */
const TURNS = 0.16
/* over the face, in the unit's own pixels: where the stream the three make starts, where they are one, and between which
   heights it goes quiet, so it ends a short way over the stacks */
const STARTS = 212
const JOIN = PARTS[0].tall + 60
const QUIET = [PARTS[0].tall + 70, PARTS[0].tall + 200]
/* how wide that stream sways, and how wide each thread leaves its mouth */
const WIDE = 110
const BORE = 6

/** `root`: the element whose metal it wears. `theirs`: the hero's stream (intelligence.js `energy`), for its points, its
 * colour and its clock. */
export function buildFactory(root, theirs) {
  const { uni, paint, dress, dispose } = buildMetal(root)
  const group = new THREE.Group()
  const unit = new THREE.Mesh(
    buildUnit(),
    new THREE.ShaderMaterial({ uniforms: uni, vertexShader: HEX_VS, fragmentShader: HEX_FS, transparent: true })
  )
  unit.renderOrder = 1.5
  unit.frustumCulled = false
  const stacks = buildStacks(uni, theirs)
  group.add(unit, stacks.group)
  uni.uIn.value = 1
  uni.uTail.value = OWN.tail.landing

  const wear = () => {
    stacks.retheme(paint())
    dress()
  }
  wear()
  const settle = onSurfaceChange(wear)

  const all = (list) => list.map(() => 1)
  const middle = new THREE.Vector3()
  const size = new THREE.Vector3()
  return {
    group,
    streams: stacks.streams,
    /** `t`: seconds; `eye`: where it is seen from, in the scene's units. */
    update(t, eye) {
      group.updateWorldMatrix(true, true)
      uni.uHead.value = t * TURNS
      uni.uEye.value.copy(group.worldToLocal(uni.uEye.value.copy(eye)))
      stacks.stand(all(PARTS), all(PARTS), all(PIPES), 1)
      const { energy, clock } = stacks
      group.getWorldScale(size)
      group.localToWorld(middle.set(0, STARTS, PARTS[0].z))
      energy.uTop.value.copy(middle)
      energy.uTall.value = (QUIET[1] - STARTS) * size.y
      energy.uJoin.value = group.localToWorld(middle.set(0, JOIN, 0)).y
      energy.uHalf.value = WIDE * size.x
      energy.uBore.value = BORE * size.x
      energy.uTime.value = clock.value
      stacks.rise(1, 0, -1)
    },
    /** the energy goes quiet where `camera` sees those heights, in a view `high` pixels tall whose foot is at `foot`, in the
     * canvas's own pixels */
    seenBy(camera, foot, high) {
      camera.updateMatrixWorld()
      const [from, to] = QUIET.map((up) => {
        const { y } = group.localToWorld(middle.set(0, up, PARTS[0].z)).project(camera)
        return foot + ((y + 1) / 2) * high
      })
      stacks.energy.uCeiling.value.set(from, to)
    },
    dispose() {
      settle()
      unit.geometry.dispose()
      unit.material.dispose()
      stacks.dispose()
      dispose()
    }
  }
}
