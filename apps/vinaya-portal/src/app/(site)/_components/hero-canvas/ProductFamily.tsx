'use client'

import { ArrowUpRight } from 'lucide-react'
import { NextLink, type ShowcaseColor, ShowcasePanel, cn } from '@vinaya/ui'
import { HeadWords } from '../PageHead'
import { PART_WORDS, type PartKey } from './part-words'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import type { ReactNode } from 'react'
import { BrainShot, EngineShot, LogShot, SdkShot } from './product-showcase/PartShots'

/* The parts on the landing after the harness (whose part is its Life cycle), one showcase section to a part, in the
   order one task's story runs: the Log that records it and the Brain that reads the record (ProductStory); then, under
   a head of their own, the two ways to bring your own workflow, the Engine and the Log SDK (ProductFamily). Each
   section names the part, says what it does (part-words.ts), shows it working on a panel, and a part with a page of
   its own links to it under its line. */

/** A caption's link to the part's own page. */
function More({ href, children }: { href: string; children: string }) {
  return (
    <NextLink href={href} variant='nav' className='inline-flex min-h-11 items-center gap-1.5 text-sm'>
      {children} <ArrowUpRight aria-hidden className='size-3.5' />
    </NextLink>
  )
}

/** One part: its word, its name and line (from part-words.ts), the colours of its frame, the picture of it working,
 * and its page. */
interface Part {
  key: PartKey
  label: string
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  /** The panel's height: as tall as what it shows, so the whole section fits one screen. */
  height: string
  action?: ReactNode
  picture: ReactNode
}

/** The record and what reads it, after the harness: the story of one task, run, recorded, read. */
const STORY: readonly Part[] = [
  {
    key: 'log',
    height: 'h-152 lg:h-[528px]',
    label: 'Log',
    colors: ['green'],
    action: <More href='/docs/features/log'>Read about the Log</More>,
    picture: <LogShot />
  },
  {
    key: 'brain',
    height: 'h-152 lg:h-[528px]',
    label: 'Brain',
    colors: ['purple'],
    action: <More href='/brain'>See the Brain</More>,
    picture: <BrainShot />
  }
]

/** Bringing your own workflow: the Engine to run it, the Log SDK to record the one you have. */
const OWN: readonly Part[] = [
  {
    key: 'engine',
    height: 'h-152 lg:h-[528px]',
    label: 'Engine',
    colors: ['purple', 'orange'],
    picture: <EngineShot />
  },
  {
    key: 'sdk',
    height: 'h-152 lg:h-[528px]',
    label: 'Log SDK',
    colors: ['green', 'purple'],
    action: <More href='/docs/features/log/sdk'>Read the SDK docs</More>,
    picture: <SdkShot />
  }
]

function PartSection({ part }: { part: Part }) {
  const words = PART_WORDS[part.key]
  return (
    // the same column and words as the harness's Life cycle before them, so the parts read as one run of sections
    <section id={words.id} className={cn(WRAP, 'flex flex-col gap-6 py-10 lg:py-12')}>
      {/* every head takes the room of the tallest (a two-line line and a link), so every part's section is the
          same height and its panel starts at the same place */}
      <div className='flex flex-col justify-end lg:min-h-56'>
        <HeadWords center tag={part.label} title={words.title} icon={words.icon} line={words.line}>
          {part.action}
        </HeadWords>
      </div>
      <ShowcasePanel colors={part.colors} height={part.height}>
        {part.picture}
      </ShowcasePanel>
    </section>
  )
}

/** The Log and the Brain, right after the harness: one task run, then its record, then what the record tells you. */
export function ProductStory() {
  return (
    <>
      {STORY.map((part) => (
        <PartSection key={part.key} part={part} />
      ))}
    </>
  )
}

/** Bring your own workflow: a head of its own, then the Engine and the Log SDK, so it reads plainly that a team can
 * use the Log without the harness or the Engine. */
export function ProductFamily() {
  return (
    <>
      <div id='bring-your-own' className={cn(WRAP, 'pt-24 lg:pt-32')}>
        <HeadWords
          center
          tag='Your own workflow'
          title='Bring your own workflow'
          line='Use the Log without the harness: run your workflow on the Engine, or send events from the one you have.'
        />
      </div>
      {OWN.map((part) => (
        <PartSection key={part.key} part={part} />
      ))}
    </>
  )
}
