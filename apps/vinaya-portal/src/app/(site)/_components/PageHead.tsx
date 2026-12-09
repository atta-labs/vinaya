import { Heading, NextLink, Text, cn } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { WRAP } from '../vinaya-process/_components/process-styles'
import { NamedIcon } from './icons'

/** The two fills a page's sections take in turn: the recessed one, then the page's own. The theme's other surfaces
 * are no use here: card and popover are one colour, and in the light scheme muted, accent and secondary are nearly
 * one, so two neighbours on them would read as one section. The footer's site map sits on the page's own fill, so a
 * page ends on the recessed one. */
const SECTION_FILLS = ['bg-muted text-foreground', 'bg-background text-foreground']

/** A section's fill and ink: `false` the page's own background, `true` the recessed one, a number the two
 * fills in turn (SECTION_FILLS). */
export const surface = (shade: boolean | number) =>
  typeof shade === 'number' ? SECTION_FILLS[shade % SECTION_FILLS.length] : shade ? 'bg-muted' : 'bg-background'

/**
 * The frame of one section of a page. Sections take the whole screen under the top bar, their content centred with
 * room around it. `shade` picks the fill: `false` the page's own background, `true` the recessed one, and a number
 * the two fills in turn (SECTION_FILLS), so each section reads as one screen. `top` keeps the content at the
 * top instead (a page's opening screen, whose head leads); `fill` off lets a short closing section be only as tall as
 * it is.
 */
export const band = (shade: boolean | number, { fill = true, top = false }: { fill?: boolean; top?: boolean } = {}) =>
  cn(
    'scroll-mt-14 py-8',
    surface(shade),
    fill && 'flex min-h-[calc(100dvh-3.5rem)] flex-col',
    fill && !top && 'justify-center'
  )

/** The way from a page or a section to the docs page that explains it: set as an eyebrow, at the far end of the
 * eyebrow's row, so it sits at the size of the product name across from it and never competes with the title. */
function DocsLink({ href, title }: { href: string; title: string }) {
  return (
    <NextLink href={href} variant='quiet' aria-label={`${title} docs`} className='shrink-0'>
      <Text as='span' variant='eyebrow'>
        Docs →
      </Text>
    </NextLink>
  )
}

/**
 * The words that open a page or a section, at one size everywhere: the product it belongs to, its icon and name, and
 * its one line. `level` 1 for a page, 2 for a section of one.
 */
export function HeadWords({
  tag,
  title,
  icon,
  line,
  level = 2,
  docs,
  center,
  children
}: {
  tag: string
  title: string
  /** Centred over what follows, as a section of the landing that opens on one wide scene. */
  center?: boolean
  /** The name whose drawn icon stands beside the title; none for a name with no drawing. */
  icon?: string
  line: ReactNode
  level?: 1 | 2
  /** The docs page that explains it, linked across from the product name. */
  docs?: string
  children?: ReactNode
}) {
  return (
    <div className={cn('flex flex-col gap-3', center ? 'items-center text-center' : 'items-start')}>
      <div className={cn('flex w-full items-baseline gap-6', center ? 'justify-center' : 'justify-between')}>
        <Text as='span' variant='eyebrow' tone='muted'>
          {tag}
        </Text>
        {docs && <DocsLink href={docs} title={title} />}
      </div>
      <div className={cn('flex flex-wrap items-center gap-4', center && 'justify-center')}>
        {icon && <NamedIcon name={icon} size='card' />}
        <Heading level={level} weight='normal' variant='page'>
          {title}
        </Heading>
      </div>
      <Text variant='lead' tone='muted' className='max-w-3xl'>
        {line}
      </Text>
      {children}
    </div>
  )
}

/** The head a plain page opens with: its words in the site's column, kept short so what the page shows follows on
 * the first screen. */
export function PageHead({
  tag,
  title,
  icon,
  line,
  wrap = WRAP,
  docs,
  children
}: {
  tag: string
  title: string
  icon?: string
  line: string
  docs?: string
  /** The page's own column, where it differs from the site's. */
  wrap?: string
  children?: ReactNode
}) {
  return (
    <div className={cn(wrap, 'pb-6')}>
      <HeadWords tag={tag} title={title} icon={icon} line={line} level={1} docs={docs}>
        {children}
      </HeadWords>
    </div>
  )
}
