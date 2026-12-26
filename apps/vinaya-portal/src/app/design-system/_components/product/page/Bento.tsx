'use client'

import { MotionProvider, ShowcaseGrid, ShowcaseTile, ShowcaseTilePicture } from '@vinaya/ui'
import { ProductCards } from '@/app/(site)/_components/hero-canvas/VinayaIntro'
import { ManyRunsShot, ProposalShot } from '@/app/(site)/brain/findings/_components/shots'
import { Shown } from './Shown'

/* The site's two grids of picture tiles. The first is the landing's own six product cards, the component the landing
   draws under its statement (`ProductCards`, VinayaIntro.tsx), so a change there shows here. The second is the first
   row of `FindingsGrid` on the Findings page, from that page's own pictures and words. */

export function Bento() {
  return (
    <MotionProvider>
      <Shown where='Six product cards, three over three, each a link with one still picture: the landing'>
        {/* a card that leads to a section of the landing leads there from here too */}
        <ProductCards page='/' />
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
