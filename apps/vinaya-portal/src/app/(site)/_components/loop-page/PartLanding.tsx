import { ShowcaseHead, ShowcaseHeading, Text, cn } from '@vinaya/ui'
import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { ButtonLink } from '../landing/ButtonLink'
import { AuraGlow, type AuraPlace, type AuraShape } from '../AuraGlow'
import { Figures } from './Figures'
import { SkyPage } from '../hero-canvas/SkyPage'
import { WRAP } from '../../vinaya-process/_components/process-styles'

/** A page's auras, one to a block: its own colours (no colour shared between two pages), where on the screen each
 * sits, and its own shape, so no aura on the site is drawn like another (AuraGlow.tsx). */
export interface PartAuras {
  tones: readonly string[]
  places: readonly AuraPlace[]
  shape: AuraShape
  /** drawn stronger, for a tone that reads faint against the dark */
  strong?: boolean
}

/** A part of the Harness told as a landing page: a few big words, one picture each. The two review loops' pages and
 * the Engine's are all this page, built from the same sections below with their own words, pictures and mark, so a
 * change to a section changes it on all three. */
export interface PartLandingContent {
  /** the part's own drawing, above its name; a page without one opens on its name alone */
  mark?: ReactNode
  auras: PartAuras
  tag: string
  /** the headline's two lines: the title, then the faded line under it */
  title: readonly [string, string]
  lead: string
  /** its docs page, where it has one */
  docs?: string
  /** the part in figures: the number and what it counts */
  stats: readonly (readonly [string, string])[]
  /** what it runs on: each tool's mark and name */
  stack: readonly { icon: ReactNode; name: string }[]
  /** the three things the page says, each with its picture */
  blocks: readonly PartBlockContent[]
  /** where to go next, told in its own words for the closing section, with its own mark */
  next: PartNext
}

export interface PartBlockContent {
  eyebrow: string
  title: string
  line: string
  art: ReactNode
}

export interface PartNext {
  mark: ReactNode
  href: string
  label: string
  eyebrow: string
  title: string
  lead: string
  docs?: string
}

/** every section's room above and below; the hero takes the whole first screen instead */
const SECTION = 'py-20 md:py-28'

/** An id from words: lower case, one dash between them */
const slug = (words: string): string => words.toLowerCase().replace(/[^a-z0-9]+/g, '-')

/** The opening screen: the part's mark, its name, the headline, the lead and the way on, on the library's page head,
 * centred. It fills the screen under the top bar with its words in the middle, whether the part has a mark or not. */
export function PartHero({ page }: { page: PartLandingContent }) {
  const [title, line] = page.title
  return (
    <section className='relative flex min-h-[calc(100dvh-3.5rem)] flex-col justify-center overflow-hidden py-16'>
      <div className={cn(WRAP, 'relative')}>
        <ShowcaseHead
          center
          mark={page.mark}
          eyebrow={page.tag}
          titleId={`${slug(page.tag)}-title`}
          title={title}
          line={line}
          actions={
            <>
              {page.docs && <ButtonLink href={page.docs}>Read the docs</ButtonLink>}
              <ButtonLink href={page.next.href} variant={page.docs ? 'outline' : 'default'}>
                {page.next.label}
                <ArrowRight />
              </ButtonLink>
            </>
          }
        >
          {page.lead}
        </ShowcaseHead>
      </div>
    </section>
  )
}

/** One thing the page says: a section heading (its number and name as a muted eyebrow, its title and its line) over its
 * picture, over the aura its place and tone pick. */
export function PartBlock({ block, index, auras }: { block: PartBlockContent; index: number; auras: PartAuras }) {
  return (
    <ShowcaseHeading
      id={`${slug(block.eyebrow)}-${index + 1}`}
      eyebrow={`${String(index + 1).padStart(2, '0')} · ${block.eyebrow}`}
      eyebrowTone='muted'
      title={block.title}
      line={block.line}
      className={cn(WRAP, SECTION, 'relative isolate')}
    >
      <AuraGlow
        at={auras.places[index % auras.places.length] ?? 'middle'}
        shape={auras.shape}
        strong={auras.strong}
        tone={auras.tones[index % auras.tones.length] ?? 'text-ring'}
      />
      <div className='grid place-items-center'>
        {/* every picture is drawn on one 520 by 304 stage; it is scaled to its column, never redrawn */}
        <span aria-hidden='true' className='[zoom:0.64] sm:[zoom:0.95] md:[zoom:0.56] lg:[zoom:0.8] xl:[zoom:0.92]'>
          {block.art}
        </span>
      </div>
    </ShowcaseHeading>
  )
}

/** The part in figures, and what it runs on: each tool's mark and name in a pill */
export function PartFigures({ stats, stack }: Pick<PartLandingContent, 'stats' | 'stack'>) {
  return (
    <section className={cn(SECTION, 'relative')}>
      <div className={cn(WRAP, 'flex flex-col items-center gap-12')}>
        <Figures stats={stats} />
        <div className='flex flex-col items-center gap-4'>
          <Text as='span' variant='eyebrow' size='sm' tone='muted'>
            Runs on
          </Text>
          <ul className='m-0 flex list-none flex-wrap justify-center gap-3 p-0'>
            {stack.map((tool) => (
              <li
                key={tool.name}
                className='flex h-13 items-center gap-3 rounded-full border border-border bg-background pr-5 pl-3'
              >
                <span className='grid size-7 place-items-center rounded-full border border-border bg-card text-muted-foreground [&_svg]:size-3.5'>
                  {tool.icon}
                </span>
                <Text as='span' size='lg' weight='medium' leading='none'>
                  {tool.name}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

/** The close: where to go next, in its own words, with its own mark, on a section heading */
export function PartClose({ next }: { next: PartNext }) {
  return (
    <section className={SECTION}>
      <div className={WRAP}>
        <div className='flex flex-col items-center gap-8 rounded-2xl border border-border bg-card p-8 md:p-16'>
          {next.mark}
          <ShowcaseHeading
            id={`${slug(next.title)}-next`}
            eyebrow={next.eyebrow}
            eyebrowTone='muted'
            title={next.title}
            line={next.lead}
          >
            <div className='flex flex-wrap justify-center gap-3'>
              <ButtonLink href={next.href}>
                {next.label}
                <ArrowRight />
              </ButtonLink>
              {next.docs && (
                <ButtonLink href={next.docs} variant='outline'>
                  Read the docs
                </ButtonLink>
              )}
            </div>
          </ShowcaseHeading>
        </div>
      </div>
    </section>
  )
}

/** The whole page, the same sections in the same order for every part: the hero, the blocks, then the figures and the
 * close on one recessed band. The blocks sit on the sky and the site map under the band on the page's own fill, and
 * the theme has no third fill that both schemes tell apart. */
export function PartLanding({ page }: { page: PartLandingContent }) {
  return (
    <SkyPage density={0.35}>
      <main className='text-foreground'>
        <PartHero page={page} />
        {page.blocks.map((block, i) => (
          <PartBlock key={block.title} block={block} index={i} auras={page.auras} />
        ))}
        <div className='bg-muted'>
          <PartFigures stats={page.stats} stack={page.stack} />
          <PartClose next={page.next} />
        </div>
      </main>
    </SkyPage>
  )
}
