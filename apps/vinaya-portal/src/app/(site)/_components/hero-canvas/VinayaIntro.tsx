'use client'

import { ArrowUpRight } from 'lucide-react'
import { useRef } from 'react'
import { Heading, type ShowcaseColor, ShowcaseGrid, ShowcaseTile, ShowcaseTilePicture, Text } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { StatisticsPeek } from '../../brain/statistics/_components/StatisticsShowcase'
import { EngineTileShot, HarnessTileShot, LogTileShot, SdkTileShot } from './product-showcase/PartShots'
import { NamedIcon } from '../icons'
import { PART_WORDS, type PartKey } from './part-words'
import { LetterText, usePlay } from './LetterText'

/* What Vinaya is, said once between the hero and the parts: one statement in the middle of the screen, typed in
   letter by letter (LetterText.tsx), and under it the five parts in brief, each tile a link to its section: the
   harness's agents' turns (Mission Control's), the Brain's first Statistics answer, the Engine's run, the Log's events
   and the Log SDK's calls. The parts follow it on the page: the harness, as its Life cycle
   (LifeCycleOpened.tsx), then the Engine, the Log, the Log SDK and the Brain (ProductFamily.tsx). */

const STATEMENT = 'Vinaya sees how your agents work, and makes them better.'

/** The five parts in brief, each a tile linking down to its own section, in the bento grid Mission Control's
 * "Nothing hidden, nothing guessed" uses, in the order of one task's story: the harness runs it, the Log records it,
 * the Brain reads the record; then the Engine and the Log SDK, the two ways to bring your own workflow, in the wide
 * cells under them. Names and lines come from part-words.ts, the same the sections and the portals use. */
const parts = (
  logoUrl: string | null
): readonly {
  key: PartKey
  picture: ReactNode
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  size?: 'sm' | 'md' | 'full'
  className?: string
}[] => [
  {
    key: 'harness',
    picture: <HarnessTileShot logoUrl={logoUrl} alone />,
    colors: ['orange'],
    // the task's story in one row, harness, Log and Brain; the two ways to bring your own workflow under it
    size: 'sm'
  },
  { key: 'log', picture: <LogTileShot />, colors: ['green'], size: 'sm' },
  { key: 'brain', picture: <StatisticsPeek answer='q4' />, colors: ['purple'], size: 'sm' },
  { key: 'engine', picture: <EngineTileShot />, colors: ['purple', 'orange'], size: 'md' },
  { key: 'sdk', picture: <SdkTileShot />, colors: ['green', 'purple'], size: 'md' }
]

export function VinayaIntro({ logoUrl }: { logoUrl: string | null }) {
  const ref = useRef<HTMLDivElement>(null)
  usePlay(ref)
  return (
    <section
      id='vinaya'
      className='relative isolate flex min-h-dvh w-full snap-start flex-col items-center justify-center px-[clamp(1rem,8vw,8rem)] py-24 text-center'
    >
      <div ref={ref} className='flex flex-col items-center'>
        <Text variant='eyebrow' tone='accent' className='m-0 mb-8'>
          What Vinaya is
        </Text>
        <Heading caps level={2} variant='page' weight='medium' family='sans' className='m-0 max-w-4xl text-balance'>
          <LetterText text={STATEMENT} mode='type' step={0.02} />
        </Heading>
        <Text variant='intro' tone='muted' className='m-0 mt-8'>
          <LetterText
            text='Vinaya Brain reads the Log and proposes changes for your team to approve.'
            mode='type'
            delay={1.2}
          />
        </Text>
      </div>
      <ShowcaseGrid className='mt-12 w-full max-w-6xl text-left'>
        {parts(logoUrl).map((part) => (
          <ShowcaseTile
            key={part.key}
            href={`#${PART_WORDS[part.key].id}`}
            wordsFirst
            compact
            colors={part.colors}
            size={part.size}
            className={part.className}
            picture={
              // under the pointer the picture rises a little, as if it were being opened
              <div className='h-full transition-transform duration-500 ease-out group-hover:-translate-y-2 motion-reduce:transition-none'>
                <ShowcaseTilePicture>{part.picture}</ShowcaseTilePicture>
              </div>
            }
            title={
              <span className='flex w-full items-center gap-2.5 text-xl lg:text-2xl'>
                <NamedIcon name={PART_WORDS[part.key].icon} size='heading' />
                {PART_WORDS[part.key].title}
                {/* the tile is a link: its arrow, faint at rest, lights and moves out under the pointer */}
                <span
                  aria-hidden
                  className='ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-all duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:border-foreground/40 group-hover:bg-foreground group-hover:text-background motion-reduce:transition-none'
                >
                  <ArrowUpRight className='size-4' />
                </span>
              </span>
            }
          >
            <span className='text-base'>{PART_WORDS[part.key].short}</span>
          </ShowcaseTile>
        ))}
      </ShowcaseGrid>
    </section>
  )
}
