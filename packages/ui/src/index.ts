// @vinaya/ui — the component library every Vinaya web app builds from, imported by package name alone:
// `import { Button, Heading, NextLink, cn } from '@vinaya/ui'`. It holds every shared component, atomic or
// composite, with the typography and layout pieces, the link, the class helper, the colour-scheme and theme
// helpers and the drawing helpers. Four things have their own path: the server-only web shell,
// `@vinaya/ui/server` (it reads request headers, so a client bundle never pulls it in), how a time and a number are
// written, `@vinaya/ui/format` (no React in it, so a server imports it alone), the global
// stylesheet, `@vinaya/ui/styles/globals.css`, and Mission Control's React-free data (its wire format, its
// picture and its mock engine), `@vinaya/mission-control`, which a server imports, and Statistics' React-free data
// (its filters, its picture and its mock), `@vinaya/statistics`.

export * from './brain'
export * from './components'
export { LiveConfiguration } from './configuration/live-configuration'
export { LiveFindings } from './findings/live-findings'
export {
  addressWith,
  Band,
  Brief,
  Columns,
  counted,
  dayText,
  Head,
  Lines,
  lostText,
  NotRead,
  ProposalNotices,
  Reading,
  Rest,
  Screen,
  Section,
  firstSentence,
  SHOWN_FIRST,
  slug,
  sourcesText,
  StatusBadge,
  StatusMenu,
  type Stood,
  useAnswer,
  Words
} from './findings/parts'
export * from './footer'
export * from './lib/color-scheme'
export { ColorSchemeToggle } from './lib/color-scheme-toggle'
export { CookieNameProvider, useCookieName } from './lib/cookie-name-context'
export * from './lib/mask-canvas'
export { useMoreOnScroll } from './lib/use-more-on-scroll'
export * from './lib/math'
export * from './lib/next-link'
export { PreviewThemeListener } from './lib/preview-theme-listener'
export * from './lib/preview-theme-utils'
export { resolveRender, Slot, singleChild } from './lib/slot'
export * from './lib/theme-color'
export { ageText, clockText, updateTimeText, waitText } from './lib/format'
export * from './mission-control'
export * from './statistics'
export { ThemeProvider, useTheme } from './lib/theme-context'
export { cn } from './lib/utils'
export { KeepPlace } from './lib/keep-place'
export { LiveProvider, useLive, useNearBuild } from './lib/near'
export {
  ENGRAVING_CUT,
  ENGRAVING_FIRE,
  ENGRAVING_LIT,
  ENGRAVING_STROKES
} from './lib/engraving'
export {
  containerColor,
  materialSheet,
  onSurfaceChange,
  type PageMaterial,
  pageMaterial
} from './lib/material'
export { CONTAINER_MATERIAL, CONTAINER_TONE, type Texture, type TextureTone, textureClass } from './lib/texture'
export * from './types'
export { BACKDROP_BLUR } from './lib/layers'
