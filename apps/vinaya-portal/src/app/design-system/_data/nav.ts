import { anchorOf, CONTROLS } from './controls'
import { KEPT } from './kept'
import { PRODUCT_GROUPS } from './product'
import { RULES } from './rules'
import { inWords } from '../_lib/words'

/* The pages of the design system and the sections of each: the one list the side navigation, the "On this page" rail,
   the pages' anchors and the tests all read. */

export const DESIGN_SYSTEM_HREF = '/design-system'
export const LOOK_HREF = `${DESIGN_SYSTEM_HREF}/look`
export const PRODUCT_HREF = `${DESIGN_SYSTEM_HREF}/product`
export const CONTROLS_HREF = `${DESIGN_SYSTEM_HREF}/controls`
export const GUIDANCE_HREF = `${DESIGN_SYSTEM_HREF}/guidance`

/** One place on a page. `under` names the larger section it is a part of. */
export interface PageSection {
  id: string
  name: string
  under?: string
}

const OVERVIEW_SECTIONS = [
  { id: 'what-it-is', name: 'What it is' },
  // these addresses stay, however many rules and doors there are
  { id: 'four-rules', name: `${inWords(RULES.length)} rules` },
  { id: 'three-doors', name: 'Where to look' }
] as const satisfies readonly PageSection[]

/** The parts of the look, in order: the side navigation lists these, the rail what stands inside them too. */
export const LOOK = [
  { id: 'materials', name: 'Materials' },
  { id: 'carved', name: 'Carved' },
  { id: 'colour', name: 'Colour' },
  { id: 'type', name: 'Type' },
  { id: 'icons', name: 'Icons' },
  { id: 'motion', name: 'Motion' },
  { id: 'space-and-radius', name: 'Space and radius' },
  { id: 'elevation', name: 'Elevation' }
] as const satisfies readonly PageSection[]

const LOOK_PARTS: readonly PageSection[] = [
  { id: 'material-three', name: 'The three materials', under: 'materials' },
  { id: 'material-switch', name: 'Change it here', under: 'materials' },
  { id: 'material-worn', name: 'What wears it', under: 'materials' },
  { id: 'material-never', name: 'What never does', under: 'materials' },
  { id: 'material-metal', name: 'Lit metal', under: 'materials' },
  { id: 'colour-roles', name: 'Roles', under: 'colour' },
  { id: 'colour-outcomes', name: 'Outcomes', under: 'colour' },
  { id: 'colour-names', name: 'Two names to know', under: 'colour' },
  { id: 'colour-extras', name: 'Outside Tailwind', under: 'colour' },
  { id: 'colour-method', name: 'How it is measured', under: 'colour' }
]

export interface DesignSystemPage {
  href: string
  name: string
  sections: readonly PageSection[]
  /** The side navigation always lists the page's own sections under its name. */
  open?: boolean
  /** Only while the page is read, the side navigation lists the parts of each section too, or, on a page that is not
   * `open`, its sections. */
  deep?: boolean
}

const OVERVIEW: DesignSystemPage = { href: DESIGN_SYSTEM_HREF, name: 'Overview', sections: OVERVIEW_SECTIONS }

/** Every page, in the order the side navigation shows them. */
export const DESIGN_SYSTEM_PAGES: readonly DesignSystemPage[] = [
  OVERVIEW,
  {
    href: LOOK_HREF,
    name: 'Look',
    open: true,
    sections: LOOK.flatMap((each): PageSection[] => [each, ...LOOK_PARTS.filter(({ under }) => under === each.id)])
  },
  {
    href: PRODUCT_HREF,
    name: 'Product',
    open: true,
    deep: true,
    sections: PRODUCT_GROUPS.flatMap(({ id, name, pieces }): PageSection[] => [
      { id, name },
      ...pieces.map((piece) => ({ id: piece.id, name: piece.name, under: id }))
    ])
  },
  {
    href: CONTROLS_HREF,
    name: 'Controls',
    deep: true,
    sections: [...CONTROLS.map(({ name }) => ({ id: anchorOf(name), name })), { id: 'keyboard', name: 'By keyboard' }]
  },
  { href: GUIDANCE_HREF, name: 'Guidance', open: true, sections: KEPT.map(({ id, name }) => ({ id, name })) }
]

export const pageAt = (path: string): DesignSystemPage =>
  DESIGN_SYSTEM_PAGES.find(({ href }) => href === path) ?? OVERVIEW

/** A browser tab's title, as the site's pages name themselves. */
export const tabTitle = (name: string) => `${name} · Vinaya design system`
