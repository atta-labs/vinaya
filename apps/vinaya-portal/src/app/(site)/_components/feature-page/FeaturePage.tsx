import type { ReactNode } from 'react'
import { NextLink, cn, Heading, Text } from '@vinaya/ui'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import { band, HeadWords } from '../PageHead'

// One feature as a section of its product's page: what it is, its real view from home, what it shows, what it never
// does, and how to use it. The Brain's feature sections differ only in their data.

export interface FeatureSectionProps {
  /** The section's anchor on its page: the menu row and the hero's part open it here. */
  id: string
  /** Which of the site's two section fills it takes (see `band`). */
  shade: boolean | number
  /** The word over the title: the step of the product this feature is. */
  eyebrow: string
  /** The feature's name; its drawn icon is the one the icon registry holds for that name. */
  name: string
  lead: string
  tags: readonly string[]
  docsHref: string
  command?: string
  liveLabel: string
  live: ReactNode
  shows: {
    eyebrow: string
    title: string
    items: readonly { title: string; line: string; href: string; icon: (className: string) => ReactNode }[]
  }
  never: { eyebrow: string; title: ReactNode; lead: string; items: readonly [string, string][] }
  use: { title: string; line: string; code: readonly string[] }
}

const CARD_LINK = 'rounded-xl border border-border/60 transition-colors hover:border-foreground/40'

export function FeatureSection(props: FeatureSectionProps) {
  const { id, shade, eyebrow, name, lead, tags, docsHref, command, liveLabel, live, shows, never, use } = props
  return (
    <section id={id} aria-label={name} className={band(shade)}>
      {/* the head, then the feature's own view */}
      <div className={cn(WRAP, 'flex flex-col gap-8')}>
        <HeadWords tag={eyebrow} title={name} icon={name} line={lead} docs={docsHref}>
          <div className='flex flex-wrap items-center gap-x-5 gap-y-3 pt-1'>
            <ul className='flex flex-wrap gap-2'>
              {tags.map((tag) => (
                <Text
                  as='li'
                  family='mono'
                  size='xs'
                  tone='muted'
                  key={tag}
                  className='rounded-full border border-border/60 px-2.5 py-1'
                >
                  {tag}
                </Text>
              ))}
            </ul>
            {command && (
              <Text as='span' family='mono' size='sm'>
                <Text as='span' family='mono' size='sm' tone='muted'>
                  ${' '}
                </Text>
                {command}
              </Text>
            )}
          </div>
        </HeadWords>
        <div role='img' aria-label={liveLabel}>
          {live}
        </div>
      </div>

      {/* how it works and what it never does: the parts it is made of over the lines it never crosses */}
      <div className={cn(WRAP, 'mt-20 flex flex-col gap-8')}>
        <div className='flex flex-col gap-3.5'>
          <Text as='span' variant='eyebrow' tone='muted'>
            {shows.eyebrow}
          </Text>
          <Heading level={3} weight='normal' variant='title'>
            {shows.title}
          </Heading>
        </div>
        <ul className={cn('grid gap-4 md:grid-cols-2', shows.items.length === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}>
          {shows.items.map((item) => (
            <li key={item.title}>
              <NextLink
                href={item.href}
                variant='unstyled'
                className={cn(CARD_LINK, 'flex h-full flex-col gap-4 bg-card p-5')}
              >
                {item.icon('size-8')}
                <span className='flex flex-col gap-2'>
                  <Text tracking='tight' as='span' size='lg' leading='tight'>
                    {item.title}
                  </Text>
                  <Text as='span' size='md' tone='muted' leading='normal'>
                    {item.line}
                  </Text>
                </span>
              </NextLink>
            </li>
          ))}
        </ul>
      </div>
      <div className={cn(WRAP, 'mt-20 grid items-start gap-10 lg:grid-cols-2')}>
        <div className='flex flex-col gap-3.5'>
          <Text as='span' variant='eyebrow' tone='muted'>
            {never.eyebrow}
          </Text>
          <Heading level={3} weight='normal' variant='title'>
            {never.title}
          </Heading>
          <Text tone='muted' className='mt-1.5'>
            {never.lead}
          </Text>
        </div>
        <ol className='flex flex-col border-t border-border/60'>
          {never.items.map(([title, line], i) => (
            <li key={title} className='grid grid-cols-[3rem_minmax(0,1fr)] gap-3 border-b border-border/60 py-4'>
              <Text as='span' size='sm' family='mono' tone='accent' leading='relaxed'>
                0{i + 1}
              </Text>
              <Text as='span' size='md' leading='normal'>
                {title} <span className='text-muted-foreground'>{line}</span>
              </Text>
            </li>
          ))}
        </ol>
      </div>

      {/* the closing card: how to use it */}
      <div className={cn(WRAP, 'mt-20')}>
        <div className='flex flex-wrap items-center justify-between gap-8 rounded-2xl border border-border/60 bg-card p-6 sm:p-8'>
          <div className='flex flex-col gap-2.5'>
            <Heading level={3} weight='normal' variant='title'>
              {use.title}
            </Heading>
            <Text tone='muted'>{use.line}</Text>
          </div>
          <Text
            as='pre'
            family='mono'
            size='sm'
            leading='loose'
            className='max-w-full overflow-x-auto rounded-lg border border-border/60 bg-background px-5 py-4'
          >
            {use.code.map((line, i) => (
              <span key={line} className={cn('block', i > 0 && 'text-muted-foreground')}>
                {line.startsWith('$ ') ? (
                  <>
                    <span className='text-muted-foreground'>$ </span>
                    {line.slice(2)}
                  </>
                ) : (
                  line
                )}
              </span>
            ))}
          </Text>
        </div>
      </div>
    </section>
  )
}
