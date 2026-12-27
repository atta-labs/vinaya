/* The hero's sky, on its own: the same energy flowing through the universe that the portal hero shows round the harness
   (cosmos.js buildEnergyFlow), with nothing else in it, for the sections under the hero (SkyBackdrop.tsx). The view
   stands where the hero's ends, level with Vinaya's mark, and sinks and turns a little as the page scrolls, so the
   near points pass faster than the far ones: the depth is the scene's own, not layers.

   Colours are the flow's own (theme variables, read through tokenHex in cosmos.js); it repaints when <html>'s
   data-theme flips. The canvas is see-through: the page's background shows under it. */
import * as THREE from 'three'
import { buildEnergyFlow } from './cosmos'
import { skyLink } from './sky-link'

const FOV = 36
/* where the view stands: the hero's end pose, level with the mark and back from the middle of the flow */
const EYE = [0, 3.3, 9]
const AIM = [0, 3.6, 0]
/* how far the view sinks, in world units, and turns round the middle of the flow, in radians, for each screen the
   page scrolls */
const SINK = 0.25
const TURN = 0.05
/* the share of the flow's points left behind the page's sections, and over how many screens of scroll it thins to that */
const REST_FULL = 0.3
const THIN_OVER = 0.6

/* `density` is the share of the flow's points a page shows at most: 1 for the landing, less for a quieter page */
/* `steady`: these are the only stars on the page, its hero's too, so they keep their own view and their full number
   however far the page has gone */
export function startSky(canvas, { screens, reduced, density = 1, steady = false }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setClearColor(0x000000, 0)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 400)
  const flow = buildEnergyFlow(THREE)
  scene.add(flow.points)

  const resize = () => {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (w === 0 || h === 0) return
    const dpr = Math.min(devicePixelRatio || 1, 2)
    renderer.setPixelRatio(dpr)
    renderer.setSize(w, h, false)
    flow.setPixelRatio(dpr)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  const sized = new ResizeObserver(resize)
  sized.observe(canvas)
  resize()

  const themed = new MutationObserver(() => flow.retheme())
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  const UP = new THREE.Vector3(0, 1, 0)
  const spin = new THREE.Quaternion()
  let running = true
  let raf = 0
  const t0 = performance.now()
  const frame = (now) => {
    raf = running ? requestAnimationFrame(frame) : 0
    /* under a hero the view is the hero's own, on the hero's clock, and holds while the hero's scene is pinned */
    const lead = steady ? null : skyLink.camera
    const at = screens()
    const s = Math.max(0, at - (lead ? skyLink.pinned : 0))
    /* full behind the hero, thinner behind what follows it, thinning as the hero's scene fades out */
    const from = lead ? skyLink.pinned * 0.45 : 0
    const gone = Math.min(1, Math.max(0, (at - from) / THIN_OVER))
    flow.setFull(steady ? density : density * (1 - (1 - REST_FULL) * gone * gone * (3 - 2 * gone)))
    const turn = s * TURN
    if (lead) {
      camera.position.copy(lead.position)
      camera.quaternion.copy(lead.quaternion)
      camera.projectionMatrix.copy(lead.projectionMatrix)
      camera.projectionMatrixInverse.copy(lead.projectionMatrixInverse)
      camera.position.y -= s * SINK
      camera.position.applyAxisAngle(UP, turn)
      camera.quaternion.premultiply(spin.setFromAxisAngle(UP, turn))
    } else {
      camera.position.set(
        EYE[0] * Math.cos(turn) + EYE[2] * Math.sin(turn),
        EYE[1] - s * SINK,
        EYE[2] * Math.cos(turn) - EYE[0] * Math.sin(turn)
      )
      camera.lookAt(AIM[0], AIM[1] - s * SINK, AIM[2])
    }
    flow.update(reduced ? 0 : lead ? skyLink.time : (now - t0) / 1000)
    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(frame)

  return {
    /* off while the sections are out of view */
    setRunning(on) {
      if (on === running) return
      running = on
      if (on) raf = requestAnimationFrame(frame)
      else cancelAnimationFrame(raf)
    },
    dispose() {
      running = false
      cancelAnimationFrame(raf)
      sized.disconnect()
      themed.disconnect()
      flow.dispose()
      renderer.dispose()
    }
  }
}
