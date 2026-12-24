/**
 * A material a surface can be made of: `titanium`, bead-blasted, an even grain with no direction; `aluminium`, brushed,
 * its fine lines running across. Each fills a surface of any size. A surface takes one through its component's
 * `texture` prop; without one it keeps its flat fill.
 */
export type Texture = 'titanium' | 'aluminium'

/**
 * The theme colour a material is laid over (`textureTone`): the material then keeps that colour and only adds its
 * grain and light, so a card can match the page (`background`) or stay a card (`card`). Without one, the material
 * brings its own grey.
 */
export type TextureTone = 'background' | 'card' | 'muted' | 'secondary' | 'accent' | 'popover'

/**
 * What every container is made of by default — a frame, a showcase section, a showcase panel: the same plate,
 * whichever of them a page uses, so containers of one nature look one way without anyone comparing them. A container
 * is the plate on the page's own colour; a card inside it stays a card (`CARD_TONE`), a step lifted off the plate.
 * Change the look of every container here; one container that must differ takes its component's `texture` and
 * `textureTone` props.
 */
export const CONTAINER_MATERIAL: Texture = 'titanium'
export const CONTAINER_TONE: TextureTone = 'background'
/** The tone a card's material is laid over by default. */
export const CARD_TONE: TextureTone = 'card'
/**
 * The tone of a plate things stand on: the theme's chrome colour, a step off the page in either scheme. The footer's
 * hexagons are cut from it, and so is a bento grid's plate when a grid asks for one (`ShowcaseGrid`'s `texture`).
 */
export const PLATE_TONE: TextureTone = 'secondary'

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
  accent: 'bg-accent',
  popover: 'bg-popover'
}

/**
 * The classes that lay a material under a surface, in the tone's colour when one is given; nothing without a material.
 * A material looks the same on every component: one grain, one light, never a version of its own for one of them.
 */
export function textureClass(texture?: Texture, tone?: TextureTone): string | undefined {
  if (!texture) return undefined
  return tone ? `${TONE_FILL[tone]} ${TONED_CLASS[texture]}` : TEXTURE_CLASS[texture]
}
