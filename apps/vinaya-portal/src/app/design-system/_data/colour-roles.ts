import type { Limit } from '../_lib/contrast'

/* Every colour the CMS theme gives that Tailwind has a name for, by its job. A value is never written here: the page
   reads each one from the live theme. */

/** One contrast a role has to keep: an ink on a ground, both by name. */
export interface ColourTest {
  ink: string
  on: string
  limit: Limit
}

export interface ColourRole {
  /** The variable, without its dashes. */
  name: string
  /** The ink that belongs to it, when the role is a surface. */
  ink?: string
  line: string
  classes: readonly string[]
  tests: readonly ColourTest[]
  /** Drawn as an edge rather than a fill. */
  edge?: boolean
}

export interface ColourGroup {
  name: string
  line: string
  roles: readonly ColourRole[]
}

/** A surface and the ink on it. */
const pair = (name: string, ink: string, line: string): ColourRole => ({
  name,
  ink,
  line,
  classes: [`bg-${name}`, `text-${ink}`],
  tests: [{ ink, on: name, limit: 'text' }]
})

const chart = (at: number, more = ''): ColourRole => ({
  name: `chart-${at}`,
  line: `Series ${at} of 5 in one visualization.${more}`,
  classes: [`bg-chart-${at}`],
  tests: [{ ink: `chart-${at}`, on: 'background', limit: 'shape' }]
})

export const COLOUR_GROUPS: readonly ColourGroup[] = [
  {
    name: 'Canvas',
    line: 'What everything stands on',
    roles: [pair('background', 'foreground', 'The page canvas.')]
  },
  {
    name: 'Surfaces',
    line: 'What holds content',
    roles: [
      pair('card', 'card-foreground', 'A discrete content surface.'),
      pair('popover', 'popover-foreground', 'A floating surface: popover, menu, dialog body.'),
      pair('secondary', 'secondary-foreground', 'Persistent chrome: bars, strips, the band of a `Frame`.'),
      pair('muted', 'muted-foreground', 'A recessed fill, and the quiet ink for captions and hints.')
    ]
  },
  {
    name: 'Action',
    line: 'What can be pressed or picked',
    roles: [
      pair('primary', 'primary-foreground', 'The action, the selected item, emphasis.'),
      pair('accent', 'accent-foreground', 'The hover fill. It is not the site’s accent; that is `ring`.')
    ]
  },
  {
    name: 'Status',
    line: 'An outcome, never a mood',
    roles: [
      pair('destructive', 'destructive-foreground', 'Failure and irreversible actions.'),
      {
        name: 'success',
        line: 'A positive outcome: passed, merged, complete.',
        classes: ['text-success'],
        tests: [{ ink: 'success', on: 'background', limit: 'text' }]
      },
      {
        name: 'warning',
        line: 'Needs attention: partial, revised, near a limit. As words it takes a darker ink in light, `text-warning-ink`.',
        classes: ['text-warning'],
        tests: [{ ink: 'warning', on: 'background', limit: 'text' }]
      }
    ]
  },
  {
    name: 'Lines, focus and accent',
    line: 'What draws an edge',
    roles: [
      {
        name: 'border',
        line: 'Every default border and divider.',
        classes: ['border-border'],
        tests: [{ ink: 'border', on: 'background', limit: 'shape' }],
        edge: true
      },
      {
        name: 'input',
        line: 'The edge of an outline toggle and a chip, and a field’s fill in dark.',
        classes: ['border-input'],
        tests: [{ ink: 'input', on: 'background', limit: 'shape' }],
        edge: true
      },
      {
        name: 'ring',
        line: 'The focus line, and the site’s one accent: page names, the current step, the detail in its icons. As words it takes a darker ink in light, `text-ring-ink`.',
        classes: ['outline-ring', 'text-ring'],
        tests: [
          { ink: 'ring', on: 'background', limit: 'text' },
          { ink: 'ring', on: 'background', limit: 'shape' }
        ]
      }
    ]
  },
  {
    name: 'Chart',
    line: 'Series in one visualization',
    roles: [chart(1), chart(2), chart(3), chart(4), chart(5, ' It also stands for “merged”.')]
  },
  {
    name: 'Sidebar',
    line: 'The sidebar component only',
    roles: [
      pair('sidebar', 'sidebar-foreground', 'The sidebar’s own surface.'),
      pair('sidebar-primary', 'sidebar-primary-foreground', 'Emphasis inside the sidebar.'),
      pair('sidebar-accent', 'sidebar-accent-foreground', 'The hover and current-page fill of a sidebar row.'),
      {
        name: 'sidebar-border',
        line: 'The sidebar’s own dividers.',
        classes: ['border-sidebar-border'],
        tests: [{ ink: 'sidebar-border', on: 'sidebar', limit: 'shape' }],
        edge: true
      },
      {
        name: 'sidebar-ring',
        line: 'The focus line inside the sidebar.',
        classes: ['ring-sidebar-ring'],
        tests: [{ ink: 'sidebar-ring', on: 'sidebar', limit: 'shape' }]
      }
    ]
  }
]

