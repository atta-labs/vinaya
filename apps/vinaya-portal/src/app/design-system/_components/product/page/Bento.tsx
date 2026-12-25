'use client'

import { MotionProvider, ShowcaseGrid, ShowcaseTile, ShowcaseTilePicture } from '@vinaya/ui'
import type { ComponentType } from 'react'
import { PART_WORDS, type PartKey } from '../../../../(site)/_components/hero-canvas/part-words'
import { HarnessWorkflowTile } from '../../../../(site)/_components/hero-canvas/product-showcase/HarnessWorkflowTile'
import {
  EngineCompileTile,
  SdkAgentTile
} from '../../../../(site)/_components/hero-canvas/product-showcase/TileStories'
import { TileLinkTitle } from '../../../../(site)/_components/TileLinkTitle'
import { ManyRunsShot, ProposalShot } from '../../../../(site)/brain/findings/_components/shots'
import {
  LogFeedPeek,
  MissionControlPeek
} from '../../../../(site)/brain/mission-control/_components/MissionControlShowcase'
import { Shown } from './Shown'

/* The site's two grids of picture tiles, from the pages' own tiles, pictures and words: `VinayaIntro` on the landing,
   and the first row of `FindingsGrid` on the Findings page. */

const NARROW = 'h-56 lg:h-56 mask-none'
const HALF = 'h-72 lg:h-72 mask-none'

const PARTS: readonly {
  key: PartKey
  Picture: ComponentType
  size: 'sm' | 'md'
  box: string
  className?: string
}[] = [
  { key: 'harness', Picture: HarnessWorkflowTile, size: 'sm', box: NARROW },
  { key: 'log', Picture: LogFeedPeek, size: 'sm', box: NARROW },
  {
    key: 'brain',
    Picture: MissionControlPeek,
    size: 'sm',
    box: 'h-56 md:h-46 lg:h-56 xl:h-56 mask-none',
    // two to a row, five tiles leave one alone: it goes last, across the whole row
    className: 'md:max-xl:order-last md:max-xl:col-span-6'
  },
  { key: 'engine', Picture: EngineCompileTile, size: 'md', box: HALF },
  { key: 'sdk', Picture: SdkAgentTile, size: 'md', box: HALF }
]

export function Bento() {
  return (
    <MotionProvider>
      <Shown where='Each tile a link, its picture moving under the pointer: the landing'>
        <ShowcaseGrid alive>
          {PARTS.map(({ key, Picture, size, box, className }) => {
            const { id, icon, title, short } = PART_WORDS[key]
            return (
              <ShowcaseTile
                key={key}
                href={`/#${id}`}
                wordsFirst
                compact
                live
                size={size}
                pictureClassName={box}
                className={className}
                picture={
                  <div className='h-full transition-transform duration-500 ease-out group-hover:-translate-y-2 motion-reduce:transition-none'>
                    <ShowcaseTilePicture className='px-1.5 pt-1 pb-0 lg:px-1.5 lg:pt-1'>
                      <Picture />
                    </ShowcaseTilePicture>
                  </div>
                }
                title={<TileLinkTitle icon={icon} name={title} />}
              >
                <span className='block text-base text-balance'>{short}</span>
              </ShowcaseTile>
            )
          })}
        </ShowcaseGrid>
      </Shown>
      <Shown where='Pictures to read, a wide tile beside a narrow one: Findings'>
        <ShowcaseGrid>
          <ShowcaseTile
            size='lg'
            title='A finding becomes a proposal you approve'
            picture={
              <ShowcaseTilePicture className='flex items-center lg:pb-7'>
                <ProposalShot />
              </ShowcaseTilePicture>
            }
          >
            A proposal suggests a change, such as running that check before push. You approve it, and it becomes a new
            version of the process.
          </ShowcaseTile>
          <ShowcaseTile
            // between a tablet and a wide screen the wide tile takes its row alone, and so does this one
            className='md:max-xl:col-span-6'
            title='Patterns across many runs, never one'
            picture={
              <ShowcaseTilePicture className='[&>*]:mt-0'>
                <ManyRunsShot />
              </ShowcaseTilePicture>
            }
          >
            The same thing happening again and again, across runs.
          </ShowcaseTile>
        </ShowcaseGrid>
      </Shown>
    </MotionProvider>
  )
}
