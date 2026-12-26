'use client'

import { ShowcaseGrid, ShowcaseHeading, ShowcaseTile } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { FACTORY_HREF } from '../site-pages'
import { TileLinkTitle } from '../TileLinkTitle'
import { More } from './ProductFamily'
import { PART_WORDS, type PartKey } from './part-words'
import {
  BrainPicture,
  EnginePicture,
  FactoryPicture,
  HarnessPicture,
  LogPicture,
  SdkPicture
} from './product-showcase/CardPictures'

/* What Vinaya is, said once between the hero and the parts: one statement in the middle of the screen (the
   showcase's section heading), and under it six cards, each a name, one short line and one picture, still
   until its card is pointed at (CardPictures.tsx). The product
   itself is shown by the parts that follow on the page: the harness in three steps (HarnessSteps.tsx), the Log and the
   Brain (ProductStory, ProductFamily.tsx), then the Engine and the Log SDK. */

const STATEMENT = 'Approve the plan. Get merged code. Every run makes the next one better.'

interface Card {
  icon: string
  name: string
  href: string
  line: string
  picture: ReactNode
}

/** A part's card leads down to its own section, and has the name and icon that section has (part-words.ts). */
const part = (key: PartKey, line: string, picture: ReactNode): Card => {
  const { id, icon, title } = PART_WORDS[key]
  return { icon, name: title, href: `#${id}`, line, picture }
}

/** Three over three on a wide screen: the Factory between the Harness and the Brain it joins, then what is under them.
 * The Factory has no section on this page, so its card opens its own page. */
const CARDS: readonly Card[] = [
  part('harness', 'Runs your agents from plan to merge.', <HarnessPicture />),
  {
    icon: 'Vinaya Factory',
    name: 'Vinaya Factory',
    href: FACTORY_HREF,
    line: 'Document in. Shipped code out.',
    picture: <FactoryPicture />
  },
  part('brain', 'Proposes a fix for what keeps failing.', <BrainPicture />),
  part('log', 'Records every step as it happens.', <LogPicture />),
  part('engine', 'Runs the work on Claude Code or Codex.', <EnginePicture />),
  part('sdk', 'Connects your own workflow to the Log.', <SdkPicture />)
]

/** The six cards in their grid, each lit under the pointer. A card that leads to a section of the landing is told
 * where the landing is by `page`, for a page that shows the cards and is not the landing (the design system's). */
export function ProductCards({ page = '' }: { page?: string }) {
  return (
    <ShowcaseGrid alive className='w-full text-left'>
      {CARDS.map(({ icon, name, href, line, picture }) => (
        <ShowcaseTile
          key={name}
          href={href.startsWith('#') ? `${page}${href}` : href}
          wordsFirst
          compact
          // as tall as its picture, which is in the page from the start, and never cut
          pictureClassName='h-auto lg:h-auto overflow-visible mask-none px-1.5 pt-3 pb-2'
          picture={<div aria-hidden>{picture}</div>}
          title={<TileLinkTitle icon={icon} name={name} />}
        >
          {/* balanced, so a line never ends on one word alone */}
          <span className='block text-base text-balance'>{line}</span>
        </ShowcaseTile>
      ))}
    </ShowcaseGrid>
  )
}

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
        {/* cards of their own on the sky */}
        <ProductCards />
      </ShowcaseHeading>
    </section>
  )
}
