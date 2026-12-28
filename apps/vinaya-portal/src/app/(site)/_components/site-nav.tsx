import { Hexagon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { TopBarGroupItem, TopBarGroupSection, TopBarLink, TopBarLinkGroup, TopBarNavItem } from '@/ui/topbar'
import { DOCS_NAV, DOCS_PAGES } from '../docs/_lib/portal-docs'

import { NamedIcon } from './icons'
import { Badge } from '@vinaya/ui'
import { EngineScene, HarnessScene } from './harness-previews'
import { LiveLabel } from './LiveMark'
import { LoopPreview } from './LoopPanel'
import { BrainLearnsScene, FindingScene, ProposalScene, BrainScene, TelemetryScene } from './menu-previews'
import {
  BRAIN_HREF,
  BRAIN_PARTS,
  DEV_REVIEW_LOOP_HREF,
  ENGINE_HREF,
  EVALS_HREF,
  FACTORY_HREF,
  HARNESS_HREF,
  PLAN_REVIEW_LOOP_HREF,
  brainPartHref
} from './site-pages'

/** The docs' front page, and the setup page Get started leads to. */
const DOCS_HOME = '/docs/start'
const DOCS_GET_STARTED = '/docs/start/get-started'

/**
 * The site's one navigation, shared by every top bar: the site's own, the docs
 * shell's and the Vinaya process app's. Two menus come first, the two products (the Vinaya Harness, which runs the agents, and
 * Vinaya Brain, which learns from every run over the Log). The factory follows, a plain link to the page of what they
 * make together, then the docs. The evals stand apart, at the bar's right end; the Brain, the app, is a link of its own. The bar
 * marks the active one.
 *
 * Every row carries a drawn icon of the site's own family, found by the row's name, and a line short enough to sit
 * on one line beside it.
 */
/** A group's trigger: its name and a small outlined hexagon, filled with the accent while pointed at or open, and for
 * as long as the page being read is one of the menu's. */
const group = (name: string): ReactNode => (
  <span className='flex items-center gap-1.5'>
    {name}
    <span className='relative size-2.5' aria-hidden>
      <Hexagon className='size-2.5 text-muted-foreground' />
      {/* the filled one, over the outline: it fades in and out by opacity, in step with the name's pill */}
      <Hexagon className='absolute inset-0 size-2.5 fill-ring text-ring opacity-0 transition-opacity duration-200 ease-out group-hover:opacity-100 group-hover:duration-100 group-data-[state=open]:duration-100 group-focus-visible:opacity-100 group-data-[state=open]:opacity-100 group-data-active:opacity-100 motion-reduce:transition-none' />
    </span>
  </span>
)

/** A row: its title, its line, where it leads, and the drawn icon its title (or `iconName`) names. */
const row = (label: string, href: string, description: string, iconName = label): TopBarGroupItem => ({
  label,
  href,
  icon: <NamedIcon name={iconName} size='row' />,
  description
})

/** One menu as the footer lists it too: its name and its blocks of rows. */
export interface SiteMenu {
  name: string
  /** The name's short form, for the top bar; the full name stays in the menu's own heading and in the footer. */
  short?: string
  sections: TopBarGroupSection[]
  /** How the footer lists the menu, when not as the top bar does. */
  footer?: TopBarGroupSection[]
}

/** A menu as the top bar draws it. */
const menuLink = (menu: SiteMenu, panelClassName: string): TopBarLinkGroup => ({
  label: group(menu.short ?? menu.name),
  accessibleName: menu.name,
  items: menu.sections.flatMap((section) => section.items),
  sections: menu.sections,
  panelClassName
})

// Each menu is as wide as what it holds, no wider: the list and its preview; the list and its preview; two
// columns of cards under the docs' overview.
const HARNESS_WIDTH = 'w-[min(43rem,calc(100vw-2rem))]'
const BRAIN_WIDTH = 'w-[min(43rem,calc(100vw-2rem))]'
const DOCS_WIDTH = 'w-[min(34rem,calc(100vw-2rem))]'

/** A row of the footer's map: a name of at most 20 characters, so it never takes a second line, behind its own small
 * icon. It names the page or the section it opens. The map sends each row to the docs page that explains it
 * (SiteMap.tsx), so the address here is only where a row with no docs page falls back to. */
const mapRow = (label: string, fallback: string, iconName = label): TopBarGroupItem =>
  row(label, fallback, '', iconName)
const mapBlock = (title: string, items: TopBarGroupItem[]): TopBarGroupSection => ({
  title,
  description: '',
  items
})

/** Everything inside the Vinaya Harness, grouped as its sections are: the footer lists it all. */
const HARNESS_MAP: TopBarGroupSection[] = [
  mapBlock('Ways of work', [
    mapRow('Complex work', '/harness#ways-of-work'),
    mapRow('Medium work', '/harness#ways-of-work'),
    mapRow('Simple task', '/harness#ways-of-work'),
    mapRow('Vibe issue', '/harness#ways-of-work')
  ]),
  mapBlock('Stages', [
    mapRow('Define', '/harness#three-stages'),
    mapRow('Build', '/harness#three-stages'),
    mapRow('Merge', '/harness#three-stages')
  ]),
  mapBlock('How it runs', [
    mapRow('Plan review loop', PLAN_REVIEW_LOOP_HREF, 'planner-and-reviewer'),
    mapRow('Dev review loop', DEV_REVIEW_LOOP_HREF, 'developer-and-reviewers'),
    mapRow('Vinaya Engine', ENGINE_HREF)
  ]),
  // the agents the docs give a page or a section of their own, after the page that names them all; a reviewer of any
  // kind is drawn as the Harness page's team draws it
  mapBlock('Agents', [
    mapRow('Roles', '/harness#agents'),
    mapRow('Plan reviewer', '/harness#agents', 'Reviewer'),
    mapRow('Developer', '/harness#agents'),
    mapRow('Reviewers', '/harness#agents', 'Reviewer'),
    mapRow('Operator', '/harness#agents'),
    mapRow('Archivist', '/harness#agents')
  ]),
  mapBlock('Works with', [
    mapRow('Your tracker', '/harness#what-you-get'),
    mapRow('Your forge', '/harness#what-you-get'),
    mapRow('Sandboxed agents', '/harness#what-you-get')
  ]),
  mapBlock('Gates', [
    mapRow('Pull request checks', '/harness#what-you-get'),
    mapRow('Task scope', '/harness#what-you-get'),
    mapRow('Evidence freshness', '/harness#what-you-get'),
    mapRow('All checks', '/harness#what-you-get')
  ]),
  mapBlock('Settings', [
    mapRow('Vinaya keys', '/harness#what-you-get', 'Configuration'),
    mapRow('Your own checks', '/harness#what-you-get'),
    mapRow('All settings', '/harness#what-you-get')
  ])
]

const HARNESS_STEPS: TopBarGroupItem[] = [
  {
    ...row('Plan review loop', PLAN_REVIEW_LOOP_HREF, 'Draft, review, approve', 'planner-and-reviewer'),
    eyebrow: 'Plan',
    preview: {
      title: 'A doc in, approved tasks out',
      line: 'Drafted and judged, round after round.',
      art: <LoopPreview kind='plan' />
    }
  },
  {
    ...row('Dev review loop', DEV_REVIEW_LOOP_HREF, 'Develop, review, merge', 'developer-and-reviewers'),
    eyebrow: 'Build',
    preview: {
      title: 'A task in, a reviewed PR out',
      line: 'Built and judged, until it is ready to merge.',
      art: <LoopPreview kind='dev' />
    }
  },
  {
    ...row('Vinaya Engine', ENGINE_HREF, 'Runs every loop'),
    eyebrow: 'Run',
    badge: (
      <Badge variant='outline' tone='accent' size='2xs'>
        New
      </Badge>
    ),
    preview: {
      title: 'The power behind every loop',
      line: 'One Engine starts the loops and keeps them running.',
      art: <EngineScene />
    }
  }
]

const HARNESS: SiteMenu = {
  name: 'Vinaya Harness',
  short: 'Harness',
  sections: [
    {
      title: 'Vinaya Harness',
      description: 'Runs the work',
      layout: 'preview',
      overview: {
        ...row('Overview', HARNESS_HREF, 'How it runs the work, and its four parts', 'Vinaya Harness'),
        exact: true,
        preview: {
          title: 'Your agents, run under one harness',
          line: 'Four parts, from an issue to a merged change.',
          art: <HarnessScene />
        }
      },
      items: HARNESS_STEPS
    }
  ],
  footer: HARNESS_MAP
}

const BRAIN_STEPS: TopBarGroupItem[] = [
  {
    ...row('Mission Control', brainPartHref(BRAIN_PARTS[0]), 'Your agents, live'),
    eyebrow: 'See',
    preview: {
      title: 'See every run in flight',
      line: 'Each task, agent and review round, live.',
      art: <BrainScene />
    }
  },
  {
    ...row('Statistics', brainPartHref(BRAIN_PARTS[1]), 'Cost, time and rounds', 'Telemetry'),
    eyebrow: 'Measure',
    preview: {
      title: 'Answers counted from your Log',
      line: 'Every figure traced back to its records.',
      art: <TelemetryScene />
    }
  },
  {
    ...row('Findings', brainPartHref(BRAIN_PARTS[2]), 'Repeat costs; screen planned'),
    eyebrow: 'Learn',
    preview: {
      title: 'See what keeps costing the team',
      line: 'The command is built. The screen is planned.',
      art: <FindingScene />
    }
  },
  {
    ...row('Proposals', brainPartHref(BRAIN_PARTS[3]), 'One fix each; screen planned'),
    eyebrow: 'Improve',
    preview: {
      title: 'One change per finding. You approve.',
      line: 'The command is built. The screen is planned.',
      art: <ProposalScene />
    }
  }
]

const BRAIN: SiteMenu = {
  name: 'Vinaya Brain',
  short: 'Brain',
  sections: [
    {
      title: 'Vinaya Brain',
      description: 'Learns from every run',
      layout: 'preview',
      overview: {
        ...row('Overview', BRAIN_HREF, 'How it learns from the Log, and its four parts', 'Vinaya Brain'),
        exact: true,
        preview: {
          title: 'See every run. Learn from the record.',
          line: 'Any workflow writes the Log. The Brain learns from it.',
          art: <BrainLearnsScene />
        }
      },
      items: BRAIN_STEPS
    }
  ],
  footer: [
    mapBlock('Vinaya Brain', BRAIN_STEPS),
    mapBlock('The Log', [
      mapRow('Log SDK', '/docs/features/log/sdk'),
      mapRow('Narration', '/docs/features/log/narration', 'narration'),
      mapRow('Event contract', '/docs/features/log/event-contract', 'Events'),
      mapRow('Delivery', '/docs/features/log/delivery')
    ])
  ]
}

const DOCS_CAPTIONS: Record<(typeof DOCS_NAV)[number]['id'], string> = {
  start: 'Install and run a task',
  factory: 'Document to merged code',
  process: 'Workflow, roles and gates',
  brain: 'Runs, metrics and findings',
  log: 'The record of each run',
  configuration: 'Settings and trust',
  reference: 'CLI, contracts and checks'
}

/** The Docs menu and docs sidebars share their section names and entry pages. */
const DOCS_SECTIONS: TopBarGroupSection[] = [
  {
    title: 'Docs',
    description: 'Setup, guides and reference',
    layout: 'cards',
    // the docs' own front page, across the panel's top as the other menus' overviews are
    overview: {
      ...row('Overview', DOCS_HOME, 'Setup, guides and reference', 'Docs'),
      // drawn here at the overview's size: the menu cannot resize an icon the server already drew
      icon: <NamedIcon name='Docs' size='card' />,
      exact: true
    },
    items: DOCS_NAV.map(({ id, title, href }) => {
      // the front page is the overview above; Get started leads to the setup itself
      const label = id === 'start' ? 'Get started' : title
      const to = id === 'start' ? DOCS_GET_STARTED : href
      return {
        label,
        href: to,
        // a docs set's pages do not all sit under its entry page's address
        pages: DOCS_PAGES.filter((page) => page.group.id === id && page.href !== DOCS_HOME).map((page) => page.href),
        icon: <NamedIcon name={label} size='row' />,
        description: DOCS_CAPTIONS[id]
      }
    })
  }
]

const DOCS: SiteMenu = {
  name: 'Docs',
  sections: DOCS_SECTIONS
}

/** The factory's page, by its sections. The top bar has it as a plain link, so only the footer lists these. */
const FACTORY: SiteMenu = {
  name: 'Vinaya Factory',
  short: 'Factory',
  sections: [
    mapBlock('Vinaya Factory', [
      mapRow('The line', `${FACTORY_HREF}#the-line`, 'factory-mode'),
      mapRow('Limits', `${FACTORY_HREF}#limits`, 'Configuration'),
      mapRow('Switch rules', `${FACTORY_HREF}#switches`, 'Gates'),
      mapRow('Built and coming', `${FACTORY_HREF}#today`, 'Parts')
    ])
  ]
}

/** Everything the footer lists in full, in the bar's order. */
export const SITE_MENUS: SiteMenu[] = [HARNESS, BRAIN, FACTORY, DOCS]

export const SITE_LINKS: TopBarNavItem[] = [
  menuLink(HARNESS, HARNESS_WIDTH),
  menuLink(BRAIN, BRAIN_WIDTH),
  { label: 'Factory', href: FACTORY_HREF },
  menuLink(DOCS, DOCS_WIDTH)
]

/**
 * The links at the bar's right end, before the color scheme switch: the evals, then Vinaya Brain itself, running on
 * Vinaya's own Log. The footer's bar has the evals too, not its map.
 */
export const SITE_ACTIONS: TopBarLink[] = [
  { label: 'Evals', href: EVALS_HREF },
  { label: <LiveLabel />, href: '/live' }
]
