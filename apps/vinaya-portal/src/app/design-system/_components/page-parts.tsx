import {
  Badge,
  type BadgeTone,
  cn,
  Code,
  Heading,
  type HeadingLevel,
  ShowcaseHead,
  Text,
  type TextSize,
  type TypeTone
} from '@vinaya/ui'
import type { ReactNode } from 'react'

/* What every design system page is told with, over the library's own parts: its opening words, a section with its anchor,
   a list between hairlines, and a sentence whose code is set as code. */

/** Where an anchor stops: under the bar, with some air. */
export const ANCHOR = 'scroll-mt-20'

/** A sentence from the data: what stands between backticks is code. */
export function Words({ children }: { children: string }) {
  return children.split('`').map((part, at) => (at % 2 ? <Code key={at}>{part}</Code> : part))
}

/** A paragraph from the data. */
export function Line({
  children,
  size = 'sm',
  tone = 'muted',
  className
}: {
  children: string
  size?: TextSize
  tone?: TypeTone
  className?: string
}) {
  return (
    <Text size={size} tone={tone} leading='relaxed' className={className}>
      <Words>{children}</Words>
    </Text>
  )
}

/** The page's opening words: where it stands, how far it is, its name and what it says. */
export function PageHead({
  part,
  badge,
  title,
  second,
  actions,
  children
}: {
  /** What the page belongs to inside the design system. */
  part: string
  badge?: { tone: BadgeTone; words: string }
  title: string
  /** The title's second line, faded. */
  second: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <ShowcaseHead
      titleId={PAGE_TITLE}
      eyebrow={
        <Text as='span' variant='eyebrow' tone='muted'>
          Design system
        </Text>
      }
      context={
        <Text as='span' variant='eyebrow' tone='accent'>
          {part}
        </Text>
      }
      badge={
        badge && (
          <Badge variant='status' size='sm' tone={badge.tone}>
            {badge.words}
          </Badge>
        )
      }
      title={title}
      line={second}
      actions={actions}
    >
      {children}
    </ShowcaseHead>
  )
}

export const PAGE_TITLE = 'design-system-title'

/** One section: its anchor, its title and its line, over what it shows. */
export function PageSection({
  id,
  level = 2,
  title,
  line,
  className,
  children
}: {
  id: string
  /** 3 for a part of a larger section. */
  level?: Extract<HeadingLevel, 2 | 3>
  title: string
  line?: string
  className?: string
  children?: ReactNode
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={cn('flex flex-col gap-8', ANCHOR, className)}>
      <div className='flex flex-col gap-3'>
        <Heading id={`${id}-title`} level={level} variant='title' weight='semibold' tone='foreground'>
          {title}
        </Heading>
        {line && (
          <Line size='md' className='max-w-160'>
            {line}
          </Line>
        )}
      </div>
      {children}
    </section>
  )
}

/** Rows between hairlines, the first and the last closed too. */
export function Rows({ ordered, className, children }: { ordered?: boolean; className?: string; children: ReactNode }) {
  const List = ordered ? 'ol' : 'ul'
  return (
    <List className={cn('flex flex-col divide-y divide-border border-y border-border', className)}>{children}</List>
  )
}

/** A number in the site's accent, in mono: a row's own. */
export function Ordinal({ at }: { at: number }) {
  return (
    <Text as='span' size='sm' family='mono' tone='accent'>
      {String(at + 1).padStart(2, '0')}
    </Text>
  )
}

/** A plain fact in mono: a class, a size, a name. */
export function Fact({
  children,
  tone = 'muted',
  className
}: {
  children: ReactNode
  tone?: TypeTone
  className?: string
}) {
  return (
    <Text as='span' size='xs' family='mono' tone={tone} className={className}>
      {children}
    </Text>
  )
}
