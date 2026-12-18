import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import type { TopBarGroupItem, TopBarGroupSection, TopBarLinkGroup, TopBarNavItem } from '@/ui/topbar'
import { DOCS_NAV } from '../docs/_lib/portal-docs'

import { NamedIcon } from './icons'
import { Badge } from '@vinaya/ui'
import { EngineScene, HarnessScene } from './harness-previews'
import { LoopPreview } from './LoopPanel'
import { BrainLearnsScene, FindingScene, ProposalScene, StudioScene, TelemetryScene } from './menu-previews'
import {
  BRAIN_HREF,
  BRAIN_PARTS,
  DEV_REVIEW_LOOP_HREF,
  ENGINE_HREF,
  HARNESS_HREF,
  PLAN_REVIEW_LOOP_HREF,
  brainPartHref
} from './site-pages'

/** The docs' front page, and the setup page Get started leads to. */
const DOCS_HOME = '/docs/start'
const DOCS_GET_STARTED = '/docs/start/get-started'

/**
 * The site's one navigation, shared by every top bar: the site's own, the docs
 * shell's and the Vinaya process app's. Two menus say what Vinaya is (the Vinaya Harness, which runs the agents, and
 * Vinaya Brain, which learns from every run over the Log), then the docs; Studio, the app, is a link of its own. The bar
 * marks the active one.
 *
 * Every row carries a drawn icon of the site's own family, found by the row's name, and a line short enough to sit
 * on one line beside it.
 */
/** A group's trigger: its name and the chevron that turns while the panel is open. */
const group = (name: string): ReactNode => (
  <span className='flex items-center gap-1'>
    {name}
    <ChevronDown className='size-3.5 transition-transform duration-200' aria-hidden />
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
  sections: TopBarGroupSection[]
  /** How the footer lists the menu, when not as the top bar does. */
  footer?: TopBarGroupSection[]
}

/** A menu as the top bar draws it. */
const menuLink = (
  menu: SiteMenu,
  panel: Pick<TopBarLinkGroup, 'sectionsLayout' | 'columns' | 'dense' | 'aside' | 'note' | 'panelClassName'> = {}
): TopBarLinkGroup => ({
  label: group(menu.name),
  items: menu.sections.flatMap((section) => section.items),
  sections: menu.sections,
  ...panel
})

const LOOP_HREF = DEV_REVIEW_LOOP_HREF
const PLAN_REVIEW_HREF = PLAN_REVIEW_LOOP_HREF
// Each menu is as wide as what it holds, no wider: the list and its preview; the list and its preview; two
// columns of cards under the docs' overview.
const HARNESS_WIDTH = 'w-[min(40rem,calc(100vw-2rem))]'
const BRAIN_WIDTH = 'w-[min(40rem,calc(100vw-2rem))]'
const DOCS_WIDTH = 'w-[min(34rem,calc(100vw-2rem))]'

/** A row of the footer's map: a name behind its own small icon. The map sends each row to the docs page that
 * explains it (SiteMap.tsx), so the address here is only where a row with no docs page falls back to. */
const mapRow = (label: string, fallback: string, iconName = label): TopBarGroupItem =>
  row(label, fallback, '', iconName)
