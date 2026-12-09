import { Heading, Text, cn } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { WRAP } from '../vinaya-process/_components/process-styles'
import { band, HeadWords, PageHead } from './PageHead'
import { SiteVisualView } from './SiteVisual'
import type { SitePage, SiteVisual } from './site-pages'

/** What a page or a section shows, numbered. */
export function Shows({ items }: { items: readonly string[] }) {
  return (
    <ol className='flex flex-col border-t border-border/60'>
      {items.map((item, i) => (
        <li
          key={item}
          className='grid grid-cols-[3rem_minmax(0,1fr)] items-baseline gap-3 border-b border-border/60 py-6'
        >
          <Text as='span' size='sm' family='mono' tone='accent'>
            0{i + 1}
          </Text>
          <Text as='span' variant='lead'>
            {item}
          </Text>
        </li>
      ))}
    </ol>
  )
}

/** What a page or a section shows: a view the site already draws, or, where none exists yet, its points. */
function Body({ visual, shows }: { visual?: SiteVisual; shows?: readonly string[] }) {
  if (visual) {
    return (
      <div className='min-w-0'>
        <SiteVisualView visual={visual} />
      </div>
    )
  }
  return shows ? <Shows items={shows} /> : null
}

// One plain page: the menu it belongs to, its title in big letters and its one line. A page made of a menu column
// then gives each item of the column a section of its own, at the anchor its menu row opens; a page of one item
// shows that item's points.
// `blocks` gives a section, by its id, a whole block of its own in place of the plain one: a part the site already
// draws at full width, which carries the section's anchor itself.
// `bare` leaves the head out: the page opens straight on its first section, and keeps its title for screen readers.
// `hero` opens the page in place of the head: a screen of its own that carries the page's title itself.
// `lead` opens the page's body with blocks of its own, before its sections.
export function SitePageView({
  page,
  blocks,
  bare = false,
  shades,
  hero,
  lead
}: {
  page: SitePage
  blocks?: Readonly<Record<string, ReactNode>>
  bare?: boolean
  /** Which shade a plain section takes, by its id, where the blocks around it break the usual turn. */
  shades?: Readonly<Record<string, boolean | number>>
  /** The page's opening screen, drawn by the page itself, with the page's title as its heading. */
  hero?: ReactNode
  /** What the page draws before its sections, as whole blocks of its own. */
  lead?: ReactNode
}) {
  return (
    <main className='bg-background text-foreground'>
      {hero ? (
        hero
      ) : bare ? (
        <Heading level={1} className='sr-only'>
          {page.title}
        </Heading>
      ) : (
        // The page's opening screen: its head, then what it shows. On a page of one screen it is also the last, so it
        // takes the recessed fill, apart from the site map under it.
        <section className={band(!page.sections?.length, { top: true })}>
          <PageHead tag={page.tag} title={page.title} icon={page.icon} line={page.line} docs={page.docs} />
          {(page.visual || page.shows) && (
            <div className={WRAP}>
              <Body visual={page.visual} shows={page.shows} />
            </div>
          )}
        </section>
      )}
      {lead}
      {page.sections?.map((section, index) =>
        blocks?.[section.id] ? (
          <div key={section.id}>{blocks[section.id]}</div>
        ) : (
          // One screen a section, the theme's surfaces taking turns.
          <section key={section.id} id={section.id} className={band(shades?.[section.id] ?? index)}>
            <div className={cn(WRAP, 'flex flex-col gap-8')}>
              <HeadWords
                tag={section.tag}
                title={section.title}
                icon={section.title}
                line={section.line}
                docs={section.docs}
              />
              <Body visual={section.visual} shows={section.shows} />
            </div>
          </section>
        )
      )}
    </main>
  )
}
