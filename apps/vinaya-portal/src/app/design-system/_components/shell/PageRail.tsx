import { cn, NextLink, Text } from '@vinaya/ui'
import type { PageSection } from '../../_data/nav'

/**
 * The one width at which the rail appears, and at which the side navigation gives up the rows the rail lists. Every class
 * here has the same breakpoint, so a list is never shown twice nor lost.
 */
export const RAIL = {
  /** The rail's own column, which is hidden until then. */
  shown: 'xl:block',
  /** What the rail stands in for. */
  replaces: 'xl:hidden',
  /** What takes the place of a replaced thing, in a line. */
  instead: 'hidden xl:inline',
  /** The current row's fill, on the row whose own current row the rail replaces. */
  fill: 'xl:bg-ring/10',
  /** The space round a page's name once the rows under it are replaced. */
  alone: 'xl:py-1'
} as const

/** "On this page": the page's sections, the one being read marked by its line and its ink. */
export function PageRail({ sections, section }: { sections: readonly PageSection[]; section?: string }) {
  return (
    <nav aria-label='On this page' className='flex flex-col gap-3'>
      <Text variant='eyebrow' tone='muted'>
        On this page
      </Text>
      <ul className='flex flex-col border-l border-border'>
        {sections.map(({ id, name, under }) => {
          const here = id === section
          return (
            <li key={id}>
              <NextLink
                href={`#${id}`}
                variant='unstyled'
                aria-current={here ? 'location' : undefined}
                className={cn(
                  '-ml-px block border-l py-1 transition-colors',
                  under ? 'pl-6' : 'pl-3',
                  here ? 'border-ring' : 'border-transparent hover:border-foreground'
                )}
              >
                <Text as='span' size='sm' tone={here ? 'accent' : under ? 'muted' : 'foreground'}>
                  {name}
                </Text>
              </NextLink>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