const mapBlock = (title: string, items: TopBarGroupItem[]): TopBarGroupSection => ({
  title,
  description: '',
  layout: 'list',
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
  mapBlock('Life cycle', [
    mapRow('Think', '/harness#three-stages', 'Thinking'),
    mapRow('Build', '/harness#three-stages', 'Executing'),
    mapRow('Merge', '/harness#three-stages', 'Gates'),
    mapRow('Learn', '/harness#three-stages', 'Vinaya Brain'),
    mapRow('How planning works', PLAN_REVIEW_HREF, 'planner-and-reviewer'),
    mapRow('How the loop works', LOOP_HREF, 'developer-and-reviewers'),
    mapRow('Vinaya Engine', ENGINE_HREF)
  ]),
  mapBlock('Agents', [
    mapRow('Architect and Planner', '/harness#agents'),
    mapRow('Developer and reviewers', '/harness#agents'),
    mapRow('Operator', '/harness#agents'),
    mapRow('Archivist', '/harness#agents'),
    mapRow('The tool catalogue', '/harness#agents')
  ]),
  mapBlock('Capabilities', [
    mapRow('From your CLI', '/harness#what-you-get'),
    mapRow('From your desktop app', '/harness#what-you-get'),
    mapRow('Sandboxed agents', '/harness#what-you-get', 'sandboxed-agents'),
    mapRow('From your tracker', '/harness#what-you-get'),
    mapRow('To your forge', '/harness#what-you-get'),
    mapRow('Local or remote', '/harness#what-you-get')
  ]),
  mapBlock('Gates', [
    mapRow('Required checks before merge', '/harness#what-you-get'),
    mapRow('Task scope checks', '/harness#what-you-get'),
    mapRow('Review evidence checks', '/harness#what-you-get'),
    mapRow('All the checks', '/harness#what-you-get')
  ]),
  mapBlock('Fully configurable', [
    mapRow('Factory mode', '/harness#what-you-get'),
    mapRow('The loop', '/harness#what-you-get'),
    mapRow('Your log server', '/harness#what-you-get'),
    mapRow('Your own checks', '/harness#what-you-get'),
    mapRow('All settings', '/harness#what-you-get')
  ])
]

const HARNESS_STEPS: TopBarGroupItem[] = [
  {
    ...row('Plan review loop', PLAN_REVIEW_HREF, 'Draft, review, approve', 'planner-and-reviewer'),
    eyebrow: 'Plan',
    preview: {
      title: 'A doc in, approved tasks out',
      line: 'The Planner drafts, a Reviewer judges, round after round.',
      art: <LoopPreview kind='plan' />
    }
  },
  {
    ...row('Dev review loop', LOOP_HREF, 'Develop, review, merge', 'developer-and-reviewers'),
    eyebrow: 'Build',
    preview: {
      title: 'A task in, a merged PR out',
      line: 'The Developer builds, a Reviewer judges, until it merges.',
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
          line: 'Ways of work, a life cycle, agents and the gates around them.',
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
      line: 'Each task, agent and review round, live in Mission Control.',
      art: <StudioScene />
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
    ...row('Findings', brainPartHref(BRAIN_PARTS[2]), 'Planned: repeat costs'),
    eyebrow: 'Learn',
    preview: {
      title: 'See what keeps costing the team',
      line: 'Planned: a failure that repeats, with its cost and its proof. The scene is an example.',
      art: <FindingScene />
    }
  },
  {
    ...row('Proposals', brainPartHref(BRAIN_PARTS[3]), 'Planned: approve changes'),
    eyebrow: 'Improve',
    preview: {
      title: 'One change per finding. You approve.',
      line: 'Planned: nothing ships until someone approves it. The scene is an example.',
      art: <ProposalScene />
    }
  }
]

const BRAIN: SiteMenu = {
  name: 'Vinaya Brain',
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
      mapRow('The Log', '/docs/features/log', 'Log'),
      mapRow('Log SDK', '/docs/features/log/sdk'),
      mapRow('Narration', '/docs/features/log/narration', 'narration'),
      mapRow('Events', '/docs/features/log/event-contract'),
      mapRow('Delivery', '/docs/features/log/delivery')
    ])
  ]
}

const DOCS_CAPTIONS: Record<(typeof DOCS_NAV)[number]['id'], string> = {
  start: 'Install and run a task',
  process: 'Workflow, roles and gates',
  brain: 'Runs and metrics; findings planned',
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
      return { label, href: to, icon: <NamedIcon name={label} size='row' />, description: DOCS_CAPTIONS[id] }
    })
  }
]

const DOCS: SiteMenu = { name: 'Docs', sections: DOCS_SECTIONS }

/** Every menu, in the bar's order: the top bar draws them as menus and the footer lists them in full. */
export const SITE_MENUS: SiteMenu[] = [HARNESS, BRAIN, DOCS]

export const SITE_LINKS: TopBarNavItem[] = [
  menuLink(HARNESS, { panelClassName: HARNESS_WIDTH }),
  menuLink(BRAIN, { panelClassName: BRAIN_WIDTH }),
  menuLink(DOCS, { panelClassName: DOCS_WIDTH })
]

/** Vinaya Brain's overview page, which leads to each of its parts' own pages, Mission Control first. */
export const STUDIO_HREF = BRAIN_HREF
