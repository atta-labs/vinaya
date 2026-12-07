/* The Brain page's hero backdrop: the landing's universe and its fabric, with nothing standing on them. The fabric is
   the landing's own sheet (field-3d.js buildField), flat, with its random ripples running through it and the pointer's
   light on it; the universe is the energy flowing above it (cosmos.js buildEnergyFlow). The view looks across the
   sheet towards its horizon, square to its grid as on the landing, so the sheet fills the lower part of the screen
   and the flow the upper part. The view holds still.

   Far behind it all a storm plays (brain-storm.js): the landing's brain hangs big and faint in the sky, and every few
   seconds lightning strikes the sheet on one side of the words, which ripples out from where it lands.

   Every colour comes from the theme (readToken, heroColor and heroFabricAlpha in harness-model.js, tokenHex inside
   cosmos.js), read again when <html>'s data-theme or class flips. Under reduced motion it draws one still frame. */
import { tokenHex } from '@vinaya/ui'
import * as THREE from 'three'
import { buildEnergyFlow } from '../../_components/hero-canvas/cosmos'
import { buildField } from '../../_components/hero-canvas/field-3d'
import { heroColor, heroFabricAlpha, readToken } from '../../_components/hero-canvas/harness-model'
import { buildBrainStorm } from './brain-storm'

const FOV = 36
/* where the view stands: over the sheet, looking down across it to its horizon, the flow above */
const EYE = [0, 4.2, 10]
const AIM = [0, 1.6, 0]
/* how long the sheet stays lit where a bolt lands, in seconds */
const STRIKE_LIGHT = 0.9

/** The colours the scene needs, or null while the theme cannot be read yet. */
function readPalette(root) {
  const bg = readToken('--background')
  const card = readToken('--card')
  if (bg == null || card == null) return null
  try {
    return {
      bg,
      card,
      ink: heroColor(root, 'fabricInk'),
      ring: tokenHex('--ring'),
      cloud: tokenHex('--foreground'),
      alpha: heroFabricAlpha()
    }
  } catch {
    return null
  }
}

export function startBrainSky(canvas, { reduced }) {
  const palette = readPalette(canvas.parentElement ?? canvas)
  if (!palette) return { setRunning() {}, dispose() {} }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: true })
  renderer.setClearColor(0x000000, 0)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 400)
  camera.position.set(EYE[0], EYE[1], EYE[2])
  camera.lookAt(AIM[0], AIM[1], AIM[2])

  const field = buildField(THREE, {
    ink: palette.ink,
    radius: 34,
    divisions: 272,
    dishDepth: 0,
    dishR: 2.15,
    coreR: 0,
    opacity: palette.alpha,
    horizonFade: 1,
    surface: palette.bg,
    flashHex: palette.card,
    activeRadius: 20
  })
  /* the sheet's own skin, in the page's background colour, hides the flow's points below it */
  scene.add(field.mesh)
  const flow = buildEnergyFlow(THREE)
  scene.add(flow.points)
  /* the storm: the brain far off in the sky and the bolts that strike the sheet; none under reduced motion */
  const storm = reduced ? null : buildBrainStorm(THREE, { ink: palette.cloud, ring: palette.ring })
  if (storm) scene.add(storm.sky)

  const resize = () => {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (w === 0 || h === 0) return
    const dpr = Math.min(devicePixelRatio || 1, 2)
    renderer.setPixelRatio(dpr)
    renderer.setSize(w, h, false)
    flow.setPixelRatio(dpr)
    storm?.setPixelRatio(dpr)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  const sized = new ResizeObserver(resize)
  sized.observe(canvas)
  resize()

  const retheme = () => {
    const next = readPalette(canvas.parentElement ?? canvas)
    if (!next) return
    field.retheme({ ink: next.ink, surface: next.bg, opacity: next.alpha })
    flow.retheme()
    storm?.retheme({ ink: next.cloud, ring: next.ring })
  }
  const themed = new MutationObserver(retheme)
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  /* the pointer lights the sheet under it, as on the landing */
  const ray = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const hit = new THREE.Vector3()
  let pointer = false
  const onMove = (event) => {
    const box = canvas.getBoundingClientRect()
    ndc.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1)
    pointer = event.clientY >= box.top && event.clientY <= box.bottom
  }
  const onLeave = () => {
    pointer = false
  }
  window.addEventListener('pointermove', onMove, { passive: true })
  document.addEventListener('pointerleave', onLeave)

  let running = true
  let litUntil = -1
  const struck = new THREE.Vector3()
  let raf = 0
  let last = performance.now()
  const t0 = last
  const frame = (now) => {
    raf = running && !reduced ? requestAnimationFrame(frame) : 0
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    const t = reduced ? 0 : (now - t0) / 1000
    /* a bolt landing sends energy through the sheet from where it lands, and lights it there for a moment */
    const landed = storm?.update(t, camera)
    if (landed) {
      struck.copy(landed)
      litUntil = t + STRIKE_LIGHT
      field.pulse({ amp: 0.6, decay: 3.4, at: { x: landed.x, z: landed.z } })
    }
    field.update(reduced ? 0 : dt, { mass: 0, time: t, lift: 0.5 })
    if (pointer) {
      ray.setFromCamera(ndc, camera)
      if (ray.ray.intersectPlane(ground, hit)) field.setCursor(hit)
    } else field.setCursor(t < litUntil ? struck : null)
    const dist = camera.position.length()
    field.setFade(dist * 0.8, dist * 2.7)
    flow.update(t)
    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(frame)

  return {
    /* off while the hero is out of view */
    setRunning(on) {
      if (on === running) return
      running = on
      if (on) {
        last = performance.now()
        raf = requestAnimationFrame(frame)
      } else cancelAnimationFrame(raf)
    },
    dispose() {
      running = false
      cancelAnimationFrame(raf)
      sized.disconnect()
      themed.disconnect()
      window.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerleave', onLeave)
      flow.dispose()
      storm?.dispose()
      field.mesh.geometry?.dispose?.()
      renderer.dispose()
    }
  }
}
