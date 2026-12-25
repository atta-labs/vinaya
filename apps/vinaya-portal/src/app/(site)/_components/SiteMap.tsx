import { NextLink, Text, cn } from '@vinaya/ui'
import { cloneElement, isValidElement, type ReactElement } from 'react'
import type { TopBarGroupSection } from '@/ui/topbar'
import type { IconProps } from '@vinaya/ui'
import { SITE_MENUS, type SiteMenu } from './site-nav'

/**
 * Where each menu sits at desktop width, on a grid of four even columns. The Vinaya Harness fills the first rows, its
 * blocks four to a row. Vinaya Brain and Docs share the row under it: the Brain over two columns, its blocks side by
 * side, then Docs, then the factory's own page.
 */
const PLACE: Record<string, string> = {
  'Vinaya Harness': 'xl:col-span-4 xl:col-start-1',
  'Vinaya Brain': 'xl:col-span-2 xl:col-start-1',
  Docs: 'xl:col-span-1 xl:col-start-3',
  'Vinaya Factory': 'xl:col-span-1 xl:col-start-4'
}

/**
 * The docs page that explains each row, by the row's name. The map is the way into the docs: a row leads to the page
 * that explains it, not to the site page that shows it. A row with no entry leads where the menu says: the
 * Docs menu's own rows to the docs, the factory's to its page.
 */
const DOCS_OF: Record<string, string> = {
  'Complex work': '/docs/process/guides/from-a-goal',
  'Medium work': '/docs/process/guides/from-a-tranche',
  'Simple task': '/docs/process/guides/from-one-issue',
  'Vibe issue': '/docs/process/guides/vibe-issue',
  Think: '/docs/process/thinking',
  Build: '/docs/process/executing',
  Merge: '/docs/process/executing',
  Learn: '/docs/process/retrospecting',
  'Architect and Planner': '/docs/process/roles',
  'Developer and reviewers': '/docs/process/executing/the-loop',
  Operator: '/docs/process/executing/the-operator',
  Archivist: '/docs/process/retrospecting/task-close',
  'The tool catalogue': '/docs/process/roles',
  'From your CLI': '/docs/process/working-with-it',
  'From your desktop app': '/docs/process/working-with-it',
  'Sandboxed agents': '/docs/process/sandboxed-agents',
  'From your tracker': '/docs/process/tracker',
  'To your forge': '/docs/process/forge',
  'Local or remote': '/docs/start/get-started',
  'Required checks before merge': '/docs/process/gates/ring1-pull-request-checks',
  'Task scope checks': '/docs/process/gates/ring1-pull-request-checks',
  'Review evidence checks': '/docs/process/gates/ring1-pull-request-checks',
  'All the checks': '/docs/process/checks',
  'The loop': '/docs/process/vinaya-keys',
  'Your log server': '/docs/features/log/delivery',
  'Your own checks': '/docs/features/configuration/the-file-and-its-keys',
  'All settings': '/docs/features/configuration',
  'How planning works': '/docs/process/thinking',
  'How the loop works': '/docs/process/executing/the-loop',
  'Mission Control': '/docs/features/brain/mission-control',
  Statistics: '/docs/features/brain/statistics',
  Findings: '/docs/features/brain/findings',
  Proposals: '/docs/features/proposals',
  'The Log': '/docs/features/log',
  'Log SDK': '/docs/features/log/sdk',
  Narration: '/docs/features/log/narration',
  Events: '/docs/features/log/event-contract',
  Delivery: '/docs/features/log/delivery'
}

/**
 * A row's own drawn icon, kept very quiet: the family's smallest size, still, faint, and all in the row's muted ink,
 * its accent detail included. Under the pointer the row's icon comes up to full strength and its accent returns.
 */
const QUIET_ICON =
  'opacity-40 transition-opacity duration-150 group-hover:opacity-100 [.group:not(:hover)_&_.stroke-ring]:stroke-current [.group:not(:hover)_&_.fill-ring]:fill-current'

function QuietIcon({ icon }: { icon: unknown }) {
  if (!isValidElement(icon)) return null
  return cloneElement(icon as ReactElement<IconProps>, { size: 'sidebar', still: true, className: QUIET_ICON })
}

/** One block: its small title (when its menu has several) and its rows, quiet, each leading to its docs page. */
function Block({ section, titled }: { section: TopBarGroupSection; titled: boolean }) {
  return (
    <div className='flex min-w-0 flex-col gap-3'>
      {titled && (
        <Text as='span' variant='eyebrow' size='xs' className='text-current/50'>
          {section.title}
        </Text>
      )}
      <ul className='flex flex-col gap-2'>
        {section.items.map((item) => (
          <li key={String(item.label)}>
            <NextLink
              href={DOCS_OF[String(item.label)] ?? item.href}
              variant='quiet'
              className='group flex items-center gap-2'
            >
              <QuietIcon icon={item.icon} />
              <Text as='span' size='sm' leading='snug'>
                {item.label}
              </Text>
            </NextLink>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** One menu: its name over a hairline, then its blocks, one per column of the columns it spans, wrapping below. */
function Menu({ menu }: { menu: SiteMenu }) {
  return (
    <section className={cn('col-span-full grid grid-cols-subgrid content-start gap-y-8', PLACE[menu.name])}>
      <div className='col-span-full border-b border-current/15 pb-3'>
        <Text as='span' size='sm' weight='medium'>
          {menu.name}
        </Text>
      </div>
      {(menu.footer ?? menu.sections).map((section) => (
        <Block key={String(section.title)} section={section} titled={(menu.footer ?? menu.sections).length > 1} />
      ))}
    </section>
  )
}

/**
 * Every concept on the site in one quiet index, grouped as the top bar's menus are, every menu laid out the same way:
 * its name, then its blocks as columns of one shared grid, so blocks line up from menu to menu. Small and muted, each row behind its own faint icon: it is a way into the docs, not a second menu. Drawn from the top bar's own menus, so the two cannot disagree
 * on what exists; each row leads to the docs page that explains it.
 */
export function SiteMap() {
  return (
    <nav aria-label='Every page' className='grid grid-cols-2 gap-x-6 gap-y-12 md:grid-cols-4 md:gap-x-10'>
      {SITE_MENUS.map((menu) => (
        <Menu key={menu.name} menu={menu} />
      ))}
    </nav>
  )
}
