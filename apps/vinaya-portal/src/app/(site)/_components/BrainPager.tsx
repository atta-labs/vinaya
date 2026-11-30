import { NextLink, Text, cn } from '@vinaya/ui'
import { WRAP } from '../vinaya-process/_components/process-styles'
import { SITE_ROUTES } from './site-pages'

/** The Brain's pages in reading order: every page under `/brain` is here once, and the pager walks this list. */
export const BRAIN_PAGES = [
  { name: 'Mission Control', href: SITE_ROUTES.missionControl.href },
  { name: 'Statistics', href: '/brain/statistics' },
  { name: 'Findings', href: SITE_ROUTES.findings.href },
  { name: 'Proposals', href: '/brain/proposals' }
] as const

/** The page before and after the one at `href`, by position in `BRAIN_PAGES`; none past either end. */
export function brainNeighbours(href: string) {
  const at = BRAIN_PAGES.findIndex((page) => page.href === href)
  if (at < 0) return null
  return { at, prev: BRAIN_PAGES[at - 1], next: BRAIN_PAGES[at + 1] }
}

const CARD_LINK = 'rounded-xl border border-border/60 transition-colors hover:border-foreground/40'
const count = (i: number) => `0${i + 1} / 0${BRAIN_PAGES.length}`

/** The way on from one Brain page to the one before and the one after it. Renders nothing outside the Brain. */
export function BrainPager({ href }: { href: string }) {
  const around = brainNeighbours(href)
  if (!around) return null
  const { at, prev, next } = around
  return (
    <nav aria-label='Other Brain pages' className={cn(WRAP, 'grid gap-4 pt-16 pb-8 sm:grid-cols-2')}>
      {prev ? (
        <NextLink href={prev.href} variant='unstyled' className={cn(CARD_LINK, 'flex flex-col gap-1.5 p-6.5')}>
          <Text as='span' size='sm' family='mono' tone='muted'>
            ← {count(at - 1)}
          </Text>
          <Text as='span' size='lg' className='tracking-tight'>
            {prev.name}
          </Text>
        </NextLink>
      ) : (
        <span />
      )}
      {next && (
        <NextLink
          href={next.href}
          variant='unstyled'
          className={cn(CARD_LINK, 'flex flex-col items-end gap-1.5 p-6.5 text-right')}
        >
          <Text as='span' size='sm' family='mono' tone='muted'>
            {count(at + 1)} →
          </Text>
          <Text as='span' size='lg' className='tracking-tight'>
            {next.name}
          </Text>
        </NextLink>
      )}
    </nav>
  )
}
