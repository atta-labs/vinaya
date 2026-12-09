import { Heading, Text, cn } from '@vinaya/ui'
import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { ButtonLink } from '../landing/ButtonLink'
import { AuraGlow, type AuraPlace, type AuraShape } from '../AuraGlow'
import { LetterText } from '../hero-canvas/LetterText'
import { Figures } from './Figures'
import { Play } from './Play'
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
  /** the part's own drawing, playing over its name; a page without one opens on its name alone */
  mark?: ReactNode
  /** the colour its numbers and labels are marked in */
  accent: string
  auras: PartAuras
  tag: string
  /** the headline, one line per phrase */
  title: readonly string[]
  lead: string
  /** its docs page, where it has one */
  docs?: string
  /** the part in figures: the number and what it counts */
  stats: readonly (readonly [string, string])[]
  /** what it runs on: each tool's mark and name */
  stack: readonly { icon: ReactNode; name: string }[]
  /** the three things the page says, each with its picture */
  blocks: readonly PartBlockContent[]
  /** where to go next, told in its own words for the closing section, with its own mark and colour */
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
  accent: string
  href: string
  label: string
  eyebrow: string
  title: string
  lead: string
  docs?: string
}

/** every section's room above and below; the hero takes the whole first screen instead */
const SECTION = 'py-20 md:py-28'

/** The opening screen: the part's mark, its name, the headline, the lead and the way on. It fills the screen under
 * the top bar with its words in the middle, whether the part has a mark or not. */
export function PartHero({ page }: { page: PartLandingContent }) {
  return (
    <section className='relative flex min-h-[calc(100dvh-3.5rem)] flex-col justify-center overflow-hidden py-16'>
      <div className={cn(WRAP, 'relative')}>
        <Play className='mx-auto flex max-w-3xl flex-col items-center gap-6 text-center'>
          {page.mark}
          <span className={cn('-mt-2', page.accent)}>
            <Text as='span' variant='eyebrow'>
              <LetterText text={page.tag} mode='type' step={0.03} />
            </Text>
          </span>
          <Heading caps level={1} weight='medium' family='sans' variant='display'>
            {page.title.map((line, n) => (
              <span key={line} className='block'>
                <LetterText text={line} mode='flicker' delay={n * 0.25} />
              </span>
            ))}
          </Heading>
          <Text tracking='wide' caps variant='lead' tone='muted' weight='medium' className='max-w-2xl'>
            <LetterText text={page.lead} mode='type' delay={0.8} />
          </Text>
          <div className='after-words flex flex-wrap justify-center gap-3'>
            {page.docs && <ButtonLink href={page.docs}>Read the docs</ButtonLink>}
            <ButtonLink href={page.next.href} variant={page.docs ? 'outline' : 'default'}>
              {page.next.label}
              <ArrowRight />
            </ButtonLink>
          </div>
        </Play>
      </div>
    </section>
  )
}

/** One thing the page says: its number and eyebrow, its title, its line, and its picture beside them, the picture on
 * alternate sides down the page, over the aura its place and tone pick. */
export function PartBlock({
  block,
  index,
  accent,
  auras
}: {
  block: PartBlockContent
  index: number
  accent: string
  auras: PartAuras
}) {
  return (
    <section className={cn(SECTION, 'relative isolate')}>
      <AuraGlow
        at={auras.places[index % auras.places.length] ?? 'middle'}
        shape={auras.shape}
        strong={auras.strong}
        tone={auras.tones[index % auras.tones.length] ?? 'text-ring'}
      />
      <div className={cn(WRAP, 'grid items-center gap-10 md:grid-cols-2 md:gap-16')}>
        <div className={cn('grid place-items-center', index % 2 === 1 && 'md:order-2')}>
          {/* every picture is drawn on one 520 by 304 stage; it is scaled to its column, never redrawn */}
          <span aria-hidden='true' className='[zoom:0.64] sm:[zoom:0.95] md:[zoom:0.56] lg:[zoom:0.8] xl:[zoom:0.92]'>
            {block.art}
          </span>
        </div>
        <Play className='flex flex-col gap-4'>
          <span className={accent}>
            <Text as='span' variant='eyebrow' size='xs'>
              {String(index + 1).padStart(2, '0')} · {block.eyebrow}
            </Text>
          </span>
          <Heading caps level={2} weight='medium' family='sans' variant='page'>
            <LetterText text={block.title} mode='type' step={0.025} />
          </Heading>
          <Text variant='lead' tone='muted' className='max-w-md'>
            <LetterText text={block.line} mode='type' delay={block.title.length * 0.025 + 0.2} />
          </Text>
        </Play>
      </div>
    </section>
  )
}

/** The part in figures, and what it runs on: each tool's mark and name in a pill */
export function PartFigures({ stats, stack, accent }: Pick<PartLandingContent, 'stats' | 'stack' | 'accent'>) {
  return (
    <section className={cn(SECTION, 'relative')}>
      <div className={cn(WRAP, 'flex flex-col items-center gap-12')}>
        <Figures stats={stats} accent={accent} />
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

/** The close: where to go next, in its own words, with its own mark */
export function PartClose({ next }: { next: PartNext }) {
  return (
    <section className={SECTION}>
      <div className={WRAP}>
        <div className='grid items-center gap-10 rounded-2xl border border-border bg-card p-8 md:grid-cols-[minmax(0,1fr)_auto] md:gap-16 md:p-16'>
          <Play className='flex flex-col gap-5'>
            <span className={next.accent}>
              <Text as='span' variant='eyebrow' size='xs'>
                <LetterText text={next.eyebrow} mode='type' step={0.03} />
              </Text>
            </span>
            <Heading caps level={2} weight='medium' family='sans' variant='page'>
              <LetterText text={next.title} mode='type' step={0.025} />
            </Heading>
            <Text variant='lead' tone='muted' className='max-w-md'>
              {next.lead}
            </Text>
            <div className='mt-2 flex flex-wrap gap-3'>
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
          </Play>
          <div className='justify-self-center'>{next.mark}</div>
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
          <PartBlock key={block.title} block={block} index={i} accent={page.accent} auras={page.auras} />
        ))}
        <div className='bg-muted'>
          <PartFigures stats={page.stats} stack={page.stack} accent={page.accent} />
          <PartClose next={page.next} />
        </div>
      </main>
    </SkyPage>
  )
}
