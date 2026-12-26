'use client'

import { ShowcaseGrid, ShowcaseHeading, ShowcaseTile, ShowcaseTilePicture } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { LogFeedPeek, MissionControlPeek } from '../../brain/mission-control/_components/MissionControlShowcase'
import { HarnessWorkflowTile } from './product-showcase/HarnessWorkflowTile'
import { EngineCompileTile, SdkAgentTile } from './product-showcase/TileStories'
import { FACTORY_HREF } from '../site-pages'
import { TileLinkTitle } from '../TileLinkTitle'
import { More } from './ProductFamily'
import { PART_WORDS, type PartKey } from './part-words'

/* What Vinaya is, said once between the hero and the parts: one statement in the middle of the screen (the
   showcase's section heading), and under it the five parts in brief, each tile a link to its section. The parts
   follow it on the page: the harness in three steps (HarnessSteps.tsx), the Log and the Brain (ProductStory,
   ProductFamily.tsx), then the Engine and the Log SDK. */

const STATEMENT = 'Approve the plan. Get merged code. Every run makes the next one better.'

/* The picture boxes, sharp rather than faded at their foot, one height to a row. Each height is set, never its
   content's: a picture is drawn only once its tile nears the screen (ShowcaseWhenNear), so a box as tall as its content
   would be empty until then and push the page down under the reader when it fills. */
const ROW_ONE = 'h-56 lg:h-56 mask-none'
const ROW_TWO = 'h-72 lg:h-72 mask-none'

/** The five parts in brief, each a tile linking down to its own section, in the bento grid Mission Control's
 * "Nothing hidden, nothing guessed" uses, in the order of one task's story: the harness runs it, the Log records it,
 * the Brain reads the record; then the Engine that runs it and the Log SDK for your own workflow, in the wide
 * cells under them. Names and lines come from part-words.ts, the same the sections and the portals use. */
const PARTS: readonly {
  key: PartKey
  picture: ReactNode
  size?: 'sm' | 'md' | 'full'
  pictureClassName?: string
  className?: string
}[] = [
  {
    key: 'harness',
    picture: <HarnessWorkflowTile />,
    // the task's story in one row, harness, Log and Brain; the Engine and the Log SDK under it
    size: 'sm',
    pictureClassName: ROW_ONE
  },
  { key: 'log', picture: <LogFeedPeek />, size: 'sm', pictureClassName: ROW_ONE },
  {
    key: 'brain',
    picture: <MissionControlPeek />,
    size: 'sm',
    // two to a row (between md and xl) five tiles leave one alone: there the Brain goes last, across the whole row,
    // so Mission Control's board has room
    pictureClassName: 'h-56 md:h-46 lg:h-56 xl:h-56 mask-none',
    className: 'md:max-xl:order-last md:max-xl:col-span-6'
  },
  {
    key: 'engine',
    picture: <EngineCompileTile />,
    size: 'md',
    pictureClassName: ROW_TWO
  },
  { key: 'sdk', picture: <SdkAgentTile />, size: 'md', pictureClassName: ROW_TWO }
]

export function VinayaIntro() {
  return (
    <section
      id='vinaya'
      className='relative isolate flex min-h-dvh w-full snap-start flex-col items-center justify-center px-[clamp(1rem,8vw,8rem)] py-24'
    >
      <ShowcaseHeading
        id='vinaya-title'
        title={STATEMENT}
        line={
          <>
            Harness runs the agents to merge. Log records every step. Brain learns from it.
            {/* the factory's page, which tells the three as one line, where every part's own link stands */}
            <More href={`${FACTORY_HREF}#the-line`}>See the line</More>
          </>
        }
        className='w-full max-w-6xl'
      >
        {/* the five parts as cards of their own on the sky, each lit under the pointer */}
        <ShowcaseGrid alive className='w-full text-left'>
          {PARTS.map((part) => (
            <ShowcaseTile
              key={part.key}
              href={`#${PART_WORDS[part.key].id}`}
              wordsFirst
              compact
              live
              size={part.size}
              pictureClassName={part.pictureClassName}
              className={part.className}
              picture={
                // under the pointer the picture rises a little, as if it were being opened
                <div className='h-full transition-transform duration-500 ease-out group-hover:-translate-y-2 motion-reduce:transition-none'>
                  <ShowcaseTilePicture className='px-1.5 pt-1 pb-0 lg:px-1.5 lg:pt-1'>
                    {part.picture}
                  </ShowcaseTilePicture>
                </div>
              }
              title={<TileLinkTitle icon={PART_WORDS[part.key].icon} name={PART_WORDS[part.key].title} />}
            >
              {/* balanced, so a line never ends on one word alone; it keeps its line count, so no tile grows */}
              <span className='block text-base text-balance'>{PART_WORDS[part.key].short}</span>
            </ShowcaseTile>
          ))}
        </ShowcaseGrid>
      </ShowcaseHeading>
    </section>
  )
}
