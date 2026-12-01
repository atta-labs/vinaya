import type { ReactNode } from 'react'
import { NextLink, cn, Heading, Text } from '@vinaya/ui'
import { BrainPager } from '../BrainPager'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import { band, PageHead } from '../PageHead'

// One feature's page: what it is, its real view from home, what it shows, what it never does, how to use it, and
// the features on either side. The five feature pages differ only in their data.

interface FeaturePageProps {
  /** The page's own address: the pager under it walks on from here. */
  href: string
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

export function FeaturePage(props: FeaturePageProps) {
  const { href, name, lead, tags, docsHref, command, liveLabel, live, shows, never, use } = props
  return (
    <main className='bg-background text-foreground'>
      {/* the opening screen: the head, then the feature's own view */}
      <section aria-label={liveLabel} className={band(false, { top: true })}>
        <PageHead tag='Vinaya Brain' title={name} icon={name} line={lead} docs={docsHref}>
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
        </PageHead>

        <div className={WRAP}>{live}</div>
      </section>

      {/* how it works and what it never does: one band, the parts it is made of over the lines it never crosses */}
      <section className={band(true)}>
        <div className={cn(WRAP, 'flex flex-col gap-8')}>
          <div className='flex flex-col gap-3.5'>
            <Text as='span' variant='eyebrow' tone='muted'>
              {shows.eyebrow}
            </Text>
            <Heading level={2} weight='normal' variant='title'>
              {shows.title}
            </Heading>
          </div>
          <ul
            className={cn('grid gap-4 md:grid-cols-2', shows.items.length === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}
          >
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
            <Heading level={2} weight='normal' variant='title'>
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
      </section>

      <section className={band(false, { fill: false })}>
        <div className={WRAP}>
          <div className='flex flex-wrap items-center justify-between gap-8 rounded-2xl border border-border/60 bg-card p-6 sm:p-8'>
            <div className='flex flex-col gap-2.5'>
              <Heading level={2} weight='normal' variant='title'>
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
        {/* the way on to the other Brain pages, on the closing band: the site map under it takes the page's own fill */}
        <BrainPager href={href} />
      </section>
    </main>
  )
}
