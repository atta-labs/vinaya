'use client'

import { Heading } from '@vinaya/ui'
import { BrandIcon } from '@/process/components/BrandIcon'
import { ButtonLink } from '../landing/ButtonLink'
import { GITHUB } from '@/lib/github'
import { DOCS_HOME } from './HeroPortalCopy'

/* the factory opening's own words (the homepage's default): what Vinaya is, centred over the scene, the
   five steps in one row under that, which become one name, and the ways on. They are in the page's own render, so the title is
   there before any script has run, and all of it with none; an opening asked for by name has the hero's older words
   in their place (VinayaHeroEmblem.tsx). The scene (factory-scene.js) brings the steps in, and the ways on with
   the whole mark, by opacity and transform alone, and they stay; they hold their room from the start, so nothing around them moves. */

const STEPS = ['Define', 'Build', 'Merge', 'Learn', 'Propose']

/* the colour of the current in the unit's groove, as its lettering takes it */
const LIT = 'text-ring-ink dark:text-[color-mix(in_oklab,var(--ring)_66%,var(--foreground))]'

/** One name of the row, twice over: in the muted ink, and lit. `large`: the one name the five become, larger than them. */
function StepName({ large = false, children }: { large?: boolean; children: string }) {
  const set = large ? ({ variant: 'page', weight: 'semibold' } as const) : ({ size: '2xl', weight: 'medium' } as const)
  const small = large ? '' : 'max-sm:text-lg'
  return (
    <>
      <Heading plain {...set} family='sans' tone='muted' data-said className={`opacity-0 ${small}`}>
        {children}
      </Heading>
      <div
        aria-hidden
        data-lit
        className={`absolute inset-0 opacity-0 [text-shadow:0_0_1.4rem_color-mix(in_oklab,var(--ring)_50%,transparent)] ${LIT}`}
      >
        <Heading plain {...set} family='sans' className={`text-current ${small}`}>
          {children}
        </Heading>
      </div>
    </>
  )
}

export function FactoryCopy() {
  return (
    <div data-factory-copy className='pointer-events-none absolute inset-0 z-3 text-center'>
      {/* the words, the mark and the ways on are one group, a little over the hero's middle */}
      <div data-part='title' className='absolute inset-x-0 top-[clamp(4rem,calc(21vh-4.75rem),10rem)]'>
        {/* the title is set as the showcase pages' heads are (@vinaya/ui ShowcaseHead); the line under it says what it is, so
            it is second only to the name, and larger than the steps. The name alone is in the page's ink: the rest is muted,
            but for the step that is lit. Only a short window brings them down a size */}
        <Heading
          level={1}
          variant='display'
          weight='semibold'
          tone='foreground'
          className='m-0 [@media(max-height:46rem)]:text-6xl'
        >
          Vinaya
        </Heading>
        <Heading
          plain
          size='4xl'
          leading='tight'
          tracking='tight'
          weight='normal'
          tone='muted'
          className='m-0 mt-3 text-balance max-sm:mx-auto max-sm:mt-1.75 max-sm:max-w-[20rem] max-sm:text-3xl sm:pb-1.25 sm:[@media(max-height:46rem)]:pb-0'
        >
          The software factory for engineering teams
        </Heading>
        <ul
          data-part='steps'
          className='relative m-0 mt-[clamp(0.875rem,2.5vh,1.75rem)] flex list-none flex-wrap justify-center gap-x-8 p-0 max-sm:gap-x-4'
        >
          {STEPS.map((name) => (
            <li key={name} data-step className='relative'>
              <StepName>{name}</StepName>
            </li>
          ))}
          {/* the one name they become, over the middle of their row */}
          <li data-iterate className='absolute inset-0 flex items-center justify-center opacity-0'>
            <div className='relative'>
              <StepName large>Iterate</StepName>
            </div>
          </li>
        </ul>
        {/* the mark's room; the mark is four fifths of its height (factory-scene.js MARK) */}
        <div aria-hidden className='h-[50vh]' />
        {/* close under the mark. Out of sight, and out of the keyboard's way, until the mark is whole (hero-core.css) */}
        <div data-part='ways' data-ways className='pointer-events-auto flex justify-center gap-3'>
          <ButtonLink href={GITHUB} size='default'>
            <BrandIcon brand='github' />
            View on GitHub
          </ButtonLink>
          <ButtonLink href={DOCS_HOME} variant='outline' size='default' className='bg-background dark:bg-background'>
            Read the docs
          </ButtonLink>
        </div>
      </div>
    </div>
  )
}
