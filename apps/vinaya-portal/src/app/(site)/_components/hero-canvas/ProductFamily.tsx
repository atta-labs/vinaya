'use client'

import { ArrowUpRight } from 'lucide-react'
import {
  type FrameTint,
  type FrameTintFrom,
  NextLink,
  type ShowcaseColor,
  ShowcaseHeading,
  ShowcasePanel,
  cn
} from '@vinaya/ui'
import { PART_ENGRAVINGS } from '../engravings'
import { PART_WORDS, type PartKey } from './part-words'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import type { ReactNode } from 'react'
import { BrainShot, EngineShot, LogShot, SdkShot } from './product-showcase/PartShots'
import { ENGINE_HREF } from '../site-pages'

/* The parts on the landing after the harness (whose part is its Life cycle), one showcase section to a part, in the
   order one task's story runs: the Log that records it and the Brain that reads the record, then the two ways to bring
   a workflow of your own, the Engine that runs it and the Log SDK that records it (ProductStory). Each
   section names the part, says what it does (part-words.ts), shows it working on a panel, and a part with a page of
   its own links to it under its line. */

/** A caption's link to the part's own page: small, on its own line under the section's line, centred with it — the
 * one placement every section (the harness's too) shares, so they cannot drift apart. */
export function More({ href, children }: { href: string; children: string }) {
  return (
    <span className='mt-1 block'>
      <NextLink href={href} variant='nav' className='inline-flex min-h-11 items-center gap-1.5 text-sm'>
        {children} <ArrowUpRight aria-hidden className='size-3.5' />
      </NextLink>
    </span>
  )
}

/** One part: its word, its name and line (from part-words.ts), the colours of its frame, the picture of it working,
 * and its page. */
interface Part {
  key: PartKey
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  /** The panel's height: as tall as what it shows, so the whole section fits one screen. */
  height: string
  /** The top corner the panel's grey light falls from: the one its pieces leave empty. */
  light?: 'top-left' | 'top-right'
  /** A colour washed into the panel's band from one side: each section its own, so the four read apart. */
  tint?: FrameTint
  tintFrom?: FrameTintFrom
  tintTo?: 'band' | 'black'
  action?: ReactNode
  picture: ReactNode
}

/** The record and what reads it, after the harness: the story of one task, run, recorded, read; then your own
 * workflow, run by the Engine or recorded through the Log SDK. */
const STORY: readonly Part[] = [
  {
    key: 'log',
    height: 'h-152 md:h-[528px]',
    colors: ['green'],
    light: 'top-left',
    action: <More href='/docs/features/log'>Read about the Log</More>,
    picture: <LogShot />
  },
  {
    key: 'brain',
    height: 'h-152 md:h-[528px]',
    colors: ['purple'],
    light: 'top-left',
    action: <More href='/brain'>See the Brain</More>,
    picture: <BrainShot />
  },
  {
    key: 'engine',
    height: 'h-152 md:h-[528px]',
    colors: ['purple', 'orange'],
    light: 'top-right',
    action: <More href={ENGINE_HREF}>See the Engine</More>,
    picture: <EngineShot />
  },
  {
    key: 'sdk',
    height: 'h-152 md:h-[528px]',
    colors: ['green', 'purple'],
    light: 'top-right',
    action: <More href='/docs/features/log/sdk'>Read about the Log SDK</More>,
    picture: <SdkShot />
  }
]

function PartSection({ part }: { part: Part }) {
  const words = PART_WORDS[part.key]
  return (
    // the same column and section heading as the harness's Life cycle before them, so the parts read as one run of
    // sections; the anchor stays on the column, the heading takes its own id
    <div id={words.id} className={cn(WRAP, 'scroll-mt-14 py-10 lg:py-12')}>
      <ShowcaseHeading
        id={`${words.id}-title`}
        title={words.title}
        line={
          part.action ? (
            <>
              {words.line}
              {part.action}
            </>
          ) : (
            words.line
          )
        }
      >
        <ShowcasePanel
          colors={part.colors}
          height={part.height}
          light={part.light}
          mark={PART_ENGRAVINGS[part.key]}
          tint={part.tint}
          tintFrom={part.tintFrom}
          tintTo={part.tintTo}
        >
          {part.picture}
        </ShowcasePanel>
      </ShowcaseHeading>
    </div>
  )
}

/** The Log and the Brain, right after the harness: one task run, then its record, then what the record tells you;
 * then the Engine and the Log SDK, for a workflow of your own. */
export function ProductStory() {
  return (
    <>
      {STORY.map((part) => (
        <PartSection key={part.key} part={part} />
      ))}
    </>
  )
}
