/**
 * A material a surface can be made of: `titanium`, bead-blasted, an even grain with no direction; `aluminium`, brushed,
 * its fine lines running across. Each fills a surface of any size. The visitor picks which one every container wears
 * (`material.ts`); no component takes one of its own.
 */
export type Texture = 'titanium' | 'aluminium'

/**
 * The theme colour a material is laid over: the material then keeps that colour and only adds its
 * grain and light, so a card can match the page (`background`) or stay a card (`card`). Without one, the material
 * brings its own grey.
 */
export type TextureTone = 'background' | 'card' | 'muted' | 'secondary' | 'popover'

/**
 * What every container is made of by default — a frame's surface, a showcase section, a showcase
 * panel: the same plate,
 * whichever of them a page uses, so containers of one nature look one way without anyone comparing them. A container
 * is the plate on the page's own colour; a card inside it stays a card (`CARD_TONE`), a step lifted off the plate.
 * Change the look of every container here; no component takes a material of its own.
 */
export const CONTAINER_MATERIAL: Texture = 'titanium'
export const CONTAINER_TONE: TextureTone = 'background'
/** The tone a card's material is laid over by default. */
export const CARD_TONE: TextureTone = 'card'
/**
 * The tone of a plate things stand on: the theme's chrome colour, a step off the page in either scheme. The footer's
 * hexagons are cut from it.
 */
export const PLATE_TONE: TextureTone = 'secondary'
/** The tone of the popups that wear the material: where the visitor picks it (`ThemeSwitch`), and every window. */
export const PANEL_TONE: TextureTone = 'popover'

const TEXTURE_CLASS: Record<Texture, string> = {
  titanium: 'texture-titanium',
  aluminium: 'texture-aluminium'
}

/** The material as a see-through layer of grain and light, over the tone's own fill. Whole class strings, for Tailwind. */
const TONED_CLASS: Record<Texture, string> = {
  titanium: 'texture-titanium-toned',
  aluminium: 'texture-aluminium-toned'
}

const TONE_FILL: Record<TextureTone, string> = {
  background: 'bg-background',
  card: 'bg-card',
  muted: 'bg-muted',
  secondary: 'bg-secondary',
  popover: 'bg-popover'
}

/**
 * The classes that lay a material under a surface, in the tone's colour when one is given; nothing without a material.
 * A material looks the same on every component: one grain, one light, never a version of its own for one of them. A
 * screen read for its data takes the grain alone (`data-unlit`, globals.css).
 */
export function textureClass(texture?: Texture, tone?: TextureTone): string | undefined {
  if (!texture) return undefined
  return tone ? `${TONE_FILL[tone]} ${TONED_CLASS[texture]}` : TEXTURE_CLASS[texture]
}

/**
 * The surface of every window that does not fill the screen: `DialogContent` wears it, so no dialog adds it. A window
 * that is no dialog, as those hung from Vinaya Brain's top bar, adds it itself.
 */
export const WINDOW_SURFACE = textureClass(CONTAINER_MATERIAL, PANEL_TONE)
