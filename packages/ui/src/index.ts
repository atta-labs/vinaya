// @vinaya/ui — the component library every Vinaya web app builds from, imported by package name alone:
// `import { Button, Heading, NextLink, cn } from '@vinaya/ui'`. It holds every shared component, atomic or
// composite, with the typography and layout pieces, the link, the class helper, the colour-scheme and theme
// helpers and the drawing helpers. Three things have their own path: the server-only web shell,
// `@vinaya/ui/server` (it reads request headers, so a client bundle never pulls it in), the global
// stylesheet, `@vinaya/ui/styles/globals.css`, and Mission Control's React-free data (its wire format, its
// picture and its mock engine), `@vinaya/mission-control`, which a server imports, and Statistics' React-free data
// (its filters, its picture and its mock), `@vinaya/statistics`.

export * from './components'
export * from './footer'
export * from './lib/color-scheme'
export { ColorSchemeToggle } from './lib/color-scheme-toggle'
export { CookieNameProvider, useCookieName } from './lib/cookie-name-context'
export * from './lib/mask-canvas'
export * from './lib/math'
export * from './lib/next-link'
export { isPreviewMode, PreviewThemeListener } from './lib/preview-theme-listener'
export * from './lib/preview-theme-utils'
export { resolveRender, Slot, singleChild } from './lib/slot'
export * from './lib/theme-color'
export * from './mission-control'
export * from './statistics'
export { ThemeProvider, useTheme } from './lib/theme-context'
export { cn } from './lib/utils'
export { LiveProvider, useLive, useNearBuild } from './lib/near'
export { ENGRAVING_CUT, ENGRAVING_FIRE } from './lib/engraving'
export {
  containerColor,
  type MaterialSheet,
  materialSheet,
  onSurfaceChange,
  PAGE_MATERIALS,
  type PageMaterial,
  pageMaterial
} from './lib/material'
export { CONTAINER_MATERIAL, CONTAINER_TONE, type Texture, type TextureTone, textureClass } from './lib/texture'
export * from './types'
