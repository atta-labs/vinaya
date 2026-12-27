/* What the factory is made of, for every scene that draws it (factory-scene.js, the hero; factory-model.js, behind its
   door): the uniforms its shaders share (factory-hexagon.js, factory-parts.js), its colours, and the picture of the
   metal picked on the page. Colours are theme variables only; `paint` reads them again. */
import * as THREE from 'three'
import { materialSheet, tokenHex } from '@vinaya/ui'
import { COLORS, FIRE, METAL } from '../hero-spec/metal'
import { PARTS, PIPES } from './factory-parts'

const isDark = () => document.documentElement.dataset.theme === 'dark'
/* the shaders here write what the screen shows, so a token goes in as the numbers it is written with */
export const token = (name) => new THREE.Color().setHex(tokenHex(name), THREE.LinearSRGBColorSpace)

/** `root`: the element whose metal is read. `onSheet`: called when another metal's picture is on it. */
export function buildMetal(root, { onSheet = () => {} } = {}) {
  const colour = () => ({ value: new THREE.Color() })
  const uni = {
    uMetal: colour(),
    uInk: colour(),
    uFire: colour(),
    uPale: colour(),
    uCard: colour(),
    uGlass: colour(),
    uGlassLow: colour(),
    uSpill: colour(),
    uShade: colour(),
    uDark: { value: 1 },
    uIn: { value: 0 },
    uHead: { value: 0 },
    uTail: { value: 0 },
    uScreen: { value: 0 },
    uOpen: { value: 0 },
    uRing: { value: 0 },
    uBurn: { value: 1 },
    uPort: { value: PARTS.map(() => new THREE.Vector4()) },
    uPortUp: { value: PARTS.map(() => new THREE.Vector2()) },
    uPiped: { value: PIPES.map(() => 0) },
    uEye: { value: new THREE.Vector3() },
    /* the height on the screen the unit is gone under, as it leaves, and the one it is whole over */
    uFloor: { value: new THREE.Vector2(-2, -1) },
    uGrain: { value: null },
    uSheet: { value: new THREE.Vector2(1, 1) },
    /* the metal's soft light, none on a flat page */
    uSoft: { value: 1 }
  }

  /* the metal picked on the page, read again whenever another is; without a picture it is plain, never missing. The one
     before stays until the next is here */
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
  blank.needsUpdate = true
  uni.uGrain.value = blank
  const sheets = new Map()
  let freed = false
  let picked = null

  return {
    uni,
    /** the theme's colours, read again; says whether the page is dark */
    paint() {
      const dark = isDark()
      const page = token(COLORS.page)
      const ink = token(COLORS.ink)
      const card = token(COLORS.card)
      const blue = token(dark ? '--chart-3' : '--chart-2')
      uni.uDark.value = dark ? 1 : 0
      uni.uInk.value.copy(ink)
      uni.uCard.value.copy(card)
      uni.uFire.value.copy(token(COLORS.fire))
      uni.uPale.value.copy(token(COLORS.fire)).lerp(dark ? ink : card, FIRE.pale)
      /* on a light page the theme's own metal is nearly the page, so the hexagon takes some ink */
      if (dark) uni.uMetal.value.copy(token(COLORS.metal))
      else uni.uMetal.value.copy(page).lerp(ink, METAL.lightInk)
      uni.uShade.value.copy(dark ? page : ink)
      if (dark) uni.uShade.value.multiplyScalar(METAL.shadeDepth)
      /* the display is a lit one in both schemes: deep glass, the theme's blue in it */
      const deep = dark ? token(COLORS.metal) : ink.clone().lerp(card, 0.16)
      uni.uGlass.value.copy(deep).lerp(blue, 0.09)
      uni.uGlassLow.value.copy(dark ? card : ink.clone().lerp(card, 0.07)).lerp(blue, 0.055)
      uni.uSpill.value.copy(blue).lerp(dark ? ink : card, 0.12)
      return dark
    },
    /** the picture of the metal picked on the page */
    async dress() {
      const { url, size: at } = materialSheet(root) ?? {}
      if (picked === (url ?? '')) return
      picked = url ?? ''
      if (url && !sheets.has(url))
        sheets.set(
          url,
          new THREE.TextureLoader().loadAsync(url).then((tex) => {
            tex.wrapS = THREE.RepeatWrapping
            tex.wrapT = THREE.RepeatWrapping
            tex.colorSpace = THREE.NoColorSpace
            tex.premultiplyAlpha = true
            tex.flipY = false
            tex.anisotropy = 8
            return tex
          })
        )
      const tex = url ? await sheets.get(url).catch(() => blank) : blank
      if (freed || picked !== (url ?? '')) return
      uni.uGrain.value = tex
      uni.uSoft.value = url ? 1 : 0
      if (at) uni.uSheet.value.set(...at)
      onSheet()
    },
    dispose() {
      freed = true
      for (const loading of sheets.values()) loading.then((tex) => tex.dispose()).catch(() => undefined)
      blank.dispose()
    }
  }
}
