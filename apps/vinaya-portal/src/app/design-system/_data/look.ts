import type { HeadingSize, HeadingVariant, TextSize, TextVariant } from '@vinaya/ui'
import type { SHADOW_NAMES } from './colour-roles'

/* What the look says apart from colour: the type roles, the corners, the gaps that repeat, the shadows and the
   movements. The maps keyed by a component's own type are checked both ways: a role the library adds or drops is a type
   error here. */

export interface TypeRole {
  sample: string
  /** The size from a phone to a wide screen, then weight and spacing. */
  facts: readonly string[]
}

export const HEADING_ROLES: Record<HeadingVariant, TypeRole> = {
  display: { sample: 'Findings', facts: ['48 / 60 / 72px', '600, -0.05em'] },
  headline: { sample: 'Vinaya Harness', facts: ['36 / 60px', '600, -0.05em'] },
  page: { sample: 'How the loop works', facts: ['36 / 48px', '600, -0.025em'] },
  title: { sample: 'A pattern, never an accident', facts: ['24 / 30px', '600, -0.025em'] },
  subtitle: { sample: 'Merged when green', facts: ['18px', '600, -0.025em'] },
  docTitle: { sample: 'Harness setup', facts: ['36px', '600, -0.025em'] },
  docSection: { sample: 'About getting started', facts: ['24px', '600, -0.025em'] },
  docSubsection: { sample: 'Check the install', facts: ['18px', '600, -0.025em'] }
}

export const TEXT_ROLES: Record<TextVariant, TypeRole> = {
  eyebrow: { sample: 'Vinaya Brain', facts: ['12px', '700, 0.1em, mono capitals'] },
  lead: { sample: 'What keeps happening, how often, and what it costs', facts: ['18 / 20px', 'leading 1.5'] },
  title: { sample: 'A finding becomes a proposal you approve', facts: ['20px', '-0.025em'] },
  figure: { sample: '8 of 24', facts: ['36 / 60px', '-0.05em'] },
  intro: { sample: 'You approve the plan', facts: ['20 / 24px', 'leading 1.375'] },
  stat: { sample: '24', facts: ['60 / 96px', '-0.05em'] }
}

export const TEXT_SIZES: Record<TextSize, string> = {
  '2xs': '0.6875rem · 11px',
  xs: '0.75rem · 12px',
  sm: '0.875rem · 14px',
  md: '1rem · 16px',
  lg: '1.125rem · 18px',
  xl: '1.25rem · 20px',
  '2xl': '1.5rem · 24px'
}

export const HEADING_SIZES: Record<HeadingSize, true> = {
  xs: true,
  sm: true,
  md: true,
  lg: true,
  xl: true,
  '2xl': true,
  '3xl': true,
  '4xl': true
}

/** The corners, each so many pixels off the theme's one radius. Class strings whole, for Tailwind. */
export const RADIUS_STEPS: readonly { name: string; className: string; off: number; worn: string }[] = [
  { name: 'sm', className: 'rounded-sm', off: -3, worn: 'Code, items of a menu' },
  { name: 'md', className: 'rounded-md', off: -2, worn: 'Buttons, fields, badges, popups' },
  { name: 'lg', className: 'rounded-lg', off: 0, worn: 'Cards, dialogs, windows, tables' },
  { name: 'xl', className: 'rounded-xl', off: 4, worn: 'Tiles, and what a frame holds' },
  { name: '2xl', className: 'rounded-2xl', off: 8, worn: 'The thinnest frame' },
  { name: '3xl', className: 'rounded-3xl', off: 12, worn: 'Panels and frames' },
  { name: '4xl', className: 'rounded-4xl', off: 16, worn: 'The largest step' }
]

/** The gaps that repeat, in steps of the theme's one spacing value. */
export const SPACE_STEPS: readonly { name: string; code: string; steps: number }[] = [
  { name: 'Band of a frame', code: 'p-2', steps: 2 },
  { name: 'Between tiles', code: 'gap-3', steps: 3 },
  { name: 'Card padding', code: 'p-6', steps: 6 },
  { name: 'Page sides', code: 'px-10', steps: 10 },
  { name: 'Section words to picture', code: 'gap-14', steps: 14 },
  { name: 'Top bar', code: 'h-14', steps: 14 },
  { name: 'Between sections, phone', code: 'gap-24', steps: 24 },
  { name: 'Between sections', code: 'gap-40', steps: 40 }
]

/** Who wears each of the theme's shadows; null for one nothing wears. */
export const SHADOW_STEPS: Record<(typeof SHADOW_NAMES)[number], { className: string; worn: string | null }> = {
  'shadow-2xs': { className: 'shadow-2xs', worn: null },
  'shadow-xs': { className: 'shadow-xs', worn: null },
  'shadow-sm': { className: 'shadow-sm', worn: null },
  shadow: { className: 'shadow', worn: null },
  'shadow-md': { className: 'shadow-md', worn: 'Side tabs of `ShowcaseTabs`' },
  'shadow-lg': { className: 'shadow-lg', worn: '`ShowcasePanel` and its pieces' },
  'shadow-xl': { className: 'shadow-xl', worn: 'One drawing on the Brain page' },
  'shadow-2xl': { className: 'shadow-2xl', worn: '`ShowcaseDrawer`' }
}

export const MOVEMENTS: readonly { what: string; enter: string; leave: string; how: string }[] = [
  {
    what: '`Popover`, `DropdownMenu`, `Select` list',
    enter: '200ms',
    leave: '150ms',
    how: '`ease-out` / `ease-in`; from 95% scale and a 0.5rem slide'
  },
  { what: '`Dialog`', enter: '200ms', leave: '150ms', how: '`ease-out` / `ease-in`; from 96% scale and 0.5rem' },
  { what: '`Sheet`', enter: '300ms', leave: '200ms', how: '`ease-out` / `ease-in`; 2.5rem slide' },
  { what: '`Collapsible`', enter: '300ms', leave: '200ms', how: '`ease-out` / `ease-in`; height and opacity' },
  { what: '`Tooltip`', enter: '150ms', leave: '150ms', how: 'opacity' },
  { what: '`Tabs` panels', enter: '300ms', leave: '300ms', how: '`ease-out`; opacity only' },
  { what: '`FadeSwap`', enter: '300ms', leave: '300ms', how: '`easeOut`; opacity only' },
  { what: 'Tile light', enter: '100ms', leave: '100ms', how: 'default' },
  { what: 'Panel light', enter: '26 to 33s, endless, back and forth', leave: '–', how: '`easeInOut`' },
  { what: 'Material change', enter: '450ms', leave: '–', how: '`ease-in-out`' }
]

export const MOTION_RULES: readonly string[] = [
  'Only the picture inside a product card may move, while the card is pointed at or focused from the keyboard',
  'Content replaced in place uses `FadeSwap`',
  'Section titles do not animate in, except the landing’s last one',
  'With reduced motion, popups keep a fade and lose their slide; every loop stands still'
]

/** The carved mark, and when the fire cuts it. */
export const CARVED = {
  what: 'Fire cuts a mark into the plate when it first comes into view, and again under the pointer where a page allows it.',
  where: 'For marks and names cut into a material surface. Never for body text.',
  rest: { name: 'At rest', line: 'Only shadow: no line is drawn round it' },
  live: { name: 'Try it', line: 'The fire runs again under the pointer, and on keyboard focus of its link' },
  rule: 'One routine, no local styling.'
}
