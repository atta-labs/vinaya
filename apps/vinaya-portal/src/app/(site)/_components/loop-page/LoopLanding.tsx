import { Heading, Text, cn } from '@vinaya/ui'
import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { ButtonLink } from '../landing/ButtonLink'
import { LoopMark } from '../LoopPanel'
import { AuraGlow, type AuraPlace, type AuraShape } from '../AuraGlow'
import { LetterText } from '../hero-canvas/LetterText'
import { Figures } from './Figures'
import { Play } from './Play'
import { SkyPage } from '../hero-canvas/SkyPage'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import { type LoopKind, loopAccent } from './accent'

/** A review loop's page, written as a landing page: a few big words, one picture each. */
export interface LoopLandingContent {
  kind: LoopKind
  tag: string
  /** the headline, one line per phrase */
  title: readonly string[]
  lead: string
  docs: string
  /** the loop in figures: the number and what it counts */
  stats: readonly (readonly [string, string])[]
  /** what the loop runs on: each tool's mark and name */
  stack: readonly { icon: ReactNode; name: string }[]
  /** the three things the page says, each with its picture */
  blocks: readonly { eyebrow: string; title: string; line: string; art: ReactNode }[]
  /** where to go next: the other loop, told in its own words for the closing section */
  next: { kind: LoopKind; href: string; label: string; eyebrow: string; title: string; lead: string; docs: string }
}

const SECTION = 'py-20 md:py-28'
/** each page's auras, one to a block: its own colours (no colour shared between the two pages), where on the screen
    each sits, and its own set of shapes, so no aura on the site is drawn like another (AuraGlow.tsx) */
const AURAS: Record<
  LoopKind,
  { tones: readonly string[]; places: readonly AuraPlace[]; shape: AuraShape; strong?: boolean }
> = {
  plan: { tones: ['text-chart-5', 'text-chart-2', 'text-ring'], places: ['left', 'right', 'middle'], shape: 1 },
  // teal reads faint against the dark, so the dev page's middle aura is drawn stronger
  dev: {
    tones: ['text-success', 'text-chart-4', 'text-chart-3'],
    places: ['right', 'left', 'middle'],
    shape: 2,
    strong: true
  }
}

export function LoopLanding({ page }: { page: LoopLandingContent }) {
  const accent = loopAccent(page.kind)
  return (
    <SkyPage density={0.35}>
      <main className='text-foreground'>
        <section className='relative overflow-hidden py-24 md:py-36'>
          <div className={cn(WRAP, 'relative')}>
            <Play className='mx-auto flex max-w-3xl flex-col items-center gap-6 text-center'>
              <LoopMark kind={page.kind} arrive />
              <span className={cn('-mt-2', accent)}>
                <Text as='span' variant='eyebrow'>
                  <LetterText text={page.tag} mode='type' step={0.03} />
                </Text>
              </span>
              <Heading level={1} weight='medium' family='sans' variant='display' className='uppercase'>
                {page.title.map((line, n) => (
                  <span key={line} className='block'>
                    <LetterText text={line} mode='flicker' delay={n * 0.25} />
                  </span>
                ))}
              </Heading>
              <Text variant='lead' tone='muted' weight='medium' className='max-w-2xl uppercase tracking-wide'>
                <LetterText text={page.lead} mode='type' delay={0.8} />
              </Text>
              <div className='after-words flex flex-wrap justify-center gap-3'>
                <ButtonLink href={page.docs}>Read the docs</ButtonLink>
                <ButtonLink href={page.next.href} variant='outline'>
                  {page.next.label}
                  <ArrowRight />
                </ButtonLink>
              </div>
            </Play>
          </div>
        </section>

        {page.blocks.map((block, i) => (
          <section key={block.title} className={cn(SECTION, 'relative isolate')}>
            <AuraGlow
              at={AURAS[page.kind].places[i % AURAS[page.kind].places.length] ?? 'middle'}
              shape={AURAS[page.kind].shape}
              strong={AURAS[page.kind].strong}
              tone={AURAS[page.kind].tones[i % AURAS[page.kind].tones.length] ?? 'text-ring'}
            />
            <div className={cn(WRAP, 'grid items-center gap-10 md:grid-cols-2 md:gap-16')}>
              <div className={cn('grid place-items-center', i % 2 === 1 && 'md:order-2')}>
                {/* every picture is drawn on one 520 by 304 stage; it is scaled to its column, never redrawn */}
                <span
                  aria-hidden='true'
                  className='[zoom:0.64] sm:[zoom:0.95] md:[zoom:0.56] lg:[zoom:0.8] xl:[zoom:0.92]'
                >
                  {block.art}
                </span>
              </div>
              <Play className='flex flex-col gap-4'>
                <span className={accent}>
                  <Text as='span' variant='eyebrow' size='xs'>
                    {String(i + 1).padStart(2, '0')} · {block.eyebrow}
                  </Text>
                </span>
                <Heading level={2} weight='medium' family='sans' variant='page' className='uppercase'>
                  <LetterText text={block.title} mode='type' step={0.025} />
                </Heading>
                <Text variant='lead' tone='muted' className='max-w-md'>
                  <LetterText text={block.line} mode='type' delay={block.title.length * 0.025 + 0.2} />
                </Text>
              </Play>
            </div>
          </section>
        ))}

        {/* the loop in figures and the close share one recessed band: the blocks above sit on the sky, the site map
            under it on the page's own fill, and the theme has no third fill that both schemes tell apart */}
        <div className='bg-muted'>
          {/* the loop in figures, and what it runs on */}
          <section className='relative py-20 md:py-28'>
            <div className={cn(WRAP, 'flex flex-col items-center gap-12')}>
              <Figures stats={page.stats} accent={accent} />
              <div className='flex flex-col items-center gap-4'>
                <Text as='span' variant='eyebrow' size='sm' tone='muted'>
                  Runs on
                </Text>
                <ul className='m-0 flex list-none flex-wrap justify-center gap-3 p-0'>
                  {page.stack.map((tool) => (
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

          {/* the close: the other loop, in its own words, with its own mark */}
          <section className='py-20 md:py-28'>
            <div className={WRAP}>
              <div className='grid items-center gap-10 rounded-2xl border border-border bg-card p-8 md:grid-cols-[minmax(0,1fr)_auto] md:gap-16 md:p-16'>
                <Play className='flex flex-col gap-5'>
                  <span className={loopAccent(page.next.kind)}>
                    <Text as='span' variant='eyebrow' size='xs'>
                      <LetterText text={page.next.eyebrow} mode='type' step={0.03} />
                    </Text>
                  </span>
                  <Heading level={2} weight='medium' family='sans' variant='page' className='uppercase'>
                    <LetterText text={page.next.title} mode='type' step={0.025} />
                  </Heading>
                  <Text variant='lead' tone='muted' className='max-w-md'>
                    {page.next.lead}
                  </Text>
                  <div className='mt-2 flex flex-wrap gap-3'>
                    <ButtonLink href={page.next.href}>
                      {page.next.label}
                      <ArrowRight />
                    </ButtonLink>
                    <ButtonLink href={page.next.docs} variant='outline'>
                      Read the docs
                    </ButtonLink>
                  </div>
                </Play>
                <div className='justify-self-center'>
                  <LoopMark kind={page.next.kind} running />
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>
    </SkyPage>
  )
}