/** Every role by name, a surface and its ink apart: what the Overview counts. */
export const COLOUR_ROLE_NAMES: readonly string[] = COLOUR_GROUPS.flatMap(({ roles }) =>
  roles.flatMap(({ name, ink }) => (ink ? [name, ink] : [name]))
)

/** Values the theme gives that Tailwind has no name for; code reads them through `var()`. */
export const COLOUR_EXTRAS: readonly { name: string; line: string }[] = [
  { name: 'success-foreground', line: 'The ink on a hard success fill.' },
  { name: 'warning-foreground', line: 'The ink on a hard warning fill: a count that calls for a person.' },
  { name: 'primary-hover', line: 'The hover fill of a primary control.' },
  { name: 'secondary-hover', line: 'The hover fill of a secondary control.' },
  { name: 'shadow-color', line: 'The colour of the theme’s shadows, separate from `border`.' },
  { name: 'header-background', line: 'The site header’s background. The Brain’s header and one picture use it.' },
  { name: 'gradient-primary', line: 'A theme gradient.' },
  { name: 'gradient-background', line: 'A theme gradient.' },
  { name: 'gradient-card', line: 'A theme gradient.' }
]

/** Two roles that meet outside their own pair, measured on the ground they really have. */
export interface ColourMeeting extends ColourTest {
  name: string
  line: string
  /** What stands in the sample: words set in the ink, or a box with the ink as its edge. */
  sample: { kind: 'words' | 'edge'; words: string }
}

export const COLOUR_MEETINGS: readonly ColourMeeting[] = [
  {
    name: 'border on popover',
    line: 'The edge of a menu, a popover and a dialog.',
    ink: 'border',
    on: 'popover',
    limit: 'shape',
    sample: { kind: 'edge', words: 'Last 30 days' }
  },
  {
    name: 'ring on secondary',
    line: 'The focus line on the darkest grey surface a control stands on.',
    ink: 'ring',
    on: 'secondary',
    limit: 'shape',
    sample: { kind: 'edge', words: 'Install' }
  },
  {
    name: 'success-foreground on success',
    line: 'Words on a hard success fill.',
    ink: 'success-foreground',
    on: 'success',
    limit: 'text',
    sample: { kind: 'words', words: 'passed' }
  }
]

export const RADIUS_NAME = 'radius'
export const SHADOW_NAMES = [
  'shadow-2xs',
  'shadow-xs',
  'shadow-sm',
  'shadow',
  'shadow-md',
  'shadow-lg',
  'shadow-xl',
  'shadow-2xl'
] as const

/** Every variable the pages here read from the live theme. */
export const THEME_NAMES: readonly string[] = [
  ...COLOUR_ROLE_NAMES,
  ...COLOUR_EXTRAS.map(({ name }) => name),
  RADIUS_NAME,
  'spacing',
  'font-sans',
  'font-mono',
  ...SHADOW_NAMES
]
